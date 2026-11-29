-- Andra steget i säkerhetsfixen 2026-11-29 (efter revoke_public_rpc_execute).
-- Stänger det sista som gick att nå med bara den publika nyckeln (anon), och
-- tar bort anon som standardmottagare så att samma misstag inte kan upprepas.
--
-- Verifierat i produktion 2026-11-29 före ändringen:
-- - todos: policyn "Enable all access for todos" gällde alla roller med
--   USING (true), så anon kunde läsa, ändra och radera. Tabellen har 0 rader
--   och används inte av någon kod (JARVIS ligger i ett eget Supabase-projekt).
-- - dagens_todos, öppna_todos och outreach_funnel var SECURITY DEFINER-vyer
--   (saknade security_invoker) och gick därmed förbi RLS för anon.
-- - Alla andra tabeller blockerade redan anon via RLS (deras policyer kräver
--   auth.role() = 'authenticated' eller TO authenticated), men anon hade
--   fullständiga grants på alla tabeller. Det enda som skyddade dem var att
--   varje policy skrivits rätt.
--
-- Bara rättigheter och vy-inställningar ändras. Inga tabeller, kolumner eller
-- rader rörs.
--
-- Vem som påverkas:
-- - anon behåller bara SELECT på init_state, som inloggningssidan läser innan
--   någon är inloggad (authProvider.ts getIsInitialized).
-- - authenticated och service_role påverkas inte. outreach_funnel används av
--   Utskickssidan (OutreachPage.tsx) som inloggad, och de underliggande
--   tabellerna (sequence_run_log, sequence_enrollments) är läsbara för
--   inloggade, så vyn ger samma resultat med security_invoker.

-- ---------------------------------------------------------------------------
-- todos: bara inloggade. Vyer som körde med ägarens rättigheter: kör med
-- anroparens.
--
-- todos, dagens_todos och öppna_todos skapades för hand i produktion och
-- finns inte i någon migration. Villkoren gör att filen även går att köra
-- mot en ny databas (lokalt, branch, CI) där de saknas.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'todos'
      AND policyname = 'Enable all access for todos'
  ) THEN
    ALTER POLICY "Enable all access for todos" ON public.todos TO authenticated;
  END IF;

  IF to_regclass('public.dagens_todos') IS NOT NULL THEN
    ALTER VIEW public.dagens_todos SET (security_invoker = on);
  END IF;

  IF to_regclass('public."öppna_todos"') IS NOT NULL THEN
    ALTER VIEW public."öppna_todos" SET (security_invoker = on);
  END IF;
END
$$;

ALTER VIEW public.outreach_funnel SET (security_invoker = on);

-- ---------------------------------------------------------------------------
-- anon: inga tabell- eller vyrättigheter utom init_state.
-- ---------------------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon;
GRANT SELECT ON public.init_state TO anon;

-- ---------------------------------------------------------------------------
-- Nya tabeller och sekvenser: ge inte anon rättigheter automatiskt. En ny
-- tabell som anon ska nå måste få en uttrycklig GRANT. authenticated och
-- service_role behåller sina standardrättigheter från Supabase.
--
-- Funktioner tas medvetet inte med: EXECUTE för PUBLIC kommer från Postgres
-- globala standard och går inte att ta bort per schema, och en global
-- ändring skulle även träffa funktioner som extensions skapar. Nya
-- SECURITY DEFINER-funktioner måste därför få REVOKE ... FROM PUBLIC, anon i
-- sin egen migration (Supabase security advisor larmar annars, lint 0028).
-- ---------------------------------------------------------------------------
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon;
