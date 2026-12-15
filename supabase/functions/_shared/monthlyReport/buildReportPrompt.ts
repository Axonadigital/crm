/**
 * buildMonthlyReportPrompts — ren modul (vitest-bar).
 *
 * Bygger {prompt, systemPrompt} för Anthropic-anropet, modellerat på
 * quoteGeneration.ts buildQuoteGenerationPrompts. Reglerna kommer från
 * strategidokumentets sektion 7 (docs/seo-geo-strategi.md): kundvänt, trend
 * inte naket tal, exakt en åtgärd, inga tekniska termer, inga priser.
 */

import { sanitizeFindingsForPrompt } from "./promptFindings.ts";
import {
  describeBannedPhrasesForPrompt,
  formatSv,
  LENGTH_LIMITS,
} from "./reportStyleRules.ts";
import type {
  MetricTrend,
  PresentationPolicy,
  ReportAiContent,
  ReportFinding,
  ReportMetrics,
  ReportTone,
  UpsellOffer,
} from "./types.ts";

export type BuildReportPromptInput = {
  companyName: string;
  contactName: string | null;
  /** Människoläsbar period, t.ex. "juni 2026". */
  periodLabel: string;
  metrics: ReportMetrics;
  /** Den valda (högst prioriterade) upsellen, eller null om inga brister. */
  upsell: UpsellOffer | null;
  /**
   * Prioriterade findings (max 3 används) som åtgärdsplanen byggs av. Varje
   * post blir EN action_plan-post med samma `key`.
   */
  recommendations: ReportFinding[];
  /** GEO-beredskap ur crawl-data (kundvänt formulerad rad). */
  geoReadiness: string;
  /** Har kunden GSC-data alls denna period? Styr om sökstatistik nämns. */
  hasSearchData: boolean;
  /**
   * Presentations-policy: styr vilka råa siffror AI:n överhuvudtaget får se, så
   * den inte kan skriva ut svaga, Axona-ägda tal (t.ex. "45/100", "6,1 s").
   */
  presentation: PresentationPolicy;
  /**
   * Vad siffrorna jämförs mot, t.ex. "förra månaden" (1 månad) eller
   * "juni 2026" (flermånadersperiod — jämförs mot den FÖRSTA valda månaden,
   * inte en extern period). Default "förra månaden" om utelämnad.
   */
  comparisonLabel?: string;
  /**
   * Förra månadens kundtext för samma kund. Används för att AI:n inte ska
   * upprepa samma formuleringar och samma pitch månad efter månad (29 av 32
   * november-utkast hade samma huvudrekommendation som oktober).
   */
  previousContent?: ReportAiContent | null;
};

/** Under detta blir procent brus — ge AI:n absoluta tal i stället. */
const SMALL_BASE = 20;

function fmtNum(value: number | null): string {
  if (value == null) return "–";
  return value.toLocaleString("sv-SE", { maximumFractionDigits: 0 });
}

function fmtDelta(deltaPct: number | null, comparisonLabel: string): string {
  if (deltaPct == null) return `(ingen jämförelse mot ${comparisonLabel} ännu)`;
  const rounded = Math.round(deltaPct);
  if (rounded === 0) return `(oförändrat mot ${comparisonLabel})`;
  return rounded > 0
    ? `(+${rounded}% mot ${comparisonLabel})`
    : `(${rounded}% mot ${comparisonLabel})`;
}

/** Trend för räknbara mått: procent, eller "från X till Y" när basen är liten. */
function fmtCountTrend(trend: MetricTrend, comparisonLabel: string): string {
  if (
    trend.previous != null &&
    trend.previous < SMALL_BASE &&
    trend.current != null
  ) {
    if (trend.previous === trend.current)
      return `(oförändrat mot ${comparisonLabel})`;
    return `(från ${fmtNum(trend.previous)} till ${fmtNum(trend.current)} mot ${comparisonLabel} — litet tal, skriv INTE procent)`;
  }
  return fmtDelta(trend.deltaPct, comparisonLabel);
}

function fmtPct(value: number | null | undefined): string {
  if (typeof value !== "number") return "–";
  return `${(value * 100).toLocaleString("sv-SE", { maximumFractionDigits: 1 })} %`;
}

