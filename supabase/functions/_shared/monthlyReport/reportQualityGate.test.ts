import { describe, expect, it } from "vitest";
import { evaluateAutoSend, loadAutoSendFlag } from "./reportAutoSend.ts";
import {
  goodStrongMonthContent,
  goodWeakMonthContent,
  strongMonthViewModel,
  weakMonthViewModel,
} from "./reportQualityFixtures.ts";
import {
  QUALITY_PASS_SCORE,
  evaluateReportQuality,
  type ReportQualityInput,
} from "./reportQualityGate.ts";
import type { ReportAiContent } from "./types.ts";

const NOW = new Date("2026-12-05T07:00:00Z");

function strongInput(
  overrides: Partial<ReportQualityInput> = {},
): ReportQualityInput {
  return {
    aiContent: goodStrongMonthContent(),
    viewModel: strongMonthViewModel(),
    recipientEmail: "anna@exempel.se",
    recipientName: "Anna Andersson",
    expectedPeriod: { start: "2026-11-01", end: "2026-11-30" },
    now: NOW,
    ...overrides,
  };
}

function weakInput(
  overrides: Partial<ReportQualityInput> = {},
): ReportQualityInput {
  return {
    aiContent: goodWeakMonthContent(),
    viewModel: weakMonthViewModel(),
    recipientEmail: "per@exempel.se",
    recipientName: "Per Persson",
    expectedPeriod: { start: "2026-11-01", end: "2026-11-30" },
    now: NOW,
    ...overrides,
  };
}

function withContent(
  base: ReportAiContent,
  patch: Partial<ReportAiContent>,
): ReportAiContent {
  return { ...base, ...patch };
}

function codes(input: ReportQualityInput): string[] {
  return evaluateReportQuality(input).issues.map((i) => i.code);
}

