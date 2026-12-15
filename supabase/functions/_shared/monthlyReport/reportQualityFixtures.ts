/**
 * Anonymiserade, verklighetsnära fixturer för kvalitetsgrindens tester.
 *
 * Siffrorna och felen är modellerade på november-utkasten 2026 i produktion
 * (32 st, granskade 2026-12-15), men bolagsnamn, sökord och kontaktpersoner är
 * påhittade. Används bara av tester.
 */

import { buildPresentationPolicy } from "./reportPresentation.ts";
import { buildReportViewModel } from "./reportViewModel.ts";
import type {
  ReportAiContent,
  ReportSnapshot,
  ReportViewModel,
} from "./types.ts";

function snapshot(
  period: { start: string; end: string },
  overrides: Partial<ReportSnapshot>,
): ReportSnapshot {
  return {
    period_start: period.start,
    period_end: period.end,
    window_kind: "calendar_month",
    data_coverage: { available_sources: 4, total_sources: 4 },
    source_status: {
      pagespeed: { status: "available" },
      seo_crawl: { status: "available" },
      business_profile: { status: "available" },
      search_console: { status: "available" },
    },
    seo_checks: {
      title: "x",
      meta_description: "x",
      h1: true,
      sitemap: true,
      schema_org: true,
    },
    ...overrides,
  };
}

const NOV = { start: "2026-11-01", end: "2026-11-30" };
const OCT = { start: "2026-10-01", end: "2026-10-31" };

function withPresentation(vm: ReportViewModel): ReportViewModel {
  return {
    ...vm,
    presentation: buildPresentationPolicy(vm),
    periodCoverage: { monthsRequested: 1, monthsFound: 1, complete: true },
  };
}

/** Stark månad: fler klick, bra position, bra prestanda, har Google-profil. */
export function strongMonthViewModel(): ReportViewModel {
  return withPresentation(
    buildReportViewModel({
      companyName: "Maskinservice Exempel AB",
      periodLabel: "november 2026",
      latest: snapshot(NOV, {
        performance_score: 90,
        pagespeed: { lcp_ms: 2100 },
        business_profile: { found: true, rating: 5, reviews_count: 2 },
        search_console: {
          clicks: 82,
          impressions: 305,
          ctr: 0.269,
          position: 2.8,
          top_queries: [
            {
              query: "maskinservice exempel",
              clicks: 43,
              impressions: 60,
              position: 1.1,
            },
            {
              query: "maskinreparation storstad",
              clicks: 7,
              impressions: 40,
              position: 4.2,
            },
          ],
          opportunities: [],
        },
        findings: [
          {
            key: "few_reviews",
            severity: "medium",
            title: "Få Google-recensioner (2 st)",
            description: "Recensioner påverkar lokal synlighet och förtroende.",
            service: "Google Business-paket",
          },
          {
            key: "poor_title_length",
            severity: "low",
            title: "Sidtiteln har svag längd",
            description:
              "Sidtiteln är 74 tecken. En bra sidtitel är ofta 15–60 tecken och gör erbjudandet tydligt i sökresultatet.",
            service: "SEO-optimering",
          },
        ],
      }),
      previous: snapshot(OCT, {
        performance_score: 85,
        pagespeed: { lcp_ms: 2300 },
        business_profile: { found: true, rating: 5, reviews_count: 1 },
        search_console: {
          clicks: 71,
          impressions: 301,
          ctr: 0.236,
          position: 3.4,
          top_queries: [],
          opportunities: [],
        },
      }),
    }),
  );
}

