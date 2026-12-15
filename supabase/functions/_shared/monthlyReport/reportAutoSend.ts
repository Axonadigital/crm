/**
 * Grind för ett FRAMTIDA automatiskt utskick av månadsrapporter.
 *
 * Här finns bara beslutet "får den här rapporten skickas utan människa?" —
 * inget utskick. Själva utskicket ska byggas senare och MÅSTE fråga
 * evaluateAutoSend först.
 *
 * Fail-closed: saknas flaggan, går den inte att läsa, är den inte exakt
 * true, eller saknas ett kvalitetsresultat → inget automatiskt utskick.
 * Manuellt utskick från CRM:t påverkas inte (Rasmus kan alltid skicka själv).
 */

import {
  QUALITY_GATE_VERSION,
  type ReportQualityResult,
} from "./reportQualityGate.ts";

export const AUTO_SEND_FLAG_KEY = "monthly_reports_auto_send";

export type AutoSendCandidate = {
  status: string;
  recipient_email?: string | null;
  quality?: ReportQualityResult | null;
};

export type AutoSendDecision = { allowed: boolean; reasons: string[] };

export function evaluateAutoSend(
  flagEnabled: boolean | null | undefined,
  report: AutoSendCandidate,
): AutoSendDecision {
  const reasons: string[] = [];
  if (flagEnabled !== true) {
    reasons.push(`Flaggan ${AUTO_SEND_FLAG_KEY} är inte påslagen.`);
  }
  if (report.status !== "draft") {
    reasons.push(`Rapporten har status ${report.status}, inte draft.`);
  }
  if (!report.recipient_email) {
    reasons.push("Mottagaradress saknas.");
  }
  const q = report.quality;
  if (!q) {
    reasons.push("Rapporten har inte kvalitetsgranskats.");
  } else {
    if (q.version !== QUALITY_GATE_VERSION) {
      reasons.push(
        "Kvalitetsgranskningen är gjord med en äldre version — granska om.",
      );
    }
    if (!q.passed) {
      reasons.push(
        `Klarar inte kvalitetsgrinden (${q.score}/100, ${q.blockers} blockerande).`,
      );
    }
  }
  return { allowed: reasons.length === 0, reasons };
}

type FlagClient = {
  from: (table: string) => {
    select: (cols: string) => {
      eq: (
        col: string,
        value: string,
      ) => {
        maybeSingle: () => PromiseLike<{
          data: { enabled?: boolean } | null;
          error: unknown;
        }>;
      };
    };
  };
};

/** Läser flaggan fail-closed: alla fel och saknad rad ger false. */
export async function loadAutoSendFlag(supabase: FlagClient): Promise<boolean> {
  try {
    const { data, error } = await supabase
      .from("app_flags")
      .select("enabled")
      .eq("key", AUTO_SEND_FLAG_KEY)
      .maybeSingle();
    if (error || !data) return false;
    return data.enabled === true;
  } catch {
    return false;
  }
}
