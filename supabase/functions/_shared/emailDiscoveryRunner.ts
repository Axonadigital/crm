/**
 * Mejlutvinnarens körmotor — en liten batch ur email_discovery_queue per anrop.
 *
 * Bakgrund (2026-12-15): discover_emails tog 25–30 företag i ETT anrop och dog
 * på Supabase CPU-gräns ("CPU Time exceeded", HTTP 546) i 12 av 12 körningar
 * 10 och 14 dec. Inget svar kom tillbaka, ingen heartbeat skrevs, inget företag
 * fick adress och leadkedjan stod still. Nu:
 *  - kön (migration 20261216100000) håller ett tillstånd per företag:
 *    pending → processing → found | none | failed,
 *  - varje anrop tar bara några få företag och slutar långt före gränsen,
 *  - det som inte hann göras lämnas tillbaka som pending och tas nästa tick.
 *
 * Modulen är REN: databasen och nätet kommer in som beroenden, så den kan
 * testas med mockade svar (emailDiscoveryRunner.test.ts).
 */
import {
  bestEmailFromHtml,
  contactPageUrls,
  isThirdPartySite,
} from "./emailDiscovery.ts";

export type DiscoveryStatus = "found" | "none" | "failed";

export interface DiscoveryCompany {
  id: number;
  name: string | null;
  website: string | null;
  email: string | null;
}

export interface DiscoveryQueueItem {
  id: number;
  company_id: number;
  /** Fencing token: complete skriver bara om raden fortfarande är vår. */
  claimed_at: string;
  company: DiscoveryCompany | null;
}

export interface DiscoveryOutcome {
  status: DiscoveryStatus;
  email: string | null;
  foundOn: string | null;
  /** Maskinläsbar orsak: ogiltig_url, tredjepartssajt, hamtning_misslyckades … */
  reason: string | null;
}

export interface DiscoveryDeps {
  claim(batchSize: number): Promise<DiscoveryQueueItem[]>;
  /** Hämtar en sida. Ska returnera null i stället för att kasta. */
  fetchHtml(url: string): Promise<string | null>;
  /** Fyll bara tomt fält — en människas adress vinner alltid. */
  saveEmail(companyId: number, email: string): Promise<void>;
  complete(item: DiscoveryQueueItem, outcome: DiscoveryOutcome): Promise<void>;
  /** Lämna tillbaka en claimad rad orörd (hann inte, eller torrkörning). */
  release(item: DiscoveryQueueItem): Promise<void>;
  now(): number;
}

export interface DiscoveryOptions {
  batchSize: number;
  /** Väggklocka för hela anropet. Kontrolleras före varje företag. */
  budgetMs: number;
  dryRun: boolean;
  /** Max antal kontaktsidor per företag om startsidan inte gav något. */
  maxContactPages?: number;
}

export interface DiscoveryResult {
  claimed: number;
  processed: number;
  found: number;
  none: number;
  failed: number;
  /** Claimade men inte hunna — tillbakalämnade som pending. */
  released: number;
  /** Fel i själva köhanteringen (complete/release). Ska vara 0. */
  bookkeepingErrors: number;
  stoppedByBudget: boolean;
  items: Array<{
    company_id: number;
    name: string | null;
    status: DiscoveryStatus | "released";
    email?: string | null;
    reason?: string | null;
  }>;
}

export const DEFAULT_DISCOVERY_BATCH = 5;
export const MAX_DISCOVERY_BATCH = 10;
/**
 * 40 s väggklocka. Supabase stoppar en edge-funktion vid ~150 s vägg och
 * 2 s CPU. Väggklockan är marginalen mot den första; den linjära tolkningen
 * i emailDiscovery.ts och sidtaket MAX_HTML_CHARS är marginalen mot den andra.
 */
export const DEFAULT_DISCOVERY_BUDGET_MS = 40_000;

export function clampBatchSize(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 1) {
    return DEFAULT_DISCOVERY_BATCH;
  }
  return Math.min(Math.floor(raw), MAX_DISCOVERY_BATCH);
}

