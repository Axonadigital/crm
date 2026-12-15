-- Kvalitetsgrinden för månadsrapporter (20261215120000_monthly_report_quality_gate.sql).
--
-- Låser fast:
--   1. de tre nya kolumnerna och deras typer,
--   2. att quality_score bara tillåter 0–100 (eller NULL för äldre rapporter),
--   3. att flaggan monthly_reports_auto_send finns och startar AV,
--   4. att inloggade bara kan läsa flaggan, inte slå på den.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;

SELECT plan(11);

SELECT has_column('public', 'monthly_reports', 'quality_score', 'quality_score finns');
SELECT col_type_is('public', 'monthly_reports', 'quality_score', 'smallint', 'quality_score är smallint');
SELECT col_type_is('public', 'monthly_reports', 'quality_passed', 'boolean', 'quality_passed är boolean');
SELECT col_type_is('public', 'monthly_reports', 'quality', 'jsonb', 'quality är jsonb');
SELECT col_is_null('public', 'monthly_reports', 'quality_score', 'quality_score är nullbar (äldre rapporter)');

-- Fixtur: en kund och en rapport att uppdatera (rullas tillbaka).
INSERT INTO public.companies (id, name) VALUES (990001, 'pgTAP Rapportkund');
INSERT INTO public.monthly_reports (id, company_id, period, status, selected_upsells)
VALUES (990001, 990001, '2026-11-01', 'draft', '[]'::jsonb);

SELECT lives_ok(
  $$ UPDATE public.monthly_reports
       SET quality_score = 92, quality_passed = true,
           quality = '{"version":1,"score":92,"passed":true,"blockers":0,"issues":[]}'::jsonb
     WHERE id = 990001 $$,
  'en poäng inom 0–100 sparas'
);

SELECT throws_ok(
  $$ UPDATE public.monthly_reports SET quality_score = 101 WHERE id = 990001 $$,
  '23514',
  NULL,
  'poäng över 100 avvisas'
);

SELECT throws_ok(
  $$ UPDATE public.monthly_reports SET quality_score = -1 WHERE id = 990001 $$,
  '23514',
  NULL,
  'negativ poäng avvisas'
);

SELECT is(
  (SELECT enabled FROM public.app_flags WHERE key = 'monthly_reports_auto_send'),
  false,
  'monthly_reports_auto_send finns och är AV'
);

-- Inloggade får läsa flaggan men inte ändra den (bara service role).
SET LOCAL ROLE authenticated;
SELECT is(
  (SELECT count(*)::int FROM public.app_flags WHERE key = 'monthly_reports_auto_send'),
  1,
  'authenticated kan läsa flaggan'
);
SELECT throws_ok(
  $$ UPDATE public.app_flags SET enabled = true WHERE key = 'monthly_reports_auto_send' $$,
  '42501',
  NULL,
  'authenticated kan inte slå på automatiskt utskick'
);
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
