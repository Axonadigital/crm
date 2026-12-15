-- Kvalitetsgrind för månadsrapporter (feat/rapportkvalitet, 2026-12-15).
--
-- Varför: 160 rapportutkast väntar på manuell granskning och bara 5 har
-- någonsin skickats. Rasmus vill kunna skicka automatiskt, men bara när
-- kvaliteten är toppklass. generate_monthly_reports kör nu en deterministisk
-- grind (_shared/monthlyReport/reportQualityGate.ts) och sparar poäng och
-- brister här, så CRM:ets godkännandevy kan visa VARFÖR en rapport behöver
-- ändras.
--
-- Helt additivt: tre nya nullbara kolumner och en ny flaggrad. Inga befintliga
-- kolumner, rader eller policyer ändras. Äldre rapporter får NULL (= ej
-- granskad) och räknas aldrig som godkända.

ALTER TABLE public.monthly_reports
  ADD COLUMN IF NOT EXISTS quality_score smallint,
  ADD COLUMN IF NOT EXISTS quality_passed boolean,
  ADD COLUMN IF NOT EXISTS quality jsonb;

COMMENT ON COLUMN public.monthly_reports.quality_score IS
  'Kvalitetsgrindens poäng 0–100 (reportQualityGate.ts). NULL = ej granskad.';
COMMENT ON COLUMN public.monthly_reports.quality_passed IS
  'True när rapporten saknar blockerande brister och har minst 80 poäng. '
  'Krav för framtida automatiskt utskick (app_flags.monthly_reports_auto_send).';
COMMENT ON COLUMN public.monthly_reports.quality IS
  'Fullt grindresultat: {version, score, passed, blockers, issues[], checked_at}.';

-- Poängen måste ligga inom 0–100. NOT VALID + VALIDATE så att befintliga rader
-- (alla NULL) inte låser tabellen längre än nödvändigt.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'monthly_reports_quality_score_range'
      AND conrelid = 'public.monthly_reports'::regclass
  ) THEN
    ALTER TABLE public.monthly_reports
      ADD CONSTRAINT monthly_reports_quality_score_range
      CHECK (quality_score IS NULL OR quality_score BETWEEN 0 AND 100) NOT VALID;
    ALTER TABLE public.monthly_reports
      VALIDATE CONSTRAINT monthly_reports_quality_score_range;
  END IF;
END
$$;

-- Flaggan för automatiskt utskick. Startläge AV. Själva utskicket är inte
-- byggt — flaggan läses fail-closed av reportAutoSend.ts (saknad rad, fel
-- eller allt annat än exakt true = inget automatiskt utskick). Bara service
-- role kan ändra app_flags (se 20261130120000_app_flags_ads_freeze.sql).
INSERT INTO public.app_flags (key, enabled, reason, updated_by)
VALUES (
  'monthly_reports_auto_send',
  false,
  'Automatiskt utskick av månadsrapporter. Får bara skicka rapporter med quality_passed = true.',
  'migration 20261217120000'
)
ON CONFLICT (key) DO NOTHING;
