/**
 * Serverns egna nycklar och kontrollen av dem.
 *
 * Används för att avgöra om ett anrop kommer från databasen (pg_net-triggers)
 * eller från en annan edge function. Token jämförs mot de nycklar som faktiskt
 * är satta, i stället för att läsa `role` ur en JWT vars signatur aldrig
 * kontrolleras (det gick att förfalska, se säkerhetsfixen 2026-11-29).
 *
 * Både den äldre service_role-nyckeln och de nya sb_secret-nycklarna godtas,
 * så att flytten till de nya nycklarna kan ske utan avbrott.
 */

type EnvReader = { get(name: string): string | undefined };

function parseSecretKeys(raw: string | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return [];
    }
    return Object.values(parsed).filter(
      (value): value is string => typeof value === "string" && value !== "",
    );
  } catch {
    return [];
  }
}

export function collectServerKeys(env: EnvReader): string[] {
  const legacy = env.get("SUPABASE_SERVICE_ROLE_KEY");
  return [
    ...(legacy ? [legacy] : []),
    ...parseSecretKeys(env.get("SUPABASE_SECRET_KEYS")),
  ];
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
