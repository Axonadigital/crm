-- Offertautomationens trigger autentiserar sig med cron-hemligheten i stället
-- för service_role-nyckeln.
--
-- Varför: sedan säkerhetsfixen 2026-11-29 kontrollerar orchestrate_proposal
-- servernyckeln på riktigt. Vault `service_role_key` innehöll den läckta
-- nyckeln, som inte är densamma som edge functions har, så triggern fick 401.
-- `cron_secret` finns redan i både Vault och edge (CRON_SECRET) och används av
-- alla cron-anrop, så triggern behöver ingen egen kopia av en servernyckel.
-- Vault `service_role_key` används därefter inte av något och kan tas bort
-- när nycklarna roteras (docs/security/nyckelbyte-2026-11.md).
--
-- Bara funktionskroppen byts. Inga tabeller eller data ändras.

CREATE OR REPLACE FUNCTION public.trigger_proposal_generation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  edge_function_url text;
  cron_secret text;
  payload jsonb;
BEGIN
  -- Only fire when stage changes TO "generating-proposal"
  IF NEW.stage IS DISTINCT FROM 'generating-proposal' THEN
    RETURN NEW;
  END IF;

  -- Build the edge function URL from env
  edge_function_url := current_setting('app.settings.supabase_url', true);
  IF edge_function_url IS NULL OR edge_function_url = '' THEN
    -- Try the vault for the URL
    SELECT decrypted_secret INTO edge_function_url
    FROM vault.decrypted_secrets
    WHERE name = 'supabase_url'
    LIMIT 1;
  END IF;

  SELECT decrypted_secret INTO cron_secret
  FROM vault.decrypted_secrets
  WHERE name = 'cron_secret'
  LIMIT 1;

  -- Silently skip if config is missing (don't block deal updates)
  IF edge_function_url IS NULL OR cron_secret IS NULL THEN
    RAISE WARNING 'proposal_automation: missing supabase_url or cron_secret in vault — skipping auto-proposal';
    RETURN NEW;
  END IF;

  payload := jsonb_build_object(
    'deal_id', NEW.id,
    'company_id', NEW.company_id,
    'sales_id', NEW.sales_id,
    'deal_name', NEW.name,
    'deal_amount', NEW.amount,
    'deal_category', NEW.category
  );

  -- Fire-and-forget HTTP call to the edge function
  PERFORM net.http_post(
    url     := edge_function_url || '/functions/v1/orchestrate_proposal',
    body    := payload,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', cron_secret
    ),
    timeout_milliseconds := 10000
  );

  RETURN NEW;
END;
$$;

-- Triggerfunktion: körs av triggern oavsett EXECUTE, ingen annan ska anropa den.
REVOKE EXECUTE ON FUNCTION public.trigger_proposal_generation() FROM PUBLIC, anon, authenticated;
