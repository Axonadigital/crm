-- Låser fast säkerhetsfixen 2026-11-29 (20261129015915_revoke_public_rpc_execute.sql):
-- anon (den publika nyckeln i webbkoden) får inte kunna köra några
-- SECURITY DEFINER-funktioner via /rest/v1/rpc.
--
-- Om ett test här blir rött har en migration återinfört ett hål, eller så har
-- en funktion bytt signatur. Byt inte signaturen i listan utan att först läsa
-- migrationen ovan.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT plan(41);

-- ---------------------------------------------------------------------------
-- T-12 (generellt): ingen anropbar SECURITY DEFINER-funktion i public eller
-- private har EXECUTE för anon. anon ärver PUBLIC, så testet täcker båda.
-- Triggerfunktioner kan inte anropas via RPC och räknas inte.
-- ---------------------------------------------------------------------------
SELECT is_empty(
  $$
    SELECT p.oid::regprocedure::text
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'private', 'portal')
      AND p.prosecdef
      AND p.prokind = 'f'
      AND p.prorettype <> 'trigger'::regtype
      AND has_function_privilege('anon', p.oid, 'EXECUTE')
  $$,
  'T-12: ingen SECURITY DEFINER-funktion i public/private/portal är körbar för anon'
);

-- ---------------------------------------------------------------------------
-- Interna funktioner (cron, edge functions): varken anon eller authenticated.
-- Exakt listan från migrationen. En funktion som saknas ger rött test, vilket
-- är avsiktligt: då har den döpts om och listan ska uppdateras medvetet.
-- ---------------------------------------------------------------------------
SELECT ok(
  to_regprocedure(fn) IS NOT NULL
    AND NOT has_function_privilege('anon', to_regprocedure(fn), 'EXECUTE')
    AND NOT has_function_privilege('authenticated', to_regprocedure(fn), 'EXECUTE')
    AND has_function_privilege('service_role', to_regprocedure(fn), 'EXECUTE'),
  format('%s: bara service_role (och ägaren) får köra', fn)
)
FROM unnest(ARRAY[
  'public.check_stuck_backfill_items()',
  'public.check_stuck_pipeline_items()',
  'public.claim_backfill_batch(integer)',
  'public.claim_lead_import_source(bigint, timestamp with time zone)',
  'public.claim_pipeline_queue_batch(text, integer)',
  'public.cleanup_system_logs()',
  'public.complete_backfill_item(bigint, boolean, text, timestamp with time zone)',
  'public.complete_pipeline_queue_item(bigint, boolean, text, timestamp with time zone)',
  'public.enroll_from_scan_results(integer, boolean)',
  'public.is_suppressed(text, text, text, bigint, boolean)',
  'public.mc_close_stale_runs()',
  'public.mc_expire_approvals()',
  'public.notify_discord(text, text, integer, text)',
  'public.outreach_prior_contact(bigint, bigint)',
  'public.outreach_related_company_ids(bigint)',
  'public.run_auto_scrape()',
  'public.run_backfill_tick()',
  'public.run_build_proposal_assets()',
  'public.run_enroll_from_scans()',
  'public.run_fortnox_invoice_sync()',
  'public.run_fortnox_supplier_invoice_sync()',
  'public.run_fortnox_voucher_sync()',
  'public.run_lead_data_job(text, jsonb)',
  'public.run_monthly_reports()',
  'public.run_monthly_website_snapshots()',
  'public.run_pipeline_tick(text)',
  'public.run_poll_gmail_replies()',
  'public.run_process_sequences()',
  'public.seed_backfill_queue(smallint)',
  'public.seed_monthly_pipeline_queue()',
  'public.seed_weekly_pipeline_queue()',
  'public.site_events_summary(bigint, date, date)'
]) AS fn;

-- ---------------------------------------------------------------------------
-- Funktioner som CRM:et anropar som inloggad: stängda för anon, öppna för
-- authenticated (annars går frontend sönder).
-- ---------------------------------------------------------------------------
SELECT ok(
  to_regprocedure(fn) IS NOT NULL
    AND NOT has_function_privilege('anon', to_regprocedure(fn), 'EXECUTE')
    AND has_function_privilege('authenticated', to_regprocedure(fn), 'EXECUTE'),
  format('%s: authenticated ja, anon nej', fn)
)
FROM unnest(ARRAY[
  'public.duplicate_quote(bigint)',
  'public.expire_overdue_quotes()',
  'public.log_call_and_schedule_followup(bigint, bigint, text, text, integer, text, text)',
  'public.is_admin()'
]) AS fn;

-- ---------------------------------------------------------------------------
-- Beteende: anropet nekas faktiskt när man kör som anon. Värst var
-- run_lead_data_job, som hämtar cron_secret ur Vault.
-- ---------------------------------------------------------------------------
SET LOCAL ROLE anon;

SELECT throws_ok(
  $$ SELECT public.run_lead_data_job('x', '{}'::jsonb) $$,
  '42501',
  NULL,
  'anon nekas run_lead_data_job'
);

SELECT throws_ok(
  $$ SELECT public.notify_discord('t', 'm', 0, 'x') $$,
  '42501',
  NULL,
  'anon nekas notify_discord'
);

SELECT throws_ok(
  $$ SELECT public.is_admin() $$,
  '42501',
  NULL,
  'anon nekas is_admin'
);

RESET ROLE;

-- Ägaren av funktionerna (postgres) påverkas inte av REVOKE. Ett sista
-- sanity-test att vi är tillbaka som postgres.
SELECT is(current_user::text, 'postgres', 'rollen återställd till postgres');

SELECT * FROM finish();
ROLLBACK;
