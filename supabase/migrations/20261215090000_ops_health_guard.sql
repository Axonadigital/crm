-- Driftvakt: fångar tysta fel i cron-anrop och synkar som slutat gå.
--
-- Varför: pg_cron loggar "succeeded" så fort net.http_post har KÖAT anropet,
-- oavsett vad edge-funktionen svarar. I december 2026 svarade discover_emails
-- 546 (CPU-gräns) i varje körning och discord_bot 500 vid varje anrop utan att
-- något larmade (integrationsgranskningen 2026-12-15, avsnitt 0 och 1).
-- net._http_response sparar svaren bara ca 6 timmar, så en vakt måste läsa dem
-- regelbundet innan de försvinner.
--
-- Vad (helt additivt, inga befintliga objekt ändras):
--   1. ops_http_requests: request-id → edge-funktionens namn. pg_net sparar inte
--      URL:en i svarstabellen, så utan den här kopplingen går det bara att säga
--      "något svarade 546". Fylls av en trigger på net.http_request_queue som
--      bara sparar funktionsnamnet (aldrig headers, body eller hela URL:en).
--   2. ops_alert_log: vilka fel som redan larmats i dag (dedup per fel och dygn).
--   3. get_discord_ops_webhook_url(): läser Vault 'discord_ops_webhook_url',
--      en EGEN larmkanal skild från säljnotiserna.
--   4. collect_ops_issues(): samlar alla aktuella fel (svarskoder ≥ 400,
--      timeouts, gammal Fortnox-synk, gammal rapportkörning, gammal
--      marknadssynk om den finns). Ren läsning.
--   5. check_ops_health(): körs varje timme (cron i nästa migration), larmar
--      EN sammanfattning med bara nya fel. Saknas webhooken: bara logg.
--
-- Inget i den här migrationen anropas förrän cron-registreringen i
-- 20261215090100_ops_health_guard_cron.sql har körts.

