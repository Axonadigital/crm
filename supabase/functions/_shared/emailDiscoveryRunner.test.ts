import { describe, expect, it, vi } from "vitest";
import {
  clampBatchSize,
  type DiscoveryCompany,
  type DiscoveryDeps,
  type DiscoveryOutcome,
  type DiscoveryQueueItem,
  discoverForCompany,
  heartbeatStatusFor,
  runDiscoveryBatch,
  summarizeDiscovery,
} from "./emailDiscoveryRunner";

/**
 * Minnesmodell av email_discovery_queue med samma regler som SQL-funktionerna:
 * claim tar pending i id-ordning och ökar attempts, complete sätter slutstatus,
 * release lämnar tillbaka som pending utan att räkna försöket.
 */
function fakeQueue(companies: DiscoveryCompany[]) {
  const rows = companies.map((c, i) => ({
    id: i + 1,
    company_id: c.id,
    status: "pending" as string,
    attempts: 0,
    claimed_at: null as string | null,
    outcome: null as DiscoveryOutcome | null,
  }));
  const saved = new Map<number, string>();
  let tick = 0;
  const byId = new Map(companies.map((c) => [c.id, c]));

  const claim = vi.fn(
    async (batchSize: number): Promise<DiscoveryQueueItem[]> => {
      tick += 1;
      const picked = rows
        .filter((r) => r.status === "pending")
        .slice(0, batchSize);
      for (const r of picked) {
        r.status = "processing";
        r.attempts += 1;
        r.claimed_at = `t${tick}`;
      }
      return picked.map((r) => ({
        id: r.id,
        company_id: r.company_id,
        claimed_at: r.claimed_at as string,
        company: byId.get(r.company_id) ?? null,
      }));
    },
  );
  const complete = vi.fn(
    async (item: DiscoveryQueueItem, outcome: DiscoveryOutcome) => {
      const r = rows.find((x) => x.id === item.id);
      if (!r || r.status !== "processing" || r.claimed_at !== item.claimed_at)
        return;
      r.status = outcome.status;
      r.outcome = outcome;
    },
  );
  const release = vi.fn(async (item: DiscoveryQueueItem) => {
    const r = rows.find((x) => x.id === item.id);
    if (!r || r.status !== "processing" || r.claimed_at !== item.claimed_at)
      return;
    r.status = "pending";
    r.attempts -= 1;
    r.claimed_at = null;
  });
  const saveEmail = vi.fn(async (companyId: number, email: string) => {
    saved.set(companyId, email);
  });
  return { rows, saved, claim, complete, release, saveEmail };
}

const company = (
  id: number,
  website: string | null,
  email: string | null = null,
) => ({
  id,
  name: `Bolag ${id}`,
  website,
  email,
});

const page = (email: string) =>
  `<html><body><a href="mailto:${email}">Mejla</a></body></html>`;

describe("clampBatchSize", () => {
  it("ger standard 5 för skräp och tak 10 för stora värden", () => {
    expect(clampBatchSize(undefined)).toBe(5);
    expect(clampBatchSize("30")).toBe(5);
    expect(clampBatchSize(0)).toBe(5);
    expect(clampBatchSize(3)).toBe(3);
    // Gamla cron-anropet skickade limit 30 — det får inte bli 30 igen.
    expect(clampBatchSize(30)).toBe(10);
  });
});

describe("discoverForCompany", () => {
  it("hittar adressen på startsidan", async () => {
    const fetchHtml = vi.fn(async () => page("info@bygg.se"));
    const out = await discoverForCompany(company(1, "bygg.se"), fetchHtml);
    expect(out).toEqual({
      status: "found",
      email: "info@bygg.se",
      foundOn: "https://bygg.se/",
      reason: null,
    });
    expect(fetchHtml).toHaveBeenCalledTimes(1);
  });

  it("går till kontaktsidan när startsidan saknar adress", async () => {
    const fetchHtml = vi.fn(async (url: string) =>
      url.endsWith("/kontakt")
        ? page("hej@vvs.se")
        : `<a href="/kontakt">Kontakt</a>`,
    );
    const out = await discoverForCompany(
      company(1, "https://vvs.se"),
      fetchHtml,
    );
    expect(out.status).toBe("found");
    expect(out.foundOn).toBe("https://vvs.se/kontakt");
  });

  it("markerar hämtningsfel som 'failed' (provas om), inte 'none'", async () => {
    const out = await discoverForCompany(
      company(1, "nere.se"),
      async () => null,
    );
    expect(out).toMatchObject({
      status: "failed",
      reason: "hamtning_misslyckades",
    });
  });

  it("hämtar aldrig tredjepartssajter eller ogiltiga adresser", async () => {
    const fetchHtml = vi.fn(async () => page("x@y.se"));
    expect(
      await discoverForCompany(company(1, "facebook.com/bolag"), fetchHtml),
    ).toMatchObject({
      status: "none",
      reason: "tredjepartssajt",
    });
    expect(
      await discoverForCompany(company(2, "inte en url"), fetchHtml),
    ).toMatchObject({
      status: "none",
      reason: "ogiltig_url",
    });
    expect(fetchHtml).not.toHaveBeenCalled();
  });
});

