/**
 * Skriver en statusrad i mc_job_heartbeats så att driftvakten (Mission
 * Controls System-panel) och CRM:ets statusrad ser om en Google-koppling
 * fungerar. Kastar aldrig: en misslyckad statusrad får inte fälla jobbet,
 * men felet loggas (utan hemligheter).
 */

export type HeartbeatStatus = "ok" | "failed";

type InsertResult = { error: { message: string } | null };
type HeartbeatClient = {
  from: (table: string) => {
    insert: (row: Record<string, unknown>) => PromiseLike<InsertResult>;
  };
};

export async function recordJobHeartbeat(
  client: HeartbeatClient,
  entry: {
    job: string;
    status: HeartbeatStatus;
    startedAt: string;
    message: string;
    meta?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    const { error } = await client.from("mc_job_heartbeats").insert({
      job: entry.job,
      status: entry.status,
      started_at: entry.startedAt,
      finished_at: new Date().toISOString(),
      message: entry.message.slice(0, 500),
      meta: entry.meta ?? {},
    });
    if (error) {
      console.error(
        `${entry.job}: statusrad kunde inte sparas:`,
        error.message,
      );
    }
  } catch (error) {
    console.error(
      `${entry.job}: statusrad kunde inte sparas:`,
      error instanceof Error ? error.message : "okänt fel",
    );
  }
}
