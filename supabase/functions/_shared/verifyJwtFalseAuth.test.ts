// @vitest-environment node
/**
 * B01: fyra functions hade verify_jwt = true i produktion. Gatewayen släpper då
 * inte igenom en ny sb_secret-nyckel (den är ingen JWT). De flyttas till
 * verify_jwt = false och måste därför själva neka allt utom servern och
 * aktiva teammedlemmar. Testerna kör varje functions riktiga handler.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockServe = vi.hoisted(() => vi.fn());
const mockEnvGet = vi.hoisted(() => vi.fn());
const mockGetUser = vi.hoisted(() => vi.fn());
const mockFrom = vi.hoisted(() => vi.fn());
const mockFetch = vi.hoisted(() => vi.fn());
const mockJwtVerify = vi.hoisted(() => vi.fn());

vi.stubGlobal("Deno", { serve: mockServe, env: { get: mockEnvGet } });

vi.mock("jsr:@supabase/functions-js/edge-runtime.d.ts", () => ({}));
vi.mock("jsr:@supabase/supabase-js@2", () => ({}));
vi.mock("jsr:@panva/jose@6", () => ({
  createRemoteJWKSet: () => vi.fn(),
  jwtVerify: (...args: unknown[]) => mockJwtVerify(...args),
  importPKCS8: vi.fn(),
  SignJWT: vi.fn(),
}));

const SECRET_KEY = "sb_secret_default_test";
const LEGACY_KEY = "legacy-service-role-jwt";
const CRON = "cron-secret-test";
const USER_TOKEN = "user-session-jwt";
const NON_MEMBER_TOKEN = "non-member-session-jwt";
// Påstår sig vara service_role men är osignerad: får aldrig litas på.
const FORGED = `h.${Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url")}.sig`;

const ENV: Record<string, string> = {
  SUPABASE_URL: "http://localhost:54321",
  SUPABASE_SERVICE_ROLE_KEY: LEGACY_KEY,
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: SECRET_KEY }),
  CRON_SECRET: CRON,
  ALLOWED_ORIGIN: "*",
};

/** sales-uppslaget: user-1 är aktiv teammedlem, alla andra saknas. */
function salesChain() {
  let userId: unknown;
  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: (column: string, value: unknown) => {
      if (column === "user_id") userId = value;
      return chain;
    },
    maybeSingle: () =>
      Promise.resolve({
        data: userId === "user-1" ? { id: 1 } : null,
        error: null,
      }),
  };
  return chain;
}

type FunctionCase = {
  name: string;
  /** En body som klarar auth men stoppas av funktionens egen validering. */
  body: unknown;
};

const FUNCTIONS: FunctionCase[] = [
  { name: "google_maps_scraper", body: {} },
  { name: "send_email", body: {} },
  { name: "retry_quote_step", body: {} },
  { name: "import_google_sheet_leads", body: { action: "retry_enrichment" } },
];