-- ---------------------------------------------------------------------------
-- 1) Request-id → funktionsnamn
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ops_http_requests (
  request_id bigint PRIMARY KEY,
  function_name text NOT NULL CHECK (length(function_name) <= 100),
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.ops_http_requests IS
  'Driftvakt: pg_net request-id → edge function-namn, så att svar i net._http_response kan knytas till en funktion. Bara namnet sparas. Gallras efter 2 dygn av check_ops_health().';

CREATE INDEX IF NOT EXISTS idx_ops_http_requests_created
  ON public.ops_http_requests (created_at);

ALTER TABLE public.ops_http_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ops_http_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ops_http_requests TO service_role;

-- Funktionsnamnet ur en URL som .../functions/v1/<namn>[/...][?...].
-- Andra URL:er (Discord-webhooks m.m.) ger NULL och sparas inte.
CREATE OR REPLACE FUNCTION public.ops_function_name_from_url(p_url text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  SELECT left(substring(p_url FROM '/functions/v1/([A-Za-z0-9_-]+)'), 100);
$$;

REVOKE EXECUTE ON FUNCTION public.ops_function_name_from_url(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ops_function_name_from_url(text) TO service_role;

-- Triggern får ALDRIG fälla ett anrop: allt fångas och sväljs, så att ett fel
-- här i värsta fall ger "okänd funktion" i larmet, aldrig ett uteblivet anrop.
CREATE OR REPLACE FUNCTION public.ops_record_http_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  fn text;
BEGIN
  BEGIN
    fn := public.ops_function_name_from_url(NEW.url);
    IF fn IS NOT NULL THEN
      INSERT INTO public.ops_http_requests (request_id, function_name)
      VALUES (NEW.id, fn)
      ON CONFLICT (request_id) DO NOTHING;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.ops_record_http_request() FROM PUBLIC, anon, authenticated;

-- net.http_request_queue ägs av pg_net. Har rollen inte TRIGGER-rätt (eller
-- saknas pg_net) hoppar vi över triggern i stället för att fälla migrationen;
-- vakten fungerar då ändå, men larmen säger "okänd funktion".
DO $$
BEGIN
  IF to_regclass('net.http_request_queue') IS NULL THEN
    RAISE NOTICE 'ops_health_guard: net.http_request_queue saknas, ingen trigger skapad';
    RETURN;
  END IF;
  EXECUTE 'DROP TRIGGER IF EXISTS ops_record_http_request ON net.http_request_queue';
  EXECUTE 'CREATE TRIGGER ops_record_http_request
             AFTER INSERT ON net.http_request_queue
             FOR EACH ROW EXECUTE FUNCTION public.ops_record_http_request()';
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'ops_health_guard: saknar TRIGGER-rätt på net.http_request_queue, larmen visar "okänd funktion"';
END $$;

-- ---------------------------------------------------------------------------
-- 2) Dedup: ett fel larmas en gång per dygn (svensk tid)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ops_alert_log (
  alert_key text NOT NULL CHECK (length(alert_key) <= 200),
  alert_day date NOT NULL,
  summary text NOT NULL,
  first_alerted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (alert_key, alert_day)
);

COMMENT ON TABLE public.ops_alert_log IS
  'Driftvakt: vilka fel som redan larmats och vilket dygn (Europe/Stockholm). Samma fel larmas igen först nästa dygn. Gallras efter 30 dagar.';

ALTER TABLE public.ops_alert_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ops_alert_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ops_alert_log TO service_role;

-- ---------------------------------------------------------------------------
-- 3) Egen larmkanal
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_discord_ops_webhook_url()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  url text;
BEGIN
  SELECT decrypted_secret INTO url
  FROM vault.decrypted_secrets
  WHERE name = 'discord_ops_webhook_url'
  LIMIT 1;
  RETURN nullif(url, '');
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_discord_ops_webhook_url() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4) Samla aktuella fel (ren läsning)
-- ---------------------------------------------------------------------------
-- Kort felkod ur ett JSON-svar ({"code": ...} / {"error": ...} / {"message": ...}).
-- Ogiltig JSON eller annat innehåll ger NULL i stället för att fälla vakten.
CREATE OR REPLACE FUNCTION public.ops_response_detail(p_content text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO ''
AS $$
DECLARE
  j jsonb;
BEGIN
  IF p_content IS NULL OR p_content !~ '^\s*\{' THEN
    RETURN NULL;
  END IF;
  j := p_content::jsonb;
  RETURN coalesce(j ->> 'code', j ->> 'error', j ->> 'message');
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.ops_response_detail(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ops_response_detail(text) TO service_role;

-- Returnerar en rad per fel: alert_key (stabil, används för dedup) och en
-- läsbar rad till larmet. Trösklarna är parametrar så att testet kan styra dem.
--   p_lookback       hur långt bak svar i net._http_response läses
--   p_fortnox_max    max ålder på senaste LYCKADE Fortnox-synk (körs varje timme)
--   p_report_max     max ålder på senaste klara rad i rapportkön (månadsvis den 5:e)
--   p_marketing_max  max ålder på senaste lyckade marknadssynk (sync_runs, fas 1)
CREATE OR REPLACE FUNCTION public.collect_ops_issues(
  p_lookback interval DEFAULT interval '2 hours',
  p_fortnox_max interval DEFAULT interval '3 hours',
  p_report_max interval DEFAULT interval '35 days',
  p_marketing_max interval DEFAULT interval '36 hours'
)
RETURNS TABLE (alert_key text, line text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  last_success timestamptz;
BEGIN
  -- a) Svarskoder ≥ 400, timeouts och nätverksfel från pg_net, per funktion
  --    och felsort. Bara `code`/`message` ur svaret visas, kortat, aldrig
  --    hela svarskroppen.
  IF to_regclass('net._http_response') IS NOT NULL THEN
    RETURN QUERY
    WITH failures AS (
      SELECT
        coalesce(m.function_name, 'okänd mottagare') AS fn,
        CASE
          WHEN r.timed_out THEN 'timeout'
          WHEN r.status_code IS NULL THEN 'nätverksfel'
          ELSE r.status_code::text
        END AS kind,
        r.status_code,
        r.created,
        left(coalesce(r.error_msg, public.ops_response_detail(r.content), ''), 80)
          AS detail
      FROM net._http_response r
      LEFT JOIN public.ops_http_requests m ON m.request_id = r.id
      WHERE r.created > now() - p_lookback
        AND (r.timed_out OR r.error_msg IS NOT NULL OR r.status_code IS NULL
             OR r.status_code >= 400)
    )
    SELECT
      format('http:%s:%s', f.fn, f.kind),
      format('%s: %s × %s%s (senast %s)',
        f.fn,
        count(*),
        CASE WHEN f.kind ~ '^[0-9]+$' THEN 'HTTP ' || f.kind ELSE f.kind END,
        CASE WHEN max(f.detail) <> '' THEN ' ' || max(f.detail) ELSE '' END,
        to_char(max(f.created) AT TIME ZONE 'Europe/Stockholm', 'HH24:MI'))
    FROM failures f
    GROUP BY f.fn, f.kind
    ORDER BY f.fn, f.kind;
  END IF;

  -- b) Fortnox: senaste lyckade synk per resurs (last_synced_at flyttas bara
  --    vid lyckad körning) och kvarliggande felmeddelande.
  RETURN QUERY
  SELECT
    format('fortnox_stale:%s', s.resource),
    format('Fortnox %s: senaste lyckade synk %s',
      s.resource,
      coalesce(to_char(s.last_synced_at AT TIME ZONE 'Europe/Stockholm', 'YYYY-MM-DD HH24:MI'), 'aldrig'))
  FROM public.fortnox_sync_state s
  WHERE s.last_synced_at IS NULL OR s.last_synced_at < now() - p_fortnox_max
  UNION ALL
  SELECT
    format('fortnox_error:%s', s.resource),
    format('Fortnox %s: senaste körningen felade: %s', s.resource, left(s.last_error, 120))
  FROM public.fortnox_sync_state s
  WHERE s.last_error IS NOT NULL AND s.last_error <> '';

  -- c) Rapportkörningen: senaste klara rad i rapportkön. Tom kö = inget att
  --    jämföra med, inget larm.
  SELECT max(q.completed_at) INTO last_success
  FROM public.report_pipeline_queue q
  WHERE q.status = 'done';
  IF last_success IS NOT NULL AND last_success < now() - p_report_max THEN
    RETURN QUERY SELECT
      'report_stale'::text,
      format('Rapportkön: senaste lyckade körning %s',
        to_char(last_success AT TIME ZONE 'Europe/Stockholm', 'YYYY-MM-DD'));
  END IF;

  -- d) Marknadssynken (sync_runs, fas 1). Finns inte i produktion än, därför
  --    dynamisk SQL: den här delen gör ingenting tills tabellen finns.
  IF to_regclass('public.sync_runs') IS NOT NULL THEN
    EXECUTE $q$
      SELECT max(finished_at) FROM public.sync_runs
      WHERE status IN ('succeeded', 'partial')
    $q$ INTO last_success;
    IF last_success IS NOT NULL AND last_success < now() - p_marketing_max THEN
      RETURN QUERY SELECT
        'marketing_stale'::text,
        format('Marknadssynk: senaste lyckade körning %s',
          to_char(last_success AT TIME ZONE 'Europe/Stockholm', 'YYYY-MM-DD HH24:MI'));
    END IF;
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.collect_ops_issues(interval, interval, interval, interval)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.collect_ops_issues(interval, interval, interval, interval)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 5) Timvis kontroll: en sammanfattning, bara nya fel
-- ---------------------------------------------------------------------------
-- Returnerar vad som hände (för loggen och testerna):
--   {"issues": n, "new": n, "sent": bool, "reason": "..."}
CREATE OR REPLACE FUNCTION public.check_ops_health(
  p_lookback interval DEFAULT interval '2 hours'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  today date := (now() AT TIME ZONE 'Europe/Stockholm')::date;
  webhook_url text;
  all_keys text[];
  all_lines text[];
  new_keys text[];
  new_lines text[];
  total_count integer;
  new_count integer;
  summary text;
BEGIN
  -- Gallring först, så tabellerna aldrig växer.
  DELETE FROM public.ops_http_requests WHERE created_at < now() - interval '2 days';
  DELETE FROM public.ops_alert_log WHERE alert_day < today - 30;

  SELECT coalesce(array_agg(i.alert_key ORDER BY i.alert_key), '{}'),
         coalesce(array_agg(i.line ORDER BY i.alert_key), '{}')
  INTO all_keys, all_lines
  FROM public.collect_ops_issues(p_lookback) i;
  total_count := cardinality(all_keys);

  -- Bara fel som inte redan larmats i dag.
  SELECT coalesce(array_agg(u.k ORDER BY u.k), '{}'),
         coalesce(array_agg(u.l ORDER BY u.k), '{}')
  INTO new_keys, new_lines
  FROM unnest(all_keys, all_lines) AS u(k, l)
  WHERE NOT EXISTS (
    SELECT 1 FROM public.ops_alert_log a
    WHERE a.alert_key = u.k AND a.alert_day = today
  );
  new_count := cardinality(new_keys);
  summary := array_to_string(new_lines, E'\n');

  IF new_count = 0 THEN
    RETURN jsonb_build_object('issues', total_count, 'new', 0, 'sent', false,
      'reason', CASE WHEN total_count = 0 THEN 'allt grönt' ELSE 'redan larmat i dag' END);
  END IF;

  webhook_url := public.get_discord_ops_webhook_url();
  IF webhook_url IS NULL THEN
    -- Ingen krasch och ingen dedup-rad: larmet skickas när webhooken finns.
    RAISE WARNING 'check_ops_health: % nya fel men Vault discord_ops_webhook_url saknas: %',
      new_count, left(summary, 500);
    RETURN jsonb_build_object('issues', total_count, 'new', new_count, 'sent', false,
      'reason', 'discord_ops_webhook_url saknas');
  END IF;

  -- Discord tillåter 4096 tecken i en embed-beskrivning.
  IF length(summary) > 3800 THEN
    summary := left(summary, 3800) || E'\n…';
  END IF;

  PERFORM net.http_post(
    url := webhook_url,
    body := jsonb_build_object(
      'embeds', jsonb_build_array(jsonb_build_object(
        'title', format('Driftvakt: %s nya fel', new_count),
        'description', summary || E'\n\nSamma fel larmas igen tidigast i morgon. Detaljer: function-loggarna i Supabase.',
        'color', 15158332
      ))
    ),
    headers := jsonb_build_object('Content-Type', 'application/json'),
    timeout_milliseconds := 10000
  );

  INSERT INTO public.ops_alert_log (alert_key, alert_day, summary)
  SELECT u.k, today, u.l FROM unnest(new_keys, new_lines) AS u(k, l)
  ON CONFLICT (alert_key, alert_day) DO NOTHING;

  RETURN jsonb_build_object('issues', total_count, 'new', new_count, 'sent', true,
    'reason', 'larm skickat');
END;
$$;

REVOKE EXECUTE ON FUNCTION public.check_ops_health(interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_ops_health(interval) TO service_role;
