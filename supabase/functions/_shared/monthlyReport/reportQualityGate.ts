/**
 * Kvalitetsgrind för månadsrapporten — ren, deterministisk modul (vitest-bar).
 *
 * Körs i generate_monthly_reports innan utkastet markeras klart, och igen i
 * send_monthly_report (förhandsvisning/utskick) när Rasmus redigerat texten.
 * Ger en poäng 0–100 och en lista med brister som visas i CRM:ets
 * godkännandevy. Grinden är grunden för ett framtida automatiskt utskick
 * (app_flags.monthly_reports_auto_send) — en rapport får bara gå automatiskt
 * om den saknar blockerande brister och har minst QUALITY_PASS_SCORE.
 *
 * Inget AI-anrop här: varje kontroll är en regel mot underlaget (view_model)
 * så att samma rapport alltid får samma poäng.
 */

import {
  CLICHE_PHRASES,
  INSTRUCTION_PHRASES,
  JARGON_PATTERN,
  LENGTH_LIMITS,
  NEGATIVE_WORDS,
  OVERCLAIM_PHRASES,
  type PhraseRule,
} from "./reportStyleRules.ts";
import type {
  MetricTrend,
  PresentationPolicy,
  ReportAiContent,
  ReportViewModel,
} from "./types.ts";

export const QUALITY_GATE_VERSION = 1;
export const QUALITY_PASS_SCORE = 80;

export type QualitySeverity = "blocker" | "major" | "minor";

export type QualityIssue = {
  code: string;
  severity: QualitySeverity;
  /** Kundvänd förklaring på svenska — visas rakt av i CRM:t. */
  message: string;
  /** Vilket textfält bristen gäller, t.ex. "summary" eller "action_plan[1].next_step". */
  field?: string;
  /** Kort utdrag ur texten som visar bristen. */
  excerpt?: string;
};

export type ReportQualityResult = {
  version: number;
  score: number;
  passed: boolean;
  blockers: number;
  issues: QualityIssue[];
  checked_at: string;
};

export type ReportQualityInput = {
  aiContent: ReportAiContent | null;
  viewModel: ReportViewModel | null;
  presentation?: PresentationPolicy | null;
  recipientEmail?: string | null;
  recipientName?: string | null;
  /** True när AI-anropet misslyckades och reservtexten användes. */
  usedFallback?: boolean;
  /** Den period rapportraden avser (data_period_start/end). */
  expectedPeriod?: { start: string; end: string } | null;
  /** Förra månadens text för samma kund — fångar copy-paste mellan månader. */
  previousAiContent?: ReportAiContent | null;
  /** Färdig mejl-HTML — kontrolleras för "undefined"/"NaN" o.d. */
  html?: string | null;
  now?: Date;
};

const PENALTY: Record<QualitySeverity, number> = {
  blocker: 25,
  major: 10,
  minor: 3,
};

// --- Textfält ---------------------------------------------------------------

type TextField = { field: string; text: string };

function collectFields(ai: ReportAiContent): TextField[] {
  const fields: TextField[] = [
    { field: "greeting", text: ai.greeting ?? "" },
    { field: "summary", text: ai.summary ?? "" },
    { field: "recommended_action", text: ai.recommended_action ?? "" },
    { field: "upsell_pitch", text: ai.upsell_pitch ?? "" },
  ];
  (ai.action_plan ?? []).forEach((item, i) => {
    for (const key of [
      "what_we_see",
      "what_it_means",
      "how_we_help",
      "next_step",
    ] as const) {
      fields.push({
        field: `action_plan[${i}].${key}`,
        text: item[key] ?? "",
      });
    }
  });
  return fields;
}

