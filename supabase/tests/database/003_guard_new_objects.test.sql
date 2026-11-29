-- Spärrar för NYA tabeller och funktioner (T-24, T-25 i
-- docs/marketing-platform-plan.md). Testerna är en "spärrhake": allt som fanns
-- 2026-11-30 står i en baslista (känd skuld), och allt som läggs till efter det
-- måste följa reglerna. Baslistorna får bara krympa, aldrig växa.
--
-- Rött test här betyder nästan alltid: din nya migration saknar
--   REVOKE ALL ON public.<tabell> FROM anon, authenticated;  + GRANT ...
--   REVOKE EXECUTE ON FUNCTION ... FROM PUBLIC, anon, authenticated; + GRANT ...
-- eller har en policy med USING (true). Se supabase/tests/README.md.
--
-- Lägg INTE till nya namn i baslistorna för att få grönt. Rätta migrationen.
-- När en gammal tabell/funktion rättas: ta bort den ur baslistan.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT plan(5);

-- ---------------------------------------------------------------------------
-- T-25 (tabeller): en ny tabell har inte kvar Supabases standardrättigheter.
-- Standarden ger authenticated "arwdDxt", alltså även TRUNCATE. Har
-- authenticated TRUNCATE har migrationen inte gjort REVOKE ALL.
-- ---------------------------------------------------------------------------
SELECT is_empty(
  $$
    SELECT c.relname::text
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND has_table_privilege('authenticated', c.oid, 'TRUNCATE')
      AND c.relname <> ALL (ARRAY[
        -- Baslista 2026-11-30: tabeller med standardrättigheter kvar.
        'backfill_queue', 'calendar_events', 'call_logs', 'companies',
        'configuration', 'contact_notes', 'contacts', 'customer_details',
        'deal_notes', 'deals', 'email_sends', 'email_templates',
        'enrichment_log', 'favicons_excluded_domains', 'feedback_items',
        'fortnox_contracts', 'fortnox_invoices', 'fortnox_supplier_invoices',
        'fortnox_sync_state', 'fortnox_voucher_rows', 'fortnox_vouchers',
        'integration_oauth_states', 'integration_tokens', 'lead_import_runs',
        'lead_import_sources', 'mc_ads_daily', 'mc_agent_events',
        'mc_agent_messages', 'mc_agents', 'mc_approval_events', 'mc_approvals',
        'mc_boardroom_requests', 'mc_chief_messages', 'mc_dev_requests',
        'mc_job_heartbeats', 'mc_outreach_suppressions',
        'mc_push_subscriptions', 'mc_runs', 'mc_settings',
        'mc_studio_film_krokar', 'mc_studio_film_referenser',
        'mc_studio_filmer', 'mc_studio_kommentarer', 'mc_studio_krokar',
        'mc_studio_matvarden', 'mc_studio_referenser', 'mc_upptackt',
        'mc_usage', 'meeting_transcriptions', 'monthly_reports',
        'outreach_inbound', 'outreach_suppressions', 'quote_line_items',
        'quote_pipeline_steps', 'quote_snapshots',
        'quote_validation_failures', 'quotes', 'report_pipeline_queue',
        'sales', 'sales_entries', 'scanner_public_requests', 'scanner_scans',
        'scrape_runs', 'search_profiles', 'sequence_enrollments',
        'sequence_run_log', 'sequence_steps', 'sequences', 'site_event_keys',
        'site_events', 'subscriptions', 'tags', 'tasks', 'website_snapshots'
      ]::name[])
  $$,
  'T-25: ny tabell i public har uttrycklig REVOKE/GRANT (authenticated saknar TRUNCATE)'
);

