import { describe, expect, it, vi } from "vitest";
import { isFatalSerperStatus, serperSearch } from "./serper";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("serperSearch", () => {
  it("ok: returnerar träfflistan och skickar nyckeln i headern", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({
        organic: [{ link: "https://www.allabolag.se/5560000000/bolag" }],
      }),
    );
    const out = await serperSearch("bolag", {
      apiKey: "test-nyckel",
      fetchImpl,
    });

    expect(out).toEqual({
      status: "ok",
      organic: [{ link: "https://www.allabolag.se/5560000000/bolag" }],
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://google.serper.dev/search");
    expect((init.headers as Record<string, string>)["X-API-KEY"]).toBe(
      "test-nyckel",
    );
    expect(JSON.parse(init.body as string)).toMatchObject({
      q: "bolag",
      gl: "se",
      hl: "sv",
    });
  });

  it("ok utan organic-fält ger tom lista", async () => {
    const out = await serperSearch("x", {
      apiKey: "k",
      fetchImpl: async () => jsonResponse({}),
    });
    expect(out).toEqual({ status: "ok", organic: [] });
  });

  it("saknad nyckel: inget anrop görs, tydlig status", async () => {
    const fetchImpl = vi.fn();
    for (const apiKey of [undefined, null, "", "   "]) {
      const out = await serperSearch("x", { apiKey, fetchImpl });
      expect(out.status).toBe("missing_key");
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("403: auth_error med HTTP-status, kastar inte", async () => {
    const out = await serperSearch("x", {
      apiKey: "fel",
      fetchImpl: async () => new Response("Unauthorized.", { status: 403 }),
    });
    expect(out).toMatchObject({ status: "auth_error", httpStatus: 403 });
    expect(isFatalSerperStatus(out.status)).toBe(true);
  });

  it("401 räknas också som nekad nyckel", async () => {
    const out = await serperSearch("x", {
      apiKey: "fel",
      fetchImpl: async () => new Response("", { status: 401 }),
    });
    expect(out.status).toBe("auth_error");
  });

  it("429: rate_limited, inte fatal (provas nästa körning)", async () => {
    const out = await serperSearch("x", {
      apiKey: "k",
      fetchImpl: async () => new Response("", { status: 429 }),
    });
    expect(out.status).toBe("rate_limited");
    expect(isFatalSerperStatus(out.status)).toBe(false);
  });

  it("nätfel och 5xx blir 'error'", async () => {
    const network = await serperSearch("x", {
      apiKey: "k",
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(network).toMatchObject({ status: "error", httpStatus: null });

    const server = await serperSearch("x", {
      apiKey: "k",
      fetchImpl: async () => new Response("boom", { status: 502 }),
    });
    expect(server).toMatchObject({ status: "error", httpStatus: 502 });
  });

  it("läcker aldrig nyckeln i felmeddelandet", async () => {
    const out = await serperSearch("x", {
      apiKey: "hemlig-nyckel-123",
      fetchImpl: async () => new Response("nope", { status: 403 }),
    });
    expect(JSON.stringify(out)).not.toContain("hemlig-nyckel-123");
  });
});