function excerptAround(text: string, index: number, length = 0): string {
  const start = Math.max(0, index - 40);
  const end = Math.min(text.length, index + length + 40);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

/** Delar texten i satsdelar — bindestreck och semikolon räknas som gräns. */
function clauses(text: string): string[] {
  return text
    .split(
      /[.!?;]\s+|\s[—–]\s|,\s(?:och|men|samtidigt som)\s|\soch\s(?=\w+\s(?:har|är|ökade|klättrade|sjönk))/,
    )
    .map((s) => s.trim())
    .filter(Boolean);
}

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

// --- Tal i texten ------------------------------------------------------------

const NUMBER_RE =
  /(?<![\p{L}\d])(\d{1,3}(?:[ \u00a0]\d{3})+|\d+)(?:[.,](\d+))?/gu;

type FoundNumber = { raw: string; value: number; index: number };

function extractNumbers(text: string): FoundNumber[] {
  const out: FoundNumber[] = [];
  for (const m of text.matchAll(NUMBER_RE)) {
    const intPart = m[1].replace(/[ \u00a0]/g, "");
    const value = Number(m[2] ? `${intPart}.${m[2]}` : intPart);
    if (Number.isFinite(value)) {
      out.push({ raw: m[0], value, index: m.index ?? 0 });
    }
  }
  return out;
}

function normalizeNumberKey(value: number): string[] {
  const abs = Math.abs(value);
  const keys = new Set<string>();
  keys.add(String(Math.round(abs)));
  keys.add(String(Number(abs.toFixed(1))));
  keys.add(String(Number(abs.toFixed(2))));
  return [...keys];
}

/** Konstanter som får förekomma utan att finnas i underlaget. */
const GENERIC_ALLOWED = [
  ...Array.from({ length: 11 }, (_, i) => i), // "topp 3", "1–10", "första 10"
  15, // "15 minuter", sidtitel 15–60
  20,
  30, // "30 minuter"
  60,
  100, // "av 100"
  120,
  160,
  2.5, // laddtidsgräns
];

function addTrend(set: Set<string>, trend: MetricTrend | undefined): void {
  if (!trend) return;
  for (const v of [
    trend.current,
    trend.previous,
    trend.deltaPct,
    trend.deltaAbsolute,
  ]) {
    if (typeof v === "number") normalizeNumberKey(v).forEach((k) => set.add(k));
  }
}

function addFromText(set: Set<string>, text: string | undefined | null): void {
  if (!text) return;
  for (const n of extractNumbers(text)) {
    normalizeNumberKey(n.value).forEach((k) => set.add(k));
  }
}

function periodYears(vm: ReportViewModel): number[] {
  const years = new Set<number>();
  for (const iso of [
    vm.period.start,
    vm.period.end,
    vm.comparisonPeriod?.start,
    vm.comparisonPeriod?.end,
  ]) {
    if (iso) years.add(Number(iso.slice(0, 4)));
  }
  return [...years];
}

/** Alla tal som rapporten "har täckning för" i underlaget. */
export function collectAllowedNumbers(vm: ReportViewModel): Set<string> {
  const set = new Set<string>();
  GENERIC_ALLOWED.forEach((n) =>
    normalizeNumberKey(n).forEach((k) => set.add(k)),
  );
  periodYears(vm).forEach((y) => set.add(String(y)));
  const m = vm.metrics;
  for (const key of [
    "clicks",
    "impressions",
    "ctr",
    "position",
    "performance_score",
    "field_lcp_ms",
    "field_inp_ms",
    "field_cls",
    "reviews_count",
    "inquiries",
    "calls",
  ] as const) {
    addTrend(set, m[key] as MetricTrend | undefined);
  }
  // Laddtid anges i sekunder i text.
  for (const ms of [m.lcp_ms, m.field_lcp_ms]) {
    for (const v of [ms?.current, ms?.previous]) {
      if (typeof v === "number")
        normalizeNumberKey(v / 1000).forEach((k) => set.add(k));
    }
    if (typeof ms?.deltaAbsolute === "number") {
      normalizeNumberKey(ms.deltaAbsolute / 1000).forEach((k) => set.add(k));
    }
    if (typeof ms?.deltaPct === "number") {
      normalizeNumberKey(ms.deltaPct).forEach((k) => set.add(k));
    }
  }
  const lists = [
    ...(m.topQueries ?? []),
    ...(m.keywordOpportunities ?? []),
    ...(m.opportunities ?? []),
    ...(m.topPages ?? []),
  ] as Array<Record<string, unknown>>;
  for (const row of lists) {
    for (const v of Object.values(row)) {
      if (typeof v === "number") {
        normalizeNumberKey(v).forEach((k) => set.add(k));
        // ctr i listorna är en andel (0–1); i text skrivs den som procent.
        if (v > 0 && v < 1)
          normalizeNumberKey(v * 100).forEach((k) => set.add(k));
      }
    }
  }
  for (const mover of [
    ...(m.keywordMovers?.improved ?? []),
    ...(m.keywordMovers?.declined ?? []),
  ]) {
    for (const v of [mover.current, mover.previous, mover.delta]) {
      normalizeNumberKey(v).forEach((k) => set.add(k));
    }
  }
  if (m.branded && m.nonBranded) {
    for (const v of [
      m.branded.clicks,
      m.branded.queries,
      m.branded.impressions,
      m.nonBranded.clicks,
      m.nonBranded.queries,
      m.nonBranded.impressions,
    ]) {
      normalizeNumberKey(v).forEach((k) => set.add(k));
    }
    const total = m.branded.clicks + m.nonBranded.clicks;
    if (total > 0) {
      normalizeNumberKey((m.branded.clicks / total) * 100).forEach((k) =>
        set.add(k),
      );
      normalizeNumberKey((m.nonBranded.clicks / total) * 100).forEach((k) =>
        set.add(k),
      );
    }
  }
  for (const f of vm.recommendations ?? []) {
    addFromText(set, f.title);
    addFromText(set, f.description);
  }
  for (const v of [vm.coverage?.available, vm.coverage?.total]) {
    if (typeof v === "number") set.add(String(v));
  }
  return set;
}

/** Strängar (sökord, företagsnamn) vars siffror inte ska räknas som påståenden. */
function protectedStrings(vm: ReportViewModel): string[] {
  const m = vm.metrics;
  const queries = [
    ...(m.topQueries ?? []).map((q) => q.query),
    ...(m.keywordOpportunities ?? []).map((q) => q.query),
    ...(m.opportunities ?? []).map((q) => q.query),
    ...(m.topPages ?? []).map((p) => p.page),
  ];
  return [vm.companyName, ...queries]
    .filter((s): s is string => typeof s === "string" && /\d/.test(s))
    .sort((a, b) => b.length - a.length);
}

function stripProtected(text: string, protectedList: string[]): string {
  let out = text;
  for (const p of protectedList) {
    out = out.split(p).join(" ");
  }
  return out;
}

// --- Kontrollerna -----------------------------------------------------------

type Ctx = {
  ai: ReportAiContent;
  vm: ReportViewModel;
  pres: PresentationPolicy | null;
  fields: TextField[];
  issues: QualityIssue[];
};

function push(ctx: Ctx, issue: QualityIssue): void {
  ctx.issues.push(issue);
}

function checkEmptySections(ctx: Ctx): void {
  for (const f of ctx.fields) {
    if (f.text.trim().length < 2) {
      push(ctx, {
        code: "empty_section",
        severity: "blocker",
        message: "Ett textfält är tomt — rapporten ser halvfärdig ut.",
        field: f.field,
      });
    }
  }
  if (!ctx.ai.action_plan || ctx.ai.action_plan.length === 0) {
    push(ctx, {
      code: "empty_section",
      severity: "blocker",
      message: "Åtgärdsplanen saknas helt.",
      field: "action_plan",
    });
  }
  const placeholder =
    /\b(undefined|null|NaN|TODO|lorem ipsum|XX+)\b|\{\{|\[\s*(namn|kund|siffra)\s*\]/i;
  for (const f of ctx.fields) {
    const m = f.text.match(placeholder);
    if (m) {
      push(ctx, {
        code: "placeholder_text",
        severity: "blocker",
        message: `Texten innehåller platshållaren "${m[0]}".`,
        field: f.field,
        excerpt: excerptAround(f.text, m.index ?? 0, m[0].length),
      });
    }
  }
}

function checkUnsupportedNumbers(ctx: Ctx): void {
  const allowed = collectAllowedNumbers(ctx.vm);
  const protectedList = protectedStrings(ctx.vm);
  for (const f of ctx.fields) {
    if (f.field === "greeting") continue;
    const cleaned = stripProtected(f.text, protectedList);
    for (const n of extractNumbers(cleaned)) {
      const keys = normalizeNumberKey(n.value);
      if (keys.some((k) => allowed.has(k))) continue;
      push(ctx, {
        code: "unsupported_number",
        severity: "blocker",
        message: `Talet ${n.raw} finns inte i månadens underlag — kontrollera eller ta bort det.`,
        field: f.field,
        excerpt: excerptAround(cleaned, n.index, n.raw.length),
      });
    }
  }
}

function fmtVariants(value: number): string[] {
  const one = value.toFixed(1);
  return [...new Set([one, one.replace(".", ","), String(Math.round(value))])];
}

function mentionsNear(
  text: string,
  values: string[],
  keyword: RegExp,
  window = 60,
): { index: number; raw: string } | null {
  for (const n of extractNumbers(text)) {
    const normalized = n.raw.replace(/[ \u00a0]/g, "");
    if (!values.includes(normalized)) continue;
    const from = Math.max(0, n.index - window);
    const around = text.slice(from, n.index + n.raw.length + window);
    if (keyword.test(around)) return { index: n.index, raw: n.raw };
  }
  return null;
}

/**
 * Siffror som presentations-policyn döljer (svaga, Axona-ägda tal) får inte
 * dyka upp i texten ändå — t.ex. via en finding-titel som "Snittposition 32,2".
 */
function checkHiddenMetricLeaks(ctx: Ctx): void {
  const pres = ctx.pres;
  if (!pres) return;
  const m = ctx.vm.metrics;
  const rules: Array<{
    hidden: boolean;
    value: number | null;
    keyword: RegExp;
    label: string;
  }> = [
    {
      hidden: !pres.showPositionAbsolute,
      value: m.position.current,
      keyword: /position|placering|plats/i,
      label: "snittpositionen",
    },
    {
      hidden: !pres.showPerformanceScore,
      value: m.performance_score.current,
      keyword: /poäng|hastighet|prestanda|av 100|\/100/i,
      label: "prestandapoängen",
    },
    {
      hidden: !pres.showLcp,
      value: m.lcp_ms.current == null ? null : m.lcp_ms.current / 1000,
      keyword: /sekund|laddtid|laddar|\bs\b/i,
      label: "laddtiden",
    },
    {
      hidden: !pres.showClicks,
      value: m.clicks.current,
      keyword: /klick/i,
      label: "antalet klick",
    },
    {
      hidden: !pres.showImpressions,
      value: m.impressions.current,
      keyword: /visning|gånger/i,
      label: "antalet visningar",
    },
  ];
  for (const rule of rules) {
    if (!rule.hidden || rule.value == null) continue;
    const variants = fmtVariants(rule.value);
    for (const f of ctx.fields) {
      const hit = mentionsNear(f.text, variants, rule.keyword);
      if (hit) {
        push(ctx, {
          code: "hidden_metric_leak",
          severity: "blocker",
          message: `Texten nämner ${rule.label} (${hit.raw}) trots att visningsreglerna döljer den siffran.`,
          field: f.field,
          excerpt: excerptAround(f.text, hit.index, hit.raw.length),
        });
      }
    }
  }
}

type Family = {
  key: "clicks" | "impressions" | "position" | "reviews_count";
  keyword: RegExp;
  label: string;
};

const FAMILIES: Family[] = [
  {
    key: "clicks",
    keyword: /klick(?!a)|trafik(en)?\b|besökare/i,
    label: "klicken",
  },
  {
    key: "impressions",
    keyword: /visning|gånger ni (syns|dyker upp|dök upp)|dök upp/i,
    label: "visningarna",
  },
  {
    key: "position",
    keyword: /snittposition|placering|position|ranking|rankning/i,
    label: "snittpositionen",
  },
  {
    key: "reviews_count",
    keyword: /recension|omdöme/i,
    label: "recensionerna",
  },
];

const UP_WORDS =
  /ökade|ökning|ökat|växte|vuxit|fördubbl|tredubbl|steg med|lyft(e|es)?\b|fler än förra/i;
const DOWN_WORDS =
  /minskade|minskning|minskat|sjönk|sjunkit|tappade|tappat|föll|halverad|färre än förra/i;
const HYPOTHETICAL =
  /\b(för att|skulle|kan|kunna|kommer att|vill|ska|bör|potential|möjlighet(en)?|målet)\b/i;
const POS_BETTER = /klättr|förbättr|högre upp|uppåt/i;
const POS_WORSE = /sjönk|sjunkit|försämr|tappade|tappat|längre ner|nedåt/i;

function checkDirectionClaims(ctx: Ctx): void {
  const m = ctx.vm.metrics;
  for (const f of ctx.fields) {
    for (const clause of clauses(f.text)) {
      const families = FAMILIES.filter((fam) => fam.keyword.test(clause));
      // Bara entydiga satsdelar: nämns flera mått kan vi inte veta vilket ordet syftar på.
      if (families.length !== 1) continue;
      const fam = families[0];
      const trend = m[fam.key];
      const isPosition = fam.key === "position";
      const better = isPosition
        ? POS_BETTER.test(clause)
        : UP_WORDS.test(clause);
      const worse = isPosition
        ? POS_WORSE.test(clause)
        : DOWN_WORDS.test(clause);
      if (!better && !worse) continue;
      // Framåtblickande/hypotetiska satser ("för att förbättra positionen",
      // "skulle ge ett lyft") är inga påståenden om månaden.
      if (HYPOTHETICAL.test(clause)) continue;

      if (trend.previous == null || trend.deltaAbsolute == null) {
        if (
          /förra månaden|jämfört med|mot förra|än i [a-zåäö]+/i.test(clause)
        ) {
          push(ctx, {
            code: "comparison_without_baseline",
            severity: "blocker",
            message: `Texten jämför ${fam.label} med en tidigare period, men det finns ingen jämförelsedata.`,
            field: f.field,
            excerpt: clause,
          });
        }
        continue;
      }
      // För position är lägre bättre: förbättring = negativ delta.
      const improved = isPosition
        ? trend.deltaAbsolute < -0.2
        : (trend.deltaPct ?? 0) >= 3;
      const declined = isPosition
        ? trend.deltaAbsolute > 0.2
        : (trend.deltaPct ?? 0) <= -3;
      if ((better && declined) || (worse && improved)) {
        push(ctx, {
          code: "wrong_direction",
          severity: "blocker",
          message: `Texten säger att ${fam.label} ${better ? "förbättrats" : "försämrats"}, men underlaget visar motsatsen.`,
          field: f.field,
          excerpt: clause,
        });
      }
      if (!isPosition && /fördubbl/i.test(clause)) {
        const pct = trend.deltaPct ?? 0;
        const nearly = /nästan fördubbl/i.test(clause);
        if (pct < (nearly ? 70 : 95)) {
          push(ctx, {
            code: "wrong_direction",
            severity: "blocker",
            message: `"Fördubblades" stämmer inte för ${fam.label} (${Math.round(pct)} %).`,
            field: f.field,
            excerpt: clause,
          });
        }
      }
    }
  }
}

/** "+150 %" på 2 → 5 klick låter stort men är brus. */
function checkSmallBasePercentages(ctx: Ctx): void {
  const m = ctx.vm.metrics;
  for (const fam of FAMILIES) {
    if (fam.key === "position") continue;
    const t = m[fam.key];
    if (t.previous == null || t.previous >= 20 || t.deltaPct == null) continue;
    const pct = Math.round(Math.abs(t.deltaPct));
    if (pct < 50) continue;
    for (const f of ctx.fields) {
      for (const clause of clauses(f.text)) {
        if (!fam.keyword.test(clause)) continue;
        const pctRe = new RegExp(`\\b${pct}\\s?(%|procent)`);
        if (
          pctRe.test(clause) ||
          /fördubbl|tredubbl|mer än dubbl/i.test(clause)
        ) {
          push(ctx, {
            code: "small_base_percentage",
            severity: "major",
            message: `Procent på ett litet tal (${t.previous} → ${t.current}) låter större än det är — skriv hellre "från ${t.previous} till ${t.current}".`,
            field: f.field,
            excerpt: clause,
          });
        }
      }
    }
  }
}

/** Saknade mätvärden ska aldrig se ut som noll. */
function checkUnknownAsZero(ctx: Ctx): void {
  const m = ctx.vm.metrics;
  const rules: Array<{
    trend: MetricTrend | undefined;
    re: RegExp;
    label: string;
  }> = [
    {
      trend: m.inquiries,
      re: /\b(0|noll|inga)\s+(nya\s+)?förfrågningar/i,
      label: "förfrågningar",
    },
    {
      trend: m.calls,
      re: /\b(0|noll|inga)\s+(nya\s+)?samtal/i,
      label: "samtal",
    },
    {
      trend: m.reviews_count,
      re: /\b(0|noll|inga)\s+(nya\s+)?(recensioner|omdömen)/i,
      label: "recensioner",
    },
    { trend: m.clicks, re: /\b(0|noll|inga)\s+klick/i, label: "klick" },
  ];
  for (const rule of rules) {
    if (rule.trend?.current != null) continue;
    for (const f of ctx.fields) {
      const hit = f.text.match(rule.re);
      if (hit) {
        push(ctx, {
          code: "unknown_as_zero",
          severity: "blocker",
          message: `Antalet ${rule.label} är inte uppmätt, men texten låter som att det är noll.`,
          field: f.field,
          excerpt: excerptAround(f.text, hit.index ?? 0, hit[0].length),
        });
      }
    }
  }
  const noSearchData =
    m.clicks.current == null && m.impressions.current == null;
  if (noSearchData) {
    for (const f of ctx.fields) {
      const hit = f.text.match(/\d[\d\s]*\s+(klick|visningar)/i);
      if (hit) {
        push(ctx, {
          code: "mentions_missing_data",
          severity: "blocker",
          message:
            "Texten anger klick/visningar fast sökdata saknas den här månaden.",
          field: f.field,
          excerpt: excerptAround(f.text, hit.index ?? 0, hit[0].length),
        });
      }
    }
  }
}

const MONTHS_SV = [
  "januari",
  "februari",
  "mars",
  "april",
  "maj",
  "juni",
  "juli",
  "augusti",
  "september",
  "oktober",
  "november",
  "december",
];

function monthsBetween(startISO: string, endISO: string): Set<string> {
  const out = new Set<string>();
  const [sy, sm] = startISO.split("-").map(Number);
  const [ey, em] = endISO.split("-").map(Number);
  let y = sy;
  let mo = sm;
  for (
    let guard = 0;
    guard < 36 && (y < ey || (y === ey && mo <= em));
    guard++
  ) {
    out.add(MONTHS_SV[mo - 1]);
    mo += 1;
    if (mo > 12) {
      mo = 1;
      y += 1;
    }
  }
  return out;
}

function checkPeriod(
  ctx: Ctx,
  expected: ReportQualityInput["expectedPeriod"],
): void {
  const vm = ctx.vm;
  if (
    expected &&
    (vm.period.start !== expected.start || vm.period.end !== expected.end)
  ) {
    push(ctx, {
      code: "wrong_period",
      severity: "blocker",
      message: `Underlaget gäller ${vm.period.start}–${vm.period.end}, men rapporten avser ${expected.start}–${expected.end}.`,
    });
  }
  if (vm.periodCoverage && !vm.periodCoverage.complete) {
    push(ctx, {
      code: "incomplete_period",
      severity: "blocker",
      message: `Bara ${vm.periodCoverage.monthsFound} av ${vm.periodCoverage.monthsRequested} månader har mätdata — siffrorna täcker inte hela perioden.`,
    });
  }
  const allowed = monthsBetween(vm.period.start, vm.period.end);
  // Föregående månad får nämnas som jämförelse ("jämfört med oktober").
  const [y, mo] = vm.period.start.split("-").map(Number);
  const prev = mo === 1 ? { y: y - 1, m: 12 } : { y, m: mo - 1 };
  allowed.add(MONTHS_SV[prev.m - 1]);
  // Månaden efter perioden får nämnas i nästa steg ("i december").
  const [, endMonth] = vm.period.end.split("-").map(Number);
  allowed.add(MONTHS_SV[endMonth % 12]);
  if (vm.comparisonPeriod) {
    monthsBetween(vm.comparisonPeriod.start, vm.comparisonPeriod.end).forEach(
      (mn) => allowed.add(mn),
    );
  }
  const years = new Set(periodYears(vm).concat(prev.y));
  const monthRe = new RegExp(`\\b(${MONTHS_SV.join("|")})\\b`, "gi");
  for (const f of ctx.fields) {
    for (const hit of f.text.matchAll(monthRe)) {
      if (!allowed.has(hit[1].toLowerCase())) {
        push(ctx, {
          code: "wrong_period",
          severity: "blocker",
          message: `Texten nämner ${hit[1]}, som inte ingår i rapportperioden ${vm.period.label}.`,
          field: f.field,
          excerpt: excerptAround(f.text, hit.index ?? 0, hit[0].length),
        });
      }
    }
    for (const hit of f.text.matchAll(/\b(20\d{2})\b/g)) {
      if (!years.has(Number(hit[1]))) {
        push(ctx, {
          code: "wrong_period",
          severity: "blocker",
          message: `Årtalet ${hit[1]} stämmer inte med rapportperioden.`,
          field: f.field,
          excerpt: excerptAround(f.text, hit.index ?? 0, hit[0].length),
        });
      }
    }
    const rolling = f.text.match(
      /senaste (28|30|7|90) dag(ar|arna)|den här veckan|förra veckan/i,
    );
    if (rolling) {
      push(ctx, {
        code: "wrong_period",
        severity: "major",
        message: `"${rolling[0]}" stämmer inte med en kalendermånadsrapport.`,
        field: f.field,
        excerpt: excerptAround(f.text, rolling.index ?? 0, rolling[0].length),
      });
    }
  }
}

const MISSING_PROFILE_CLAIM =
  /(ingen|saknar|inte har|utan)\s+(en\s+)?(aktiv\s+)?google[- ]?(business|företags)?[- ]?profil|syns\s+(ännu\s+)?inte\s+på\s+google\s+maps|(etablera|komplettera med|skaffa)\s+(en\s+|er\s+)?(aktiv\s+)?google[- ]business[- ]profil/i;

function checkBusinessProfileContradiction(ctx: Ctx): void {
  const reviews = ctx.vm.metrics.reviews_count.current;
  const hasMissingFinding = (ctx.vm.recommendations ?? []).some(
    (r) => r.key === "missing_business_profile",
  );
  // Har vi ett recensionsantal finns profilen — då får texten inte påstå motsatsen.
  if (reviews == null || hasMissingFinding) return;
  for (const f of ctx.fields) {
    const hit = f.text.match(MISSING_PROFILE_CLAIM);
    if (hit) {
      push(ctx, {
        code: "contradicts_data",
        severity: "blocker",
        message: `Texten antyder att Google-profilen saknas, men kunden har en profil med ${reviews} recension${reviews === 1 ? "" : "er"}.`,
        field: f.field,
        excerpt: excerptAround(f.text, hit.index ?? 0, hit[0].length),
      });
    }
  }
}

function checkPhraseRules(
  ctx: Ctx,
  rules: PhraseRule[],
  code: string,
  severity: QualitySeverity,
  messagePrefix: string,
): void {
  for (const rule of rules) {
    for (const f of ctx.fields) {
      const hit = f.text.match(rule.pattern);
      if (hit) {
        push(ctx, {
          code,
          severity,
          message: `${messagePrefix}: ${rule.label}`,
          field: f.field,
          excerpt: excerptAround(f.text, hit.index ?? 0, hit[0].length),
        });
      }
    }
  }
}

function shingles(text: string, n = 6): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\d\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i + n <= words.length; i++) {
    out.add(words.slice(i, i + n).join(" "));
  }
  return out;
}

function checkRepetition(
  ctx: Ctx,
  previous: ReportAiContent | null | undefined,
): void {
  const steps = (ctx.ai.action_plan ?? []).map((a) => a.next_step ?? "");
  const openings = steps.map((s) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\s]/gu, "")
      .split(/\s+/)
      .slice(0, 3)
      .join(" "),
  );
  const seen = new Map<string, number>();
  openings.forEach((o) => o && seen.set(o, (seen.get(o) ?? 0) + 1));
  for (const [opening, count] of seen) {
    if (count >= 2) {
      push(ctx, {
        code: "repetition",
        severity: "major",
        message: `${count} av nästa-stegen börjar likadant ("${opening} …") — varje steg bör vara eget.`,
        field: "action_plan",
      });
    }
  }
  // Samma formulering (6 ord i rad) i två olika fält.
  const fieldShingles = ctx.fields.map((f) => ({
    field: f.field,
    set: shingles(f.text),
  }));
  const reported = new Set<string>();
  for (let i = 0; i < fieldShingles.length; i++) {
    for (let j = i + 1; j < fieldShingles.length; j++) {
      const shared = [...fieldShingles[i].set].find((s) =>
        fieldShingles[j].set.has(s),
      );
      if (shared && !reported.has(shared)) {
        reported.add(shared);
        push(ctx, {
          code: "repetition",
          severity: "major",
          message: `Samma formulering upprepas i ${fieldShingles[i].field} och ${fieldShingles[j].field}.`,
          excerpt: shared,
        });
      }
    }
  }
  if (previous) {
    const prevAll = shingles(
      collectFields(previous)
        .map((f) => f.text)
        .join(" "),
      8,
    );
    const cur = shingles(ctx.fields.map((f) => f.text).join(" "), 8);
    const overlap = [...cur].filter((s) => prevAll.has(s)).length;
    const ratio = cur.size > 0 ? overlap / cur.size : 0;
    if (ratio >= 0.25) {
      push(ctx, {
        code: "same_as_last_month",
        severity: "major",
        message: `${Math.round(ratio * 100)} % av texten är ordagrant samma som förra månadens rapport.`,
      });
    } else if (
      previous.recommended_service &&
      previous.recommended_service === ctx.ai.recommended_service
    ) {
      push(ctx, {
        code: "same_recommendation",
        severity: "minor",
        message: `Samma huvudrekommendation som förra månaden (${previous.recommended_service}) — överväg att lyfta något nytt eller visa vad som hänt sedan sist.`,
      });
    }
  }
}

