import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { supabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { corsHeaders, OptionsMiddleware } from "../_shared/cors.ts";
import { createErrorResponse } from "../_shared/utils.ts";
import { AuthMiddleware, UserMiddleware } from "../_shared/authentication.ts";
import {
  calendarConfigFromEnv,
  GoogleCalendarClient,
  syncedState,
  syncStateFromError,
  type GoogleSyncState,
} from "../_shared/googleCalendar.ts";
import { recordJobHeartbeat } from "../_shared/jobHeartbeat.ts";

type CalendarAction = "create" | "update" | "delete" | "health_check";

const VALID_ACTIONS: CalendarAction[] = [
  "create",
  "update",
  "delete",
  "health_check",
];
const VALID_STATUSES = ["scheduled", "completed", "cancelled"] as const;
const VALID_SOURCES = ["crm", "calcom", "google"] as const;
const MAX_TITLE_LENGTH = 500;
const MAX_DESCRIPTION_LENGTH = 5000;
const MAX_ATTENDEES = 100;
const MAX_TIMEZONE_LENGTH = 100;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type CalendarEventPayload = {
  title?: string;
  description?: string | null;
  starts_at?: string;
  ends_at?: string;
  time_zone?: string;
  contact_id?: number | null;
  company_id?: number | null;
  sales_id?: number | null;
  status?: "scheduled" | "completed" | "cancelled";
  source?: "crm" | "calcom" | "google";
  google_event_id?: string | null;
  calcom_event_id?: string | null;
  meeting_provider?: "google_meet";
  meet_link?: string | null;
  attendees?: Array<{ email: string; name?: string }>;
  metadata?: Record<string, unknown> | null;
};

// --- Input Validation ---

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isNullablePositiveInteger(value: unknown): value is number | null {
  return value === null || value === undefined || isPositiveInteger(value);
}

function isValidDatetime(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime());
}

