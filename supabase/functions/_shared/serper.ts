/**
 * Tunn Serper-klient (google.serper.dev) med uttryckliga utfall.
 *
 * Bakgrund (2026-12-15): enrich_allabolag föll tillbaka på Google Custom
 * Search, som svarar 403 ("This project does not have the access to Custom
 * Search JSON API") — Google har stängt API:t för nya projekt. Varje sådant
 * 403 loggades dessutom som "ingen Allabolag-sida", så bolaget spärrades i
 * 30 dagar fast ingen sökning gjorts. Här skiljer vi på:
 *   ok            sökningen gick, träfflistan kan vara tom
 *   missing_key   SERPER_API_KEY saknas — konfigurationsfel, inget anrop gjort
 *   auth_error    401/403 — nyckeln nekas, ingen idé att fortsätta batchen
 *   rate_limited  429 — vänta, försök nästa körning
 *   error         nätfel, timeout eller annan HTTP-status
 * Bara "ok" får räknas som att bolaget är provat.
 *
 * Nyckeln skickas in (läses ur miljön av anroparen) och loggas aldrig.
 */

export interface SerperOrganicHit {
  link?: string;
  title?: string;
  snippet?: string;
}

export type SerperResult =
  | { status: "ok"; organic: SerperOrganicHit[] }
  | { status: "missing_key"; message: string }
  | { status: "auth_error"; httpStatus: number; message: string }
  | { status: "rate_limited"; httpStatus: number; message: string }
  | { status: "error"; httpStatus: number | null; message: string };

export interface SerperSearchOptions {
  apiKey: string | null | undefined;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  num?: number;
}

const SERPER_SEARCH_URL = "https://google.serper.dev/search";

export async function serperSearch(
  query: string,
  options: SerperSearchOptions,
): Promise<SerperResult> {
  const apiKey = options.apiKey?.trim();
  if (!apiKey) {
    return { status: "missing_key", message: "SERPER_API_KEY saknas i miljön" };
  }
  const doFetch = options.fetchImpl ?? fetch;

  let response: Response;
  try {
    response = await doFetch(SERPER_SEARCH_URL, {
      method: "POST",
      headers: { "X-API-KEY": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        q: query,
        gl: "se",
        hl: "sv",
        num: options.num ?? 5,
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 10_000),
    });
  } catch (err) {
    return {
      status: "error",
      httpStatus: null,
      message: `Serper gick inte att nå: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (response.status === 401 || response.status === 403) {
    const detail = await response.text().catch(() => "");
    return {
      status: "auth_error",
      httpStatus: response.status,
      message:
        `Serper nekade nyckeln (HTTP ${response.status}) ${detail.slice(0, 200)}`.trim(),
    };
  }
  if (response.status === 429) {
    return {
      status: "rate_limited",
      httpStatus: 429,
      message: "Serper: för många anrop eller slut på krediter (HTTP 429)",
    };
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    return {
      status: "error",
      httpStatus: response.status,
      message:
        `Serper svarade HTTP ${response.status} ${detail.slice(0, 200)}`.trim(),
    };
  }

  try {
    const data = (await response.json()) as { organic?: SerperOrganicHit[] };
    return {
      status: "ok",
      organic: Array.isArray(data.organic) ? data.organic : [],
    };
  } catch {
    return {
      status: "error",
      httpStatus: response.status,
      message: "Serper: ogiltig JSON",
    };
  }
}

/** Utfall som betyder att nyckeln/kontot är trasigt — stoppa hela batchen. */
export function isFatalSerperStatus(status: SerperResult["status"]): boolean {
  return status === "missing_key" || status === "auth_error";
}