function checkLengths(ctx: Ctx): void {
  const limits: Record<string, number> = {
    greeting: LENGTH_LIMITS.greeting,
    summary: LENGTH_LIMITS.summary,
    recommended_action: LENGTH_LIMITS.recommended_action,
    upsell_pitch: LENGTH_LIMITS.upsell_pitch,
  };
  for (const f of ctx.fields) {
    const limit = limits[f.field] ?? LENGTH_LIMITS.actionField;
    if (f.text.length > limit) {
      push(ctx, {
        code: "too_long",
        severity: "major",
        message: `${f.field} är ${f.text.length} tecken (max ${limit}). Korta ner — kunden läser på mobilen.`,
        field: f.field,
      });
    }
  }
  const summarySentences = sentences(ctx.ai.summary ?? "").length;
  if (summarySentences > LENGTH_LIMITS.summarySentences) {
    push(ctx, {
      code: "too_long",
      severity: "minor",
      message: `Sammanfattningen har ${summarySentences} meningar — håll den till två.`,
      field: "summary",
    });
  }
  const total = ctx.fields.reduce((sum, f) => sum + f.text.length, 0);
  if (total > LENGTH_LIMITS.total) {
    push(ctx, {
      code: "too_long",
      severity: "major",
      message: `Texten är totalt ${total} tecken (max ${LENGTH_LIMITS.total}).`,
    });
  }
}

