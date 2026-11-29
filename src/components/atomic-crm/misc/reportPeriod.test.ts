import { describe, expect, it } from "vitest";

import type { MonthlyReport } from "../types";
import { isReportForPeriod, reportPeriodLabel } from "./reportPeriod";

function report(overrides: Partial<MonthlyReport> = {}): MonthlyReport {
  return {
    id: 1,
    company_id: 1,
    period: "2026-06-01",
    status: "draft",
    selected_upsells: [],
    approval_token: "t",
    created_at: "2026-07-06T06:00:00Z",
    data_period_start: "2026-06-01",
    data_period_end: "2026-06-30",
    ...overrides,
  };
}

// Julibuggen (B05): flermånadsrapporter sparar `period` = STARTMÅNADEN.
// En juni–juli-rapport har alltså period 2026-06-01 men juli-siffror.
const juneJulyReport = report({
  id: 2,
  data_period_start: "2026-06-01",
  data_period_end: "2026-07-31",
  created_at: "2026-08-05T06:00:00Z",
});

describe("isReportForPeriod", () => {
  it("matches a single-month report on its full period", () => {
    expect(isReportForPeriod(report(), "2026-06-01", "2026-06-30")).toBe(true);
  });

  it("rejects a multi-month report that only shares the start month", () => {
    expect(isReportForPeriod(juneJulyReport, "2026-06-01", "2026-06-30")).toBe(
      false,
    );
  });

  it("accepts legacy reports without data period when period is the month", () => {
    const legacy = report({ data_period_start: null, data_period_end: null });
    expect(isReportForPeriod(legacy, "2026-06-01", "2026-06-30")).toBe(true);
    expect(isReportForPeriod(legacy, "2026-07-01", "2026-07-31")).toBe(false);
  });
});

describe("reportPeriodLabel", () => {
  it("labels a single-month report with its month", () => {
    expect(reportPeriodLabel(report())).toBe("juni 2026");
  });

  it("labels a multi-month report with the whole period, not the start month", () => {
    expect(reportPeriodLabel(juneJulyReport)).toBe("juni–juli 2026");
  });

  it("includes both years when the period crosses a year boundary", () => {
    expect(
      reportPeriodLabel(
        report({
          period: "2025-11-01",
          data_period_start: "2025-11-01",
          data_period_end: "2026-01-31",
        }),
      ),
    ).toBe("november 2025–januari 2026");
  });

  it("falls back to period for legacy reports", () => {
    expect(
      reportPeriodLabel(
        report({ data_period_start: null, data_period_end: null }),
      ),
    ).toBe("juni 2026");
  });
});