-- ---------------------------------------------------------------------------
-- T-25 (funktioner): en ny funktion är inte körbar för anon. Postgres ger
-- EXECUTE till PUBLIC som standard, så en funktion utan REVOKE fångas här.
-- Gäller även SECURITY INVOKER-funktioner. Triggerfunktioner och funktioner
-- som tillhör extensions räknas inte.
-- ---------------------------------------------------------------------------
SELECT is_empty(
  $$
    SELECT p.proname || '(' || oidvectortypes(p.proargtypes) || ')'
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('public', 'private', 'portal')
      AND p.prokind = 'f'
      AND p.prorettype <> 'trigger'::regtype
      AND has_function_privilege('anon', p.oid, 'EXECUTE')
      AND NOT EXISTS (
        SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e'
      )
      AND p.proname || '(' || oidvectortypes(p.proargtypes) || ')' <> ALL (ARRAY[
        -- Baslista 2026-11-30: SECURITY INVOKER-funktioner som anon kan köra.
        -- De går förbi inget (RLS och tabellrättigheter gäller), men ska på
        -- sikt få REVOKE ... FROM PUBLIC, anon.
        'get_avatar_for_email(text)',
        'get_customer_visibility_dashboard(date)',
        'get_domain_favicon(text)',
        'get_email_send_stats(timestamp with time zone, timestamp with time zone)',
        'get_monthly_analysis_status_summary()',
        'get_note_attachments_function_url()',
        'get_scanner_lead_stats(timestamp with time zone, timestamp with time zone)',
        'lead_offer(jsonb)',
        'merge_contacts(bigint, bigint)',
        'outreach_clean_email(text)',
        'outreach_company_form(text, text)',
        'outreach_consent_call_note(text, text)',
        'outreach_domain(text)',
        'outreach_feed_call_queue(integer, boolean)',
        'outreach_feed_call_queue_consent(integer, boolean)',
        'outreach_is_directory_domain(text)',
        'outreach_is_free_mailbox(text)',
        'outreach_is_sole_trader(text)',
        'outreach_org_number(text)'
      ]::text[])
  $$,
  'T-25: ny funktion har uttrycklig REVOKE EXECUTE (anon kan inte köra den)'
);

-- ---------------------------------------------------------------------------
-- T-24 (REGEL 5, 6): ingen policy alls får gälla anon/PUBLIC med USING (true)
-- eller WITH CHECK (true). Ingen baslista: detta har aldrig varit tillåtet.
-- ---------------------------------------------------------------------------
SELECT is_empty(
  $$
    SELECT tablename || ': ' || policyname
    FROM pg_policies
    WHERE schemaname IN ('public', 'private', 'portal')
      AND roles && ARRAY['public', 'anon']::name[]
      AND (qual = 'true' OR with_check = 'true')
  $$,
  'T-24: ingen policy ger anon/PUBLIC USING (true) eller WITH CHECK (true)'
);

-- ---------------------------------------------------------------------------
-- T-24: en NY tabell får inte ha policyer med USING (true)/WITH CHECK (true),
-- inte ens för authenticated. Nya tabeller ska ha policyer som begränsar på
-- något (ägare, team, kund). Baslistan är tabeller som redan har sådana.
-- ---------------------------------------------------------------------------
SELECT is_empty(
  $$
    SELECT DISTINCT tablename::text
    FROM pg_policies
    WHERE schemaname IN ('public', 'private', 'portal')
      AND (qual = 'true' OR with_check = 'true')
      AND tablename <> ALL (ARRAY[
        -- Baslista 2026-11-30.
        'call_logs', 'companies', 'configuration', 'contact_notes',
        'contacts', 'deal_notes', 'deals', 'favicons_excluded_domains',
        'fortnox_contracts', 'fortnox_invoices', 'fortnox_supplier_invoices',
        'fortnox_sync_state', 'fortnox_voucher_rows', 'fortnox_vouchers',
        'mc_ads_daily', 'mc_agent_events', 'mc_agent_messages', 'mc_agents',
        'mc_approval_events', 'mc_approvals', 'mc_boardroom_requests',
        'mc_chief_messages', 'mc_dev_requests', 'mc_job_heartbeats',
        'mc_outreach_suppressions', 'mc_push_subscriptions', 'mc_runs',
        'mc_settings', 'mc_usage', 'outreach_inbound',
        'outreach_suppressions', 'quote_pipeline_steps', 'sales',
        'sequence_run_log', 'site_event_keys', 'site_events',
        'subscriptions', 'tags', 'tasks'
      ]::name[])
  $$,
  'T-24: ny tabell har ingen policy med USING (true) / WITH CHECK (true)'
);

-- ---------------------------------------------------------------------------
-- RLS gäller även nya scheman som skapas för marknadsplattformen.
-- ---------------------------------------------------------------------------
SELECT is_empty(
  $$
    SELECT n.nspname || '.' || c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'private', 'portal')
      AND c.relkind IN ('r', 'p')
      AND NOT c.relrowsecurity
  $$,
  'alla tabeller i public/private/portal har RLS påslaget'
);

SELECT * FROM finish();
ROLLBACK;
