import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { getServiceKey, resolveServiceKey } from "./serverKeys.ts";

// Syns i function-loggarna om en funktion fortfarande kör på legacy-nyckeln.
// Det ska vara tomt innan legacy stängs av (se nyckelbyte-kodlage-2026-12.md).
// Bara källans namn loggas, aldrig nyckeln.
const keySource = resolveServiceKey(Deno.env)?.source;
if (keySource === "SUPABASE_SERVICE_ROLE_KEY (legacy)") {
  console.warn(
    "supabaseAdmin: kör på legacy service_role – nya nyckeln saknas i miljön",
  );
}

export const supabaseAdmin: SupabaseClient = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  // Ny sb_secret-nyckel i första hand, legacy service_role som reserv.
  // See https://supabase.com/docs/guides/functions/auth#get-api-details
  getServiceKey(Deno.env),
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  },
);