describe("evaluateReportQuality — bra rapporter passerar", () => {
  it("släpper igenom en välskriven stark månad utan anmärkningar", () => {
    const result = evaluateReportQuality(strongInput());
    expect(result.issues).toEqual([]);
    expect(result.score).toBe(100);
    expect(result.passed).toBe(true);
  });

  it("släpper igenom en välskriven svag månad (svaga tal dolda, ärlig ton)", () => {
    const result = evaluateReportQuality(weakInput());
    expect(result.issues).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it("är deterministisk — samma underlag ger samma resultat", () => {
    expect(evaluateReportQuality(strongInput())).toEqual(
      evaluateReportQuality(strongInput()),
    );
  });
});

describe("evaluateReportQuality — blockerande fel", () => {
  it("blockerar när AI-reservtexten använts", () => {
    const result = evaluateReportQuality(strongInput({ usedFallback: true }));
    expect(result.passed).toBe(false);
    expect(result.issues[0].code).toBe("ai_fallback");
  });

  it("blockerar utan mottagaradress (alla 32 november-utkast)", () => {
    const result = evaluateReportQuality(strongInput({ recipientEmail: null }));
    expect(result.passed).toBe(false);
    expect(result.issues.map((i) => i.code)).toContain("missing_recipient");
  });

  it("fångar tal som inte finns i underlaget", () => {
    const ai = withContent(goodStrongMonthContent(), {
      summary:
        "I november kom 97 besökare till er sajt via Google. Ni ligger i snitt på plats 2,8.",
    });
    const result = evaluateReportQuality(strongInput({ aiContent: ai }));
    expect(result.passed).toBe(false);
    expect(
      result.issues.find((i) => i.code === "unsupported_number")?.message,
    ).toContain("97");
  });

  it('fångar dold snittposition som läcker via åtgärdsplanen ("Er snittposition är 22,6")', () => {
    const base = goodWeakMonthContent();
    const ai = withContent(base, {
      action_plan: [
        {
          ...base.action_plan![0],
          what_we_see:
            "Er snittposition i Google är 22,6 — kom ihåg att lägre siffra betyder bättre placering.",
        },
        base.action_plan![1],
      ],
    });
    expect(codes(weakInput({ aiContent: ai }))).toContain("hidden_metric_leak");
  });

  it("fångar dold prestandapoäng i texten", () => {
    const ai = withContent(goodWeakMonthContent(), {
      upsell_pitch:
        "Hastighetspoängen är 44 av 100 på mobil och kan bli bättre.",
    });
    expect(codes(weakInput({ aiContent: ai }))).toContain("hidden_metric_leak");
  });

  it("fångar påstådd ökning när klicken minskat", () => {
    const ai = withContent(goodWeakMonthContent(), {
      summary:
        "Klicken från Google ökade i november. Er sajt visades 699 gånger i sökresultaten.",
    });
    expect(codes(weakInput({ aiContent: ai }))).toContain("wrong_direction");
  });

  it('fångar "klättrade" när snittpositionen blivit sämre', () => {
    const ai = withContent(goodWeakMonthContent(), {
      summary:
        "Er placering i Google klättrade under november. Sajten visades 699 gånger.",
    });
    expect(codes(weakInput({ aiContent: ai }))).toContain("wrong_direction");
  });

  it("fångar påstående att Google-profil saknas när kunden har recensioner", () => {
    const ai = withContent(goodStrongMonthContent(), {
      summary:
        "I november kom 82 besökare via Google. Nästa steg är att komplettera med en aktiv Google Business-profil.",
    });
    expect(codes(strongInput({ aiContent: ai }))).toContain("contradicts_data");
  });

  it("fångar omätta förfrågningar som visas som noll", () => {
    const ai = withContent(goodStrongMonthContent(), {
      upsell_pitch:
        "Sajten gav 0 förfrågningar i november, så det finns mer att hämta.",
    });
    expect(codes(strongInput({ aiContent: ai }))).toContain("unknown_as_zero");
  });

  it("fångar fel period i texten", () => {
    const ai = withContent(goodStrongMonthContent(), {
      summary: "I september kom 82 besökare till er sajt via Google.",
    });
    expect(codes(strongInput({ aiContent: ai }))).toContain("wrong_period");
  });

  it("fångar underlag från en annan period än rapportraden", () => {
    expect(
      codes(
        strongInput({
          expectedPeriod: { start: "2026-10-01", end: "2026-10-31" },
        }),
      ),
    ).toContain("wrong_period");
  });

  it("fångar ofullständig period", () => {
    const vm = {
      ...strongMonthViewModel(),
      periodCoverage: { monthsRequested: 3, monthsFound: 1, complete: false },
    };
    expect(codes(strongInput({ viewModel: vm }))).toContain(
      "incomplete_period",
    );
  });

  it("fångar tomma sektioner och platshållare", () => {
    const ai = withContent(goodStrongMonthContent(), { upsell_pitch: " " });
    expect(codes(strongInput({ aiContent: ai }))).toContain("empty_section");
    const ai2 = withContent(goodStrongMonthContent(), {
      recommended_action: "Vi föreslår undefined för er.",
    });
    expect(codes(strongInput({ aiContent: ai2 }))).toContain(
      "placeholder_text",
    );
  });

  it("fångar trasig mall i HTML:en", () => {
    expect(
      codes(strongInput({ html: "<p>Klick från Google</p><p>NaN</p>" })),
    ).toContain("broken_template");
  });
});

describe("evaluateReportQuality — ton och stil", () => {
  /** Modellerad på ett verkligt november-utkast med 2 → 5 klick. */
  it('underkänner ett typiskt AI-utkast med klyschor, överdrifter och "Hör av er"', () => {
    const base = goodWeakMonthContent();
    const ai: ReportAiContent = {
      ...base,
      greeting: "Hej,",
      summary:
        "November har gett er en riktigt fin rörelse framåt — sajten visades 699 gånger i Google, vilket visar att ni rör er i rätt riktning. Nästa naturliga steg är att komplettera med en Google Business-profil.",
      upsell_pitch:
        "Det är den investering som brukar ge störst genomslag per krona och kan mångdubbla antalet besökare.",
      action_plan: base.action_plan!.map((item) => ({
        ...item,
        next_step: "Hör av er så sätter vi en plan och kommer igång snabbt.",
      })),
    };
    const result = evaluateReportQuality(
      weakInput({ aiContent: ai, recipientName: null }),
    );
    const found = result.issues.map((i) => i.code);
    expect(found).toEqual(
      expect.arrayContaining([
        "cliche",
        "overclaim",
        "instruction_tone",
        "repetition",
        "no_question_cta",
        "impersonal_greeting",
      ]),
    );
    expect(result.passed).toBe(false);
    expect(result.score).toBeLessThan(QUALITY_PASS_SCORE);
  });

  it("varnar för procent på små tal (2 → 5 klick = +150 %)", () => {
    const vm = strongMonthViewModel();
    const small = {
      ...vm,
      metrics: {
        ...vm.metrics,
        clicks: { current: 5, previous: 2, deltaPct: 150, deltaAbsolute: 3 },
      },
    };
    const ai = withContent(goodStrongMonthContent(), {
      summary:
        "Klicken från Google ökade med 150 % i november. Ni ligger i snitt på plats 2,8.",
    });
    expect(codes(strongInput({ aiContent: ai, viewModel: small }))).toContain(
      "small_base_percentage",
    );
  });

  it("varnar för decimalpunkt, förkortningar och felstavning", () => {
    const ai = withContent(goodStrongMonthContent(), {
      summary:
        "I november kom 82 besökare via Google och er CTR är bra. Ni ligger på plats 2.8 i snitt hos familjen Anderssson.",
    });
    const found = codes(strongInput({ aiContent: ai }));
    expect(found).toEqual(
      expect.arrayContaining(["decimal_point", "jargon", "spelling"]),
    );
  });

  it("varnar för för lång text", () => {
    const ai = withContent(goodStrongMonthContent(), {
      summary: "I november kom 82 besökare via Google. ".repeat(14),
    });
    expect(codes(strongInput({ aiContent: ai }))).toContain("too_long");
  });

  it("varnar när ingen åtgärd hänvisar till kundens data", () => {
    const base = goodStrongMonthContent();
    const ai = withContent(base, {
      action_plan: base.action_plan!.map((item) => ({
        ...item,
        what_we_see: "Det finns förbättringsmöjligheter.",
        what_it_means: "Det kan ge fler kunder.",
      })),
    });
    expect(codes(strongInput({ aiContent: ai }))).toContain("no_data_link");
  });

  it("varnar när åtgärdens key inte hör till månadens iakttagelser", () => {
    const base = goodStrongMonthContent();
    const ai = withContent(base, {
      action_plan: [{ ...base.action_plan![0], key: "hittepa" }],
    });
    expect(codes(strongInput({ aiContent: ai }))).toContain(
      "action_key_mismatch",
    );
  });

  it("varnar när texten är ordagrant samma som förra månaden", () => {
    const result = evaluateReportQuality(
      strongInput({ previousAiContent: goodStrongMonthContent() }),
    );
    expect(result.issues.map((i) => i.code)).toContain("same_as_last_month");
  });

  it("noterar samma huvudrekommendation som förra månaden (minor)", () => {
    const previous: ReportAiContent = {
      greeting: "Hej,",
      summary: "Helt annan text förra månaden om något annat.",
      recommended_action: "Annat förslag.",
      upsell_pitch: "Annan motivering.",
      recommended_service: "Google Business-paket",
      action_plan: [],
    };
    const result = evaluateReportQuality(
      strongInput({ previousAiContent: previous }),
    );
    const issue = result.issues.find((i) => i.code === "same_recommendation");
    expect(issue?.severity).toBe("minor");
    expect(result.passed).toBe(true);
  });
});

describe("evaluateReportQuality — saknat underlag", () => {
  it("blockerar när text eller view_model saknas", () => {
    const result = evaluateReportQuality(strongInput({ aiContent: null }));
    expect(result.passed).toBe(false);
    expect(result.score).toBe(75);
  });

  it("blockerar klick-siffror när sökdata saknas helt", () => {
    const vm = strongMonthViewModel();
    const noSearch = {
      ...vm,
      metrics: {
        ...vm.metrics,
        clicks: {
          current: null,
          previous: null,
          deltaPct: null,
          deltaAbsolute: null,
        },
        impressions: {
          current: null,
          previous: null,
          deltaPct: null,
          deltaAbsolute: null,
        },
      },
    };
    const ai = withContent(goodStrongMonthContent(), {
      summary: "I november fick ni 82 klick från Google.",
    });
    expect(
      codes(strongInput({ aiContent: ai, viewModel: noSearch })),
    ).toContain("mentions_missing_data");
  });
});

describe("evaluateAutoSend", () => {
  const passed = evaluateReportQuality(strongInput());

  it("tillåter bara när flaggan är på OCH rapporten klarar grinden", () => {
    expect(
      evaluateAutoSend(true, {
        status: "draft",
        recipient_email: "anna@exempel.se",
        quality: passed,
      }),
    ).toEqual({ allowed: true, reasons: [] });
  });

  it("är fail-closed när flaggan är av eller saknas", () => {
    for (const flag of [false, null, undefined]) {
      expect(
        evaluateAutoSend(flag, {
          status: "draft",
          recipient_email: "anna@exempel.se",
          quality: passed,
        }).allowed,
      ).toBe(false);
    }
  });

  it("nekar rapporter som inte klarar grinden, saknar granskning eller mottagare", () => {
    const failed = evaluateReportQuality(strongInput({ usedFallback: true }));
    expect(
      evaluateAutoSend(true, {
        status: "draft",
        recipient_email: "a@b.se",
        quality: failed,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateAutoSend(true, {
        status: "draft",
        recipient_email: "a@b.se",
        quality: null,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateAutoSend(true, {
        status: "draft",
        recipient_email: null,
        quality: passed,
      }).allowed,
    ).toBe(false);
    expect(
      evaluateAutoSend(true, {
        status: "sent",
        recipient_email: "a@b.se",
        quality: passed,
      }).allowed,
    ).toBe(false);
  });

  it("loadAutoSendFlag läser fail-closed", async () => {
    const client = (result: { data: unknown; error: unknown } | Error) => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: () =>
              result instanceof Error
                ? Promise.reject(result)
                : Promise.resolve(result),
          }),
        }),
      }),
    });
    // deno-lint-ignore no-explicit-any
    const as = (c: unknown) => c as any;
    expect(
      await loadAutoSendFlag(
        as(client({ data: { enabled: true }, error: null })),
      ),
    ).toBe(true);
    expect(
      await loadAutoSendFlag(
        as(client({ data: { enabled: false }, error: null })),
      ),
    ).toBe(false);
    expect(
      await loadAutoSendFlag(as(client({ data: null, error: null }))),
    ).toBe(false);
    expect(
      await loadAutoSendFlag(
        as(client({ data: null, error: { message: "x" } })),
      ),
    ).toBe(false);
    expect(await loadAutoSendFlag(as(client(new Error("nät"))))).toBe(false);
  });
});
