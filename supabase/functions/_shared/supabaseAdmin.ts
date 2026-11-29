import type { SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { getServiceKey } from "./serverKeys.ts";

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
