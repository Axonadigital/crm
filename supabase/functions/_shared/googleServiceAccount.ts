/**
 * Google-tjänstekonto: läser nyckeln ur GOOGLE_SERVICE_ACCOUNT_JSON, byter den
 * mot en åtkomsttoken och klassar Googles fel så att anroparen kan visa ett
 * begripligt meddelande och skriva en statusrad.
 *
 * Används av calendar_sync och import_google_sheet_leads. Inget här loggar
 * eller returnerar nyckeln, den signerade JWT:n eller åtkomsttoken: felmeddelanden
 * byggs bara av Googles egen felkod/-text, tvättad och kapad.
 *
 * Signeringen görs med WebCrypto (finns i både Deno och Node), så modulen kan
 * testas med vitest utan Deno-specifika importer.
 */

export const GOOGLE_SERVICE_ACCOUNT_ENV = "GOOGLE_SERVICE_ACCOUNT_JSON";
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
const MAX_DETAIL_LENGTH = 200;

export type GoogleErrorCode =
  | "not_configured"
  | "invalid_config"
  | "google_auth_denied"
  | "google_forbidden"
  | "google_not_found"
  | "google_unavailable"
  | "google_error";

export class GoogleIntegrationError extends Error {
  readonly code: GoogleErrorCode;
  /** HTTP-status från Google, om felet kom därifrån. */
  readonly googleStatus: number | null;

  constructor(
    code: GoogleErrorCode,
    message: string,
    googleStatus: number | null = null,
  ) {
    super(message);
    this.name = "GoogleIntegrationError";
    this.code = code;
    this.googleStatus = googleStatus;
  }
}

export type ServiceAccount = {
  client_email: string;
  private_key: string;
  token_uri: string;
};

type FetchLike = typeof fetch;

/**
 * Läser och kontrollerar tjänstekontonyckeln. Kastar not_configured om
 * hemligheten saknas och invalid_config om den inte är en tjänstekontonyckel.
 */
export function loadServiceAccount(
  raw: string | undefined | null,
): ServiceAccount {
  if (!raw || !raw.trim()) {
    throw new GoogleIntegrationError(
      "not_configured",
      `Google-kopplingen är inte konfigurerad: hemligheten ${GOOGLE_SERVICE_ACCOUNT_ENV} saknas i Supabase (Edge Functions → Secrets).`,
    );
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new GoogleIntegrationError(
      "invalid_config",
      `${GOOGLE_SERVICE_ACCOUNT_ENV} är inte giltig JSON. Klistra in hela innehållet i nyckelfilen från Google Cloud.`,
    );
  }

  const clientEmail = parsed?.client_email;
  const privateKey = parsed?.private_key;
  if (
    typeof clientEmail !== "string" ||
    !clientEmail.includes("@") ||
    typeof privateKey !== "string" ||
    !privateKey.includes("PRIVATE KEY")
  ) {
    throw new GoogleIntegrationError(
      "invalid_config",
      `${GOOGLE_SERVICE_ACCOUNT_ENV} saknar client_email eller private_key. Det ska vara en JSON-nyckel för ett tjänstekonto.`,
    );
  }

  const tokenUri =
    typeof parsed.token_uri === "string" &&
    parsed.token_uri.startsWith("https://")
      ? parsed.token_uri
      : DEFAULT_TOKEN_URI;

  return {
    client_email: clientEmail,
    private_key: privateKey.replace(/\\n/g, "\n"),
    token_uri: tokenUri,
  };
}

