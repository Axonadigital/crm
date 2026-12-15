import { beforeAll, describe, expect, it } from "vitest";
import {
  extractGoogleErrorDetail,
  getServiceAccountAccessToken,
  GoogleIntegrationError,
  googleApiJson,
  httpStatusForGoogleError,
  loadServiceAccount,
  redactSecrets,
  type ServiceAccount,
} from "./googleServiceAccount";
import {
  fakeGoogle,
  json,
  makeFakeServiceAccountJson,
  tokenOk,
} from "./googleTestUtils";

let rawKey: string;
let account: ServiceAccount;

beforeAll(async () => {
  rawKey = await makeFakeServiceAccountJson();
  account = loadServiceAccount(rawKey);
});

async function expectGoogleError(
  promise: Promise<unknown>,
  code: string,
): Promise<GoogleIntegrationError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(GoogleIntegrationError);
    expect((error as GoogleIntegrationError).code).toBe(code);
    return error as GoogleIntegrationError;
  }
  throw new Error(`väntade fel ${code}`);
}

describe("loadServiceAccount", () => {
  it("saknad hemlighet ger not_configured med hemlighetens namn", () => {
    for (const raw of [undefined, null, "", "   "]) {
      try {
        loadServiceAccount(raw);
        throw new Error("borde ha kastat");
      } catch (error) {
        expect((error as GoogleIntegrationError).code).toBe("not_configured");
        expect((error as Error).message).toContain(
          "GOOGLE_SERVICE_ACCOUNT_JSON",
        );
      }
    }
  });

  it("ogiltig JSON eller fel sorts nyckel ger invalid_config", () => {
    for (const raw of [
      "{inte json",
      JSON.stringify({ client_email: "x@y.z" }),
    ]) {
      expect(() => loadServiceAccount(raw)).toThrowError(
        GoogleIntegrationError,
      );
      try {
        loadServiceAccount(raw);
      } catch (error) {
        expect((error as GoogleIntegrationError).code).toBe("invalid_config");
      }
    }
  });

  it("felmeddelandet innehåller aldrig nyckeln", () => {
    const broken = rawKey.replace("PRIVATE KEY", "PRIVAT NYCKEL");
    try {
      loadServiceAccount(broken);
    } catch (error) {
      expect((error as Error).message).not.toContain("MII");
    }
  });

  it("godtar escapade radbrytningar i private_key", () => {
    const escaped = rawKey.replace(/\\n/g, "\\\\n");
    expect(loadServiceAccount(escaped).private_key).toContain("\n");
  });
});