function buildSearchContextBlock(
  metrics: ReportMetrics,
  pres: PresentationPolicy,
): string[] {
  const lines: string[] = [];

  if (metrics.topPages.length > 0) {
    lines.push(
      `- Viktigaste landningssidor: ${metrics.topPages
        .slice(0, 3)
        .map(
          (page) =>
            `${page.page} (${fmtNum(page.clicks)} klick, ${fmtNum(page.impressions)} visningar, klickfrekvens ${fmtPct(page.ctr)})`,
        )
        .join("; ")}`,
    );
  }

  const opportunities = metrics.opportunities
    .filter((item) => !pres.filterZeroClickQueries || item.clicks > 0)
    .slice(0, 3);
  if (opportunities.length > 0) {
    lines.push(
      `- Konkreta sökmöjligheter: ${opportunities
        .map((item) => {
          const reason =
            item.kind === "low_ctr"
              ? "många ser resultatet men få klickar"
              : item.kind === "position_4_10"
                ? "redan på första sidan och kan lyftas"
                : "nära första sidan";
          return `${item.query} (${reason}, ${fmtNum(item.impressions)} visningar, position ${item.position.toLocaleString("sv-SE", { maximumFractionDigits: 1 })})`;
        })
        .join("; ")}`,
    );
  }

  return lines;
}

/** Bara med i prompten när SEO-optimering är den föreslagna tjänsten. */
function buildKeywordMovementBlock(metrics: ReportMetrics): string {
  const movers = metrics.keywordMovers;
  if (
    !movers ||
    (movers.improved.length === 0 && movers.declined.length === 0)
  ) {
    return "";
  }
  const fmtMover = (m: { query: string; previous: number; current: number }) =>
    `${m.query} (${formatSv(m.previous)} → ${formatSv(m.current)})`;
  const lines: string[] = [];
  if (movers.improved.length > 0) {
    lines.push(
      `- Förbättrade sökordspositioner: ${movers.improved.map(fmtMover).join("; ")}`,
    );
  }
  if (movers.declined.length > 0) {
    lines.push(
      `- Försämrade sökordspositioner: ${movers.declined.map(fmtMover).join("; ")}`,
    );
  }
  return `\nSökordsrörelser mot förra månaden (lägre position är bättre):\n${lines.join("\n")}`;
}

/** Bara med i prompten när SEO-optimering är den föreslagna tjänsten. */
function buildKeywordOpportunitiesBlock(metrics: ReportMetrics): string {
  const opportunities = metrics.keywordOpportunities ?? [];
  if (opportunities.length === 0) return "";
  const lines = opportunities.map(
    (k) =>
      `${k.query} (${k.impressions} visningar, position ${formatSv(k.position)})`,
  );
  return `\nSökord med visningar men utanför topp 3 — konkreta exempel att nämna som vad vi bör optimera för:\n- ${lines.join("; ")}`;
}

function buildBrandDiscoveryBlock(metrics: ReportMetrics): string[] {
  const branded = metrics.branded;
  const nonBranded = metrics.nonBranded;
  if (!branded || !nonBranded) return [];

  const totalClicks = branded.clicks + nonBranded.clicks;
  const brandShare = totalClicks > 0 ? branded.clicks / totalClicks : null;
  const brandText =
    brandShare == null
      ? "andel okänd"
      : `${Math.round(brandShare * 100)} % av klicken`;
  const interpretation =
    brandShare != null && brandShare >= 0.7 && nonBranded.clicks < 5
      ? "tolka som att kunden främst hittas av personer som redan känner till namnet; formulera nästa steg mot tjänste-/behovssökningar"
      : "tolka som balans mellan varumärkessökningar och upptäcktssökningar";

  return [
    `- Varumärke vs upptäckt: ${fmtNum(branded.clicks)} varumärkesklick (${branded.queries} sökord) och ${fmtNum(nonBranded.clicks)} upptäcktsklick (${nonBranded.queries} sökord), ${brandText}; ${interpretation}.`,
  ];
}

