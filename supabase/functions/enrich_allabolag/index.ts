import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { OptionsMiddleware } from "../_shared/cors.ts";
import { createErrorResponse, createJsonResponse } from "../_shared/utils.ts";
import { AuthMiddleware, UserMiddleware } from "../_shared/authentication.ts";
import { supabaseAdmin } from "../_shared/supabaseAdmin.ts";
import {
  errorResponseFromUnknown,
  getPositiveIntegerField,
  parseRequiredJsonBody,
} from "../_shared/http.ts";
import {
  type AllabolagEnrichOutcome,
  allabolagHeartbeatStatus,
  findAllabolagPage,
  isAllabolagCompanyUrl,
  runAllabolagBatch,
  summarizeAllabolag,
} from "../_shared/allabolagSearch.ts";

// --- Types ---

interface AllabolagData {
  org_number: string | null;
  company_name: string | null;
  revenue: string | null;
  employees_estimate: number | null;
  sni_code: string | null;
  sni_description: string | null;
  allabolag_url: string | null;
  address: string | null;
  city: string | null;
  zipcode: string | null;
}

// --- Allabolag Scraping ---
// Allabolag.se har inget publikt API. Vi hittar bolagets sida via en sparad
// länk eller Serper (site:allabolag.se) och tolkar nyckeldata ur sidan.
//
// 2026-12-15: Google Custom Search är borttaget helt. Det svarade 403 ("This
// project does not have the access to Custom Search JSON API") på varje
// anrop, och varje 403 loggades som "ingen Allabolag-sida" — bolaget
// spärrades i 30 dagar fast ingen sökning gjorts. Serper-klienten ligger i
// _shared/serper.ts och skiljer på träff, ingen träff, saknad och nekad nyckel.

/**
 * Allabolag-länken vi redan HAR. 156 företag hade den liggande i
 * enrichment_data.serper_discovery.context_links utan att någon läste den,
 * och allabolag_url-kolumnen var tom på samtliga 510 (2026-09-11).
 * En sparad länk kostar noll sökfrågor.
 */
function storedAllabolagUrl(company: Record<string, unknown>): string | null {
  const direct = company.allabolag_url;
  if (typeof direct === "string" && direct.includes("allabolag.se")) {
    return direct;
  }
  const links = (company.enrichment_data as Record<string, unknown> | null)
    ?.serper_discovery as Record<string, unknown> | undefined;
  const list = links?.context_links;
  if (!Array.isArray(list)) return null;
  for (const item of list) {
    const url = (item as Record<string, unknown>)?.url;
    if (isAllabolagCompanyUrl(url)) return url;
  }
  return null;
}

async function scrapeAllabolagPage(
  url: string,
  snippet: string,
): Promise<AllabolagData | null> {
  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (compatible; CRMBot/1.0; +https://axonadigital.se)",
        Accept: "text/html",
      },
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      console.error(`Allabolag page fetch failed: HTTP ${response.status}`);
      return null;
    }

    const html = await response.text();
    return parseAllabolagHtml(html, url, snippet);
  } catch (err) {
    console.error("Allabolag page scrape error:", err);
    // Fall back to snippet parsing if page fetch fails
    return parseSnippetFallback(url, snippet);
  }
}