function checkDataLinkedRecommendation(ctx: Ctx): void {
  const plan = ctx.ai.action_plan ?? [];
  if (plan.length === 0) return;
  const allowed = collectAllowedNumbers(ctx.vm);
  // Generiska konstanter (1–10, 100 …) räknas inte som datakoppling.
  const generic = new Set(GENERIC_ALLOWED.flatMap(normalizeNumberKey));
  const queries = [
    ...(ctx.vm.metrics.topQueries ?? []).map((q) => q.query),
    ...(ctx.vm.metrics.keywordOpportunities ?? []).map((q) => q.query),
    ...(ctx.vm.metrics.opportunities ?? []).map((q) => q.query),
  ].map((q) => q.toLowerCase());
  const linked = plan.some((item) => {
    const text = `${item.what_we_see} ${item.what_it_means}`;
    const hasNumber = extractNumbers(text).some((n) =>
      normalizeNumberKey(n.value).some(
        (k) => allowed.has(k) && !generic.has(k),
      ),
    );
    const hasQuery = queries.some(
      (q) => q.length > 3 && text.toLowerCase().includes(q),
    );
    return hasNumber || hasQuery;
  });
  if (!linked) {
    push(ctx, {
      code: "no_data_link",
      severity: "major",
      message:
        "Ingen åtgärd hänvisar till en siffra eller ett sökord ur kundens data — rekommendationerna blir generiska.",
      field: "action_plan",
    });
  }
  const validKeys = new Set([
    ...(ctx.vm.recommendations ?? []).map((r) => r.key),
    "fortsatt_forbattring",
    "selected_recommended_service",
  ]);
  for (const [i, item] of plan.entries()) {
    if (!validKeys.has(item.key)) {
      push(ctx, {
        code: "action_key_mismatch",
        severity: "major",
        message: `Åtgärd ${i + 1} (${item.key}) hör inte till någon av månadens iakttagelser.`,
        field: `action_plan[${i}].key`,
      });
    }
  }
}