function validatePayload(
  payload: Record<string, unknown>,
  requireDates: boolean,
):
  | { valid: true; data: CalendarEventPayload }
  | { valid: false; error: string } {
  if (payload.title !== undefined && payload.title !== null) {
    if (typeof payload.title !== "string") {
      return { valid: false, error: "title must be a string" };
    }
    if (payload.title.length > MAX_TITLE_LENGTH) {
      return {
        valid: false,
        error: `title must be at most ${MAX_TITLE_LENGTH} characters`,
      };
    }
  }

  if (payload.description !== undefined && payload.description !== null) {
    if (typeof payload.description !== "string") {
      return { valid: false, error: "description must be a string" };
    }
    if (payload.description.length > MAX_DESCRIPTION_LENGTH) {
      return {
        valid: false,
        error: `description must be at most ${MAX_DESCRIPTION_LENGTH} characters`,
      };
    }
  }

  if (requireDates) {
    if (!payload.starts_at || !isValidDatetime(payload.starts_at)) {
      return {
        valid: false,
        error: "starts_at is required and must be a valid ISO datetime",
      };
    }
    if (!payload.ends_at || !isValidDatetime(payload.ends_at)) {
      return {
        valid: false,
        error: "ends_at is required and must be a valid ISO datetime",
      };
    }
    if (
      new Date(payload.starts_at as string) >=
      new Date(payload.ends_at as string)
    ) {
      return { valid: false, error: "starts_at must be before ends_at" };
    }
  } else {
    if (
      payload.starts_at !== undefined &&
      !isValidDatetime(payload.starts_at)
    ) {
      return {
        valid: false,
        error: "starts_at must be a valid ISO datetime",
      };
    }
    if (payload.ends_at !== undefined && !isValidDatetime(payload.ends_at)) {
      return {
        valid: false,
        error: "ends_at must be a valid ISO datetime",
      };
    }
    if (
      payload.starts_at &&
      payload.ends_at &&
      new Date(payload.starts_at as string) >=
        new Date(payload.ends_at as string)
    ) {
      return { valid: false, error: "starts_at must be before ends_at" };
    }
  }

  if (payload.time_zone !== undefined && payload.time_zone !== null) {
    if (
      typeof payload.time_zone !== "string" ||
      payload.time_zone.length > MAX_TIMEZONE_LENGTH
    ) {
      return { valid: false, error: "time_zone must be a valid string" };
    }
  }

  if (!isNullablePositiveInteger(payload.contact_id)) {
    return {
      valid: false,
      error: "contact_id must be a positive integer or null",
    };
  }
  if (!isNullablePositiveInteger(payload.company_id)) {
    return {
      valid: false,
      error: "company_id must be a positive integer or null",
    };
  }
  if (!isNullablePositiveInteger(payload.sales_id)) {
    return {
      valid: false,
      error: "sales_id must be a positive integer or null",
    };
  }

  if (payload.status !== undefined && payload.status !== null) {
    if (
      !(VALID_STATUSES as readonly string[]).includes(payload.status as string)
    ) {
      return {
        valid: false,
        error: `status must be one of: ${VALID_STATUSES.join(", ")}`,
      };
    }
  }

  if (payload.source !== undefined && payload.source !== null) {
    if (
      !(VALID_SOURCES as readonly string[]).includes(payload.source as string)
    ) {
      return {
        valid: false,
        error: `source must be one of: ${VALID_SOURCES.join(", ")}`,
      };
    }
  }

  if (payload.attendees !== undefined && payload.attendees !== null) {
    if (!Array.isArray(payload.attendees)) {
      return { valid: false, error: "attendees must be an array" };
    }
    if (payload.attendees.length > MAX_ATTENDEES) {
      return {
        valid: false,
        error: `attendees must have at most ${MAX_ATTENDEES} entries`,
      };
    }
    for (let i = 0; i < payload.attendees.length; i++) {
      const attendee = payload.attendees[i];
      if (!attendee || typeof attendee !== "object") {
        return { valid: false, error: `attendees[${i}] must be an object` };
      }
      if (
        typeof attendee.email !== "string" ||
        !EMAIL_REGEX.test(attendee.email)
      ) {
        return {
          valid: false,
          error: `attendees[${i}].email must be a valid email address`,
        };
      }
      if (
        attendee.name !== undefined &&
        attendee.name !== null &&
        typeof attendee.name !== "string"
      ) {
        return {
          valid: false,
          error: `attendees[${i}].name must be a string`,
        };
      }
    }
  }

  if (payload.meet_link !== undefined && payload.meet_link !== null) {
    if (typeof payload.meet_link !== "string") {
      return { valid: false, error: "meet_link must be a string" };
    }
  }

  if (payload.metadata !== undefined && payload.metadata !== null) {
    if (
      typeof payload.metadata !== "object" ||
      Array.isArray(payload.metadata)
    ) {
      return { valid: false, error: "metadata must be an object or null" };
    }
  }

  return { valid: true, data: payload as CalendarEventPayload };
}

// --- Google Calendar (CRM → Google, envägs) ---

const JOB_NAME = "calendar_sync";