function orderRecommendationsForService(
  recommendations: ReportFinding[],
  upsell: UpsellOffer | null,
): ReportFinding[] {
  const service = upsell?.service;
  if (!service) return recommendations;
  const matching = recommendations.filter((r) => r.service === service);
  const rest = recommendations.filter((r) => r.service !== service);
  if (matching.length > 0) return [...matching, ...rest];
  return [
    {
      key: "selected_recommended_service",
      severity: "medium",
      title: upsell.description,
      description: upsell.pitch,
      service,
    },
    ...recommendations,
  ];
}

function buildMetricsBlock(
  metrics: ReportMetrics,
  hasSearchData: boolean,
  pres: PresentationPolicy,
  comparisonLabel: string,
): string {
  const lines: string[] = [];
  if (hasSearchData) {
    // Klick/visningar matas bara in när de inte är en tydlig nedgång — annars
    // ska AI:n inte ens kunna nämna det negativa talet.
    if (pres.showClicks) {
      lines.push(
        `- Klick från Google: ${fmtNum(metrics.clicks.current)} ${fmtCountTrend(metrics.clicks, comparisonLabel)}`,
      );
    }
    if (pres.showImpressions) {
      lines.push(
        `- Visningar i Google: ${fmtNum(metrics.impressions.current)} ${fmtCountTrend(metrics.impressions, comparisonLabel)}`,
      );
    }
    if (pres.showPositionAbsolute && metrics.position.current != null) {
      const posDelta =
        metrics.position.deltaAbsolute == null
          ? "(ingen jämförelse ännu)"
          : metrics.position.deltaAbsolute === 0
            ? "(oförändrat)"
            : metrics.position.deltaAbsolute < 0
              ? `(förbättrats ${formatSv(Math.abs(metrics.position.deltaAbsolute))} platser — lägre är bättre)`
              : `(försämrats ${formatSv(metrics.position.deltaAbsolute)} platser)`;
      lines.push(
        `- Snittposition i Google: ${formatSv(metrics.position.current)} ${posDelta}`,
      );
    } else if (
      pres.showPositionTrend &&
      metrics.position.deltaAbsolute != null &&
      metrics.position.deltaAbsolute < 0
    ) {
      // Lyft den positiva trenden men ge INTE det exakta (svaga) positionstalet.
      lines.push(
        `- Snittposition: förbättrades ${formatSv(Math.abs(metrics.position.deltaAbsolute))} platser (lägre är bättre) — nämn som positiv trend, ange INTE det exakta positionstalet.`,
      );
    }
    const queries = pres.filterZeroClickQueries
      ? metrics.topQueries.filter((q) => q.clicks > 0)
      : metrics.topQueries;
    if (queries.length > 0) {
      lines.push(
        `- Sökord som gav flest klick: ${queries.map((q) => q.query).join(", ")}`,
      );
    }
    lines.push(...buildSearchContextBlock(metrics, pres));
    lines.push(...buildBrandDiscoveryBlock(metrics));
  } else {
    lines.push(
      "- Sökdata (Google Search Console) saknas för den här kunden — nämn inte klick/visningar/position.",
    );
  }
  // Prestanda/laddtid är Axona-ägda. Råtalet matas in BARA när det är bra;
  // annars en sifferlös möjlighets-rad så AI:n aldrig skriver ut svaga tal.
  if (metrics.performance_score.current != null) {
    lines.push(
      pres.showPerformanceScore
        ? `- Hastighetspoäng (mobil, 0–100): ${metrics.performance_score.current} ${fmtDelta(metrics.performance_score.deltaPct, comparisonLabel)}`
        : "- Prestanda: utvecklingsmöjlighet — nämn som framåtblickande möjlighet kopplad till Prestandaoptimering. Ange ALDRIG exakt poäng.",
    );
  }
  if (metrics.lcp_ms.current != null) {
    lines.push(
      pres.showLcp
        ? `- Laddtid (sekunder): ${formatSv(metrics.lcp_ms.current / 1000)} (bör vara under 2,5)`
        : "- Laddtid: utvecklingsmöjlighet — nämn som framåtblickande möjlighet kopplad till Prestandaoptimering. Ange ALDRIG exakt sekundtal.",
    );
  }
  if (metrics.reviews_count.current != null) {
    lines.push(
      `- Google-profil: FINNS, med ${fmtNum(metrics.reviews_count.current)} recensioner ${fmtCountTrend(metrics.reviews_count, comparisonLabel)}. Skriv aldrig att profilen saknas eller ska "etableras".`,
    );
  }
  return lines.join("\n");
}

