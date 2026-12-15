/**
 * Serverns egna nycklar och kontrollen av dem.
 *
 * Används för att avgöra om ett anrop kommer från databasen (pg_net-triggers)
 * eller från en annan edge function. Token jämförs mot de nycklar som faktiskt
 * är satta, i stället för att läsa `role` ur en JWT vars signatur aldrig
 * kontrolleras (det gick att förfalska, se säkerhetsfixen 2026-11-29).
 *
 * Både den äldre service_role-nyckeln och de nya sb_secret-nycklarna godtas,
 * så att flytten till de nya nycklarna kan ske utan avbrott. När legacy är
 * avstängd sätts `LEGACY_SUPABASE_KEYS_DISABLED=true` och då godtas bara de
 * nya. Lista över variabler: docs/security/nyckelbyte-kodlage-2026-12.md.
 *
 * Inga edge functions får läsa nyckelvariablerna direkt; allt går via
 * `getServiceKey` / `collectServerKeys` (vaktas av test i
 * serverKeys.usage.test.ts).
 */

type EnvReader = { get(name: string): string | undefined };

/** Läser `SUPABASE_SECRET_KEYS` (JSON-objekt namn → nyckel). Ogiltigt värde ger {}. */
function parseSecretKeyMap(raw: string | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === "string" && entry[1] !== "",
      ),
    );
  } catch {
    return {};
  }
}

function parseSecretKeys(raw: string | undefined): string[] {
  return Object.values(parseSecretKeyMap(raw));
}

/**
 * Är legacy-nycklarna avstängda? Sätts som edge-secret
 * `LEGACY_SUPABASE_KEYS_DISABLED=true` samma dag som anon/service_role stängs
 * av i Supabase-panelen.
 *
 * Varför: funktioner med verify_jwt = false kontrollerar Bearer-token själva
 * via `collectServerKeys`. Om `SUPABASE_SERVICE_ROLE_KEY` fortfarande finns i
 * miljön efter avstängningen skulle den läckta nyckeln annars fortsätta att
 * godtas av vår egen kontroll, trots att Supabase inte längre godtar den.
 */
export function legacyKeysDisabled(env: EnvReader): boolean {
  const raw = (env.get("LEGACY_SUPABASE_KEYS_DISABLED") ?? "").trim();
  return /^(1|true|yes|ja)$/i.test(raw);
}

function legacyServiceRoleKey(env: EnvReader): string | undefined {
  if (legacyKeysDisabled(env)) return undefined;
  return env.get("SUPABASE_SERVICE_ROLE_KEY") || undefined;
}

/** Var servernyckeln kommer ifrån. Loggbart – innehåller aldrig själva nyckeln. */
export type ServiceKeySource =
  | 'SUPABASE_SECRET_KEYS["default"]'
  | "SUPABASE_SECRET_KEY"
  | "SB_SECRET_KEY"
  | "SUPABASE_SERVICE_ROLE_KEY (legacy)";

/**
 * Väljer servernyckel i den här ordningen:
 * 1. `SUPABASE_SECRET_KEYS["default"]` – sätts automatiskt av Supabase.
 * 2. `SUPABASE_SECRET_KEY` – enskild ny nyckel om plattformen sätter en.
 * 3. `SB_SECRET_KEY` – egen edge-secret (egna secrets får inte börja med
 *    `SUPABASE_`), reserv om 1–2 saknas.
 * 4. `SUPABASE_SERVICE_ROLE_KEY` – legacy, bara tills legacy stängs av
 *    (`LEGACY_SUPABASE_KEYS_DISABLED`).
 */
export function resolveServiceKey(
  env: EnvReader,
): { key: string; source: ServiceKeySource } | null {
  const fromMap = parseSecretKeyMap(env.get("SUPABASE_SECRET_KEYS")).default;
  if (fromMap)
    return { key: fromMap, source: 'SUPABASE_SECRET_KEYS["default"]' };
  const single = env.get("SUPABASE_SECRET_KEY");
  if (single) return { key: single, source: "SUPABASE_SECRET_KEY" };
  const custom = env.get("SB_SECRET_KEY");
  if (custom) return { key: custom, source: "SB_SECRET_KEY" };
  const legacy = legacyServiceRoleKey(env);
  if (legacy) {
    return { key: legacy, source: "SUPABASE_SERVICE_ROLE_KEY (legacy)" };
  }
  return null;
}

/**
 * Nyckeln som edge functions själva använder (admin-klienten och anrop till
 * andra functions). Ordningen beskrivs i `resolveServiceKey`.
 */
export function getServiceKey(env: EnvReader): string {
  const resolved = resolveServiceKey(env);
  if (resolved) return resolved.key;
  throw new Error(
    'Ingen servernyckel: varken SUPABASE_SECRET_KEYS["default"], SUPABASE_SECRET_KEY, SB_SECRET_KEY eller SUPABASE_SERVICE_ROLE_KEY är satt',
  );
}

/**
 * Headers för anrop från en function till en annan med servernyckeln.
 * sb_secret-nycklar är inte JWT:er, så nyckeln skickas även som `apikey`
 * (så känner Supabase-gatewayen igen dem). Mottagaren kontrollerar
 * Bearer-token mot `collectServerKeys`.
 */
export function serverKeyHeaders(key: string): Record<string, string> {
  return { Authorization: `Bearer ${key}`, apikey: key };
}

/**
 * Alla nycklar som godtas som "anropet kommer från servern själv".
 * Legacy-nyckeln tas med bara tills `LEGACY_SUPABASE_KEYS_DISABLED` är satt.
 * Dubbletter tas bort (samma nyckel kan ligga i flera variabler).
 */
export function collectServerKeys(env: EnvReader): string[] {
  const legacy = legacyServiceRoleKey(env);
  const candidates = [
    ...(legacy ? [legacy] : []),
    ...parseSecretKeys(env.get("SUPABASE_SECRET_KEYS")),
    env.get("SUPABASE_SECRET_KEY") ?? "",
    env.get("SB_SECRET_KEY") ?? "",
  ];
  return [...new Set(candidates.filter((key) => key !== ""))];
}

/** Jämförelse vars tid inte avslöjar hur många tecken som stämmer. */
function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const left = encoder.encode(a);
  const right = encoder.encode(b);
  const length = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < length; i++) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

export function isServerKey(token: string, keys: readonly string[]): boolean {
  if (!token) return false;
  // Gå igenom alla nycklar även efter en träff, så att tiden inte avslöjar vilken.
  return keys.reduce(
    (matched, key) => timingSafeEqual(token, key) || matched,
    false,
  );
}
