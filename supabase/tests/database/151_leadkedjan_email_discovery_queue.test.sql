-- Leadkedjan (20261215100000_leadkedjan_email_discovery_queue.sql):
--  * email_discovery_queue: RLS, rättigheter, seed/claim/complete/release med
--    fencing, självläkning och återförsök;
--  * enroll_from_scan_results: en trasig eller ofullständig kandidat hoppas
--    över med orsak och fäller inte körningen;
--  * driftvakten lead_chain_health() / check_lead_chain_health().
-- Körs i en transaktion som rullas tillbaka.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT plan(40);

-- ---------------------------------------------------------------------------
-- Tabell och rättigheter
-- ---------------------------------------------------------------------------
SELECT has_table('public', 'email_discovery_queue', 'kön finns');
SELECT ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.email_discovery_queue'::regclass),
  'RLS är på'
);
SELECT ok(
  NOT has_table_privilege('anon', 'public.email_discovery_queue', 'SELECT'),
  'anon kan inte läsa kön'
);
SELECT ok(
  has_table_privilege('authenticated', 'public.email_discovery_queue', 'SELECT')
    AND NOT has_table_privilege('authenticated', 'public.email_discovery_queue', 'INSERT')
    AND NOT has_table_privilege('authenticated', 'public.email_discovery_queue', 'UPDATE')
    AND NOT has_table_privilege('authenticated', 'public.email_discovery_queue', 'DELETE'),
  'authenticated får bara läsa kön'
);
SELECT policy_cmd_is(
  'public', 'email_discovery_queue', 'Authenticated can view email discovery queue', 'SELECT',
  'läspolicyn gäller SELECT'
);

SELECT ok(
  NOT has_function_privilege('anon', to_regprocedure(fn), 'EXECUTE')
    AND NOT has_function_privilege('authenticated', to_regprocedure(fn), 'EXECUTE')
    AND has_function_privilege('service_role', to_regprocedure(fn), 'EXECUTE'),
  format('%s: bara service_role', fn)
)
FROM unnest(ARRAY[
  'public.seed_email_discovery_queue()',
  'public.claim_email_discovery_batch(integer)',
  'public.complete_email_discovery_item(bigint, text, text, text, text, timestamp with time zone)',
  'public.release_email_discovery_item(bigint, timestamp with time zone)',
  'public.run_discover_emails_tick()',
  'public.check_lead_chain_health()'
]) AS fn;