/** En välskriven rapport i Axonas ton (förebilden grinden ska släppa igenom). */
export function goodStrongMonthContent(): ReportAiContent {
  return {
    greeting: "Hej Anna,",
    summary:
      "I november kom 82 besökare till er sajt via Google, 11 fler än i oktober. När någon söker på er hamnar ni i snitt på plats 2,8, alltså högt upp på första sidan.",
    recommended_action:
      "Vi föreslår en enkel rutin där nöjda kunder får en länk till er Google-profil direkt efter avslutat jobb.",
    upsell_pitch:
      "Ni har 2 recensioner i dag. Fler omdömen gör det lättare för nya kunder att välja er när de jämför firmor i närheten.",
    recommended_service: "Google Business-paket",
    action_plan: [
      {
        key: "few_reviews",
        what_we_see:
          "Er Google-profil har 2 recensioner, en fler än i oktober.",
        what_it_means:
          "Den som jämför flera firmor tittar ofta på omdömena först.",
        how_we_help:
          "Med Google Business-paketet sätter vi upp en färdig länk och ett kort sms som ni skickar efter varje jobb.",
        next_step: "Vill ni att vi visar hur det kan se ut hos er i december?",
      },
      {
        key: "poor_title_length",
        what_we_see:
          "Rubriken som visas för er i Google är 74 tecken och klipps av i sökresultatet.",
        what_it_means: "Den som söker ser inte hela erbjudandet.",
        how_we_help:
          "Inom SEO-optimering skriver vi en kortare rubrik som får plats.",
        next_step:
          "Ska vi skicka ett förslag på ny rubrik som ni kan titta på?",
      },
    ],
  };
}

/** Svag månad: färre klick, dålig position, långsam sajt, ingen Google-profil. */
export function weakMonthViewModel(): ReportViewModel {
  return withPresentation(
    buildReportViewModel({
      companyName: "Fjällbygg Exempel",
      periodLabel: "november 2026",
      latest: snapshot(NOV, {
        performance_score: 44,
        pagespeed: { lcp_ms: 15695 },
        business_profile: { found: false },
        search_console: {
          clicks: 15,
          impressions: 699,
          ctr: 0.021,
          position: 22.6,
          top_queries: [
            {
              query: "snickare fjällby",
              clicks: 3,
              impressions: 30,
              position: 1,
            },
            {
              query: "snickare länet",
              clicks: 1,
              impressions: 120,
              position: 28.1,
            },
          ],
          opportunities: [],
        },
        findings: [
          {
            key: "slow_site",
            severity: "high",
            title: "Långsam hemsida",
            description: "Prestandapoäng 44/100 på mobil.",
            service: "Prestandaoptimering",
          },
          {
            key: "missing_business_profile",
            severity: "high",
            title: "Saknar Google Business-profil",
            description: "Företaget syns inte i Google Maps.",
            service: "Google Business-paket",
          },
          {
            key: "low_position",
            severity: "medium",
            title: "Snittposition 22,6 i Google",
            description: "Sajten syns men hamnar långt ner i sökresultaten.",
            service: "SEO-optimering",
          },
        ],
      }),
      previous: snapshot(OCT, {
        performance_score: 44,
        pagespeed: { lcp_ms: 22660 },
        business_profile: { found: false },
        search_console: {
          clicks: 21,
          impressions: 511,
          ctr: 0.041,
          position: 16.9,
          top_queries: [],
          opportunities: [],
        },
      }),
    }),
  );
}

export function goodWeakMonthContent(): ReportAiContent {
  return {
    greeting: "Hej Per,",
    summary:
      "Er sajt visades 699 gånger i Google i november, 188 fler än i oktober. Fler hittar alltså fram till er när de söker på snickare i området.",
    recommended_action:
      "Vi föreslår att vi lägger upp er på Google Maps, så att ni syns när någon i närheten söker hantverkare.",
    upsell_pitch:
      "Många väljer snickare direkt från kartan i Google. Med en profil där kan de ringa eller hitta till er utan att gå via sajten.",
    recommended_service: "Google Business-paket",
    action_plan: [
      {
        key: "missing_business_profile",
        what_we_see:
          "Fjällbygg Exempel finns ännu inte med på Google Maps, trots 699 visningar i vanliga sökningar.",
        what_it_means:
          "Den som söker snickare i närheten ser kartan först och hittar andra firmor där.",
        how_we_help:
          "Med Google Business-paketet skapar vi profilen med bilder, öppettider och telefonnummer.",
        next_step: "Vill ni att vi sätter upp den åt er i december?",
      },
      {
        key: "slow_site",
        what_we_see: "Sajten kan bli snabbare på mobilen.",
        what_it_means:
          "Snabbare sidor gör att fler stannar kvar och hör av sig.",
        how_we_help:
          "Med Prestandaoptimering komprimerar vi bilder och laddar bara det som behövs först.",
        next_step: "Ska vi ta med det i samma genomgång?",
      },
    ],
  };
}