describe("runDiscoveryBatch", () => {
  const sites: Record<string, string | null> = {
    "https://a.se/": page("info@a.se"),
    "https://b.se/": "<p>ingen adress här</p>",
    "https://c.se/": null,
    "https://d.se/": page("kontakt@d.se"),
  };
  const fetchSite = async (url: string) => sites[url] ?? null;

  it("tar bara batchstorleken och ger tydlig status per företag", async () => {
    const q = fakeQueue([
      company(1, "a.se"),
      company(2, "b.se"),
      company(3, "c.se"),
      company(4, "d.se"),
    ]);
    const deps: DiscoveryDeps = { ...q, fetchHtml: fetchSite, now: () => 0 };

    const result = await runDiscoveryBatch(deps, {
      batchSize: 3,
      budgetMs: 40_000,
      dryRun: false,
    });

    expect(q.claim).toHaveBeenCalledWith(3);
    expect(result).toMatchObject({
      claimed: 3,
      processed: 3,
      found: 1,
      none: 1,
      failed: 1,
      released: 0,
    });
    expect(q.rows.map((r) => r.status)).toEqual([
      "found",
      "none",
      "failed",
      "pending",
    ]);
    expect(q.saved.get(1)).toBe("info@a.se");
    expect(heartbeatStatusFor(result)).toBe("ok");
  });

  it("fortsätter där den slutade: nästa anrop tar de som är kvar", async () => {
    const q = fakeQueue([
      company(1, "a.se"),
      company(2, "b.se"),
      company(3, "c.se"),
      company(4, "d.se"),
    ]);
    const deps: DiscoveryDeps = { ...q, fetchHtml: fetchSite, now: () => 0 };

    await runDiscoveryBatch(deps, {
      batchSize: 2,
      budgetMs: 40_000,
      dryRun: false,
    });
    const second = await runDiscoveryBatch(deps, {
      batchSize: 2,
      budgetMs: 40_000,
      dryRun: false,
    });
    const third = await runDiscoveryBatch(deps, {
      batchSize: 2,
      budgetMs: 40_000,
      dryRun: false,
    });

    expect(second.items.map((i) => i.company_id)).toEqual([3, 4]);
    expect(third.claimed).toBe(0);
    expect(q.rows.map((r) => r.status)).toEqual([
      "found",
      "none",
      "failed",
      "found",
    ]);
    // Varje företag hämtades exakt en gång (idempotent, inga omtag).
    expect(q.rows.every((r) => r.attempts === 1)).toBe(true);
  });

  it("stannar vid tidsbudgeten och lämnar tillbaka resten orörda", async () => {
    const q = fakeQueue([
      company(1, "a.se"),
      company(2, "b.se"),
      company(3, "d.se"),
    ]);
    let clock = 0;
    // Varje sidhämtning "tar" 25 s.
    const slowFetch = async (url: string) => {
      clock += 25_000;
      return fetchSite(url);
    };
    const deps: DiscoveryDeps = {
      ...q,
      fetchHtml: slowFetch,
      now: () => clock,
    };

    const result = await runDiscoveryBatch(deps, {
      batchSize: 3,
      budgetMs: 40_000,
      dryRun: false,
    });

    expect(result.stoppedByBudget).toBe(true);
    expect(result.processed).toBe(2);
    expect(result.released).toBe(1);
    expect(q.rows.map((r) => r.status)).toEqual(["found", "none", "pending"]);
    // Det tillbakalämnade försöket räknas inte.
    expect(q.rows[2].attempts).toBe(0);

    const next = await runDiscoveryBatch(deps, {
      batchSize: 3,
      budgetMs: 40_000,
      dryRun: false,
    });
    expect(next.items.map((i) => i.company_id)).toEqual([3]);
    expect(q.rows[2].status).toBe("found");
  });

  it("ett företag som kastar fäller inte batchen", async () => {
    const q = fakeQueue([
      company(1, "a.se"),
      company(2, "boom.se"),
      company(3, "d.se"),
    ]);
    const fetchHtml = async (url: string) => {
      if (url.includes("boom")) throw new Error("oväntat");
      return fetchSite(url);
    };
    const deps: DiscoveryDeps = { ...q, fetchHtml, now: () => 0 };

    const result = await runDiscoveryBatch(deps, {
      batchSize: 5,
      budgetMs: 40_000,
      dryRun: false,
    });

    expect(result).toMatchObject({ processed: 3, found: 2, failed: 1 });
    expect(q.rows[1].outcome?.reason).toBe("fel: oväntat");
  });

  it("skriver aldrig över en adress som redan finns", async () => {
    const q = fakeQueue([company(1, "a.se", "manuell@a.se")]);
    const fetchHtml = vi.fn(fetchSite);
    const deps: DiscoveryDeps = { ...q, fetchHtml, now: () => 0 };

    await runDiscoveryBatch(deps, {
      batchSize: 5,
      budgetMs: 40_000,
      dryRun: false,
    });

    expect(fetchHtml).not.toHaveBeenCalled();
    expect(q.saveEmail).not.toHaveBeenCalled();
    expect(q.rows[0]).toMatchObject({ status: "found" });
    expect(q.rows[0].outcome?.reason).toBe("hade_redan_adress");
  });

  it("torrkörning skriver inget och lämnar tillbaka raderna", async () => {
    const q = fakeQueue([company(1, "a.se"), company(2, "b.se")]);
    const deps: DiscoveryDeps = { ...q, fetchHtml: fetchSite, now: () => 0 };

    const result = await runDiscoveryBatch(deps, {
      batchSize: 5,
      budgetMs: 40_000,
      dryRun: true,
    });

    expect(result).toMatchObject({ processed: 2, found: 1, none: 1 });
    expect(q.saveEmail).not.toHaveBeenCalled();
    expect(q.complete).not.toHaveBeenCalled();
    expect(q.rows.map((r) => r.status)).toEqual(["pending", "pending"]);
    expect(summarizeDiscovery(result, true)).toMatch(/^TORRKÖRNING/);
  });

  it("köfel syns som 'failed' i heartbeat", async () => {
    const q = fakeQueue([company(1, "a.se")]);
    const deps: DiscoveryDeps = {
      ...q,
      complete: async () => {
        throw new Error("rpc nere");
      },
      fetchHtml: fetchSite,
      now: () => 0,
    };
    const result = await runDiscoveryBatch(deps, {
      batchSize: 5,
      budgetMs: 40_000,
      dryRun: false,
    });
    expect(result.bookkeepingErrors).toBe(1);
    expect(heartbeatStatusFor(result)).toBe("failed");
    expect(summarizeDiscovery(result, false)).toMatch(/VARNING/);
  });

  it("alla hämtningar fallerar ⇒ heartbeat 'failed' (troligen nätet, inte sajterna)", async () => {
    const q = fakeQueue([
      company(1, "x1.se"),
      company(2, "x2.se"),
      company(3, "x3.se"),
    ]);
    const deps: DiscoveryDeps = {
      ...q,
      fetchHtml: async () => null,
      now: () => 0,
    };
    const result = await runDiscoveryBatch(deps, {
      batchSize: 5,
      budgetMs: 40_000,
      dryRun: false,
    });
    expect(heartbeatStatusFor(result)).toBe("failed");
  });

  it("claim-fel kastas vidare så funktionen kan svara 500 och logga", async () => {
    const q = fakeQueue([]);
    const deps: DiscoveryDeps = {
      ...q,
      claim: async () => {
        throw new Error("claim misslyckades: tabellen saknas");
      },
      fetchHtml: fetchSite,
      now: () => 0,
    };
    await expect(
      runDiscoveryBatch(deps, {
        batchSize: 5,
        budgetMs: 40_000,
        dryRun: false,
      }),
    ).rejects.toThrow(/claim/);
  });
});
