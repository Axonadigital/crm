/**
 * Hittar ett bolags sida på allabolag.se via Serper.
 *
 * Ren modul (nätet in som fetchImpl) så utfallen kan testas: träff,
 * ingen träff, nekad nyckel, saknad nyckel.
 */
import {
  isFatalSerperStatus,
  type SerperOrganicHit,
  type SerperResult,
  serperSearch,
} from "./serper.ts";

export type AllabolagLookup =
  | { status: "found"; link: string; snippet: string }
  | { status: "not_found" }
  | {
      status: Exclude<SerperResult["status"], "ok">;
      message: string;
    };

/** En riktig bolagssida — inte sökresultat eller nyhetsartiklar. */
export function isAllabolagCompanyUrl(url: unknown): url is string {
  return (
    typeof url === "string" &&
    url.includes("allabolag.se/") &&
    !url.includes("/sok?") &&
    !url.includes("/nyheter/")
  );
}

export function pickAllabolagHit(
  organic: SerperOrganicHit[],
): { link: string; snippet: string } | null {
  const hit = organic.find((item) => isAllabolagCompanyUrl(item.link));
  return hit && hit.link
    ? { link: hit.link, snippet: hit.snippet ?? "" }
    : null;
}

export function allabolagQuery(
  companyName: string,
  city: string | null,
): string {
  const name = companyName.replace(/"/g, "").trim();
  return `"${name}"${city ? ` ${city.trim()}` : ""} site:allabolag.se`;
}

export async function findAllabolagPage(
  companyName: string,
  city: string | null,
  options: { apiKey: string | null | undefined; fetchImpl?: typeof fetch },
): Promise<AllabolagLookup> {
  const result = await serperSearch(allabolagQuery(companyName, city), {
    apiKey: options.apiKey,
    fetchImpl: options.fetchImpl,
    num: 5,
  });
  if (result.status !== "ok") {
    return { status: result.status, message: result.message };
  }
  const hit = pickAllabolagHit(result.organic);
  return hit ? { status: "found", ...hit } : { status: "not_found" };
}

// --- Batchläget ---------------------------------------------------------------

export type AllabolagEnrichOutcome =
  | { kind: "enriched"; withSni: boolean }
  | { kind: "not_found" }
  | {
      kind: "search_unavailable";
      status: Exclude<SerperResult["status"], "ok">;
      message: string;
    };

export interface AllabolagBatchResult {
  considered: number;
  enriched: number;
  withSni: number;
  missing: number;
  /** Bolag där sökningen inte gick att göra (de räknas INTE som provade). */
  searchUnavailable: number;
  errors: string[];
  /** Satt när batchen avbröts för att nyckeln saknas eller nekas. */
  stoppedReason: string | null;
}

/**
 * Kör enrich per bolag. Ett bolag som kastar räknas som fel men stoppar inte
 * batchen. Saknad eller nekad Serper-nyckel stoppar batchen direkt: varje
 * följande anrop skulle ge samma svar och bara bränna tid.
 */
export async function runAllabolagBatch<C>(
  companies: C[],
  enrich: (company: C) => Promise<AllabolagEnrichOutcome>,
  options: { limit: number; deadline: number; now: () => number },
): Promise<AllabolagBatchResult> {
  const result: AllabolagBatchResult = {
    considered: 0,
    enriched: 0,
    withSni: 0,
    missing: 0,
    searchUnavailable: 0,
    errors: [],
    stoppedReason: null,
  };
  for (const company of companies) {
    if (options.now() > options.deadline) break;
    if (result.considered >= options.limit) break;
    result.considered += 1;
    try {
      const outcome = await enrich(company);
      if (outcome.kind === "enriched") {
        result.enriched += 1;
        if (outcome.withSni) result.withSni += 1;
      } else if (outcome.kind === "not_found") {
        result.missing += 1;
      } else {
        result.searchUnavailable += 1;
        if (isFatalSerperStatus(outcome.status)) {
          result.stoppedReason = outcome.message;
          break;
        }
      }
    } catch (err) {
      result.errors.push(err instanceof Error ? err.message : String(err));
    }
  }
  return result;
}

export function allabolagHeartbeatStatus(
  result: AllabolagBatchResult,
): "ok" | "failed" {
  if (result.stoppedReason) return "failed";
  const nothingWorked =
    result.considered > 0 && result.enriched === 0 && result.missing === 0;
  return nothingWorked ? "failed" : "ok";
}

export function summarizeAllabolag(result: AllabolagBatchResult): string {
  const base =
    `${result.enriched} berikade av ${result.considered} (${result.withSni} fick SNI-kod, ` +
    `${result.missing} saknade allabolag-sida, ${result.searchUnavailable} sökning ej möjlig, ` +
    `${result.errors.length} fel)`;
  return result.stoppedReason
    ? `AVBRUTEN: ${result.stoppedReason}. ${base}`
    : base;
}
