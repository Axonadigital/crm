import { Badge } from "@/components/ui/badge";
import { ShieldAlert, ShieldCheck } from "lucide-react";

import type { ReportQualityIssue, ReportQualityResult } from "../types";

/** Rapportens fältnamn → det Rasmus ser i formuläret ovanför. */
const FIELD_LABELS: Record<string, string> = {
  greeting: "Hälsning",
  summary: "Sammanfattning",
  recommended_action: "Rekommenderad åtgärd",
  upsell_pitch: "Motivering",
  action_plan: "Åtgärdsplan",
};

const ACTION_FIELD_LABELS: Record<string, string> = {
  what_we_see: "vad vi ser",
  what_it_means: "vad det betyder",
  how_we_help: "så löser vi det",
  next_step: "nästa steg",
  key: "nyckel",
};

function fieldLabel(field: string | undefined): string | null {
  if (!field) return null;
  const action = field.match(/^action_plan\[(\d+)\]\.(\w+)$/);
  if (action) {
    const label = ACTION_FIELD_LABELS[action[2]] ?? action[2];
    return `Åtgärd ${Number(action[1]) + 1}, ${label}`;
  }
  return FIELD_LABELS[field] ?? field;
}

const SEVERITY_STYLE: Record<
  ReportQualityIssue["severity"],
  { label: string; className: string }
> = {
  blocker: {
    label: "Stoppar",
    className: "border-destructive/40 bg-destructive/10 text-destructive",
  },
  major: {
    label: "Bör rättas",
    className: "border-amber-300 bg-amber-50 text-amber-900",
  },
  minor: {
    label: "Småsak",
    className: "border-slate-200 bg-slate-50 text-slate-700",
  },
};

type Props = {
  quality: ReportQualityResult | null | undefined;
  /** Sant när texten ändrats i formuläret men inte granskats om. */
  isDirty?: boolean;
};

/**
 * Visar kvalitetsgrindens poäng och brister i godkännandevyn, så Rasmus ser
 * VARFÖR en rapport behöver ändras innan den skickas.
 */
export function ReportQualityPanel({ quality, isDirty = false }: Props) {
  if (!quality) {
    return (
      <div className="rounded-lg border bg-muted/30 p-3 text-sm text-muted-foreground">
        Rapporten är inte kvalitetsgranskad (skapad före grinden). Klicka
        "Uppdatera förhandsvisning" för att granska den.
      </div>
    );
  }

  const passed = quality.passed;
  return (
    <div
      className={`grid gap-3 rounded-lg border p-3 text-sm ${
        passed
          ? "border-emerald-200 bg-emerald-50/60"
          : "border-amber-200 bg-amber-50/60"
      }`}
      data-testid="report-quality-panel"
    >
      <div className="flex flex-wrap items-center gap-2">
        {passed ? (
          <ShieldCheck className="h-4 w-4 text-emerald-700" />
        ) : (
          <ShieldAlert className="h-4 w-4 text-amber-700" />
        )}
        <span className="font-medium">Kvalitet {quality.score}/100</span>
        <Badge variant={passed ? "outline" : "destructive"}>
          {passed
            ? "Klarar grinden"
            : quality.blockers > 0
              ? `${quality.blockers} stoppar utskick`
              : "Under 80 poäng"}
        </Badge>
      </div>
      {isDirty ? (
        <p className="text-xs text-muted-foreground">
          Du har ändrat texten — klicka "Uppdatera förhandsvisning" för att
          granska om.
        </p>
      ) : null}
      {quality.issues.length > 0 ? (
        <ul className="grid gap-2">
          {quality.issues.map((issue, index) => {
            const style = SEVERITY_STYLE[issue.severity];
            const where = fieldLabel(issue.field);
            return (
              <li
                key={`${issue.code}-${issue.field ?? ""}-${index}`}
                className={`rounded-md border px-2.5 py-2 ${style.className}`}
              >
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wide">
                    {style.label}
                  </span>
                  {where ? (
                    <span className="text-xs opacity-80">{where}</span>
                  ) : null}
                </div>
                <p className="mt-0.5 break-words">{issue.message}</p>
                {issue.excerpt ? (
                  <p className="mt-1 break-words text-xs italic opacity-80">
                    "{issue.excerpt}"
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-muted-foreground">Inga brister hittades.</p>
      )}
    </div>
  );
}
