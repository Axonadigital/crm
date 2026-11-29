-- Låser fast säkerhetsfixarna 2026-11-29:
--   20261129015915_revoke_public_rpc_execute.sql   (call_logs bara för inloggade)
--   20261129184559_lock_anon_tables_and_definer_views.sql
--     (anon har inga tabellrättigheter utom init_state, vyer kör som anroparen,
--      nya tabeller ger inte anon rättigheter automatiskt)
-- och grundkravet att RLS är påslaget på alla tabeller i public.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT plan(21);

-- ---------------------------------------------------------------------------
-- RLS påslaget
-- ---------------------------------------------------------------------------
SELECT is_empty(
  $$
    SELECT c.relname::text
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND NOT c.relrowsecurity
  $$,
  'alla tabeller i public har RLS påslaget'
);

-- Känsliga tabeller namngivna, så att ett fel pekar ut exakt vilken.
SELECT ok(
  (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass(t)),
  format('RLS påslaget på %s', t)
)
FROM unnest(ARRAY[
  'public.integration_tokens',
  'public.integration_oauth_states',
  'public.sales',
  'public.call_logs',
  'public.configuration',
  'public.quotes',
  'public.site_event_keys'
]) AS t;

-- integration_tokens och integration_oauth_states: RLS på och INGA policyer,
-- så att bara service_role (edge functions) når dem.
SELECT policies_are(
  'public', 'integration_tokens', ARRAY[]::name[],
  'integration_tokens har inga policyer (bara service_role)'
);
SELECT policies_are(
  'public', 'integration_oauth_states', ARRAY[]::name[],
  'integration_oauth_states har inga policyer (bara service_role)'
);

-- call_logs: läspolicyn gäller bara authenticated (var tidigare utan TO-roll).
SELECT policy_roles_are(
  'public', 'call_logs', 'Users can view call_logs', ARRAY['authenticated']::name[],
  'call_logs läspolicy gäller bara authenticated'
);

-- ---------------------------------------------------------------------------
-- anon: inga tabell-, vy- eller sekvensrättigheter utom SELECT på init_state.
-- ---------------------------------------------------------------------------
SELECT is_empty(
  $$
    SELECT c.relname::text
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND c.relname <> 'init_state'
      AND has_table_privilege(
        'anon', c.oid,
        'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER'
      )
  $$,
  'anon har inga rättigheter på tabeller/vyer i public utom init_state'
);

SELECT is_empty(
  $$
    SELECT c.relname::text
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      -- CASE: annars kan planeraren anropa has_sequence_privilege på objekt
      -- som inte är sekvenser innan relkind-villkoret har filtrerat bort dem.
      AND CASE WHEN c.relkind = 'S'
               THEN has_sequence_privilege('anon', c.oid, 'USAGE, SELECT, UPDATE')
               ELSE false
          END
  $$,
  'anon har inga rättigheter på sekvenser i public'
);

SELECT table_privs_are(
  'public', 'init_state', 'anon', ARRAY['SELECT'],
  'anon får bara SELECT på init_state (inloggningssidan)'
);

-- ---------------------------------------------------------------------------
-- Vyer kör med anroparens rättigheter (security_invoker), så att RLS gäller.
-- init_state är undantaget: anon ska kunna läsa den innan inloggning.
-- ---------------------------------------------------------------------------
SELECT is_empty(
  $$
    SELECT c.relname::text
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'v'
      AND c.relname <> 'init_state'
      AND NOT coalesce(
        array_to_string(c.reloptions, ',') ~ 'security_invoker=(on|true|1)',
        false
      )
  $$,
  'alla vyer i public (utom init_state) har security_invoker'
);

-- ---------------------------------------------------------------------------
-- Standardrättigheter: tabeller och sekvenser som postgres skapar i public
-- ger inte anon något automatiskt.
-- ---------------------------------------------------------------------------
SELECT is_empty(
  $$
    SELECT d.defaclobjtype::text
    FROM pg_default_acl d
    JOIN pg_namespace n ON n.oid = d.defaclnamespace
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE n.nspname = 'public'
      AND d.defaclrole = 'postgres'::regrole
      AND d.defaclobjtype IN ('r', 'S')
      AND a.grantee = 'anon'::regrole
  $$,
  'pg_default_acl: postgres ger inte anon rättigheter på nya tabeller/sekvenser'
);

-- ---------------------------------------------------------------------------
-- Beteende som anon: läsning nekas.
-- ---------------------------------------------------------------------------
SET LOCAL ROLE anon;

SELECT throws_ok(
  $$ SELECT 1 FROM public.call_logs LIMIT 1 $$,
  '42501', NULL, 'anon nekas läsning av call_logs'
);
SELECT throws_ok(
  $$ SELECT 1 FROM public.integration_tokens LIMIT 1 $$,
  '42501', NULL, 'anon nekas läsning av integration_tokens'
);
SELECT throws_ok(
  $$ SELECT 1 FROM public.sales LIMIT 1 $$,
  '42501', NULL, 'anon nekas läsning av sales'
);
SELECT lives_ok(
  $$ SELECT * FROM public.init_state $$,
  'anon kan läsa init_state'
);

RESET ROLE;

-- ---------------------------------------------------------------------------
-- Beteende som inloggad: integration_tokens syns inte ens när det finns rader.
-- ---------------------------------------------------------------------------
INSERT INTO public.integration_tokens (provider, access_token)
VALUES ('pgtap_test', 'hemligt');

SET LOCAL ROLE authenticated;
DO $$
BEGIN
  PERFORM set_config(
    'request.jwt.claims',
    '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}',
    true
  );
END
$$;

SELECT is_empty(
  $$ SELECT provider FROM public.integration_tokens $$,
  'authenticated ser inga rader i integration_tokens (RLS utan policyer)'
);

RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
