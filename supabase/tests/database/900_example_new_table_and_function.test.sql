-- MÖNSTEREXEMPEL för T-24 (RLS per ny tabell) och T-25 (rättigheter per ny
-- tabell och funktion). Kopiera filen när du skriver en migration som skapar
-- en tabell eller funktion:
--
--   cp 900_example_new_table_and_function.test.sql 1xx_<din_tabell>.test.sql
--
-- 1. Ta bort avsnittet "FIXTUR" nedan. Din migration skapar objekten, och
--    supabase test db kör mot databasen efter att alla migrationer körts.
-- 2. Byt pgtap_example_notes / pgtap_example_note_count mot dina namn.
-- 3. Skriv de policynamn, kommandon, roller och rättigheter du FAKTISKT vill
--    ha. Testet ska vara facit, inte en kopia av vad migrationen råkade göra.
-- 4. Uppdatera plan(n) så att den matchar antalet tester.
--
-- Filen körs också som den är (med fixturen), så att mönstret alltid är
-- körbart och inte ruttnar. Allt rullas tillbaka efteråt.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT plan(14);

-- ===========================================================================
-- FIXTUR (ta bort i din kopia). Så här ser en korrekt migration ut.
-- ===========================================================================
CREATE TABLE public.pgtap_example_notes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id uuid NOT NULL DEFAULT auth.uid(),
  body text NOT NULL
);
ALTER TABLE public.pgtap_example_notes ENABLE ROW LEVEL SECURITY;

-- T-25: ta bort standardrättigheterna och ge bara det som behövs.
REVOKE ALL ON public.pgtap_example_notes FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.pgtap_example_notes TO authenticated;

-- T-24: policyer som begränsar på något (här: ägaren), aldrig USING (true).
CREATE POLICY "notes_select_own" ON public.pgtap_example_notes
  FOR SELECT TO authenticated USING (owner_id = auth.uid());
CREATE POLICY "notes_insert_own" ON public.pgtap_example_notes
  FOR INSERT TO authenticated WITH CHECK (owner_id = auth.uid());
CREATE POLICY "notes_update_own" ON public.pgtap_example_notes
  FOR UPDATE TO authenticated
  USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());

CREATE FUNCTION public.pgtap_example_note_count()
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$ SELECT count(*) FROM public.pgtap_example_notes $$;

-- T-25: Postgres ger EXECUTE till PUBLIC som standard. Stäng och öppna bara
-- för den roll som ska anropa.
REVOKE EXECUTE ON FUNCTION public.pgtap_example_note_count() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pgtap_example_note_count() TO authenticated;
-- ===========================================================================
-- SLUT PÅ FIXTUR
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- T-24: RLS på och exakt de förväntade policyerna. En ny policy (t.ex. en
-- USING (true) som någon lägger till senare) gör testet rött.
-- ---------------------------------------------------------------------------
SELECT ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.pgtap_example_notes'::regclass),
  'T-24: RLS påslaget på pgtap_example_notes'
);

SELECT policies_are(
  'public', 'pgtap_example_notes',
  ARRAY['notes_select_own', 'notes_insert_own', 'notes_update_own']::name[],
  'T-24: exakt de förväntade policyerna'
);

-- Ange alltid beskrivningen (sista argumentet). Utan den väljer Postgres en
-- annan överlagring av policy_cmd_is och testet blir fel.
SELECT policy_cmd_is(
  'public', 'pgtap_example_notes', 'notes_select_own', 'select',
  'T-24: notes_select_own gäller SELECT'
);
SELECT policy_cmd_is(
  'public', 'pgtap_example_notes', 'notes_insert_own', 'insert',
  'T-24: notes_insert_own gäller INSERT'
);
SELECT policy_roles_are(
  'public', 'pgtap_example_notes', 'notes_select_own', ARRAY['authenticated']::name[],
  'T-24: notes_select_own gäller bara authenticated'
);

-- ---------------------------------------------------------------------------
-- T-25: tabellrättigheter per roll. Tom lista = inga rättigheter alls.
-- ---------------------------------------------------------------------------
SELECT table_privs_are(
  'public', 'pgtap_example_notes', 'anon', ARRAY[]::text[],
  'T-25: anon har inga rättigheter på pgtap_example_notes'
);
SELECT table_privs_are(
  'public', 'pgtap_example_notes', 'authenticated',
  ARRAY['SELECT', 'INSERT', 'UPDATE'],
  'T-25: authenticated har bara SELECT, INSERT, UPDATE'
);

-- ---------------------------------------------------------------------------
-- T-25: funktionsrättigheter per roll.
-- ---------------------------------------------------------------------------
SELECT function_privs_are(
  'public', 'pgtap_example_note_count', ARRAY[]::name[], 'anon', ARRAY[]::text[],
  'T-25: anon kan inte köra pgtap_example_note_count'
);
SELECT function_privs_are(
  'public', 'pgtap_example_note_count', ARRAY[]::name[], 'authenticated', ARRAY['EXECUTE'],
  'T-25: authenticated kan köra pgtap_example_note_count'
);

-- ---------------------------------------------------------------------------
-- Beteende med två användare: A ser bara sina rader, inte B:s.
-- ---------------------------------------------------------------------------
INSERT INTO public.pgtap_example_notes (owner_id, body) VALUES
  ('00000000-0000-0000-0000-00000000000a', 'A:s anteckning'),
  ('00000000-0000-0000-0000-00000000000b', 'B:s anteckning');

SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"00000000-0000-0000-0000-00000000000a","role":"authenticated"}',
    true
  );
END
$$;

SELECT results_eq(
  $$ SELECT body FROM public.pgtap_example_notes $$,
  ARRAY['A:s anteckning'],
  'användare A ser bara sin egen rad'
);

SELECT is(
  public.pgtap_example_note_count(), 1::bigint,
  'funktionen respekterar RLS (SECURITY INVOKER)'
);

SELECT throws_ok(
  $$ INSERT INTO public.pgtap_example_notes (owner_id, body)
     VALUES ('00000000-0000-0000-0000-00000000000b', 'förfalskad') $$,
  '42501', NULL,
  'A kan inte skapa en rad i B:s namn'
);

SELECT throws_ok(
  $$ DELETE FROM public.pgtap_example_notes $$,
  '42501', NULL,
  'authenticated har ingen DELETE-rättighet'
);

RESET ROLE;
SET LOCAL ROLE anon;

SELECT throws_ok(
  $$ SELECT 1 FROM public.pgtap_example_notes $$,
  '42501', NULL,
  'anon nekas läsning'
);

RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
