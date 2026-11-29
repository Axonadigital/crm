import { collectServerKeys, isServerKey } from "./serverKeys.ts";
import { supabaseAdmin } from "./supabaseAdmin.ts";
import { createErrorResponse } from "./utils.ts";

export type CallerAuth = { kind: "server" } | { kind: "user"; userId: string };

/** Auth-tjänsten svarade inte (nätverk/5xx): fel hos oss, inte hos anroparen. */
function isRetryableAuthError(error: { name?: string; status?: number }) {
  return (
    error.name === "AuthRetryableFetchError" ||
    (typeof error.status === "number" && error.status >= 500)
  );
}

/**
 * Släpper bara igenom två sorters anropare:
 * - servern själv: databasens pg_net-triggers och andra edge functions, som
 *   skickar en av serverns nycklar som Bearer-token, eller cron-hemligheten
 *   (Vault `cron_secret` = edge `CRON_SECRET`) i `x-cron-secret`,
 * - en inloggad teammedlem: giltig användar-JWT och en aktiv rad i `sales`.
 *
 * Returnerar ett felsvar (401/403) som anroparen ska skicka vidare oförändrat.
 * Behövs för funktioner som körs med verify_jwt = false, där gatewayen inte
 * kontrollerar något.
 */
export async function authorizeServerOrTeamUser(
  req: Request,
): Promise<CallerAuth | Response> {
  const cronSecret = Deno.env.get("CRON_SECRET");
  const providedCronSecret = req.headers.get("x-cron-secret") ?? "";
  if (cronSecret && isServerKey(providedCronSecret, [cronSecret])) {
    return { kind: "server" };
  }

  const token = (req.headers.get("authorization") ?? "").replace(
    /^Bearer\s+/i,
    "",
  );
  if (!token) return createErrorResponse(401, "Missing authorization token");

  if (isServerKey(token, collectServerKeys(Deno.env))) {
    return { kind: "server" };
  }

  let userResult: Awaited<ReturnType<typeof supabaseAdmin.auth.getUser>>;
  try {
    userResult = await supabaseAdmin.auth.getUser(token);
  } catch (error) {
    console.error("authorizeServerOrTeamUser: getUser threw", error);
    return createErrorResponse(503, "Authorization service unavailable");
  }
  const { data: userData, error: userError } = userResult;
  if (userError && isRetryableAuthError(userError)) {
    console.error("authorizeServerOrTeamUser: auth unavailable", userError);
    return createErrorResponse(503, "Authorization service unavailable");
  }
  if (userError || !userData?.user) {
    return createErrorResponse(401, "Unauthorized");
  }

  const { data: member, error: memberError } = await supabaseAdmin
    .from("sales")
    .select("id")
    .eq("user_id", userData.user.id)
    .eq("disabled", false)
    .maybeSingle();
  if (memberError) {
    console.error(
      "authorizeServerOrTeamUser: sales lookup failed",
      memberError,
    );
    return createErrorResponse(500, "Authorization check failed");
  }
  if (!member) return createErrorResponse(403, "Forbidden");

  return { kind: "user", userId: userData.user.id };
}
