import { describe, expect, it, vi } from "vitest";
import {
  allabolagHeartbeatStatus,
  allabolagQuery,
  type AllabolagEnrichOutcome,
  findAllabolagPage,
  pickAllabolagHit,
  runAllabolagBatch,
  summarizeAllabolag,
} from "./allabolagSearch";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

describe("pickAllabolagHit", () => {
  it("väljer bolagssidan och hoppar över sök- och nyhetssidor", () => {
    expect(
      pickAllabolagHit([
        { link: "https://www.allabolag.se/sok?q=bygg" },
        { link: "https://www.allabolag.se/nyheter/x" },
        { link: "https://example.se" },
        {
          link: "https://www.allabolag.se/5561234567/bygg-ab",
          snippet: "Org.nr 556123-4567",
        },
      ]),
    ).toEqual({
      link: "https://www.allabolag.se/5561234567/bygg-ab",
      snippet: "Org.nr 556123-4567",
    });
    expect(pickAllabolagHit([])).toBeNull();
  });
});

describe("allabolagQuery", () => {
  it("citerar namnet utan att bryta citattecknen", () => {
    expect(allabolagQuery('Bygg "Bästa" AB', "Östersund")).toBe(
      '"Bygg Bästa AB" Östersund site:allabolag.se',
    );
    expect(allabolagQuery("Bygg AB", null)).toBe('"Bygg AB" site:allabolag.se');
  });
});

describe("findAllabolagPage", () => {
  it("Serper ok med träff ⇒ found", async () => {
    const out = await findAllabolagPage("Bygg AB", "Östersund", {
      apiKey: "k",
      fetchImpl: async () =>
        jsonResponse({
          organic: [
            {
              link: "https://www.allabolag.se/5561234567/bygg-ab",
              snippet: "s",
            },
          ],
        }),
    });
    expect(out).toEqual({
      status: "found",
      link: "https://www.allabolag.se/5561234567/bygg-ab",
      snippet: "s",
    });
  });

  it("Serper ok utan träff ⇒ not_found", async () => {
    const out = await findAllabolagPage("Bygg AB", null, {
      apiKey: "k",
      fetchImpl: async () =>
        jsonResponse({ organic: [{ link: "https://bygg.se" }] }),
    });
    expect(out).toEqual({ status: "not_found" });
  });

  it("Serper 403 ⇒ auth_error (inte not_found)", async () => {
    const out = await findAllabolagPage("Bygg AB", null, {
      apiKey: "k",
      fetchImpl: async () => new Response("forbidden", { status: 403 }),
    });
    expect(out.status).toBe("auth_error");
  });

  it("saknad nyckel ⇒ missing_key, inget nätanrop", async () => {
    const fetchImpl = vi.fn();
    const out = await findAllabolagPage("Bygg AB", null, {
      apiKey: undefined,
      fetchImpl,
    });
    expect(out.status).toBe("missing_key");
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("runAllabolagBatch", () => {
  const opts = { limit: 10, deadline: Number.POSITIVE_INFINITY, now: () => 0 };

  it("räknar berikade, saknade och fel; ett kastande bolag stoppar inte batchen", async () => {
    const outcomes: Record<number, AllabolagEnrichOutcome | Error> = {
      1: { kind: "enriched", withSni: true },
      2: { kind: "not_found" },
      3: new Error("Företag 3 hittades inte"),
      4: { kind: "enriched", withSni: false },
    };
    const result = await runAllabolagBatch(
      [1, 2, 3, 4],
      async (id) => {
        const o = outcomes[id];
        if (o instanceof Error) throw o;
        return o;
      },
      opts,
    );

    expect(result).toMatchObject({
      considered: 4,
      enriched: 2,
      withSni: 1,
      missing: 1,
      stoppedReason: null,
    });
    expect(result.errors).toEqual(["Företag 3 hittades inte"]);
    expect(allabolagHeartbeatStatus(result)).toBe("ok");
  });

  it("Serper 403 avbryter batchen direkt och markerar körningen som failed", async () => {
    const enrich = vi.fn(
      async (): Promise<AllabolagEnrichOutcome> => ({
        kind: "search_unavailable",
        status: "auth_error",
        message: "Serper nekade nyckeln (HTTP 403)",
      }),
    );
    const result = await runAllabolagBatch([1, 2, 3], enrich, opts);

    expect(enrich).toHaveBeenCalledTimes(1);
    expect(result.stoppedReason).toMatch(/403/);
    expect(result.missing).toBe(0); // bolaget räknas INTE som provat
    expect(allabolagHeartbeatStatus(result)).toBe("failed");
    expect(summarizeAllabolag(result)).toMatch(
      /^AVBRUTEN: Serper nekade nyckeln/,
    );
  });

  it("saknad nyckel avbryter också", async () => {
    const result = await runAllabolagBatch(
      [1, 2],
      async () => ({
        kind: "search_unavailable",
        status: "missing_key",
        message: "SERPER_API_KEY saknas i miljön",
      }),
      opts,
    );
    expect(result.considered).toBe(1);
    expect(allabolagHeartbeatStatus(result)).toBe("failed");
  });

  it("tillfälligt fel (429) avbryter inte — nästa bolag provas", async () => {
    const enrich = vi
      .fn<(id: number) => Promise<AllabolagEnrichOutcome>>()
      .mockResolvedValueOnce({
        kind: "search_unavailable",
        status: "rate_limited",
        message: "429",
      })
      .mockResolvedValueOnce({ kind: "enriched", withSni: true });
    const result = await runAllabolagBatch([1, 2], enrich, opts);
    expect(result).toMatchObject({
      considered: 2,
      enriched: 1,
      searchUnavailable: 1,
      stoppedReason: null,
    });
    expect(allabolagHeartbeatStatus(result)).toBe("ok");
  });

  it("respekterar limit och tidsgräns", async () => {
    const enrich = vi.fn(
      async (): Promise<AllabolagEnrichOutcome> => ({ kind: "not_found" }),
    );
    expect(
      (await runAllabolagBatch([1, 2, 3], enrich, { ...opts, limit: 2 }))
        .considered,
    ).toBe(2);

    let clock = 0;
    const slow = vi.fn(async (): Promise<AllabolagEnrichOutcome> => {
      clock += 60_000;
      return { kind: "not_found" };
    });
    const timed = await runAllabolagBatch([1, 2, 3], slow, {
      limit: 10,
      deadline: 100_000,
      now: () => clock,
    });
    expect(timed.considered).toBe(2);
  });
});