function checkCallToAction(ctx: Ctx): void {
  const first = ctx.ai.action_plan?.[0]?.next_step ?? "";
  const closing = `${first} ${ctx.ai.recommended_action ?? ""}`;
  if (!closing.includes("?")) {
    push(ctx, {
      code: "no_question_cta",
      severity: "major",
      message:
        'Nästa steg är ingen fråga. Avsluta med en vänlig fråga till kunden (t.ex. "Vill ni att vi tittar på det i december?").',
      field: "action_plan[0].next_step",
    });
  }
}

function checkGreetingAndRecipient(
  ctx: Ctx,
  recipientEmail: string | null | undefined,
  recipientName: string | null | undefined,
): void {
  if (!recipientEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(recipientEmail)) {
    push(ctx, {
      code: "missing_recipient",
      severity: "blocker",
      message:
        "Ingen giltig mottagaradress — lägg till en kontakt med e-post på kunden.",
    });
  }
  const first = recipientName?.trim().split(/\s+/)[0];
  if (first && !(ctx.ai.greeting ?? "").includes(first)) {
    push(ctx, {
      code: "impersonal_greeting",
      severity: "minor",
      message: `Hälsningen använder inte kontaktpersonens namn (${first}).`,
      field: "greeting",
    });
  }
  if (!first) {
    push(ctx, {
      code: "impersonal_greeting",
      severity: "minor",
      message: 'Ingen kontaktperson — hälsningen blir bara "Hej,".',
      field: "greeting",
    });
  }
}

