-- Stänger två hål som går att nå med bara den publika nyckeln (anon), som
-- ligger i CRM:ets webbkod. Verifierat i produktion 2026-11-29 med
-- has_function_privilege och pg_policies.
--
-- 1. 36 SECURITY DEFINER-funktioner i public gick att köra som anon via
--    /rest/v1/rpc. Värst är run_lead_data_job(p_function, p_body), som hämtar
--    cron_secret ur Vault och anropar valfri edge function med eget innehåll.
--    Orsak: Postgres ger EXECUTE till PUBLIC som standard, och Supabase lägger
--    dessutom uttryckliga grants till anon och authenticated.
-- 2. call_logs hade läspolicyn "Users can view call_logs" utan TO-roll, så den
--    gällde även anon.
--
-- Bara rättigheter ändras. Inga tabeller, kolumner eller rader rörs.
--
-- Vem som behåller rätten:
-- - postgres (ägaren) kör alla cron-jobb och anropar funktionerna inbördes
--   (alla anropande funktioner är SECURITY DEFINER). Ägaren påverkas inte av
--   REVOKE.
-- - service_role används av alla edge functions (supabaseAdmin), Mission
--   Control och VPS-skripten. Får uttrycklig GRANT nedan.
-- - authenticated behåller rätten på de fyra funktioner som CRM:ets frontend
--   eller RLS-policyer anropar som inloggad användare:
--     duplicate_quote, expire_overdue_quotes, log_call_and_schedule_followup
--       (dataProvider.ts)
--     is_admin (policyer på configuration)
--
-- rls_auto_enable lämnas orörd: det är en event trigger som inte kan anropas
-- via RPC.
--
-- Förebild: 20260928150000_nystartade_bolag.sql:127-128.

-- ---------------------------------------------------------------------------
-- Interna funktioner: bara ägaren och service_role.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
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
  ]
  LOOP
    -- to_regprocedure gör att en funktion som saknas i en miljö hoppas över
    -- i stället för att fälla hela migrationen.
    IF to_regprocedure(fn) IS NOT NULL THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
    ELSE
      RAISE NOTICE 'Hoppar över % (finns inte)', fn;
    END IF;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- Funktioner som CRM:et anropar som inloggad: stäng bara för anon.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.duplicate_quote(bigint)',
    'public.expire_overdue_quotes()',
    'public.log_call_and_schedule_followup(bigint, bigint, text, text, integer, text, text)',
    'public.is_admin()'
  ]
  LOOP
    IF to_regprocedure(fn) IS NOT NULL THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', fn);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', fn);
    ELSE
      RAISE NOTICE 'Hoppar över % (finns inte)', fn;
    END IF;
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- call_logs: läsning bara för inloggade.
-- ---------------------------------------------------------------------------
ALTER POLICY "Users can view call_logs" ON public.call_logs TO authenticated;
REVOKE ALL ON TABLE public.call_logs FROM anon;
