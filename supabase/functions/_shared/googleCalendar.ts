/**
 * Google Calendar-delen av calendar_sync: CRM → Google (envägs).
 *
 * Möten skapas, ändras och ställs in i CRM:et; den här modulen speglar dem
 * till en Google-kalender som är delad med tjänstekontot. Inget läses
 * tillbaka från Google.
 *
 * Inbjudningar och Meet-länkar: ett tjänstekonto får varken bjuda in
 * deltagare eller skapa Meet-möten i eget namn (Google svarar 403
 * "Service accounts cannot invite attendees without Domain-Wide Delegation"
 * resp. 400 "Invalid conference type value"). Därför skickas deltagare och
 * Meet bara när GOOGLE_CALENDAR_IMPERSONATE är satt (tjänstekontot agerar då
 * som den användaren via domänomfattande delegering). Annars skrivs
 * deltagarna in i beskrivningen.
 */

import {
  getServiceAccountAccessToken,
  GoogleIntegrationError,
  googleApiJson,
  loadServiceAccount,
  safeErrorMessage,
  type GoogleErrorCode,
  type ServiceAccount,
  GOOGLE_SERVICE_ACCOUNT_ENV,
} from "./googleServiceAccount.ts";

export const GOOGLE_CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar";
const CALENDAR_API = "https://www.googleapis.com/calendar/v3";
const RESOURCE = "kalendern";

export type CalendarSyncConfig = {
  account: ServiceAccount;
  calendarId: string;
  /** Workspace-användare att agera som (valfritt, kräver delegering). */
  impersonate: string | null;
};

type EnvGetter = (name: string) => string | undefined;

export function calendarConfigFromEnv(get: EnvGetter): CalendarSyncConfig {
  const account = loadServiceAccount(get(GOOGLE_SERVICE_ACCOUNT_ENV));
  const calendarId = get("GOOGLE_CALENDAR_ID")?.trim();
  if (!calendarId) {
    throw new GoogleIntegrationError(
      "not_configured",
      "Google-kalendern är inte konfigurerad: hemligheten GOOGLE_CALENDAR_ID saknas i Supabase.",
    );
  }
  const impersonate = get("GOOGLE_CALENDAR_IMPERSONATE")?.trim() || null;
  return { account, calendarId, impersonate };
}

export type GoogleEventInput = {
  title?: string | null;
  description?: string | null;
  starts_at: string;
  ends_at: string;
  time_zone?: string | null;
  attendees?: Array<{ email: string; name?: string | null }> | null;
};

export function buildGoogleEventBody(
  input: GoogleEventInput,
  options: { canInvite: boolean; withConference: boolean },
) {
  const timeZone = input.time_zone || "Europe/Stockholm";
  const attendees = input.attendees ?? [];
  const baseDescription = input.description ?? "";
  const description =
    !options.canInvite && attendees.length > 0
      ? [
          baseDescription,
          `Deltagare: ${attendees
            .map((a) => (a.name ? `${a.name} <${a.email}>` : a.email))
            .join(", ")}`,
        ]
          .filter(Boolean)
          .join("\n\n")
      : baseDescription;

  return {
    summary: input.title || "CRM-möte",
    description,
    start: { dateTime: input.starts_at, timeZone },
    end: { dateTime: input.ends_at, timeZone },
    ...(options.canInvite
      ? {
          attendees: attendees.map((a) => ({
            email: a.email,
            ...(a.name ? { displayName: a.name } : {}),
          })),
        }
      : {}),
    ...(options.withConference
      ? {
          conferenceData: {
            createRequest: {
              requestId: crypto.randomUUID(),
              conferenceSolutionKey: { type: "hangoutsMeet" },
            },
          },
        }
      : {}),
  };
}

type GoogleEvent = {
  id?: string;
  hangoutLink?: string;
  conferenceData?: {
    entryPoints?: Array<{ entryPointType?: string; uri?: string }>;
  };
};

export function extractMeetLink(event: GoogleEvent | null | undefined) {
  if (event?.hangoutLink) return event.hangoutLink;
  const video = event?.conferenceData?.entryPoints?.find(
    (entry) => entry.entryPointType === "video",
  );
  return video?.uri ?? null;
}