function checkLanguage(ctx: Ctx): void {
  const companyWords = new Set(
    ctx.vm.companyName
      .toLowerCase()
      .split(/[^\p{L}\d]+/u)
      .filter(Boolean),
  );
  for (const f of ctx.fields) {
    const jargon = f.text.match(JARGON_PATTERN);
    if (jargon) {
      push(ctx, {
        code: "jargon",
        severity: "minor",
        message: `Teknisk förkortning eller engelskt ord: "${jargon[0]}".`,
        field: f.field,
        excerpt: excerptAround(f.text, jargon.index ?? 0, jargon[0].length),
      });
    }
    const dot = f.text.match(/(?<![\d.])\d+\.\d+(?![\d.])/);
    if (dot) {
      push(ctx, {
        code: "decimal_point",
        severity: "minor",
        message: `Decimalpunkt i stället för komma: "${dot[0]}".`,
        field: f.field,
        excerpt: excerptAround(f.text, dot.index ?? 0, dot[0].length),
      });
    }
    for (const word of f.text.split(/[^\p{L}]+/u)) {
      const lower = word.toLowerCase();
      if (
        lower.length > 2 &&
        /(\p{L})\1\1/u.test(lower) &&
        !companyWords.has(lower)
      ) {
        push(ctx, {
          code: "spelling",
          severity: "minor",
          message: `Trolig felstavning: "${word}".`,
          field: f.field,
        });
      }
    }
    const doubled = f.text.match(/\b(\p{L}{2,})\s+\1\b/iu);
    if (doubled) {
      push(ctx, {
        code: "spelling",
        severity: "minor",
        message: `Dubbelt ord: "${doubled[0]}".`,
        field: f.field,
      });
    }
  }
}

