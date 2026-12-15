-- Driftvakten (20261215090000_ops_health_guard.sql + _cron.sql).
--
-- Låser fast:
--   - rättigheter: tabellerna har RLS och är stängda för anon/authenticated,
--     funktionerna går inte att köra som anon/authenticated (T-25),
--   - att fejkade pg_net-svar (546, 500, timeout) blir fel per funktion, medan
--     200 och gamla svar utanför fönstret inte blir det,
--   - gammal Fortnox-synk, Fortnox-fel och gammal rapportkörning,
--   - inget larm när allt är grönt, ingen krasch utan webhook,
--   - EN sammanfattning per körning och dedup per fel och dygn,
--   - att cron-jobbet är registrerat.
--
-- Allt körs i en transaktion som rullas tillbaka. Inga riktiga HTTP-anrop görs:
-- pg_net-köns rader försvinner med rollbacken innan arbetaren ser dem.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT plan(26);

-- ===========================================================================
-- Rättigheter
-- ===========================================================================
SELECT ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.ops_http_requests'::regclass),
  'RLS påslaget på ops_http_requests'
);
SELECT ok(
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.ops_alert_log'::regclass),
  'RLS påslaget på ops_alert_log'
);
SELECT ok(
  NOT has_table_privilege('authenticated', 'public.ops_http_requests', 'SELECT')
  AND NOT has_table_privilege('anon', 'public.ops_http_requests', 'SELECT')
  AND NOT has_table_privilege('authenticated', 'public.ops_alert_log', 'SELECT')
  AND NOT has_table_privilege('anon', 'public.ops_alert_log', 'SELECT'),
  'anon/authenticated kan inte läsa driftvaktens tabeller'
);
SELECT ok(
  NOT has_function_privilege('anon', 'public.check_ops_health(interval)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.check_ops_health(interval)', 'EXECUTE'),
  'check_ops_health kan inte köras av anon/authenticated'
);
SELECT ok(
  NOT has_function_privilege('anon', 'public.collect_ops_issues(interval, interval, interval, interval)', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.collect_ops_issues(interval, interval, interval, interval)', 'EXECUTE'),
  'collect_ops_issues kan inte köras av anon/authenticated'
);
SELECT ok(
  NOT has_function_privilege('anon', 'public.get_discord_ops_webhook_url()', 'EXECUTE')
  AND NOT has_function_privilege('authenticated', 'public.get_discord_ops_webhook_url()', 'EXECUTE'),
  'webhook-läsaren kan inte köras av anon/authenticated'
);
SELECT is(
  (SELECT schedule FROM cron.job WHERE jobname = 'ops-health-check'),
  '17 * * * *',
  'cron-jobbet ops-health-check körs minut 17 varje timme'
);

-- ===========================================================================
-- Tomt läge: inget larm, inget HTTP-anrop
-- ===========================================================================
DELETE FROM net._http_response;
DELETE FROM public.ops_http_requests;
DELETE FROM public.ops_alert_log;
DELETE FROM public.fortnox_sync_state;
DELETE FROM public.report_pipeline_queue;

CREATE TEMP TABLE queue_before AS SELECT coalesce(max(id), 0) AS max_id FROM net.http_request_queue;

SELECT is(
  public.check_ops_health() ->> 'reason',
  'allt grönt',
  'inga fel: vakten säger allt grönt'
);
SELECT is(
  (SELECT count(*)::int FROM net.http_request_queue WHERE id > (SELECT max_id FROM queue_before)),
  0,
  'inga fel: inget anrop till Discord'
);

-- ===========================================================================
-- Triggern kopplar request-id till funktionsnamn
-- ===========================================================================
CREATE TEMP TABLE posted AS
SELECT net.http_post(
  url := 'http://127.0.0.1:9/functions/v1/discover_emails?batch=5',
  body := '{}'::jsonb
) AS request_id;
SELECT net.http_post(url := 'https://discord.invalid/api/webhooks/x', body := '{}'::jsonb);

SELECT is(
  (SELECT m.function_name FROM public.ops_http_requests m
   WHERE m.request_id = (SELECT request_id FROM posted)),
  'discover_emails',
  'net.http_post mot en edge function sparar funktionsnamnet'
);
SELECT is(
  (SELECT count(*)::int FROM public.ops_http_requests),
  1,
  'anrop till andra URL:er (Discord) sparas inte'
);
DELETE FROM public.ops_http_requests;
DELETE FROM net.http_request_queue WHERE id > (SELECT max_id FROM queue_before);
SELECT is(
  public.ops_function_name_from_url('https://discord.com/api/webhooks/1/abc'),
  NULL,
  'andra URL:er än edge functions ger inget namn'
);

-- ===========================================================================
-- Fejkade fel
-- ===========================================================================
INSERT INTO public.ops_http_requests (request_id, function_name) VALUES
  (900001, 'discover_emails'),
  (900002, 'discover_emails'),
  (900003, 'discord_bot'),
  (900004, 'analyze_website'),
  (900005, 'fortnox_sync_invoices'),
  (900006, 'enrich_allabolag'),
  (900007, 'process_sequences');

INSERT INTO net._http_response (id, status_code, content, timed_out, error_msg, created) VALUES
  (900001, 546, '{"code":"WORKER_RESOURCE_LIMIT","message":"CPU Time exceeded"}', false, NULL, now() - interval '30 minutes'),
  (900002, 546, '{"code":"WORKER_RESOURCE_LIMIT","message":"CPU Time exceeded"}', false, NULL, now() - interval '10 minutes'),
  (900003, 500, '{"error":"crypto.subtle.timingSafeEqual is not a function"}', false, NULL, now() - interval '20 minutes'),
  (900004, 200, '{"ok":true}', false, NULL, now() - interval '5 minutes'),
  (900005, NULL, NULL, true, 'Timeout of 20000 ms reached', now() - interval '15 minutes'),
  -- Utanför fönstret (2 h): ska inte larmas.
  (900006, 401, '{"message":"Unauthorized"}', false, NULL, now() - interval '5 hours'),
  -- Trasig JSON får inte fälla vakten.
  (900007, 503, '{inte json', false, NULL, now() - interval '5 minutes'),
  -- Svar utan känd funktion (t.ex. ett Discord-anrop).
  (900008, 404, 'Not Found', false, NULL, now() - interval '5 minutes');

INSERT INTO public.fortnox_sync_state (resource, last_synced_at, last_run_at, last_error) VALUES
  ('invoices', now() - interval '5 hours', now() - interval '5 hours', NULL),
  ('supplier_invoices', now() - interval '10 minutes', now() - interval '10 minutes', NULL),
  ('vouchers', now() - interval '10 minutes', now() - interval '5 minutes', 'Fortnox svarade 503');

WITH c AS (
  INSERT INTO public.companies (name) VALUES ('Driftvakt testbolag') RETURNING id
)
INSERT INTO public.report_pipeline_queue
  (company_id, period_start, period_end, stage, status, completed_at)
SELECT c.id, date '2026-10-01', date '2026-10-31', 'report', 'done', now() - interval '40 days'
FROM c;

SELECT set_eq(
  $$ SELECT alert_key FROM public.collect_ops_issues() $$,
  ARRAY[
    'http:discover_emails:546',
    'http:discord_bot:500',
    'http:fortnox_sync_invoices:timeout',
    'http:process_sequences:503',
    'http:okänd mottagare:404',
    'fortnox_stale:invoices',
    'fortnox_error:vouchers',
    'report_stale'
  ],
  'fejkade svar och gamla synkar ger exakt de väntade felen (200 och svar äldre än 2 h ignoreras)'
);
SELECT matches(
  (SELECT line FROM public.collect_ops_issues() WHERE alert_key = 'http:discover_emails:546'),
  '^discover_emails: 2 × HTTP 546 WORKER_RESOURCE_LIMIT',
  'raden räknar svaren och visar felkoden ur svaret'
);
SELECT matches(
  (SELECT line FROM public.collect_ops_issues() WHERE alert_key = 'http:fortnox_sync_invoices:timeout'),
  'timeout Timeout of 20000 ms reached',
  'timeout visas med pg_nets felmeddelande'
);

-- ===========================================================================
-- Ingen webhook: ingen krasch, bara logg, ingen dedup-rad
-- ===========================================================================
SELECT is(
  public.check_ops_health() ->> 'reason',
  'discord_ops_webhook_url saknas',
  'utan webhook: vakten kraschar inte och säger varför'
);
SELECT is(
  (SELECT count(*)::int FROM public.ops_alert_log),
  0,
  'utan webhook: inget markeras som larmat (larmet går ut när webhooken finns)'
);

-- ===========================================================================
-- Med webhook: EN sammanfattning
-- ===========================================================================
SELECT vault.create_secret('https://discord.invalid/api/webhooks/driftvakt-test', 'discord_ops_webhook_url');

SELECT is(
  (public.check_ops_health() ->> 'new')::int,
  8,
  'med webhook: alla 8 nya fel tas med'
);
SELECT is(
  (SELECT count(*)::int FROM net.http_request_queue
   WHERE id > (SELECT max_id FROM queue_before)
     AND url = 'https://discord.invalid/api/webhooks/driftvakt-test'),
  1,
  'med webhook: exakt ett Discord-anrop per körning'
);
SELECT is(
  (SELECT count(*)::int FROM public.ops_alert_log),
  8,
  'med webhook: alla larmade fel sparas för dedup'
);

-- ===========================================================================
-- Samma fel igen samma dygn: inget nytt larm
-- ===========================================================================
SELECT is(
  public.check_ops_health() ->> 'reason',
  'redan larmat i dag',
  'andra körningen samma dygn: samma fel larmas inte igen'
);
SELECT is(
  (SELECT count(*)::int FROM net.http_request_queue
   WHERE id > (SELECT max_id FROM queue_before)
     AND url = 'https://discord.invalid/api/webhooks/driftvakt-test'),
  1,
  'andra körningen: inget nytt Discord-anrop'
);

-- ===========================================================================
-- Ett nytt fel: bara det larmas
-- ===========================================================================
INSERT INTO public.ops_http_requests (request_id, function_name) VALUES (900009, 'generate_monthly_reports');
INSERT INTO net._http_response (id, status_code, content, timed_out, created)
VALUES (900009, 503, '{"message":"Service Unavailable"}', false, now());

SELECT is(
  (public.check_ops_health() ->> 'new')::int,
  1,
  'ett nytt fel: bara det räknas som nytt'
);
SELECT matches(
  (SELECT convert_from(body, 'UTF8') FROM net.http_request_queue
   WHERE url = 'https://discord.invalid/api/webhooks/driftvakt-test'
   ORDER BY id DESC LIMIT 1),
  'generate_monthly_reports: 1 × HTTP 503',
  'det nya larmet innehåller det nya felet'
);
SELECT doesnt_match(
  (SELECT convert_from(body, 'UTF8') FROM net.http_request_queue
   WHERE url = 'https://discord.invalid/api/webhooks/driftvakt-test'
   ORDER BY id DESC LIMIT 1),
  'discover_emails',
  'det nya larmet upprepar inte redan larmade fel'
);

-- Nästa dygn larmas samma fel igen.
UPDATE public.ops_alert_log SET alert_day = alert_day - 1;
SELECT is(
  (public.check_ops_health() ->> 'new')::int,
  9,
  'nästa dygn: kvarstående fel larmas igen'
);

SELECT * FROM finish();
ROLLBACK;
