-- Låser fast 20261130130000_revoke_anon_execute_invoker_functions.sql:
-- de 19 SECURITY INVOKER-funktioner som anon tidigare kunde köra via
-- /rest/v1/rpc är nu stängda för anon. authenticated (CRM-frontenden) och
-- service_role (edge-funktionerna) kan fortfarande köra dem.
--
-- Rött test: en migration har återinfört EXECUTE för anon/PUBLIC (t.ex. via
-- DROP + CREATE utan REVOKE), eller så har en funktion bytt signatur. Byt inte
-- signaturen i listan utan att först läsa migrationen ovan.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT plan(23);

SELECT ok(
  to_regprocedure(fn) IS NOT NULL
    AND NOT has_function_privilege('anon', to_regprocedure(fn), 'EXECUTE')
    AND has_function_privilege('authenticated', to_regprocedure(fn), 'EXECUTE')
    AND has_function_privilege('service_role', to_regprocedure(fn), 'EXECUTE'),
  format('%s: authenticated och service_role ja, anon nej', fn)
)
FROM unnest(ARRAY[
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
]) AS fn;

-- ---------------------------------------------------------------------------
-- Beteende: anon nekas faktiskt, authenticated släpps igenom.
-- ---------------------------------------------------------------------------
SET LOCAL ROLE anon;

SELECT throws_ok(
  $$ SELECT public.get_customer_visibility_dashboard(current_date) $$,
  '42501',
  NULL,
  'anon nekas get_customer_visibility_dashboard (Kundradarn)'
);

SELECT throws_ok(
  $$ SELECT public.merge_contacts(1, 2) $$,
  '42501',
  NULL,
  'anon nekas merge_contacts'
);

RESET ROLE;
SET LOCAL ROLE authenticated;

SELECT lives_ok(
  $$ SELECT public.outreach_domain('https://www.example.se/x') $$,
  'authenticated kan köra outreach_domain'
);

RESET ROLE;

SELECT is(current_user::text, 'postgres', 'rollen återställd till postgres');

SELECT * FROM finish();
ROLLBACK;