function normalizeIso(value: string | undefined) {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Invalid datetime: ${value}`);
  }
  return date.toISOString();
}

async function sha256Hex(input: string) {
  const encoded = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Kör en Google-operation och returnerar alltid ett synkläge i stället för
 * att kasta. Varje försök ger en statusrad (heartbeat) så att driftvakten och
 * CRM:ets statusrad ser när hemligheten saknas eller Google nekar.
 */
async function syncToGoogle<T>(
  operation: string,
  run: (client: GoogleCalendarClient) => Promise<T>,
): Promise<{ result: T | null; state: GoogleSyncState }> {
  const startedAt = new Date().toISOString();
  try {
    const client = new GoogleCalendarClient(
      calendarConfigFromEnv((name) => Deno.env.get(name)),
    );
    const result = await run(client);
    await recordJobHeartbeat(supabaseAdmin, {
      job: JOB_NAME,
      status: "ok",
      startedAt,
      message: `Google-kalendern: ${operation} ok`,
      meta: { operation },
    });
    return { result, state: syncedState() };
  } catch (error) {
    const state = syncStateFromError(error);
    console.error(
      `calendar_sync ${operation}: ${state.code}: ${state.message}`,
    );
    await recordJobHeartbeat(supabaseAdmin, {
      job: JOB_NAME,
      status: "failed",
      startedAt,
      message: state.message ?? "Synk mot Google misslyckades",
      meta: { operation, code: state.code },
    });
    return { result: null, state };
  }
}

// --- CRM Calendar Event CRUD ---

async function getSaleIdByUserId(userId: string) {
  const { data, error } = await supabaseAdmin
    .from("sales")
    .select("id")
    .eq("user_id", userId)
    .single();

  if (error || !data?.id) {
    throw new Error("No sale found for current user");
  }

  return data.id as number;
}

async function createCalendarEvent(
  userId: string,
  payload: CalendarEventPayload,
) {
  const saleId = await getSaleIdByUserId(userId);
  const startsAt = normalizeIso(payload.starts_at);
  const endsAt = normalizeIso(payload.ends_at);
  if (!startsAt || !endsAt) {
    throw new Error("Missing starts_at or ends_at");
  }

  const payloadHash = await sha256Hex(
    JSON.stringify({
      title: payload.title,
      starts_at: startsAt,
      ends_at: endsAt,
      attendees: payload.attendees ?? [],
    }),
  );

  const status = payload.status ?? "scheduled";
  const google =
    status === "cancelled"
      ? { result: null, state: null }
      : await syncToGoogle("create", (client) =>
          client.createEvent({
            title: payload.title,
            description: payload.description,
            starts_at: startsAt,
            ends_at: endsAt,
            time_zone: payload.time_zone,
            attendees: payload.attendees,
          }),
        );

  const recordToInsert = {
    title: payload.title ?? "Meeting",
    description: payload.description ?? null,
    starts_at: startsAt,
    ends_at: endsAt,
    time_zone: payload.time_zone ?? "Europe/Stockholm",
    contact_id: payload.contact_id ?? null,
    company_id: payload.company_id ?? null,
    sales_id: payload.sales_id ?? saleId,
    status,
    source: payload.source ?? "crm",
    google_event_id: google.result?.google_event_id ?? null,
    calcom_event_id: payload.calcom_event_id ?? null,
    meeting_provider: payload.meeting_provider ?? "google_meet",
    meet_link: google.result?.meet_link ?? payload.meet_link ?? null,
    attendees: payload.attendees ?? [],
    metadata: {
      ...(payload.metadata ?? {}),
      payload_hash: payloadHash,
      synced_at: new Date().toISOString(),
      ...(google.state ? { google_sync: google.state } : {}),
    },
  };

  const { data, error } = await supabaseAdmin
    .from("calendar_events")
    .insert(recordToInsert)
    .select("*")
    .single();

  if (error || !data) {
    // Mötet finns i Google men inte i CRM:et: ställ in det igen så att det
    // inte blir ett spökmöte i kalendern.
    const orphanId = google.result?.google_event_id;
    if (orphanId) {
      await syncToGoogle("rollback", (client) => client.cancelEvent(orphanId));
    }
    throw new Error(error?.message ?? "Failed to insert calendar event");
  }

  return { data, sync: google.state };
}

async function updateCalendarEvent(
  id: number,
  payload: CalendarEventPayload,
  cancelOnly = false,
) {
  const { data: existing, error: existingError } = await supabaseAdmin
    .from("calendar_events")
    .select("*")
    .eq("id", id)
    .single();

  if (existingError || !existing) {
    throw new Error("Calendar event not found");
  }

  const startsAt = normalizeIso(payload.starts_at) ?? existing.starts_at;
  const endsAt = normalizeIso(payload.ends_at) ?? existing.ends_at;
  const nextStatus = cancelOnly
    ? "cancelled"
    : (payload.status ?? existing.status);

  const payloadHash = await sha256Hex(
    JSON.stringify({
      id,
      title: payload.title ?? existing.title,
      starts_at: startsAt,
      ends_at: endsAt,
      status: nextStatus,
      attendees: payload.attendees ?? existing.attendees ?? [],
    }),
  );

  const googleInput = {
    title: payload.title ?? existing.title,
    description:
      payload.description === undefined
        ? existing.description
        : payload.description,
    starts_at: startsAt,
    ends_at: endsAt,
    time_zone: payload.time_zone ?? existing.time_zone,
    attendees: payload.attendees ?? existing.attendees ?? [],
  };

  const existingGoogleId: string | null = existing.google_event_id ?? null;
  let googleEventId = existingGoogleId;
  let meetLink: string | null = existing.meet_link;
  let syncState: GoogleSyncState | null = null;

  if (existingGoogleId) {
    if (nextStatus === "cancelled") {
      ({ state: syncState } = await syncToGoogle("cancel", (client) =>
        client.cancelEvent(existingGoogleId),
      ));
    } else {
      const update = await syncToGoogle("update", (client) =>
        client.updateEvent(existingGoogleId, googleInput),
      );
      syncState = update.state;
      meetLink = update.result?.meet_link ?? meetLink;
    }
  } else if (nextStatus !== "cancelled") {
    // Mötet skapades när kopplingen inte fungerade: lägg in det i Google nu.
    const created = await syncToGoogle("create", (client) =>
      client.createEvent(googleInput),
    );
    syncState = created.state;
    googleEventId = created.result?.google_event_id ?? null;
    meetLink = created.result?.meet_link ?? meetLink;
  }

  const updateRecord = {
    title: payload.title ?? existing.title,
    description: googleInput.description,
    starts_at: startsAt,
    ends_at: endsAt,
    time_zone: payload.time_zone ?? existing.time_zone ?? "Europe/Stockholm",
    contact_id:
      payload.contact_id === undefined
        ? existing.contact_id
        : payload.contact_id,
    company_id:
      payload.company_id === undefined
        ? existing.company_id
        : payload.company_id,
    status: nextStatus,
    google_event_id: googleEventId,
    meeting_provider: payload.meeting_provider ?? existing.meeting_provider,
    meet_link: payload.meet_link ?? meetLink,
    attendees: payload.attendees ?? existing.attendees ?? [],
    metadata: {
      ...(existing.metadata ?? {}),
      ...(payload.metadata ?? {}),
      payload_hash: payloadHash,
      synced_at: new Date().toISOString(),
      ...(syncState ? { google_sync: syncState } : {}),
    },
    updated_at: new Date().toISOString(),
  };

  const { data, error } = await supabaseAdmin
    .from("calendar_events")
    .update(updateRecord)
    .eq("id", id)
    .select("*")
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? "Failed to update calendar event");
  }

  return { data, sync: syncState };
}

// --- Main Handler ---

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json", ...corsHeaders },
  });
}

Deno.serve(async (req: Request) =>
  OptionsMiddleware(req, async (req) =>
    AuthMiddleware(req, async (req) =>
      UserMiddleware(req, async (req, user) => {
        if (!user) {
          return createErrorResponse(401, "Unauthorized");
        }
        if (req.method !== "POST") {
          return createErrorResponse(405, "Method Not Allowed");
        }

        try {
          let body: Record<string, unknown>;
          try {
            body = await req.json();
          } catch {
            return createErrorResponse(400, "Invalid JSON body");
          }

          if (
            typeof body !== "object" ||
            body === null ||
            Array.isArray(body)
          ) {
            return createErrorResponse(
              400,
              "Request body must be a JSON object",
            );
          }

          const action = body.action;
          if (
            typeof action !== "string" ||
            !(VALID_ACTIONS as readonly string[]).includes(action)
          ) {
            return createErrorResponse(
              400,
              `action must be one of: ${VALID_ACTIONS.join(", ")}`,
            );
          }

          if (action === "health_check") {
            const check = await syncToGoogle("health_check", (client) =>
              client.checkAccess(),
            );
            return jsonResponse({
              sync: check.state,
              calendar: check.result?.calendar ?? null,
            });
          }

          const id = body.id;
          const rawPayload =
            body.data !== undefined && body.data !== null ? body.data : {};

          if (typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
            return createErrorResponse(400, "data must be a JSON object");
          }

          if (action === "create") {
            const validation = validatePayload(
              rawPayload as Record<string, unknown>,
              true,
            );
            if (!validation.valid) {
              return createErrorResponse(400, validation.error);
            }
            return jsonResponse(
              await createCalendarEvent(user.id, validation.data),
            );
          }

          if (action === "update") {
            if (!isPositiveInteger(id)) {
              return createErrorResponse(
                400,
                "id must be a positive integer for update action",
              );
            }
            const validation = validatePayload(
              rawPayload as Record<string, unknown>,
              false,
            );
            if (!validation.valid) {
              return createErrorResponse(400, validation.error);
            }
            return jsonResponse(
              await updateCalendarEvent(id, validation.data, false),
            );
          }

          if (action === "delete") {
            if (!isPositiveInteger(id)) {
              return createErrorResponse(
                400,
                "id must be a positive integer for delete action",
              );
            }
            return jsonResponse(await updateCalendarEvent(id, {}, true));
          }

          return createErrorResponse(400, "Invalid action");
        } catch (error) {
          const message =
            error instanceof Error ? error.message : "Calendar sync failed";
          console.error("calendar_sync error:", message);
          return createErrorResponse(500, message);
        }
      }),
    ),
  ),
);
