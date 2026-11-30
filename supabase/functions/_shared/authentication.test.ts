// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

// T-29 (B59): personalfunktioner bakom AuthMiddleware/UserMiddleware ska kräva
// en aktiv rad i `sales`, inte bara en giltig JWT.

const mockJwtVerify = vi.hoisted(() => vi.fn());
const mockFrom = vi.hoisted(() => vi.fn());

vi.stubGlobal("Deno", {
  env: {
    get: (key: string) =>
      ({
        SUPABASE_URL: "http://localhost:54321",
        SB_JWT_ISSUER: "http://localhost:54321/auth/v1",
      })[key],
  },
});

vi.mock("jsr:@panva/jose@6", () => ({
  createRemoteJWKSet: () => vi.fn(),
  jwtVerify: (...args: unknown[]) => mockJwtVerify(...args),
}));

vi.mock("jsr:@supabase/supabase-js@2", () => ({}));

vi.mock("./supabaseAdmin.ts", () => ({
  supabaseAdmin: { from: (...args: unknown[]) => mockFrom(...args) },
}));

const { AuthMiddleware, UserMiddleware } = await import("./authentication.ts");

type SalesResult = { data: unknown; error: unknown };

/** Kedjad mock av supabaseAdmin.from("sales")...maybeSingle(). */
function mockSalesLookup(result: SalesResult) {
  const filters: Array<[string, unknown]> = [];
  const chain = {
    select: () => chain,
    eq: (column: string, value: unknown) => {
      filters.push([column, value]);
      return chain;
    },
    maybeSingle: () => Promise.resolve(result),
  };
  mockFrom.mockImplementation(() => chain);
  return filters;
}

function makeRequest(method = "POST", token: string | null = "valid-jwt") {
  const headers = new Headers();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return new Request("http://localhost/fn", { method, headers });
}

const ok = () => Promise.resolve(new Response("ok", { status: 200 }));

beforeEach(() => {
  vi.clearAllMocks();
  mockJwtVerify.mockResolvedValue({
    payload: { sub: "user-1", email: "user@example.com" },
  });
});

describe.each([
  ["AuthMiddleware", AuthMiddleware],
  ["UserMiddleware", UserMiddleware],
] as const)("%s", (_name, middleware) => {
  it("släpper igenom en aktiv teammedlem", async () => {
    const filters = mockSalesLookup({ data: { id: 7 }, error: null });
    const next = vi.fn(ok);

    const res = await middleware(makeRequest(), next);

    expect(res.status).toBe(200);
    expect(next).toHaveBeenCalledOnce();
    expect(mockFrom).toHaveBeenCalledWith("sales");
    expect(filters).toEqual([
      ["user_id", "user-1"],
      ["disabled", false],
    ]);
  });

  it("nekar med 403 när sales-raden är avstängd", async () => {
    // Filtret disabled=false gör att en avstängd rad inte hittas.
    mockSalesLookup({ data: null, error: null });
    const next = vi.fn(ok);

    const res = await middleware(makeRequest(), next);

    expect(res.status).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });

  it("nekar med 403 när sales-rad saknas", async () => {
    mockSalesLookup({ data: null, error: null });
    const next = vi.fn(ok);

    const res = await middleware(makeRequest(), next);

    expect(res.status).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });

  it("svarar 500 och släpper inte igenom när sales-uppslaget felar", async () => {
    mockSalesLookup({ data: null, error: { message: "db down" } });
    const next = vi.fn(ok);

    const res = await middleware(makeRequest(), next);

    expect(res.status).toBe(500);
    expect(next).not.toHaveBeenCalled();
  });

  it("svarar 401 utan att slå i sales när token saknas", async () => {
    const next = vi.fn(ok);

    const res = await middleware(makeRequest("POST", null), next);

    expect(res.status).toBe(401);
    expect(next).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("svarar 401 när JWT inte kan verifieras", async () => {
    mockJwtVerify.mockRejectedValue(new Error("bad signature"));
    const next = vi.fn(ok);

    const res = await middleware(makeRequest(), next);

    expect(res.status).toBe(401);
    expect(next).not.toHaveBeenCalled();
    expect(mockFrom).not.toHaveBeenCalled();
  });

  it("släpper igenom OPTIONS (CORS preflight) utan kontroll", async () => {
    const next = vi.fn(ok);

    const res = await middleware(makeRequest("OPTIONS", null), next);

    expect(res.status).toBe(200);
    expect(mockFrom).not.toHaveBeenCalled();
  });
});

describe("AuthMiddleware + UserMiddleware nästlade", () => {
  it("slår bara upp sales en gång per request och skickar user vidare", async () => {
    mockSalesLookup({ data: { id: 7 }, error: null });
    const inner = vi.fn((_req: Request, user?: { id: string }) =>
      Promise.resolve(new Response(user?.id ?? "none")),
    );

    const res = await AuthMiddleware(makeRequest(), (req) =>
      UserMiddleware(req, inner),
    );

    expect(res.status).toBe(200);
    expect(await res.text()).toBe("user-1");
    expect(mockFrom).toHaveBeenCalledTimes(1);
  });
});
