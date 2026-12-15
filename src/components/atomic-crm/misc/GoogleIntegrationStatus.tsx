import { useState } from "react";
import { useDataProvider, useGetList } from "ra-core";
import { Button } from "@/components/ui/button";
import type { CrmDataProvider } from "../providers/supabase/dataProvider";

type Heartbeat = {
  id: number;
  job: string;
  status: "ok" | "running" | "failed";
  started_at: string;
  message: string | null;
};

const JOBS = {
  calendar: { job: "calendar_sync", label: "Google-kalendern" },
  sheets: { job: "import_google_sheet_leads", label: "Google Sheets" },
} as const;

export type GoogleIntegrationKind = keyof typeof JOBS;

function formatTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" });
}

/**
 * Statusrad för en Google-koppling: senaste statusraden (heartbeat) som
 * edge-funktionen skrev, plus en knapp som testar nyckel och delning.
 * Samma rader läser driftvakten i Mission Control.
 */
export const GoogleIntegrationStatus = ({
  kind,
}: {
  kind: GoogleIntegrationKind;
}) => {
  const { job, label } = JOBS[kind];
  const dataProvider = useDataProvider() as CrmDataProvider;
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  const { data, refetch, error } = useGetList<Heartbeat>("mc_job_heartbeats", {
    pagination: { page: 1, perPage: 1 },
    sort: { field: "started_at", order: "DESC" },
    filter: { job },
  });
  const latest = data?.[0];

  const runCheck = async () => {
    setChecking(true);
    try {
      setCheckResult(await dataProvider.checkGoogleIntegration(kind));
    } catch (err) {
      setCheckResult({
        ok: false,
        message: err instanceof Error ? err.message : "Kontrollen misslyckades",
      });
    } finally {
      setChecking(false);
      refetch();
    }
  };

  const shown = checkResult
    ? { ok: checkResult.ok, text: checkResult.message, at: null }
    : latest
      ? {
          ok: latest.status !== "failed",
          text: latest.message ?? latest.status,
          at: latest.started_at,
        }
      : null;

  const tone = !shown
    ? "border-border bg-muted/40 text-muted-foreground"
    : shown.ok
      ? "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-100"
      : "border-red-200 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950 dark:text-red-100";

  return (
    <div
      className={`flex flex-col gap-2 rounded-lg border p-3 text-sm sm:flex-row sm:items-center sm:justify-between ${tone}`}
      role="status"
    >
      <div className="min-w-0 break-words">
        <span className="font-medium">{label}: </span>
        {error
          ? "Status kunde inte läsas."
          : shown
            ? `${shown.ok ? "Fungerar" : "Fel"} – ${shown.text}`
            : "Ingen körning registrerad ännu. Testa kopplingen."}
        {shown?.at ? (
          <span className="opacity-70"> ({formatTime(shown.at)})</span>
        ) : null}
      </div>
      <Button
        size="sm"
        variant="outline"
        onClick={runCheck}
        disabled={checking}
        className="shrink-0"
      >
        {checking ? "Testar..." : "Testa kopplingen"}
      </Button>
    </div>
  );
};