const TONE_GUIDANCE: Record<ReportTone, string> = {
  celebrate:
    "TON: Fira månaden. Kunden presterar tydligt bra — lyft framgångarna med självförtroende (utan att överdriva) och rama nästa steg som att bygga vidare på ett styrkeläge.",
  balanced:
    "TON: Uppmuntrande och balanserad. Led med det som fungerar och rama förbättringen som en naturlig nästa möjlighet.",
  reassure:
    "TON: Trygg och framåtblickande. Underlaget är tunt på tydliga vinster — undvik att dröja vid svaga tal, lyft det stabila/positiva som finns och fokusera på vägen framåt. Måla ALDRIG upp månaden som ett misslyckande.",
};

const SYSTEM_PROMPT = `Du skriver ett kort månadsmejl från webbyrån Axona Digital i Östersund till en kund om hur kundens hemsida gick förra månaden. Det ska låta som att Rasmus eller Isak skrivit det själva: avslappnat, personligt och konkret. Inte som en säljrapport och inte som AI.

Fakta (viktigast — ett enda fel gör att rapporten stoppas):
- Använd BARA tal som står i underlaget nedan, och skriv dem exakt som där. Räkna inte ut nya procentsatser, summor eller jämförelser.
- Svenska siffror: decimalkomma (2,8 — aldrig 2.8) och mellanslag som tusentalsavgränsare.
- Står det "litet tal, skriv INTE procent": skriv "från 2 till 5 klick", inte "+150 %" eller "fördubblades".
- Säg bara att något ökat/förbättrats om underlaget visar det. Snittposition: lägre tal är bättre. Nämn inte positionsförändringar under 1 plats.
- Är ett mått inte med i underlaget (t.ex. förfrågningar, samtal, klick): nämn det inte alls. Skriv aldrig "0" eller "inga" om något som inte mätts.
- Står det "FINNS" om Google-profilen: skriv aldrig att den saknas, ska etableras eller kompletteras.
- Axona har byggt sajten. Skriv aldrig ut en svag siffra Axona ansvarar för (laddtid, prestandapoäng, snittposition som inte står i underlaget). Står det "utvecklingsmöjlighet": håll det sifferlöst och framåtblickande.
- Nämn bara månaderna i perioden, jämförelsemånaden och nästa månad.

Ton:
- Led med det som faktiskt gick bra, i en mening med en siffra. Sedan högst EN möjlighet.
- Korta meningar. Inga utfyllnadsord, inga superlativ, inga emojis, inga förkortningar (CTR, LCP, SERP, H1).
- Undvik orden saknar, missar, problem, brist, måste. Säg "nästa steg", "kan bli", "stärka".
- Nämn ALDRIG pris och lova aldrig resultat.
- Förbjudna formuleringar (grinden stoppar rapporten om de finns med):
${describeBannedPhrasesForPrompt()}
- Varje "next_step" är en egen, vänlig ja/nej-fråga som slutar med frågetecken, t.ex. "Vill ni att vi tittar på det i december?" eller "Ska vi skicka ett förslag ni kan titta på?". Aldrig en instruktion som "Hör av er" eller "Kontakta oss". Börja inte två frågor med samma ord.
- Upprepa inte samma formulering i olika fält. Står förra månadens text i underlaget: skriv med andra ord och lyft det som är nytt.

Längd (hårda gränser):
- greeting: högst ${LENGTH_LIMITS.greeting} tecken. Använd kontaktpersonens förnamn om det finns ("Hej Anna,"), annars "Hej,".
- summary: två meningar, högst ${LENGTH_LIMITS.summary} tecken.
- recommended_action: en mening, högst ${LENGTH_LIMITS.recommended_action} tecken.
- upsell_pitch: en till två meningar, högst ${LENGTH_LIMITS.upsell_pitch} tecken — varför just den här tjänsten hjälper just den här kunden nu.
- Varje fält i action_plan: en mening, högst ${LENGTH_LIMITS.actionField} tecken.

Åtgärdsplanen (action_plan):
- EXAKT en post per rad under "Prioriteringar", med SAMMA "key". Listas inga: en post med key "fortsatt_forbattring".
- "what_we_see": en konkret iakttagelse med en siffra eller ett sökord ur underlaget när det går (inte en dold siffra).
- "what_it_means": vad det betyder för kundens affär, i vardagsspråk.
- "how_we_help": namnge Axona-tjänsten och vad vi faktiskt gör.
- "next_step": vänlig fråga enligt ovan.

Svara ENDAST med ett JSON-objekt med exakt dessa fält (inga andra, ingen markdown runt):
{
  "greeting": "Hej Anna,",
  "summary": "...",
  "recommended_action": "...",
  "upsell_pitch": "...",
  "action_plan": [
    { "key": "samma key som prioriteringen", "what_we_see": "...", "what_it_means": "...", "how_we_help": "...", "next_step": "...?" }
  ]
}`;

