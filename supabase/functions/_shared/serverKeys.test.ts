import { describe, expect, it } from "vitest";
import { collectServerKeys, isServerKey } from "./serverKeys.ts";

const envOf = (vars: Record<string, string>) => ({
  get: (name: string) => vars[name],
});

describe("collectServerKeys", () => {
  it("tar med den äldre service_role-nyckeln och alla nya secret-nycklar", () => {
    const env = envOf({
      SUPABASE_SERVICE_ROLE_KEY: "legacy-jwt",
      SUPABASE_SECRET_KEYS: JSON.stringify({
        default: "sb_secret_a",
        vps: "sb_secret_b",
      }),
    });
    expect(collectServerKeys(env)).toEqual([
      "legacy-jwt",
      "sb_secret_a",
      "sb_secret_b",
    ]);
  });

  it("fungerar när bara den ena sorten finns", () => {
    expect(
      collectServerKeys(envOf({ SUPABASE_SERVICE_ROLE_KEY: "legacy-jwt" })),
    ).toEqual(["legacy-jwt"]);
    expect(
      collectServerKeys(
        envOf({
          SUPABASE_SECRET_KEYS: JSON.stringify({ default: "sb_secret_a" }),
        }),
      ),
    ).toEqual(["sb_secret_a"]);
  });

  it("ignorerar tomma värden, ogiltig JSON och värden som inte är text", () => {
    expect(collectServerKeys(envOf({ SUPABASE_SERVICE_ROLE_KEY: "" }))).toEqual(
      [],
    );
    expect(
      collectServerKeys(envOf({ SUPABASE_SECRET_KEYS: "inte json" })),
    ).toEqual([]);
    expect(
      collectServerKeys(
        envOf({
          SUPABASE_SECRET_KEYS: JSON.stringify({
            a: "",
            b: 5,
            c: null,
            d: "ok",
          }),
        }),
      ),
    ).toEqual(["ok"]);
    expect(
      collectServerKeys(
        envOf({ SUPABASE_SECRET_KEYS: JSON.stringify(["sb_secret_a"]) }),
      ),
    ).toEqual([]);
  });
});

describe("isServerKey", () => {
  const keys = ["legacy-jwt", "sb_secret_a"];

  it("godkänner exakt en känd nyckel", () => {
    expect(isServerKey("legacy-jwt", keys)).toBe(true);
    expect(isServerKey("sb_secret_a", keys)).toBe(true);
  });

  it("avvisar tom token, okänd token och delar av en nyckel", () => {
    expect(isServerKey("", keys)).toBe(false);
    expect(isServerKey("sb_secret_", keys)).toBe(false);
    expect(isServerKey("sb_secret_aa", keys)).toBe(false);
    expect(isServerKey("legacy-jwt ", keys)).toBe(false);
  });

  it("avvisar allt när inga nycklar är satta", () => {
    expect(isServerKey("", [])).toBe(false);
    expect(isServerKey("legacy-jwt", [])).toBe(false);
  });

  it("avvisar en förfalskad JWT som påstår sig vara service_role", () => {
    // header.payload.signatur där payload = {"role":"service_role"} och signaturen är påhittad.
    const forged = `eyJhbGciOiJIUzI1NiJ9.${btoa(JSON.stringify({ role: "service_role" }))}.fake`;
    expect(isServerKey(forged, keys)).toBe(false);
  });
});