export function normalizeUrl(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  const withScheme = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (!url.hostname.includes(".")) return null;
    // Spårningsparametrar (fbclid m.fl.) gör bara URL:en längre.
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** En hemsida → en adress, eller en orsak till att det inte blev någon. */
export async function discoverForCompany(
  company: DiscoveryCompany,
  fetchHtml: DiscoveryDeps["fetchHtml"],
  maxContactPages = 2,
): Promise<DiscoveryOutcome> {
  const site = normalizeUrl(company.website);
  if (!site) {
    return {
      status: "none",
      email: null,
      foundOn: null,
      reason: "ogiltig_url",
    };
  }
  if (isThirdPartySite(site)) {
    return {
      status: "none",
      email: null,
      foundOn: null,
      reason: "tredjepartssajt",
    };
  }

  const domain = hostOf(site);
  const html = await fetchHtml(site);
  if (html === null) {
    // Fel, inte "ingen": sajten kan vara nere tillfälligt — provas om senare.
    return {
      status: "failed",
      email: null,
      foundOn: null,
      reason: "hamtning_misslyckades",
    };
  }

  const fromHome = bestEmailFromHtml(html, domain);
  if (fromHome)
    return { status: "found", email: fromHome, foundOn: site, reason: null };

  for (const page of contactPageUrls(html, site).slice(0, maxContactPages)) {
    const sub = await fetchHtml(page);
    if (sub === null) continue;
    const found = bestEmailFromHtml(sub, domain);
    if (found)
      return { status: "found", email: found, foundOn: page, reason: null };
  }

  return {
    status: "none",
    email: null,
    foundOn: null,
    reason: "ingen_adress_pa_sajten",
  };
}

/**
 * Kör en batch. Kastar aldrig för ett enskilt företag: ett trasigt företag
 * blir status 'failed' med orsak, och resten av batchen fortsätter.
 * Kastar bara om claim() själv misslyckas (då finns inget att göra).
 */
export async function runDiscoveryBatch(
  deps: DiscoveryDeps,
  options: DiscoveryOptions,
): Promise<DiscoveryResult> {
  const startedAt = deps.now();
  const deadline = startedAt + options.budgetMs;
  const result: DiscoveryResult = {
    claimed: 0,
    processed: 0,
    found: 0,
    none: 0,
    failed: 0,
    released: 0,
    bookkeepingErrors: 0,
    stoppedByBudget: false,
    items: [],
  };

  const items = await deps.claim(options.batchSize);
  result.claimed = items.length;

  const releaseSafely = async (item: DiscoveryQueueItem) => {
    try {
      await deps.release(item);
      result.released += 1;
      result.items.push({
        company_id: item.company_id,
        name: item.company?.name ?? null,
        status: "released",
      });
    } catch (err) {
      result.bookkeepingErrors += 1;
      console.error(
        `release ${item.id}:`,
        err instanceof Error ? err.message : err,
      );
    }
  };

  for (const item of items) {
    if (deps.now() >= deadline) {
      result.stoppedByBudget = true;
      await releaseSafely(item);
      continue;
    }

    let outcome: DiscoveryOutcome;
    try {
      if (!item.company) {
        outcome = {
          status: "none",
          email: null,
          foundOn: null,
          reason: "foretaget_finns_inte",
        };
      } else if (item.company.email && item.company.email.trim() !== "") {
        // Någon annan (människa eller import) hann före — inget att göra.
        outcome = {
          status: "found",
          email: item.company.email,
          foundOn: "redan_ifylld",
          reason: "hade_redan_adress",
        };
      } else {
        outcome = await discoverForCompany(
          item.company,
          deps.fetchHtml,
          options.maxContactPages ?? 2,
        );
      }
    } catch (err) {
      outcome = {
        status: "failed",
        email: null,
        foundOn: null,
        reason:
          `fel: ${err instanceof Error ? err.message : String(err)}`.slice(
            0,
            300,
          ),
      };
    }

    try {
      if (options.dryRun) {
        // Torrkörning: inget skrivs, raden lämnas tillbaka som den var.
        await deps.release(item);
      } else {
        const fillEmail =
          outcome.status === "found" &&
          outcome.email !== null &&
          outcome.reason !== "hade_redan_adress";
        if (fillEmail && outcome.email) {
          await deps.saveEmail(item.company_id, outcome.email);
        }
        await deps.complete(item, outcome);
      }
    } catch (err) {
      result.bookkeepingErrors += 1;
      console.error(
        `köuppdatering ${item.id}:`,
        err instanceof Error ? err.message : err,
      );
    }

    result.processed += 1;
    result[outcome.status] += 1;
    result.items.push({
      company_id: item.company_id,
      name: item.company?.name ?? null,
      status: outcome.status,
      email: outcome.email,
      reason: outcome.reason,
    });
  }

  return result;
}

/** En rad till heartbeat/Discord. */
export function summarizeDiscovery(
  result: DiscoveryResult,
  dryRun: boolean,
): string {
  const base =
    `${dryRun ? "TORRKÖRNING: " : ""}${result.found} hittade, ${result.none} utan adress, ` +
    `${result.failed} fel av ${result.processed} behandlade` +
    (result.released > 0
      ? `, ${result.released} tillbakalämnade (tidsbudget)`
      : "");
  if (result.bookkeepingErrors > 0) {
    return `${base} — VARNING: ${result.bookkeepingErrors} köuppdateringar misslyckades`;
  }
  return base;
}

/**
 * Heartbeat-status. 'failed' bara när något är systematiskt fel — en enskild
 * sajt som inte svarar är normalt och syns i köns failed-rader, inte här.
 */
export function heartbeatStatusFor(result: DiscoveryResult): "ok" | "failed" {
  if (result.bookkeepingErrors > 0) return "failed";
  if (result.processed >= 3 && result.failed === result.processed)
    return "failed";
  return "ok";
}