function base64UrlEncode(bytes: Uint8Array | string): string {
  const data =
    typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  let binary = "";
  for (const byte of data) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function pemToPkcs8(pem: string): ArrayBuffer {
  const body = pem
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\s+/g, "");
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function signAssertion(
  account: ServiceAccount,
  scopes: string[],
  subject: string | undefined,
  nowSeconds: number,
): Promise<string> {
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      "pkcs8",
      pemToPkcs8(account.private_key),
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    );
  } catch {
    throw new GoogleIntegrationError(
      "invalid_config",
      `private_key i ${GOOGLE_SERVICE_ACCOUNT_ENV} kunde inte läsas. Skapa en ny JSON-nyckel och lägg in den igen.`,
    );
  }

  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64UrlEncode(
    JSON.stringify({
      iss: account.client_email,
      sub: subject ?? account.client_email,
      scope: scopes.join(" "),
      aud: account.token_uri,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    }),
  );
  const signingInput = `${header}.${claims}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    key,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

/** Tar bort allt som ser ut som nycklar/token och kapar längden. */
export function redactSecrets(text: string): string {
  return text
    .replace(
      /-----BEGIN [A-Z ]+-----[\s\S]*?-----END [A-Z ]+-----/g,
      "[nyckel borttagen]",
    )
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[token borttagen]")
    .replace(/ya29\.[\w.-]+/g, "[token borttagen]")
    .replace(/Bearer\s+[\w.~+/=-]+/gi, "Bearer [borttagen]")
    .slice(0, MAX_DETAIL_LENGTH);
}

/** Plockar ut Googles felbeskrivning ur ett svar (JSON eller text). */
export function extractGoogleErrorDetail(bodyText: string): string {
  let detail = bodyText;
  try {
    const parsed = JSON.parse(bodyText);
    const error = parsed?.error;
    if (typeof error === "string") {
      detail =
        typeof parsed.error_description === "string"
          ? `${error}: ${parsed.error_description}`
          : error;
    } else if (error && typeof error.message === "string") {
      detail = error.message;
    }
  } catch {
    // Inte JSON (t.ex. en HTML-sida). Använd bara början av texten.
    detail = bodyText
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  return redactSecrets(detail);
}

export function classifyGoogleStatus(status: number): GoogleErrorCode {
  if (status === 401) return "google_auth_denied";
  if (status === 403) return "google_forbidden";
  if (status === 404 || status === 410) return "google_not_found";
  if (status === 429 || status >= 500) return "google_unavailable";
  return "google_error";
}

/**
 * Bygger ett svenskt felmeddelande. `resource` beskriver vad som skulle nås,
 * t.ex. "kalendern" eller "kalkylarket".
 */
export function describeGoogleFailure(
  code: GoogleErrorCode,
  status: number,
  resource: string,
  detail: string,
): string {
  const suffix = detail ? ` (Google: ${detail})` : "";
  switch (code) {
    case "google_auth_denied":
      return `Google godkände inte tjänstekontot (${status}). Nyckeln kan vara borttagen eller fel – skapa en ny nyckel och byt hemligheten.${suffix}`;
    case "google_forbidden":
      return `Google nekade åtkomst till ${resource} (403). Kontrollera att ${resource} är delad med tjänstekontots e-postadress och att API:et är aktiverat i Google Cloud.${suffix}`;
    case "google_not_found":
      return `Google hittade inte ${resource} (${status}). Kontrollera länken/id:t och att ${resource} är delad med tjänstekontots e-postadress.${suffix}`;
    case "google_unavailable":
      return `Google svarade inte som väntat (${status}). Försök igen om en stund.${suffix}`;
    default:
      return `Google returnerade fel ${status} för ${resource}.${suffix}`;
  }
}

export async function errorFromGoogleResponse(
  response: Response,
  resource: string,
): Promise<GoogleIntegrationError> {
  const bodyText = await response.text().catch(() => "");
  const code = classifyGoogleStatus(response.status);
  return new GoogleIntegrationError(
    code,
    describeGoogleFailure(
      code,
      response.status,
      resource,
      extractGoogleErrorDetail(bodyText),
    ),
    response.status,
  );
}

export type AccessTokenOptions = {
  /** Användare att agera som (kräver domänomfattande delegering i Workspace). */
  subject?: string;
  fetchImpl?: FetchLike;
  nowSeconds?: number;
};

/** Byter tjänstekontonyckeln mot en åtkomsttoken för angivna scopes. */
export async function getServiceAccountAccessToken(
  account: ServiceAccount,
  scopes: string[],
  options: AccessTokenOptions = {},
): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const assertion = await signAssertion(account, scopes, options.subject, now);

  let response: Response;
  try {
    response = await fetchImpl(account.token_uri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
    });
  } catch {
    throw new GoogleIntegrationError(
      "google_unavailable",
      "Kunde inte nå Googles inloggningstjänst. Försök igen om en stund.",
    );
  }

  if (!response.ok) {
    const detail = extractGoogleErrorDetail(
      await response.text().catch(() => ""),
    );
    // Tokenbytet svarar 400 invalid_grant när nyckeln är borttagen/fel och
    // 401 unauthorized_client när delegering saknas: båda är behörighetsfel.
    const code =
      response.status === 400 ||
      response.status === 401 ||
      response.status === 403
        ? "google_auth_denied"
        : classifyGoogleStatus(response.status);
    throw new GoogleIntegrationError(
      code,
      describeGoogleFailure(code, response.status, "inloggningen", detail),
      response.status,
    );
  }

  const json = await response.json().catch(() => null);
  const token = json?.access_token;
  if (typeof token !== "string" || !token) {
    throw new GoogleIntegrationError(
      "google_error",
      "Google returnerade ingen åtkomsttoken.",
      response.status,
    );
  }
  return token;
}

/** Gör ett API-anrop mot Google och kastar ett klassat fel om svaret inte är ok. */
export async function googleApiJson<T = unknown>(
  url: string,
  init: RequestInit & { accessToken: string; fetchImpl?: FetchLike },
  resource: string,
): Promise<T> {
  const { accessToken, fetchImpl = fetch, ...rest } = init;
  const headers = new Headers(rest.headers);
  headers.set("Authorization", `Bearer ${accessToken}`);
  if (rest.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let response: Response;
  try {
    response = await fetchImpl(url, { ...rest, headers });
  } catch {
    throw new GoogleIntegrationError(
      "google_unavailable",
      `Kunde inte nå Google för ${resource}. Försök igen om en stund.`,
    );
  }
  if (!response.ok) {
    throw await errorFromGoogleResponse(response, resource);
  }
  if (response.status === 204) return {} as T;
  return (await response.json()) as T;
}

/** Gör om ett okänt fel till ett meddelande som är säkert att visa och logga. */
export function safeErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof GoogleIntegrationError) return error.message;
  if (error instanceof Error) return redactSecrets(error.message);
  return fallback;
}

export function errorCodeOf(
  error: unknown,
): GoogleErrorCode | "internal_error" {
  return error instanceof GoogleIntegrationError
    ? error.code
    : "internal_error";
}

/** HTTP-status som funktionen ska svara med för ett Google-fel. */
export function httpStatusForGoogleError(code: GoogleErrorCode): number {
  switch (code) {
    case "not_configured":
    case "invalid_config":
      return 503;
    case "google_unavailable":
      return 503;
    default:
      return 502;
  }
}