export class GoogleCalendarClient {
  private token: string | null = null;

  constructor(
    private readonly config: CalendarSyncConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private get canInvite() {
    return this.config.impersonate !== null;
  }

  private async accessToken() {
    if (!this.token) {
      this.token = await getServiceAccountAccessToken(
        this.config.account,
        [GOOGLE_CALENDAR_SCOPE],
        {
          subject: this.config.impersonate ?? undefined,
          fetchImpl: this.fetchImpl,
        },
      );
    }
    return this.token;
  }

  private eventsUrl(eventId?: string, query = "") {
    const base = `${CALENDAR_API}/calendars/${encodeURIComponent(this.config.calendarId)}/events`;
    return `${base}${eventId ? `/${encodeURIComponent(eventId)}` : ""}${query}`;
  }

  /** Kontrollerar att nyckeln fungerar och att kalendern är delad. */
  async checkAccess(): Promise<{ calendar: string }> {
    const calendar = await googleApiJson<{ summary?: string }>(
      `${CALENDAR_API}/calendars/${encodeURIComponent(this.config.calendarId)}`,
      { accessToken: await this.accessToken(), fetchImpl: this.fetchImpl },
      RESOURCE,
    );
    return { calendar: calendar.summary ?? this.config.calendarId };
  }

  async createEvent(input: GoogleEventInput) {
    const sendUpdates = this.canInvite ? "&sendUpdates=all" : "";
    const event = await googleApiJson<GoogleEvent>(
      this.eventsUrl(undefined, `?conferenceDataVersion=1${sendUpdates}`),
      {
        method: "POST",
        accessToken: await this.accessToken(),
        fetchImpl: this.fetchImpl,
        body: JSON.stringify(
          buildGoogleEventBody(input, {
            canInvite: this.canInvite,
            withConference: this.canInvite,
          }),
        ),
      },
      RESOURCE,
    );
    if (!event.id) {
      throw new GoogleIntegrationError(
        "google_error",
        "Google skapade händelsen men returnerade inget id.",
      );
    }
    return { google_event_id: event.id, meet_link: extractMeetLink(event) };
  }

  /**
   * Uppdaterar en befintlig händelse. Skickar aldrig conferenceData igen:
   * det skulle skapa en ny Meet-länk vid varje ändring.
   */
  async updateEvent(googleEventId: string, input: GoogleEventInput) {
    const sendUpdates = this.canInvite ? "?sendUpdates=all" : "";
    const event = await googleApiJson<GoogleEvent>(
      this.eventsUrl(googleEventId, sendUpdates),
      {
        method: "PATCH",
        accessToken: await this.accessToken(),
        fetchImpl: this.fetchImpl,
        body: JSON.stringify(
          buildGoogleEventBody(input, {
            canInvite: this.canInvite,
            withConference: false,
          }),
        ),
      },
      RESOURCE,
    );
    return { meet_link: extractMeetLink(event) };
  }

  /** Ställer in en händelse. Redan borttagen i Google räknas som klart. */
  async cancelEvent(googleEventId: string) {
    try {
      await googleApiJson(
        this.eventsUrl(googleEventId),
        {
          method: "PATCH",
          accessToken: await this.accessToken(),
          fetchImpl: this.fetchImpl,
          body: JSON.stringify({ status: "cancelled" }),
        },
        RESOURCE,
      );
    } catch (error) {
      if (
        error instanceof GoogleIntegrationError &&
        error.code === "google_not_found"
      ) {
        return;
      }
      throw error;
    }
  }
}

export type GoogleSyncState = {
  status: "synced" | "not_configured" | "failed";
  code?: GoogleErrorCode | "internal_error";
  message?: string;
  at: string;
};

export function syncedState(): GoogleSyncState {
  return { status: "synced", at: new Date().toISOString() };
}

export function syncStateFromError(error: unknown): GoogleSyncState {
  const code =
    error instanceof GoogleIntegrationError ? error.code : "internal_error";
  return {
    status:
      code === "not_configured" || code === "invalid_config"
        ? "not_configured"
        : "failed",
    code,
    message: safeErrorMessage(error, "Synk mot Google misslyckades"),
    at: new Date().toISOString(),
  };
}
