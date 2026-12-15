import { describe, expect, it } from "vitest";
import { buildMonthlyReportPrompts } from "./buildReportPrompt.ts";
import { sanitizeFindingForPrompt } from "./promptFindings.ts";
import {
  goodStrongMonthContent,
  strongMonthViewModel,
  weakMonthViewModel,
} from "./reportQualityFixtures.ts";
import type { ReportViewModel } from "./types.ts";

function promptFor(
  vm: ReportViewModel,
  extra: Partial<Parameters<typeof buildMonthlyReportPrompts>[0]> = {},
) {
  return buildMonthlyReportPrompts({
    companyName: vm.companyName,
    contactName: "Per Persson",
    periodLabel: vm.period.label,
    metrics: vm.metrics,
    upsell: null,
    recommendations: vm.recommendations,
    geoReadiness: "god",
    hasSearchData: true,
    presentation: vm.presentation!,
    ...extra,
  });
}

describe("prompten — rättningar efter granskningen av november-utkasten", () => {
  it("matar aldrig in en dold snittposition eller prestandapoäng via findings", () => {
    const vm = weakMonthViewModel();
    expect(vm.presentation!.showPositionAbsolute).toBe(false);
    const { prompt } = promptFor(vm);
    expect(prompt).not.toContain("22,6");
    expect(prompt).not.toContain("44/100");
    expect(prompt).toContain("Sajten kan klättra högre i Google");
  });

  it("ger absoluta tal i stället för procent när basen är liten", () => {
    const vm = weakMonthViewModel();
    const small: ReportViewModel = {
      ...vm,
      presentation: { ...vm.presentation!, showClicks: true },
      metrics: {
        ...vm.metrics,
        clicks: { current: 5, previous: 2, deltaPct: 150, deltaAbsolute: 3 },
      },
    };
    const { prompt } = promptFor(small);
    expect(prompt).toContain("från 2 till 5");
    expect(prompt).not.toContain("+150%");
  });

  it("säger uttryckligen att Google-profilen finns när recensioner finns", () => {
    const { prompt } = promptFor(strongMonthViewModel());
    expect(prompt).toMatch(/Google-profil: FINNS, med 2 recensioner/);
  });

  it("använder decimalkomma för positioner", () => {
    const { prompt } = promptFor(strongMonthViewModel());
    expect(prompt).toContain("Snittposition i Google: 2,8");
    expect(prompt).not.toMatch(/Snittposition i Google: 2\.8/);
  });

  it("tar med förra månadens text så AI:n inte upprepar sig", () => {
    const { prompt } = promptFor(strongMonthViewModel(), {
      previousContent: goodStrongMonthContent(),
    });
    expect(prompt).toContain("Förra månadens text");
    expect(prompt).toContain("Google Business-paket");
  });

  it("systemprompten listar samma förbjudna fraser som grinden", () => {
    const { systemPrompt } = promptFor(strongMonthViewModel());
    for (const phrase of [
      "Hör av er",
      "mångdubbla",
      "riktigt fin",
      "naturliga nästa steg",
    ]) {
      expect(systemPrompt).toContain(phrase);
    }
    expect(systemPrompt).toContain("frågetecken");
  });
});

describe("sanitizeFindingForPrompt", () => {
  const pres = weakMonthViewModel().presentation!;

  it("skriver om bristord och rullande perioder", () => {
    const out = sanitizeFindingForPrompt(
      {
        key: "no_clicks",
        severity: "high",
        title: "Inga klick från Google senaste 28 dagarna",
        description: "Sajten saknar klick.",
        internalNote: "intern",
        service: "SEO-optimering",
      },
      pres,
    );
    expect(out.title).toBe("Inga klick från Google under månaden");
    expect(out.description).toBe("Sajten behöver klick.");
    expect(out.internalNote).toBeUndefined();
  });

  it("behåller siffror som policyn visar", () => {
    const out = sanitizeFindingForPrompt(
      {
        key: "poor_title_length",
        severity: "low",
        title: "Sidtiteln har svag längd",
        description: "Sidtiteln är 74 tecken.",
        service: "SEO-optimering",
      },
      pres,
    );
    expect(out.description).toContain("74");
  });
});