function parseAllabolagHtml(
  html: string,
  url: string,
  snippet: string,
): AllabolagData {
  const result: AllabolagData = {
    org_number: null,
    company_name: null,
    revenue: null,
    employees_estimate: null,
    sni_code: null,
    sni_description: null,
    allabolag_url: url,
    address: null,
    city: null,
    zipcode: null,
  };

  // Extract org number (format: XXXXXX-XXXX)
  const orgMatch = html.match(
    /(?:Org\.?\s*(?:nr|nummer)|Organisationsnummer)[:\s]*(\d{6}-?\d{4})/i,
  );
  if (orgMatch) {
    result.org_number = orgMatch[1].includes("-")
      ? orgMatch[1]
      : `${orgMatch[1].slice(0, 6)}-${orgMatch[1].slice(6)}`;
  }

  // Extract revenue / omsättning
  // Patterns: "Omsättning: 1 234 tkr", "Nettoomsättning 1 234 000 kr"
  const revenueMatch = html.match(
    /(?:Netto)?[Oo]ms[aä]ttning[:\s]*([\d\s,.]+)\s*(tkr|mkr|kr|TSEK|MSEK)/i,
  );
  if (revenueMatch) {
    const value = revenueMatch[1].replace(/\s/g, "").replace(",", ".");
    const unit = revenueMatch[2].toLowerCase();
    const numValue = parseFloat(value);
    if (unit === "tkr" || unit === "tsek") {
      result.revenue = `${Math.round(numValue)} tkr`;
    } else if (unit === "mkr" || unit === "msek") {
      result.revenue = `${numValue} mkr`;
    } else {
      result.revenue = `${Math.round(numValue / 1000)} tkr`;
    }
  }

  // Extract employees / antal anställda
  const empMatch = html.match(
    /(?:Antal\s*anst[aä]llda|Anst[aä]llda)[:\s]*(\d+)/i,
  );
  if (empMatch) {
    result.employees_estimate = parseInt(empMatch[1], 10);
  }

  // Extract SNI code
  const sniMatch = html.match(/SNI[:\s-]*(\d{2,5}(?:\.\d+)?)/i);
  if (sniMatch) {
    result.sni_code = sniMatch[1];
  }

  // Extract SNI description
  const sniDescMatch = html.match(
    /SNI[^<]*?(?:kod[^<]*?)?(?:<[^>]+>)*\s*[-–:]\s*([^<\n]{5,80})/i,
  );
  if (sniDescMatch) {
    result.sni_description = sniDescMatch[1].trim();
  }

  // If HTML parsing didn't find key data, try snippet
  if (!result.org_number && !result.revenue) {
    const snippetData = parseSnippetFallback(url, snippet);
    if (snippetData) {
      result.org_number = result.org_number || snippetData.org_number;
      result.revenue = result.revenue || snippetData.revenue;
      result.employees_estimate =
        result.employees_estimate ?? snippetData.employees_estimate;
    }
  }

  return result;
}

function parseSnippetFallback(
  url: string,
  snippet: string,
): AllabolagData | null {
  if (!snippet) return null;

  const result: AllabolagData = {
    org_number: null,
    company_name: null,
    revenue: null,
    employees_estimate: null,
    sni_code: null,
    sni_description: null,
    allabolag_url: url,
    address: null,
    city: null,
    zipcode: null,
  };

  // Org number from snippet
  const orgMatch = snippet.match(/(\d{6}-?\d{4})/);
  if (orgMatch) {
    result.org_number = orgMatch[1].includes("-")
      ? orgMatch[1]
      : `${orgMatch[1].slice(0, 6)}-${orgMatch[1].slice(6)}`;
  }

  // Revenue from snippet
  const revMatch = snippet.match(
    /(?:omsättning|omsattning)[:\s]*([\d\s,.]+)\s*(tkr|mkr|kr)/i,
  );
  if (revMatch) {
    result.revenue = `${revMatch[1].trim()} ${revMatch[2]}`;
  }

  // Employees from snippet
  const empMatch = snippet.match(/(\d+)\s*anst[aä]llda/i);
  if (empMatch) {
    result.employees_estimate = parseInt(empMatch[1], 10);
  }

  return result;
}

// --- Main Handler ---

interface EnrichOneResult {
  outcome: AllabolagEnrichOutcome;
  fieldsUpdated: string[];
  data: AllabolagData | null;
}

/**
 * Berikar ETT företag. Samma logik för knappen i CRM:et och batchläget.
 *
 * Bara när en sökning faktiskt gjorts och inte gav någon sida loggas ett
 * misslyckande (som spärrar bolaget i 30 dagar). Saknad/nekad nyckel,
 * kvotstopp och nätfel loggas INTE — då provas bolaget igen nästa körning.
 */
