-- Stäng de sista funktionerna som anon (den publika nyckeln) kunde köra.
--
-- VARFÖR: Postgres ger PUBLIC EXECUTE på nya funktioner, och Supabase ger
-- dessutom anon en egen EXECUTE. Säkerhetsfixen 2026-11-29
-- (20261129015915_revoke_public_rpc_execute.sql) stängde alla SECURITY
-- DEFINER-funktioner. Kvar var 19 SECURITY INVOKER-funktioner. De går inte
-- förbi RLS, men anon kunde ändå anropa dem via /rest/v1/rpc. Exempel:
-- get_customer_visibility_dashboard, Kundradarns data.
--
-- Verifierat 2026-11-30 innan ändringen:
--   * Prod (bara SELECT): exakt dessa 19 plus rls_auto_enable() (en
--     event-trigger-funktion som inte går att anropa via RPC) är körbara för
--     anon. authenticated och service_role har egna uttryckliga GRANT, alltså
--     inte bara via PUBLIC.
--   * Ingen anropas utan inloggning: CRM-frontenden anropar dem bara inloggad
--     (dataProvider, OutreachPage). Edge-funktionerna kör med service role
--     (supabaseAdmin), och de publika sidorna (inloggning, registrering,
--     lösenord) anropar ingen av dem. Varken webbplatsen eller Mission Control
--     anropar dem. Övriga används bara inifrån andra SQL-funktioner och
--     triggers, som körs som inloggad användare eller som ägaren.
--
-- Icke-destruktiv: bara rättigheter, inga data eller definitioner ändras.
-- GRANT till authenticated och service_role står med uttryckligen så att
-- inget beror på PUBLIC. Versionen ligger efter
-- 20261130090000_customer_radar_match_full_report_period.sql
-- (CREATE OR REPLACE behåller rättigheterna, men ordningen gör avsikten tydlig).

DO $$
DECLARE
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.get_avatar_for_email(text)',
    'public.get_customer_visibility_dashboard(date)',
    'public.get_domain_favicon(text)',
    'public.get_email_send_stats(timestamp with time zone, timestamp with time zone)',
    'public.get_monthly_analysis_status_summary()',
    'public.get_note_attachments_function_url()',
    'public.get_scanner_lead_stats(timestamp with time zone, timestamp with time zone)',
    'public.lead_offer(jsonb)',
    'public.merge_contacts(bigint, bigint)',
    'public.outreach_clean_email(text)',
    'public.outreach_company_form(text, text)',
    'public.outreach_consent_call_note(text, text)',
    'public.outreach_domain(text)',
    'public.outreach_feed_call_queue(integer, boolean)',
    'public.outreach_feed_call_queue_consent(integer, boolean)',
    'public.outreach_is_directory_domain(text)',
    'public.outreach_is_free_mailbox(text)',
    'public.outreach_is_sole_trader(text)',
    'public.outreach_org_number(text)'
  ]
  LOOP
    -- IF EXISTS-skydd: hoppa över en funktion som saknas i stället för att
    -- fälla hela migrationen. pgTAP-testet 004 visar om något saknas.
    IF to_regprocedure(fn) IS NULL THEN
      RAISE WARNING 'revoke_anon_execute: % finns inte, hoppar över', fn;
      CONTINUE;
    END IF;
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated, service_role', fn);
  END LOOP;
END
$$;