function buildPreviousMonthBlock(
  previous: ReportAiContent | null | undefined,
): string {
  if (!previous?.summary) return "";
  const service = previous.recommended_service
    ? `\n- Förra månadens huvudrekommendation: ${previous.recommended_service}. Föreslås samma igen: skriv kort varför den fortfarande är aktuell, med nya ord.`
    : "";
  return `\nFörra månadens text (upprepa INTE formuleringarna):\n- Sammanfattning: "${previous.summary.slice(0, 400)}"${service}`;
}

export function buildMonthlyReportPrompts(input: BuildReportPromptInput): {
  prompt: string;
  systemPrompt: string;
} {
  const greetingName = input.contactName?.trim()
    ? input.contactName.trim().split(/\s+/)[0]
    : null;
  const comparisonLabel = input.comparisonLabel ?? "förra månaden";

  const upsellBlock = input.upsell
    ? `Föreslagen tjänst att rekommendera:\n- Tjänst: ${input.upsell.label}\n- Nästa möjlighet för kunden: ${input.upsell.description}\n- Pitch-vinkel att utgå från: ${input.upsell.pitch}`
    : "Inga tydliga möjligheter stack ut den här månaden. Föreslå då en lätt, fortsatt förbättring (t.ex. fortsatt innehållsarbete) utan att överdriva problem.";
  const keywordMovementBlock =
    input.upsell?.service === "SEO-optimering"
      ? buildKeywordMovementBlock(input.metrics)
      : "";
  const keywordOpportunitiesBlock =
    input.upsell?.service === "SEO-optimering"
      ? buildKeywordOpportunitiesBlock(input.metrics)
      : "";

  const priorities = orderRecommendationsForService(
    sanitizeFindingsForPrompt(input.recommendations, input.presentation),
    input.upsell,
  ).slice(0, 3);
  const previousBlock = buildPreviousMonthBlock(input.previousContent);
  const prioritiesBlock = priorities.length
    ? `Prioriteringar (skapa en action_plan-post per rad, samma key):\n${priorities
        .map(
          (r) =>
            `- key: ${r.key} | Iakttagelse: ${r.title} | Bakgrund: ${r.description} | Tjänst: ${r.service}`,
        )
        .join("\n")}`
    : 'Prioriteringar: inga tydliga möjligheter — skapa en enda action_plan-post med key "fortsatt_forbattring".';

  const prompt = `Kund: ${input.companyName}
Kontaktperson: ${greetingName ?? "okänd (använd 'Hej,')"}
Period: ${input.periodLabel}

${TONE_GUIDANCE[input.presentation.tone]}

Månadens siffror:
${buildMetricsBlock(input.metrics, input.hasSearchData, input.presentation, comparisonLabel)}

Synlighet i AI-sök (beredskap): ${input.geoReadiness}

${upsellBlock}
${keywordMovementBlock}
${keywordOpportunitiesBlock}

${prioritiesBlock}
${previousBlock}

Skriv mejlinnehållet enligt systeminstruktionen. Kom ihåg: bara tal ur underlaget med decimalkomma, led med det som gick bra, högst en möjlighet, en action_plan-post per prioritering med samma key, varje nästa steg är en vänlig fråga, inga priser, inga förbjudna formuleringar.`;

  return { prompt, systemPrompt: SYSTEM_PROMPT };
}
