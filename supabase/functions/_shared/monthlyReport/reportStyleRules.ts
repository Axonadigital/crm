/**
 * Stilregler för månadsrapportens kundtext — EN källa för både AI-prompten
 * (buildReportPrompt.ts) och kvalitetsgrinden (reportQualityGate.ts).
 *
 * Varför delad: om prompten förbjuder en fras men grinden inte vet om den (eller
 * tvärtom) glider de isär och Rasmus får rapporter som "klarar grinden" men
 * ändå låter som AI. Listorna kommer från granskningen av november-utkasten
 * 2026 (32 st) och från feedback_kundmejl_ton (avsluta med en vänlig fråga,
 * aldrig en instruktion).
 */

export type PhraseRule = {
  /** Regex (case-insensitive) som matchar frasen. */
  pattern: RegExp;
  /** Vad som visas i CRM:t som förklaring. */
  label: string;
};

/** Klyschor som gör texten generisk ("AI-ton"). Minor per träff. */
export const CLICHE_PHRASES: PhraseRule[] = [
  { pattern: /riktigt fin/i, label: '"riktigt fin"' },
  { pattern: /naturlig[at]? nästa/i, label: '"naturliga nästa steg"' },
  { pattern: /i rätt riktning/i, label: '"i rätt riktning"' },
  { pattern: /tydligt kvitto/i, label: '"tydligt kvitto"' },
  { pattern: /styrkeläge/i, label: '"styrkeläge"' },
  { pattern: /skjuts/i, label: '"skjuts"' },
  { pattern: /kliv framåt/i, label: '"kliv framåt"' },
  { pattern: /blixtsnabb/i, label: '"blixtsnabbt"' },
  { pattern: /nästa nivå/i, label: '"nästa nivå"' },
  { pattern: /spännande/i, label: '"spännande"' },
  { pattern: /på allvar/i, label: '"på allvar"' },
  { pattern: /fullt genomslag/i, label: '"fullt genomslag"' },
];

/** Överdrifter och löften vi inte kan stå för. Major per träff. */
export const OVERCLAIM_PHRASES: PhraseRule[] = [
  { pattern: /mångdubbla/i, label: '"mångdubbla"' },
  { pattern: /garanter/i, label: "garanti/löfte" },
  { pattern: /per krona/i, label: '"per krona" (prisprat)' },
  { pattern: /direkt effekt/i, label: '"direkt effekt"' },
  { pattern: /snabbaste (vägen|sättet)/i, label: '"snabbaste vägen"' },
  { pattern: /enskilt mest effektiva/i, label: '"enskilt mest effektiva"' },
  { pattern: /svårt att slå/i, label: '"svårt att slå"' },
  { pattern: /ett enda extra/i, label: '"utan ett enda extra …"' },
];

/**
 * Instruktioner i stället för vänliga frågor (feedback_kundmejl_ton). Major
 * per träff — det är det Rasmus reagerat starkast på.
 */
export const INSTRUCTION_PHRASES: PhraseRule[] = [
  { pattern: /hör av er/i, label: '"Hör av er …"' },
  { pattern: /hör av dig/i, label: '"Hör av dig …"' },
  { pattern: /kontakta oss/i, label: '"Kontakta oss …"' },
  { pattern: /svara bara/i, label: '"svara bara"' },
  { pattern: /det räcker med/i, label: '"det räcker med"' },
];

/** Bristord som prompten redan förbjuder. Minor per träff. */
export const NEGATIVE_WORDS: PhraseRule[] = [
  { pattern: /\bsaknar\b/i, label: '"saknar"' },
  { pattern: /\bmissar\b/i, label: '"missar"' },
  { pattern: /\bproblem\b/i, label: '"problem"' },
  { pattern: /\bbrist(er)?\b/i, label: '"brist"' },
  { pattern: /\bmåste\b/i, label: '"måste"' },
];

/** Tekniska förkortningar och engelska ord kunden inte ska behöva kunna. */
export const JARGON_PATTERN =
  /\b(CTR|LCP|CWV|SERP|INP|CLS|KPI|H1|traffic|ranking|performance|insights|leads|boost)\b/;

/** Längdgränser (tecken) per fält — kort är en kvalitet i sig. */
export const LENGTH_LIMITS = {
  greeting: 40,
  summary: 420,
  recommended_action: 300,
  upsell_pitch: 320,
  actionField: 260,
  total: 2400,
  summarySentences: 3,
} as const;

/** Svensk siffra med decimalkomma, t.ex. 2.8 → "2,8". */
export function formatSv(value: number, decimals = 1): string {
  return value.toLocaleString("sv-SE", {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  });
}

/** Prompt-text som listar förbjudna fraser (samma listor som grinden). */
export function describeBannedPhrasesForPrompt(): string {
  const strip = (rules: PhraseRule[]) =>
    rules.map((r) => r.label.replace(/"/g, "")).join(", ");
  return [
    `- Klyschor (skriv dem aldrig): ${strip(CLICHE_PHRASES)}.`,
    `- Överdrifter och löften (skriv dem aldrig): ${strip(OVERCLAIM_PHRASES)}.`,
    `- Instruktioner till kunden (skriv dem aldrig): ${strip(INSTRUCTION_PHRASES)}.`,
    `- Bristord: ${strip(NEGATIVE_WORDS)}.`,
  ].join("\n");
}
