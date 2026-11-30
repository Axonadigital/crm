import type { MonthlyReport } from "../types";

type ReportPeriodFields = Pick<
  MonthlyReport,
  "period" | "data_period_start" | "data_period_end"
>;

const MONTH_YEAR = new Intl.DateTimeFormat("sv-SE", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const MONTH_ONLY = new Intl.DateTimeFormat("sv-SE", {
  month: "long",
  timeZone: "UTC",
});

const asDate = (value: string) => new Date(`${value}T00:00:00Z`);

/**
 * Sant om rapporten gäller EXAKT perioden start–end.
 *
 * `monthly_reports.period` är startmånaden, även för flermånadsrapporter —
 * en juni–juli-rapport har period 2026-06-01 men juli-siffror. Att matcha
 * på `period` gav julibuggen (B05). Matcha därför på hela perioden;
 * äldre rapporter utan data_period räknas som en kalendermånad.
 */
export function isReportForPeriod(
  report: ReportPeriodFields,
  start: string,
  end: string,
): boolean {
  if (report.data_period_start && report.data_period_end) {
    return report.data_period_start === start && report.data_period_end === end;
  }
  return report.period === start && start.slice(0, 7) === end.slice(0, 7);
}

/** "juni 2026", "juni–juli 2026" eller "november 2025–januari 2026". */
export function reportPeriodLabel(report: ReportPeriodFields): string {
  const start = report.data_period_start ?? report.period;
  const end = report.data_period_end ?? start;
  if (start.slice(0, 7) === end.slice(0, 7)) {
    return MONTH_YEAR.format(asDate(start));
  }
  if (start.slice(0, 4) === end.slice(0, 4)) {
    return `${MONTH_ONLY.format(asDate(start))}–${MONTH_YEAR.format(asDate(end))}`;
  }
  return `${MONTH_YEAR.format(asDate(start))}–${MONTH_YEAR.format(asDate(end))}`;
}