async function enrichOne(
  companyId: number,
  serperKey: string | null,
): Promise<EnrichOneResult> {
  const { data: company, error: companyError } = await supabaseAdmin
    .from("companies")
    .select(
      "id, name, city, org_number, revenue, employees_estimate, allabolag_url, enrichment_data",
    )
    .eq("id", companyId)
    .single();
  if (companyError || !company) {
    throw new Error(`Företag ${companyId} hittades inte`);
  }

  // Två källor i stigande kostnad: sparad länk (gratis), Serper.
  let allabolagData: AllabolagData | null = null;
  let source = "stored_link";

  const stored = storedAllabolagUrl(company as Record<string, unknown>);
  if (stored) {
    allabolagData = await scrapeAllabolagPage(stored, "");
  }

  if (!allabolagData) {
    source = "serper";
    const lookup = await findAllabolagPage(company.name, company.city, {
      apiKey: serperKey,
    });
    if (lookup.status === "found") {
      allabolagData = await scrapeAllabolagPage(lookup.link, lookup.snippet);
    } else if (lookup.status !== "not_found") {
      console.error(`enrich_allabolag ${companyId}: ${lookup.message}`);
      return {
        outcome: {
          kind: "search_unavailable",
          status: lookup.status,
          message: lookup.message,
        },
        fieldsUpdated: [],
        data: null,
      };
    }
  }

  if (!allabolagData) {
    await supabaseAdmin.from("enrichment_log").insert({
      company_id: companyId,
      source: "allabolag",
      status: "failed",
      error_message: "Ingen Allabolag-sida hittades",
    });
    return { outcome: { kind: "not_found" }, fieldsUpdated: [], data: null };
  }

  // Fyll bara tomma fält — en människas uppgift vinner alltid.
  const updateData: Record<string, unknown> = {};
  if (allabolagData.org_number && !company.org_number) {
    updateData.org_number = allabolagData.org_number;
  }
  if (allabolagData.revenue && !company.revenue) {
    updateData.revenue = allabolagData.revenue;
  }
  if (allabolagData.employees_estimate && !company.employees_estimate) {
    updateData.employees_estimate = allabolagData.employees_estimate;
  }
  if (allabolagData.sni_code) updateData.sni_code = allabolagData.sni_code;
  if (allabolagData.allabolag_url) {
    updateData.allabolag_url = allabolagData.allabolag_url;
  }

  if (Object.keys(updateData).length > 0) {
    const { error: updateError } = await supabaseAdmin
      .from("companies")
      .update(updateData)
      .eq("id", companyId);
    if (updateError) console.error("Company update error:", updateError);
  }

  await supabaseAdmin.from("enrichment_log").insert({
    company_id: companyId,
    source: "allabolag",
    status: "success",
    enrichment_data: { ...allabolagData, discovered_via: source },
  });

  return {
    outcome: { kind: "enriched", withSni: Boolean(allabolagData.sni_code) },
    fieldsUpdated: Object.keys(updateData),
    data: allabolagData,
  };
}

async function writeHeartbeat(
  status: "ok" | "failed",
  startedAt: string,
  message: string,
  meta: Record<string, unknown>,
): Promise<void> {
  const { error } = await supabaseAdmin.from("mc_job_heartbeats").insert({
    job: "enrich-allabolag",
    status,
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    message: message.slice(0, 500),
    meta,
  });
  if (error) console.error("heartbeat insert failed:", error.message);
}

/**
 * Batchläge för cron. Plockar företag som saknar SNI-kod (eller orgnr i
 * läge "orgnr"). Saknas SERPER_API_KEY körs ingenting: heartbeat 'failed'
 * med tydlig orsak och HTTP 503 med status "missing_key" — ingen krasch.
 */
