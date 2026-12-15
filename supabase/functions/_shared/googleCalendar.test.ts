import { beforeAll, describe, expect, it } from "vitest";
import {
  buildGoogleEventBody,
  calendarConfigFromEnv,
  GoogleCalendarClient,
  syncStateFromError,
  type CalendarSyncConfig,
} from "./googleCalendar";
import { GoogleIntegrationError } from "./googleServiceAccount";
import {
  fakeGoogle,
  json,
  makeFakeServiceAccountJson,
  tokenOk,
} from "./googleTestUtils";

let rawKey: string;

beforeAll(async () => {
  rawKey = await makeFakeServiceAccountJson();
});

function config(env: Record<string, string>): CalendarSyncConfig {
  return calendarConfigFromEnv((name) => env[name]);
}

const input = {
  title: "Säljmöte",
  description: "Agenda",
  starts_at: "2026-12-16T09:00:00.000Z",
  ends_at: "2026-12-16T10:00:00.000Z",
  attendees: [{ email: "kund@example.com", name: "Kund" }],
};

const eventsRoute = (status: number, body: unknown) => ({
  match: (url: string) => url.includes("/calendar/v3/calendars/"),
  respond: () => json(body, status),
});

describe("calendarConfigFromEnv", () => {
  it("saknad hemlighet ger not_configured", () => {
    expect(() => config({ GOOGLE_CALENDAR_ID: "c@group" })).toThrowError(
      /GOOGLE_SERVICE_ACCOUNT_JSON saknas/,
    );
  });

  it("saknat kalender-id ger not_configured", () => {
    try {
      config({ GOOGLE_SERVICE_ACCOUNT_JSON: rawKey });
      throw new Error("borde ha kastat");
    } catch (error) {
      expect((error as GoogleIntegrationError).code).toBe("not_configured");
      expect((error as Error).message).toContain("GOOGLE_CALENDAR_ID");
    }
  });

  it("syncStateFromError: saknad hemlighet blir not_configured, inte tyst", () => {
    try {
      config({});
    } catch (error) {
      const state = syncStateFromError(error);
      expect(state.status).toBe("not_configured");
      expect(state.message).toContain("GOOGLE_SERVICE_ACCOUNT_JSON");
    }
  });
});

describe("buildGoogleEventBody", () => {
  it("utan delegering: inga inbjudningar eller Meet, deltagare i beskrivningen", () => {
    const body = buildGoogleEventBody(input, {
      canInvite: false,
      withConference: false,
    });
    expect(body).not.toHaveProperty("attendees");
    expect(body).not.toHaveProperty("conferenceData");
    expect(body.description).toContain("Kund <kund@example.com>");
  });

  it("med delegering: inbjudningar och Meet", () => {
    const body = buildGoogleEventBody(input, {
      canInvite: true,
      withConference: true,
    });
    expect(body.attendees).toEqual([
      { email: "kund@example.com", displayName: "Kund" },
    ]);
    expect(body.conferenceData?.createRequest.conferenceSolutionKey.type).toBe(
      "hangoutsMeet",
    );
  });
});

describe("GoogleCalendarClient", () => {
  it("ok: skapar händelse och returnerar id", async () => {
    const google = fakeGoogle([tokenOk, eventsRoute(200, { id: "evt1" })]);
    const client = new GoogleCalendarClient(
      config({
        GOOGLE_SERVICE_ACCOUNT_JSON: rawKey,
        GOOGLE_CALENDAR_ID: "team@group",
      }),
      google.fetchImpl,
    );
    const result = await client.createEvent(input);
    expect(result).toEqual({ google_event_id: "evt1", meet_link: null });
    const create = google.calls.find(
      (c) => c.method === "POST" && c.url.includes("/events"),
    );
    expect(create?.url).toContain(encodeURIComponent("team@group"));
    expect(create?.authorization).toBe("Bearer ya29.fake-access-token");
  });

  it("med impersonering: Meet-länk returneras och inbjudningar skickas", async () => {
    const google = fakeGoogle([
      tokenOk,
      eventsRoute(200, {
        id: "evt2",
        hangoutLink: "https://meet.google.com/abc",
      }),
    ]);
    const client = new GoogleCalendarClient(
      config({
        GOOGLE_SERVICE_ACCOUNT_JSON: rawKey,
        GOOGLE_CALENDAR_ID: "primary",
        GOOGLE_CALENDAR_IMPERSONATE: "info@axonadigital.se",
      }),
      google.fetchImpl,
    );
    const result = await client.createEvent(input);
    expect(result.meet_link).toBe("https://meet.google.com/abc");
    const create = google.calls.find((c) => c.url.includes("/events"));
    expect(create?.url).toContain("sendUpdates=all");
  });

  it("uppdatering skickar aldrig conferenceData (ingen ny Meet-länk per ändring)", async () => {
    const google = fakeGoogle([tokenOk, eventsRoute(200, { id: "evt1" })]);
    const client = new GoogleCalendarClient(
      config({
        GOOGLE_SERVICE_ACCOUNT_JSON: rawKey,
        GOOGLE_CALENDAR_ID: "primary",
        GOOGLE_CALENDAR_IMPERSONATE: "info@axonadigital.se",
      }),
      google.fetchImpl,
    );
    await client.updateEvent("evt1", input);
    const patch = google.calls.find((c) => c.method === "PATCH");
    expect(JSON.parse(patch?.body ?? "{}")).not.toHaveProperty(
      "conferenceData",
    );
  });

  it.each([
    [401, "google_auth_denied"],
    [403, "google_forbidden"],
  ])(
    "Google svarar %i: klassat fel med begriplig text",
    async (status, code) => {
      const google = fakeGoogle([
        tokenOk,
        eventsRoute(status, { error: { message: "Forbidden" } }),
      ]);
      const client = new GoogleCalendarClient(
        config({
          GOOGLE_SERVICE_ACCOUNT_JSON: rawKey,
          GOOGLE_CALENDAR_ID: "c@group",
        }),
        google.fetchImpl,
      );
      try {
        await client.createEvent(input);
        throw new Error("borde ha kastat");
      } catch (error) {
        const state = syncStateFromError(error);
        expect(state.status).toBe("failed");
        expect(state.code).toBe(code);
        expect(state.message).toMatch(code === "google_forbidden" ? /kalendern/ : /tjänstekontot/);
        expect(state.message).not.toContain("ya29");
      }
    },
  );

  it("inställning av händelse som redan är borta i Google räknas som klar", async () => {
    const google = fakeGoogle([
      tokenOk,
      eventsRoute(410, { error: { message: "Gone" } }),
    ]);
    const client = new GoogleCalendarClient(
      config({
        GOOGLE_SERVICE_ACCOUNT_JSON: rawKey,
        GOOGLE_CALENDAR_ID: "c@group",
      }),
      google.fetchImpl,
    );
    await expect(client.cancelEvent("evt-gone")).resolves.toBeUndefined();
  });

  it("hämtar token en gång per klient", async () => {
    const google = fakeGoogle([
      tokenOk,
      eventsRoute(200, { id: "e", summary: "Team" }),
    ]);
    const client = new GoogleCalendarClient(
      config({
        GOOGLE_SERVICE_ACCOUNT_JSON: rawKey,
        GOOGLE_CALENDAR_ID: "c@group",
      }),
      google.fetchImpl,
    );
    await client.checkAccess();
    await client.createEvent(input);
    expect(google.calls.filter((c) => c.url.includes("oauth2")).length).toBe(1);
  });
});