SELECT ok(
  NOT has_function_privilege('anon', 'public.lead_chain_health()', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.lead_chain_health()', 'EXECUTE'),
  'lead_chain_health: inloggade ja, anon nej'
);

-- ---------------------------------------------------------------------------
-- Fixtur: tre företag. Bara A ska in i kön (hemsida, ingen e-post).
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE fx (key text PRIMARY KEY, id bigint) ON COMMIT DROP;
WITH ins AS (
  INSERT INTO public.companies (name, website, email)
  VALUES ('LK Test A AB', 'https://lk-test-a.se', NULL),
         ('LK Test B AB', 'https://lk-test-b.se', 'info@lk-test-b.se'),
         ('LK Test C AB', NULL, NULL)
  RETURNING id, name
)
INSERT INTO fx SELECT CASE name WHEN 'LK Test A AB' THEN 'A' WHEN 'LK Test B AB' THEN 'B' ELSE 'C' END, id FROM ins;

-- Rensa bort allt annat i kön så räkningarna gäller bara fixturen.
DELETE FROM public.email_discovery_queue;
UPDATE public.companies SET email = 'fixtur@exempel.se'
WHERE id NOT IN (SELECT id FROM fx) AND NULLIF(trim(website), '') IS NOT NULL
  AND NULLIF(trim(email), '') IS NULL;

SELECT is(public.seed_email_discovery_queue(), 1, 'seed lägger till exakt ett företag');
SELECT is(
  (SELECT company_id FROM public.email_discovery_queue),
  (SELECT id FROM fx WHERE key = 'A'),
  'det är företaget med hemsida men utan e-post'
);
SELECT is(public.seed_email_discovery_queue(), 0, 'seed är idempotent');

-- ---------------------------------------------------------------------------
-- Claim / complete med fencing
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE claimed ON COMMIT DROP AS
  SELECT * FROM public.claim_email_discovery_batch(5);
SELECT is((SELECT count(*)::int FROM claimed), 1, 'claim tar den enda raden');
SELECT is(
  (SELECT status || ':' || attempts FROM public.email_discovery_queue),
  'processing:1',
  'raden är processing med ett försök'
);
SELECT is((SELECT count(*)::int FROM public.claim_email_discovery_batch(5)), 0,
  'en processing-rad claimas inte igen');

SELECT public.complete_email_discovery_item(
  (SELECT id FROM claimed), 'found', 'info@lk-test-a.se', 'https://lk-test-a.se/',
  NULL, (SELECT claimed_at FROM claimed) - interval '1 second');
SELECT is((SELECT status FROM public.email_discovery_queue), 'processing',
  'fel fencing token skriver inte');

SELECT public.complete_email_discovery_item(
  (SELECT id FROM claimed), 'found', 'info@lk-test-a.se', 'https://lk-test-a.se/',
  NULL, (SELECT claimed_at FROM claimed));
SELECT is(
  (SELECT status || ':' || email FROM public.email_discovery_queue),
  'found:info@lk-test-a.se',
  'rätt token ger status found med adress'
);
SELECT throws_ok(
  $$SELECT public.complete_email_discovery_item(1, 'klar')$$,
  'P0001', NULL, 'ogiltig status avvisas'
);

-- ---------------------------------------------------------------------------
-- Release, självläkning och återförsök
-- ---------------------------------------------------------------------------
UPDATE public.email_discovery_queue
SET status = 'pending', email = NULL, found_on = NULL, attempts = 0;

CREATE TEMP TABLE c2 ON COMMIT DROP AS SELECT * FROM public.claim_email_discovery_batch(1);
SELECT public.release_email_discovery_item((SELECT id FROM c2), (SELECT claimed_at FROM c2));
SELECT is(
  (SELECT status || ':' || attempts FROM public.email_discovery_queue),
  'pending:0',
  'release lämnar tillbaka raden utan att räkna försöket'
);

UPDATE public.email_discovery_queue
SET status = 'processing', claimed_at = now() - interval '20 minutes', attempts = 1;
SELECT is((SELECT count(*)::int FROM public.claim_email_discovery_batch(1)), 1,
  'en processing-rad äldre än 15 min självläks och claimas');

CREATE TEMP TABLE c3 ON COMMIT DROP AS
  SELECT id, claimed_at FROM public.email_discovery_queue;
SELECT public.complete_email_discovery_item(
  (SELECT id FROM c3), 'failed', NULL, NULL, 'hamtning_misslyckades', (SELECT claimed_at FROM c3));
SELECT ok(
  (SELECT status = 'failed' AND reason = 'hamtning_misslyckades'
          AND next_attempt_at > now() + interval '13 days'
   FROM public.email_discovery_queue),
  'failed får orsak och nytt försök om två veckor'
);
SELECT is(public.seed_email_discovery_queue(), 0, 'failed väcks inte före väntetiden');

UPDATE public.email_discovery_queue SET next_attempt_at = now() - interval '1 minute';
SELECT is(public.seed_email_discovery_queue(), 1, 'failed väcks efter väntetiden');
SELECT is((SELECT status FROM public.email_discovery_queue), 'pending', 'och blir pending');

UPDATE public.email_discovery_queue
SET status = 'failed', attempts = 3, next_attempt_at = now() - interval '1 minute';
SELECT is(public.seed_email_discovery_queue(), 0, 'efter tre försök ges det upp');

-- ---------------------------------------------------------------------------
-- Tick och driftvakt kraschar inte utan vault-hemligheter / Discord-webhook
-- ---------------------------------------------------------------------------
UPDATE public.email_discovery_queue SET status = 'pending', attempts = 0;
SELECT lives_ok($$SELECT public.run_discover_emails_tick()$$,
  'tick utan vault-hemligheter ger varning, inte fel');

UPDATE public.email_discovery_queue
SET created_at = now() - interval '3 hours', completed_at = NULL;
SELECT is(
  (SELECT ok FROM public.lead_chain_health() WHERE check_name = 'email-discovery-queue'),
  false,
  'driftvakten larmar när kön står still i över 2 timmar'
);

INSERT INTO public.mc_job_heartbeats (job, status, started_at, finished_at, message)
VALUES ('enrich-allabolag', 'failed', now() - interval '2 hours', now() - interval '2 hours', 'SERPER_API_KEY saknas'),
       ('enrich-allabolag', 'failed', now() - interval '1 hour', now() - interval '1 hour', 'SERPER_API_KEY saknas');
SELECT matches(
  (SELECT problem FROM public.lead_chain_health() WHERE check_name = 'enrich-allabolag'),
  'två misslyckade körningar i rad',
  'två fel i rad syns i driftvakten'
);
SELECT lives_ok($$SELECT public.check_lead_chain_health()$$,
  'Discord-larmet kraschar inte utan webhook');

-- ---------------------------------------------------------------------------
-- enroll_from_scan_results: ett trasigt lead fäller inte körningen
-- ---------------------------------------------------------------------------
-- is_suppressed() läser public.import_blocklist, men ingen migration skapar
-- tabellen (den finns bara i produktionen). På en databas byggd från
-- migrationerna kastar därför VARJE kandidat — före 20261215100000 fällde det
-- hela enrollment-körningen. Minimal fixtur här så grinden kan köras; testet
-- ovan visar samtidigt att ett sådant fel numera bara drabbar en kandidat.
CREATE TABLE IF NOT EXISTS public.import_blocklist (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_number text
);

-- Bara fixturens sekvens ska vara aktiv.
UPDATE public.sequences SET status = 'paused' WHERE trigger_type = 'scan_result' AND status = 'active';

INSERT INTO public.sequences (name, status, trigger_type, trigger_config)
VALUES ('LK testsekvens', 'active', 'scan_result', '{"max_score": 50}'::jsonb);
INSERT INTO public.sequence_steps (sequence_id, step_number, delay_days, delay_hours, action_type, action_config)
SELECT id, 1, 0, 0, 'create_task', '{}'::jsonb FROM public.sequences WHERE name = 'LK testsekvens';

WITH ins AS (
  INSERT INTO public.companies (name, website, email, org_number)
  VALUES ('LK Bra AB', 'https://lk-bra.se', 'info@lk-bra.se', '5560000001'),
         ('LK Trasig Adress AB', 'https://lk-trasig.se', 'info@', '5560000002'),
         ('LK Boom AB', 'https://lk-boom.se', 'boom@lk-boom.se', '5560000003')
  RETURNING id, name
)
INSERT INTO fx SELECT name, id FROM ins;

INSERT INTO public.scanner_scans
  (company_id, url, total_score, verdict, verdict_band, report_slug, engine_version, scanned_at)
SELECT id, 'https://' || key || '.se', 30, 'test', 'leaking', 'lk-' || id, 'test', now()
FROM fx WHERE key LIKE 'LK %';

-- Simulerat oväntat fel: kontakten för LK Boom AB går inte att skapa.
CREATE FUNCTION pg_temp.lk_boom() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.first_name = 'boom' THEN RAISE EXCEPTION 'simulerat fel för boom'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER lk_boom BEFORE INSERT ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION pg_temp.lk_boom();

CREATE TEMP TABLE enroll_result ON COMMIT DROP AS
  SELECT public.enroll_from_scan_results(20, false) AS r;

SELECT is((SELECT (r->>'enrolled')::int FROM enroll_result), 1, 'det bra leadet skrivs in');
SELECT is((SELECT (r->>'invalid')::int FROM enroll_result), 1, 'ogiltig adress räknas som ofullständig');
SELECT is((SELECT (r->>'failed')::int FROM enroll_result), 1, 'det trasiga leadet räknas som fel');
SELECT ok(
  EXISTS (
    SELECT 1 FROM public.sequence_enrollments e
    JOIN fx ON fx.id = e.company_id AND fx.key = 'LK Bra AB'
  ),
  'inskrivningen överlever att ett annat lead felade'
);
SELECT is(
  (SELECT l.detail->>'reason' FROM public.sequence_run_log l
   JOIN fx ON fx.id = l.company_id AND fx.key = 'LK Trasig Adress AB'
   WHERE l.outcome = 'skipped_unverified'),
  'ogiltig_adress',
  'det ofullständiga leadet loggas med orsak'
);
SELECT matches(
  (SELECT l.detail->>'error' FROM public.sequence_run_log l
   JOIN fx ON fx.id = l.company_id AND fx.key = 'LK Boom AB'
   WHERE l.outcome = 'failed'),
  'simulerat fel',
  'felet loggas med meddelande'
);
SELECT ok(
  NOT EXISTS (
    SELECT 1 FROM public.contacts ct JOIN fx ON fx.id = ct.company_id AND fx.key = 'LK Boom AB'
  ),
  'det felade leadets halvgjorda ändringar är återställda'
);

-- Andra körningen: inget nytt — hoppen och felet spärrar, den bra är inskriven.
SELECT is(
  (SELECT (public.enroll_from_scan_results(20, false)->>'considered')::int),
  0,
  'samma leads provas inte om varje timme'
);

SELECT * FROM finish();
ROLLBACK;
