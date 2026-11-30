// Based on https://github.com/supabase/supabase/blob/master/examples/edge-functions/supabase/functions/_shared/jwt/default.ts
import * as jose from "jsr:@panva/jose@6";
import { type User } from "jsr:@supabase/supabase-js@2";
import { supabaseAdmin } from "./supabaseAdmin.ts";
import { createErrorResponse } from "./utils.ts";

const SUPABASE_JWT_ISSUER =
  Deno.env.get("SB_JWT_ISSUER") ?? Deno.env.get("SUPABASE_URL") + "/auth/v1";

const SUPABASE_JWT_KEYS = jose.createRemoteJWKSet(
  new URL(Deno.env.get("SUPABASE_URL")! + "/auth/v1/.well-known/jwks.json"),
);

function getAuthToken(req: Request) {
  const authHeader = req.headers.get("authorization");
  if (!authHeader) {
    throw new Error("Missing authorization header");
  }
  const [bearer, token] = authHeader.split(" ");
  if (bearer !== "Bearer") {
    throw new Error(`Auth header is not 'Bearer {token}'`);
  }

  return token;
}

function verifySupabaseJWT(jwt: string) {
  return jose.jwtVerify(jwt, SUPABASE_JWT_KEYS, {
    issuer: SUPABASE_JWT_ISSUER,
  });
}

async function getAuthenticatedUser(req: Request) {
  const token = getAuthToken(req);
  const { payload } = await verifySupabaseJWT(token);
  const userId = payload.sub;

  if (!userId) {
    throw new Error("Unauthorized");
  }

  return {
    id: userId,
    email: payload.email as string | undefined,
  } as User;
}

type AuthResult = { user: User } | { response: Response };

/**
 * Samma kontroll som authorizeServerOrTeamUser (B59/F6): en giltig JWT räcker
 * inte, användaren måste också ha en aktiv (disabled = false) rad i `sales`.
 * Avstängd eller saknad rad ger 403, så att ett konto som stängts av eller
 * registrerats utanför teamet inte når personalfunktionerna.
 */
async function authorizeActiveTeamUser(req: Request): Promise<AuthResult> {
  let user: User;
  try {
    user = await getAuthenticatedUser(req);
  } catch (e) {
    return {
      response: createErrorResponse(401, e?.toString() || "Unauthorized"),
    };
  }

  const { data: member, error } = await supabaseAdmin
    .from("sales")
    .select("id")
    .eq("user_id", user.id)
    .eq("disabled", false)
    .maybeSingle();
  if (error) {
    console.error("authentication: sales lookup failed", error);
    return { response: createErrorResponse(500, "Authorization check failed") };
  }
  if (!member) return { response: createErrorResponse(403, "Forbidden") };

  return { user };
}

// AuthMiddleware och UserMiddleware nästlas med samma Request-objekt; cachen
// gör att JWT-verifiering och sales-uppslag bara sker en gång per request.
const authResults = new WeakMap<Request, Promise<AuthResult>>();

function authorizeOnce(req: Request): Promise<AuthResult> {
  const cached = authResults.get(req);
  if (cached) return cached;
  const result = authorizeActiveTeamUser(req);
  authResults.set(req, result);
  return result;
}

/**
 * Validates the Authorization header to ensure that the caller is an
 * authenticated user with an active `sales` row.
 */
export const AuthMiddleware = async (
  req: Request,
  next: (req: Request) => Promise<Response>,
) => {
  if (req.method === "OPTIONS") return await next(req);

  const result = await authorizeOnce(req);
  if ("response" in result) return result.response;
  return await next(req);
};

/**
 * Get the authenticated user (with an active `sales` row) using the
 * authorization header. User will be undefined for OPTIONS requests.
 */
export const UserMiddleware = async (
  req: Request,
  next: (req: Request, user?: User) => Promise<Response>,
) => {
  if (req.method === "OPTIONS") return await next(req);

  const result = await authorizeOnce(req);
  if ("response" in result) return result.response;
  return next(req, result.user);
};