async function handleBatch(body: Record<string, unknown> | null) {
  const serperKey = Deno.env.get("SERPER_API_KEY")?.trim() || null;
  // Läge "orgnr": företag UTAN organisationsnummer. 19 § MFL kräver att vi
  // vet bolagsformen innan ett kallt mejl går — utan orgnr spärrar grinden
  // som "unverified_company_form". 77 leads saknade orgnr 2026-09-26.
  const mode = body?.mode === "orgnr" ? "orgnr" : "sni";

  const limit =
    typeof body?.limit === "number" && body.limit > 0
      ? Math.min(body.limit, 50)
      : 20;
  const startedAt = new Date().toISOString();
  const deadline = Date.now() + 100_000;

  if (!serperKey) {
    const message =
      "SERPER_API_KEY saknas — allabolag-berikningen kan inte söka. Lägg in nyckeln som edge-secret.";
    await writeHeartbeat("failed", startedAt, message, {
      status: "missing_key",
      mode,
    });
    return createJsonResponse(
      { success: false, status: "missing_key", message },
      { status: 503 },
    );
  }

  // Hoppa över dem vi redan provat senaste månaden — annars mal jobbet
  // samma omöjliga företag och bränner kvoten.
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const { data: tried } = await supabaseAdmin
    .from("enrichment_log")
    .select("company_id")
    .eq("source", "allabolag")
    .gte("created_at", since);
  const skip = new Set((tried ?? []).map((r) => Number(r.company_id)));

  let query = supabaseAdmin
    .from("companies")
    .select("id, name")
    .not("name", "is", null)
    .order("id", { ascending: true })
    .limit(limit + skip.size);
  query =
    mode === "orgnr"
      ? query.or("org_number.is.null,org_number.eq.").eq("lead_status", "new")
      : query.is("sni_code", null);
  const { data: companies, error } = await query;
  if (error) {
    await writeHeartbeat("failed", startedAt, `companies: ${error.message}`, {
      mode,
    });
    return createErrorResponse(500, error.message);
  }

  const candidates = (companies ?? []).filter((c) => !skip.has(Number(c.id)));
  const result = await runAllabolagBatch(
    candidates,
    async (company) => (await enrichOne(Number(company.id), serperKey)).outcome,
    { limit, deadline, now: () => Date.now() },
  );

  const summary = summarizeAllabolag(result);
  const status = allabolagHeartbeatStatus(result);
  await writeHeartbeat(status, startedAt, summary, {
    mode,
    considered: result.considered,
    enriched: result.enriched,
    with_sni: result.withSni,
    missing: result.missing,
    search_unavailable: result.searchUnavailable,
    errors: result.errors.length,
    stopped_reason: result.stoppedReason,
  });

  return createJsonResponse({
    success: status === "ok",
    mode,
    considered: result.considered,
    enriched: result.enriched,
    with_sni: result.withSni,
    missing: result.missing,
    search_unavailable: result.searchUnavailable,
    stopped_reason: result.stoppedReason,
    failures: result.errors.slice(0, 5),
    summary,
  });
}

async function handleEnrichAllabolag(req: Request) {
  try {
    const body = await parseRequiredJsonBody(req);
    const company_id = getPositiveIntegerField(body, "company_id", {
      required: true,
    });
    if (company_id == null) return createErrorResponse(400, "company_id krävs");

    const serperKey = Deno.env.get("SERPER_API_KEY")?.trim() || null;
    const result = await enrichOne(company_id, serperKey);
    if (result.outcome.kind === "search_unavailable") {
      return createJsonResponse(
        {
          success: false,
          status: result.outcome.status,
          message:
            result.outcome.status === "missing_key"
              ? "Sökningen är inte konfigurerad (SERPER_API_KEY saknas)"
              : "Sökningen gick inte att göra just nu",
        },
        { status: 503 },
      );
    }
    if (result.outcome.kind === "not_found") {
      return createJsonResponse({
        success: false,
        message: "Kunde inte hitta företaget på Allabolag",
      });
    }

    return createJsonResponse({
      success: true,
      data: result.data,
      fields_updated: result.fieldsUpdated,
    });
  } catch (err) {
    console.error("enrich_allabolag error:", err);
    return errorResponseFromUnknown(err);
  }
}

Deno.serve(async (req: Request) =>
  OptionsMiddleware(req, async (req) => {
    if (req.method !== "POST") {
      return createErrorResponse(405, "Metod ej tillåten");
    }

    // Cron-läge: x-cron-secret ger batchberikning utan användarkontext.
    // Allt annat går som förut genom inloggningen.
    const cronSecret = Deno.env.get("CRON_SECRET");
    const provided =
      req.headers.get("x-cron-secret") ||
      new URL(req.url).searchParams.get("secret");
    if (cronSecret && provided === cronSecret) {
      const body = (await req
        .clone()
        .json()
        .catch(() => null)) as Record<string, unknown> | null;
      try {
        return await handleBatch(body);
      } catch (err) {
        console.error("enrich_allabolag batch error:", err);
        return errorResponseFromUnknown(err);
      }
    }

    return AuthMiddleware(req, async (req) =>
      UserMiddleware(req, async (req, _user) => handleEnrichAllabolag(req)),
    );
  }),
);
