-- Driftvakt: registrera den timvisa körningen av check_ops_health().
--
-- Varför en egen migration: funktionerna i 20261215090000_ops_health_guard.sql
-- kan läggas ut och provköras för hand (SELECT public.check_ops_health();)
-- innan något börjar köras automatiskt. Den här filen slår på det.
--
-- Minut 17: undviker de upptagna minuterna (:05, :07, :10, :37, :45, :50) och
-- läser därför svar från de flesta timjobben innan net._http_response gallras.
-- Själva vakten gör inget HTTP-anrop när allt är grönt.
CREATE EXTENSION IF NOT EXISTS pg_cron;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'ops-health-check') THEN
    PERFORM cron.unschedule('ops-health-check');
  END IF;
END $$;

SELECT cron.schedule(
  'ops-health-check',
  '17 * * * *',
  $$SELECT public.check_ops_health();$$
);