describe("getServiceAccountAccessToken", () => {
  it("ok: skickar en signerad JWT och returnerar token", async () => {
    const google = fakeGoogle([tokenOk]);
    const token = await getServiceAccountAccessToken(account, ["scope-a"], {
      fetchImpl: google.fetchImpl,
    });
    expect(token).toBe("ya29.fake-access-token");
    const body = new URLSearchParams(google.calls[0].body ?? "");
    expect(body.get("grant_type")).toBe(
      "urn:ietf:params:oauth:grant-type:jwt-bearer",
    );
    const [, claims] = (body.get("assertion") ?? "").split(".");
    const decoded = JSON.parse(
      atob(claims.replace(/-/g, "+").replace(/_/g, "/")),
    );
    expect(decoded).toMatchObject({
      iss: account.client_email,
      sub: account.client_email,
      scope: "scope-a",
    });
  });

  it("impersonering sätter sub", async () => {
    const google = fakeGoogle([tokenOk]);
    await getServiceAccountAccessToken(account, ["s"], {
      fetchImpl: google.fetchImpl,
      subject: "info@axonadigital.se",
    });
    const assertion =
      new URLSearchParams(google.calls[0].body ?? "").get("assertion") ?? "";
    const claims = JSON.parse(
      atob(assertion.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
    );
    expect(claims.sub).toBe("info@axonadigital.se");
  });

  it("400 invalid_grant (borttagen nyckel) ger google_auth_denied utan JWT i meddelandet", async () => {
    const google = fakeGoogle([
      {
        match: (url) => url.includes("oauth2"),
        respond: () =>
          json(
            {
              error: "invalid_grant",
              error_description: "Invalid JWT Signature.",
            },
            400,
          ),
      },
    ]);
    const error = await expectGoogleError(
      getServiceAccountAccessToken(account, ["s"], {
        fetchImpl: google.fetchImpl,
      }),
      "google_auth_denied",
    );
    expect(error.message).toContain("invalid_grant");
    expect(error.message).not.toContain("eyJ");
  });

  it("401 ger google_auth_denied", async () => {
    const google = fakeGoogle([
      {
        match: (url) => url.includes("oauth2"),
        respond: () => json({ error: "unauthorized_client" }, 401),
      },
    ]);
    await expectGoogleError(
      getServiceAccountAccessToken(account, ["s"], {
        fetchImpl: google.fetchImpl,
      }),
      "google_auth_denied",
    );
  });

  it("nätverksfel ger google_unavailable", async () => {
    const fetchImpl = (async () => {
      throw new TypeError("network down");
    }) as typeof fetch;
    await expectGoogleError(
      getServiceAccountAccessToken(account, ["s"], { fetchImpl }),
      "google_unavailable",
    );
  });
});

describe("googleApiJson", () => {
  const url = "https://www.googleapis.com/calendar/v3/calendars/x";

  it.each([
    [401, "google_auth_denied"],
    [403, "google_forbidden"],
    [404, "google_not_found"],
    [429, "google_unavailable"],
    [500, "google_unavailable"],
    [400, "google_error"],
  ])("HTTP %i klassas som %s", async (status, code) => {
    const google = fakeGoogle([
      {
        match: () => true,
        respond: () => json({ error: { message: "nope" } }, status),
      },
    ]);
    const error = await expectGoogleError(
      googleApiJson(
        url,
        { accessToken: "t", fetchImpl: google.fetchImpl },
        "kalendern",
      ),
      code,
    );
    expect(error.googleStatus).toBe(status);
  });

  it("403 förklarar att resursen ska delas med tjänstekontot", async () => {
    const google = fakeGoogle([
      {
        match: () => true,
        respond: () =>
          json(
            { error: { message: "The caller does not have permission" } },
            403,
          ),
      },
    ]);
    const error = await expectGoogleError(
      googleApiJson(
        url,
        { accessToken: "t", fetchImpl: google.fetchImpl },
        "kalkylarket",
      ),
      "google_forbidden",
    );
    expect(error.message).toContain("delad med tjänstekontots e-postadress");
    expect(error.message).toContain("The caller does not have permission");
  });

  it("skickar Bearer-token", async () => {
    const google = fakeGoogle([
      { match: () => true, respond: () => json({ ok: 1 }) },
    ]);
    await googleApiJson(
      url,
      { accessToken: "abc", fetchImpl: google.fetchImpl },
      "x",
    );
    expect(google.calls[0].authorization).toBe("Bearer abc");
  });
});

describe("tvätt av hemligheter", () => {
  it("tar bort nycklar, JWT och token", () => {
    const text = redactSecrets(
      "a -----BEGIN PRIVATE KEY-----\nMIIabc\n-----END PRIVATE KEY----- b eyJhbGciOi.eyJzdWIi.c2ln ya29.abcdef Bearer xyz",
    );
    expect(text).not.toContain("MIIabc");
    expect(text).not.toContain("eyJhbGciOi");
    expect(text).not.toContain("ya29.abcdef");
    expect(text).not.toContain("xyz");
  });

  it("plockar ut Googles felmeddelande ur JSON och HTML", () => {
    expect(
      extractGoogleErrorDetail(
        JSON.stringify({ error: { message: "Not Found" } }),
      ),
    ).toBe("Not Found");
    expect(extractGoogleErrorDetail("<html><body>Sign in</body></html>")).toBe(
      "Sign in",
    );
  });

  it("konfigurationsfel ger 503, Google-nekande 502", () => {
    expect(httpStatusForGoogleError("not_configured")).toBe(503);
    expect(httpStatusForGoogleError("google_forbidden")).toBe(502);
  });
});
