/**
 * Gör om analysens findings till prompt-säkra rader.
 *
 * Varför: findings skapas för det interna CRM:t och har titlar som
 * "Snittposition 32,2 i Google", "Prestandapoäng 44/100" och "Saknar H1-rubrik".
 * När de matades rakt in i prompten skrev AI:n ut just de svaga, Axona-ägda
 * talen som presentations-policyn döljer (11 av 32 november-utkast) och
 * använde bristorden prompten förbjuder. Här tas dolda tal bort och titlarna
 * skrivs om till kundvänlig svenska innan de når AI:n.
 */

import type { PresentationPolicy, ReportFinding } from "./types.ts";

/** Findings vars siffror hör till ett mått som policyn kan dölja. */
const HIDDEN_NUMBER_KEYS: Record<string, (p: PresentationPolicy) => boolean> = {
  low_position: (p) => !p.showPositionAbsolute,
  slow_site: (p) => !p.showPerformanceScore,
  improvable_speed: (p) => !p.showPerformanceScore,
  low_seo_score: () => true,
};

/** Kundvänliga omskrivningar av interna titlar (utan bristord och jargong). */
const FRIENDLY_TITLES: Record<string, string> = {
  low_position: "Sajten kan klättra högre i Google",
  slow_site: "Sajten kan bli snabbare på mobilen",
  improvable_speed: "Sajten kan bli snabbare på mobilen",
  low_seo_score: "Grunderna för sökmotorer kan stärkas",
  missing_h1: "Startsidan behöver en tydlig huvudrubrik",
  multiple_h1: "Startsidan har flera huvudrubriker",
  missing_title: "Startsidan behöver en sidtitel",
  missing_meta_description: "Startsidan behöver en kort beskrivning i Google",
  missing_schema_org:
    "Google och AI-sök kan få mer strukturerad information om företaget",
  missing_sitemap: "Google kan få en karta över sajtens sidor",
  missing_og_tags: "Länkar som delas i sociala medier kan få bild och rubrik",
  missing_business_profile: "Företaget finns inte med på Google Maps",
};

function stripNumbers(text: string): string {
  return text
    .replace(/\d+(?:[.,]\d+)?\s*(?:\/\s*100|av 100|sekunder|s\b|%)?/g, "")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function friendlyWording(text: string): string {
  return text
    .replace(/senaste 28 dagarna/gi, "under månaden")
    .replace(/\bSaknar\b/g, "Behöver")
    .replace(/\bsaknar\b/g, "behöver");
}

export function sanitizeFindingForPrompt(
  finding: ReportFinding,
  presentation: PresentationPolicy,
): ReportFinding {
  const hide = HIDDEN_NUMBER_KEYS[finding.key]?.(presentation) ?? false;
  const title = FRIENDLY_TITLES[finding.key] ?? friendlyWording(finding.title);
  const descriptionBase = friendlyWording(finding.description);
  return {
    ...finding,
    title: hide ? stripNumbers(title) : title,
    description: hide ? stripNumbers(descriptionBase) : descriptionBase,
    // Interna säljnotiser ska aldrig nå kundtexten.
    internalNote: undefined,
  };
}

export function sanitizeFindingsForPrompt(
  findings: ReportFinding[],
  presentation: PresentationPolicy,
): ReportFinding[] {
  return findings.map((f) => sanitizeFindingForPrompt(f, presentation));
}
