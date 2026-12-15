import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { constantTimeEqual } from "../_shared/constantTime.ts";
import { isValidBotSecret } from "./botAuth.ts";

describe("isValidBotSecret", () => {
  const secret = "gideon-delad-hemlighet-123";

  it("godkänner rätt hemlighet", () => {
    expect(isValidBotSecret(secret, secret)).toBe(true);
  });

  it("nekar fel hemlighet med samma längd", () => {
    const wrong = secret.slice(0, -1) + "4";
    expect(wrong.length).toBe(secret.length);
    expect(isValidBotSecret(secret, wrong)).toBe(false);
  });

  it("nekar hemlighet med annan längd", () => {
    expect(isValidBotSecret(secret, secret + "x")).toBe(false);
    expect(isValidBotSecret(secret, secret.slice(0, 5))).toBe(false);
  });

  it("nekar saknat huvud och saknad serverhemlighet", () => {
    expect(isValidBotSecret(secret, null)).toBe(false);
    expect(isValidBotSecret(secret, "")).toBe(false);
    expect(isValidBotSecret(undefined, secret)).toBe(false);
    expect(isValidBotSecret("", "")).toBe(false);
  });
});

describe("constantTimeEqual", () => {
  it("jämför byte för byte, även för icke-ASCII", () => {
    expect(constantTimeEqual("åäö", "åäö")).toBe(true);
    expect(constantTimeEqual("åäö", "aao")).toBe(false);
    expect(constantTimeEqual("", "")).toBe(true);
    expect(constantTimeEqual("a", "")).toBe(false);
  });
});

describe("regressionsvakt", () => {
  // crypto.subtle.timingSafeEqual finns inte i Deno-runtime. Ingen edge
  // function får använda den (det var felet som fällde Gideon).
  const functionsDir = path.resolve(__dirname, "..");

  function listSourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) return listSourceFiles(full);
      return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [full] : [];
    });
  }

  it("ingen funktion anropar crypto.subtle.timingSafeEqual", () => {
    const offenders = listSourceFiles(functionsDir).filter((file) =>
      /subtle\.timingSafeEqual\s*\(/.test(readFileSync(file, "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