function post(fn: string, body: unknown, headers: Record<string, string>) {
  return new Request(`http://localhost/functions/v1/${fn}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

describe.each(FUNCTIONS)("$name (verify_jwt = false)", ({ name, body }) => {
  let handler: (req: Request) => Promise<Response>;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockEnvGet.mockImplementation((key: string) => ENV[key]);
    // Gatewayns gamla JWKS-kontroll: inget går igenom den här.
    mockJwtVerify.mockRejectedValue(new Error("JWSInvalid"));
    mockGetUser.mockImplementation(async (token: string) => {
      if (token === USER_TOKEN) {
        return { data: { user: { id: "user-1" } }, error: null };
      }
      if (token === NON_MEMBER_TOKEN) {
        return { data: { user: { id: "stranger" } }, error: null };
      }
      return {
        data: { user: null },
        error: { name: "AuthApiError", status: 401, message: "invalid JWT" },
      };
    });
    mockFrom.mockImplementation(() => salesChain());
    mockFetch.mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", mockFetch);

    vi.resetModules();
    vi.doMock("./supabaseAdmin.ts", () => ({
      supabaseAdmin: {
        from: (...args: unknown[]) => mockFrom(...args),
        auth: { getUser: (...args: unknown[]) => mockGetUser(...args) },
      },
    }));
    mockServe.mockClear();
    await import(`../${name}/index.ts`);
    handler = mockServe.mock.calls[0]?.[0];
    expect(handler).toBeTypeOf("function");
  });

  it("nekar anrop utan Authorization (401)", async () => {
    const res = await handler(post(name, body, {}));
    expect(res.status).toBe(401);
  });

  it("nekar en okänd/ogiltig token (401)", async () => {
    const res = await handler(post(name, body, bearer("sb_secret_wrong")));
    expect(res.status).toBe(401);
  });

  it("nekar en förfalskad service_role-JWT (401)", async () => {
    const res = await handler(post(name, body, bearer(FORGED)));
    expect(res.status).toBe(401);
  });

  it("nekar en inloggad användare som inte är aktiv teammedlem (403)", async () => {
    const res = await handler(post(name, body, bearer(NON_MEMBER_TOKEN)));
    expect(res.status).toBe(403);
  });

  it("släpper igenom ny sb_secret-nyckel utan att fråga auth-tjänsten", async () => {
    const res = await handler(post(name, body, bearer(SECRET_KEY)));
    expect([401, 403]).not.toContain(res.status);
    expect(res.status).toBe(400);
    expect(mockGetUser).not.toHaveBeenCalled();
  });

  it("släpper igenom legacy service_role-nyckeln under övergången", async () => {
    const res = await handler(post(name, body, bearer(LEGACY_KEY)));
    expect(res.status).toBe(400);
  });

  it("släpper igenom en aktiv teammedlem", async () => {
    const res = await handler(post(name, body, bearer(USER_TOKEN)));
    expect(res.status).toBe(400);
  });
});

describe("import_google_sheet_leads cron-väg", () => {
  it("godtar rätt x-cron-secret och nekar fel", async () => {
    vi.clearAllMocks();
    mockEnvGet.mockImplementation((key: string) => ENV[key]);
    mockJwtVerify.mockRejectedValue(new Error("JWSInvalid"));
    mockGetUser.mockResolvedValue({
      data: { user: null },
      error: { name: "AuthApiError", status: 401, message: "invalid JWT" },
    });
    vi.resetModules();
    vi.doMock("./supabaseAdmin.ts", () => ({
      supabaseAdmin: {
        from: (...args: unknown[]) => mockFrom(...args),
        auth: { getUser: (...args: unknown[]) => mockGetUser(...args) },
      },
    }));
    mockServe.mockClear();
    await import("../import_google_sheet_leads/index.ts");
    const handler = mockServe.mock.calls[0]?.[0] as (
      req: Request,
    ) => Promise<Response>;

    const ok = await handler(
      post(
        "import_google_sheet_leads",
        { action: "retry_enrichment" },
        {
          "x-cron-secret": CRON,
        },
      ),
    );
    expect(ok.status).toBe(400);

    const wrong = await handler(
      post(
        "import_google_sheet_leads",
        { action: "retry_enrichment" },
        {
          "x-cron-secret": "nope",
        },
      ),
    );
    expect(wrong.status).toBe(401);
  });
});

describe("supabase/config.toml", () => {
  const config = readFileSync(
    path.resolve(__dirname, "../../config.toml"),
    "utf8",
  );

  it.each(FUNCTIONS.map((f) => f.name))(
    "%s har verify_jwt = false och egen serverOrTeam-auth",
    (name) => {
      const section = new RegExp(
        `^\\[functions\\.${name}\\]\\s*\\n\\s*verify_jwt\\s*=\\s*false`,
        "m",
      );
      expect(config).toMatch(section);

      const source = readFileSync(
        path.resolve(__dirname, `../${name}/index.ts`),
        "utf8",
      );
      expect(source).toContain("authorizeServerOrTeamUser");
    },
  );
});