function checkHtml(ctx: Ctx, html: string | null | undefined): void {
  if (!html) return;
  const text = html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  const hit = text.match(/\b(undefined|NaN|null|Infinity)\b|\[object Object\]/);
  if (hit) {
    push(ctx, {
      code: "broken_template",
      severity: "blocker",
      message: `Mejlet visar "${hit[0]}" — mallen fick ett tomt värde.`,
      excerpt: excerptAround(text, hit.index ?? 0, hit[0].length),
    });
  }
}

// --- Publikt API ------------------------------------------------------------

function dedupe(issues: QualityIssue[]): QualityIssue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const key = `${i.code}|${i.field ?? ""}|${i.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function scoreIssues(issues: QualityIssue[]): number {
  const penalty = issues.reduce((sum, i) => sum + PENALTY[i.severity], 0);
  return Math.max(0, 100 - penalty);
}

export function evaluateReportQuality(
  input: ReportQualityInput,
): ReportQualityResult {
  const now = (input.now ?? new Date()).toISOString();
  const issues: QualityIssue[] = [];
  if (!input.aiContent || !input.viewModel) {
    issues.push({
      code: "missing_content",
      severity: "blocker",
      message: "Rapporten saknar text eller underlag — generera om utkastet.",
    });
    return finalize(issues, now);
  }
  const fields = collectFields(input.aiContent);
  const ctx: Ctx = {
    ai: input.aiContent,
    vm: input.viewModel,
    pres: input.presentation ?? input.viewModel.presentation ?? null,
    fields,
    issues,
  };

  if (input.usedFallback) {
    push(ctx, {
      code: "ai_fallback",
      severity: "blocker",
      message:
        "AI-texten kunde inte skapas och en generisk reservtext används.",
    });
  }
  checkGreetingAndRecipient(ctx, input.recipientEmail, input.recipientName);
  checkEmptySections(ctx);
  checkPeriod(ctx, input.expectedPeriod);
  checkUnsupportedNumbers(ctx);
  checkHiddenMetricLeaks(ctx);
  checkDirectionClaims(ctx);
  checkSmallBasePercentages(ctx);
  checkUnknownAsZero(ctx);
  checkBusinessProfileContradiction(ctx);
  checkPhraseRules(
    ctx,
    INSTRUCTION_PHRASES,
    "instruction_tone",
    "major",
    "Instruktion i stället för en vänlig fråga",
  );
  checkPhraseRules(
    ctx,
    OVERCLAIM_PHRASES,
    "overclaim",
    "major",
    "Överdrift eller löfte",
  );
  checkPhraseRules(ctx, CLICHE_PHRASES, "cliche", "minor", "Klyscha");
  checkPhraseRules(ctx, NEGATIVE_WORDS, "negative_word", "minor", "Bristord");
  checkRepetition(ctx, input.previousAiContent);
  checkLengths(ctx);
  checkDataLinkedRecommendation(ctx);
  checkCallToAction(ctx);
  checkLanguage(ctx);
  checkHtml(ctx, input.html);
  return finalize(issues, now);
}

const SEVERITY_ORDER: Record<QualitySeverity, number> = {
  blocker: 0,
  major: 1,
  minor: 2,
};

function finalize(
  rawIssues: QualityIssue[],
  checkedAt: string,
): ReportQualityResult {
  const issues = dedupe(rawIssues).sort(
    (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity],
  );
  const score = scoreIssues(issues);
  const blockers = issues.filter((i) => i.severity === "blocker").length;
  return {
    version: QUALITY_GATE_VERSION,
    score,
    passed: blockers === 0 && score >= QUALITY_PASS_SCORE,
    blockers,
    issues,
    checked_at: checkedAt,
  };
}
