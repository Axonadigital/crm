import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { OptionsMiddleware } from "../_shared/cors.ts";
import { createErrorResponse, createJsonResponse } from "../_shared/utils.ts";
import { supabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { MAX_HTML_CHARS } from "../_shared/emailDiscovery.ts";
import {
  clampBatchSize,
  DEFAULT_DISCOVERY_BUDGET_MS,
  type DiscoveryCompany,
  type DiscoveryDeps,
  type DiscoveryOutcome,
  type DiscoveryQueueItem,
  heartbeatStatusFor,
  runDiscoveryBatch,
  summarizeDiscovery,
} from "../_shared/emailDiscoveryRunner.ts";

/**
 * Mejlutvinnaren — hämtar företagets adress från deras egen hemsida.
 *
 * Bakgrund (2026-09-11): 122 företag i CRM:et hade en hemsida men ingen
 * e-postadress och föll ur leadkretsen redan vid enrollment.
 *
 * 2026-12-15: ombyggd till kö + tick. Den gamla versionen tog 25–30 företag
 * per anrop och dog på CPU-gränsen (HTTP 546) i varje körning. Nu tar varje
 * anrop några få rader ur public.email_discovery_queue (claim med
 * självläkning efter 15 min), slutar efter en tidsbudget långt under
 * gränserna och lämnar tillbaka det som inte hanns med. Kön fylls av
 * public.seed_email_discovery_queue() som cron-ticken kör före varje anrop.
 * Logiken ligger i _shared/emailDiscoveryRunner.ts (testad med mockar).
 *
 * Vi skriver ALDRIG över en befintlig adress.
 *
 * Auth: x-cron-secret (ingen användarkontext).
 * Body: { batch_size?: 1–10, dry_run?: boolean }. Äldre { limit } läses som
 * batch_size så ett gammalt cron-anrop inte kör en jättebatch.
 */

const JOB_NAME = "discover-emails";
const FETCH_TIMEOUT_MS = 8_000;
/** Samma User-Agent som auto_scrape — en del sajter blockerar tomma. */
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

type Row = Record<string, unknown>;

async function heartbeat(
  status: "ok" | "failed",
  startedAt: string,
  message: string,
  meta: Row,
): Promise<void> {
  const { error } = await supabaseAdmin.from("mc_job_heartbeats").insert({
    job: JOB_NAME,
    status,
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    message: message.slice(0, 500),
    meta,
  });
  if (error) console.error("heartbeat insert failed:", error.message);
}

/**
 * Läser högst MAX_HTML_CHARS tecken. Resten av en flermegabytesida hämtas
 * aldrig in i minnet — det är både CPU och minne vi sparar.
 */
async function readCapped(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (text.length < MAX_HTML_CHARS) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return text.slice(0, MAX_HTML_CHARS);
}

/** Hämtar en sida. Returnerar null i stället för att kasta. */
async function fetchHtml(url: string): Promise<string | null> {
  try {
    const response = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { "User-Agent": USER_AGENT },
    });
    if (!response.ok) {
      response.body?.cancel().catch(() => {});
      return null;
    }
    const type = response.headers.get("content-type") ?? "";
    if (type && !type.includes("html") && !type.includes("text")) {
      response.body?.cancel().catch(() => {});
      return null;
    }
    return await readCapped(response);
  } catch {
    return null;
  }
}

function buildDeps(): DiscoveryDeps {
  return {
    async claim(batchSize) {
      const { data, error } = await supabaseAdmin.rpc(
        "claim_email_discovery_batch",
        { p_batch_size: batchSize },
      );
      if (error) throw new Error(`claim misslyckades: ${error.message}`);
      const rows = (data ?? []) as Row[];
      if (rows.length === 0) return [];

      const ids = rows.map((r) => Number(r.company_id));
      const { data: companies, error: companyError } = await supabaseAdmin
        .from("companies")
        .select("id, name, website, email")
        .in("id", ids);
      if (companyError) {
        throw new Error(
          `companies-frågan misslyckades: ${companyError.message}`,
        );
      }
      const byId = new Map<number, DiscoveryCompany>();
      for (const c of (companies ?? []) as Row[]) {
        byId.set(Number(c.id), {
          id: Number(c.id),
          name: (c.name as string | null) ?? null,
          website: (c.website as string | null) ?? null,
          email: (c.email as string | null) ?? null,
        });
      }
      return rows.map(
        (r): DiscoveryQueueItem => ({
          id: Number(r.id),
          company_id: Number(r.company_id),
          claimed_at: String(r.claimed_at),
          company: byId.get(Number(r.company_id)) ?? null,
        }),
      );
    },

    fetchHtml,

    async saveEmail(companyId, email) {
      const { error } = await supabaseAdmin
        .from("companies")
        .update({ email })
        .eq("id", companyId)
        .or("email.is.null,email.eq.");
      if (error) throw new Error(`update ${companyId}: ${error.message}`);
      // Historik i samma logg som tidigare, så befintliga vyer fortsätter visa den.
      await supabaseAdmin.from("enrichment_log").insert({
        company_id: companyId,
        source: "email_discovery",
        status: "success",
        enrichment_data: { email },
      });
    },

    async complete(item: DiscoveryQueueItem, outcome: DiscoveryOutcome) {
      const { error } = await supabaseAdmin.rpc(
        "complete_email_discovery_item",
        {
          p_id: item.id,
          p_status: outcome.status,
          p_email: outcome.email,
          p_found_on: outcome.foundOn,
          p_reason: outcome.reason,
          p_claimed_at: item.claimed_at,
        },
      );
      if (error) throw new Error(error.message);
    },

    async release(item: DiscoveryQueueItem) {
      const { error } = await supabaseAdmin.rpc(
        "release_email_discovery_item",
        {
          p_id: item.id,
          p_claimed_at: item.claimed_at,
        },
      );
      if (error) throw new Error(error.message);
    },

    now: () => Date.now(),
  };
}

Deno.serve(async (req: Request) =>
  OptionsMiddleware(req, async (req) => {
    const cronSecret = Deno.env.get("CRON_SECRET");
    const providedSecret =
      req.headers.get("x-cron-secret") ||
      new URL(req.url).searchParams.get("secret");
    if (!cronSecret || providedSecret !== cronSecret) {
      return createErrorResponse(401, "Unauthorized");
    }
    if (req.method !== "POST") {
      return createErrorResponse(405, "Method Not Allowed");
    }

    const startedAt = new Date().toISOString();
    const body = (await req
      .clone()
      .json()
      .catch(() => null)) as Row | null;
    const batchSize = clampBatchSize(body?.batch_size ?? body?.limit);
    const dryRun = body?.dry_run === true;

    try {
      const result = await runDiscoveryBatch(buildDeps(), {
        batchSize,
        budgetMs: DEFAULT_DISCOVERY_BUDGET_MS,
        dryRun,
      });
      const summary = summarizeDiscovery(result, dryRun);
      const status = heartbeatStatusFor(result);
      // Tom kö = inget hände; ingen heartbeat-spam var 10:e minut.
      if (result.claimed > 0 || status === "failed") {
        const { items: _items, ...counts } = result;
        await heartbeat(status, startedAt, summary, {
          ...counts,
          batch_size: batchSize,
          dry_run: dryRun,
        });
      }
      return createJsonResponse({
        success: status === "ok",
        dry_run: dryRun,
        summary,
        ...result,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await heartbeat("failed", startedAt, message, { batch_size: batchSize });
      return createErrorResponse(500, message);
    }
  }),
);
