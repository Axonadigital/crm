import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Vakt för nyckelbytet: ingen edge function får läsa Supabase-nycklarna
 * direkt eller skapa en egen Supabase-klient. Allt ska gå via
 * _shared/serverKeys.ts (getServiceKey/collectServerKeys/serverKeyHeaders) och
 * _shared/supabaseAdmin.ts, så att bytet till sb_secret/sb_publishable och
 * avstängningen av legacy görs på ett enda ställe.
 */
const functionsDir = path.resolve(__dirname, "..");

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return listSourceFiles(full);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [full] : [];
  });
}

const sources = listSourceFiles(functionsDir).map((file) => ({
  file: path.relative(functionsDir, file),
  text: readFileSync(file, "utf8"),
}));

const KEY_VARS =
  /Deno\.env\.get\(\s*["'`](SUPABASE_SERVICE_ROLE_KEY|SUPABASE_ANON_KEY|SUPABASE_SECRET_KEYS?|SB_SECRET_KEY|SUPABASE_PUBLISHABLE_KEYS?|SB_PUBLISHABLE_KEY)["'`]/;

describe("nyckelanvändning i edge functions", () => {
  it("hittar funktionskoden (vakten testar något)", () => {
    expect(sources.length).toBeGreaterThan(50);
  });

  it("bara serverKeys.ts läser nyckelvariablerna", () => {
    const offenders = sources
      .filter(({ file }) => file !== path.join("_shared", "serverKeys.ts"))
      .filter(({ text }) => KEY_VARS.test(text))
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("bara supabaseAdmin.ts skapar en Supabase-klient", () => {
    const offenders = sources
      .filter(({ file }) => file !== path.join("_shared", "supabaseAdmin.ts"))
      .filter(({ text }) => /\bcreateClient\s*\(/.test(text))
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });
});
