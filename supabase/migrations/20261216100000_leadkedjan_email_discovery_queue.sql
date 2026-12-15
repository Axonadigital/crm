-- Leadkedjan: mejlutvinning i kö, tålig enrollment och en driftvakt.
--
-- Varför (integrationsgranskningen 2026-12-15, avsnitt 30):
--  * discover_emails tog 25–30 företag per anrop och dog på CPU-gränsen
--    (HTTP 546 "CPU Time exceeded") i 12 av 12 körningar 10 och 14 dec.
--    Inget företag fick adress, så enroll_from_scan_results hittade inga nya
--    kandidater: 0 sekvensinskrivningar sedan 2026-10-16 trots 245 skrapade
--    bolag. pg_cron visade ändå "succeeded" — felet var tyst.
--  * En enda trasig kandidat i enroll_from_scan_results (t.ex. ett fel i en
--    insert) rullade tillbaka HELA körningen.
--
-- Vad (allt additivt; inga tabeller eller kolumner tas bort, ingen data ändras):
--  1. public.email_discovery_queue — en rad per företag med tydlig status
--     (pending/processing/found/none/failed). Samma mönster som
--     backfill_queue (20260708120000): claim med självläkning efter 15 min,
--     complete med fencing token.
--  2. seed/claim/complete/release-funktioner, bara för service_role.
--  3. run_discover_emails_tick() + cron 'discover-emails' var 10:e minut med
--     små batchar (5 st). Vakt enligt cron-dieten (20261007150000): inget
--     HTTP-anrop när kön är tom.
--  4. enroll_from_scan_results: varje kandidat i en egen undantagsblock, och
--     ofullständiga leads (ogiltig adress, saknat namn) hoppas över med orsak.
--     Samma signatur, så befintliga rättigheter består.
--  5. lead_chain_health() (läsbar status för en driftvakt) och
--     check_lead_chain_health() (Discord-larm via notify_discord), dagligen.

-- ---------------------------------------------------------------------------
-- 1. Kön
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.email_discovery_queue (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id BIGINT NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status = ANY (ARRAY['pending', 'processing', 'found', 'none', 'failed'])),
  attempts INTEGER NOT NULL DEFAULT 0,
  -- Hittad adress och sidan den stod på (status 'found').
  email TEXT,
  found_on TEXT,
  -- Maskinläsbar orsak: ogiltig_url, tredjepartssajt, hamtning_misslyckades,
  -- ingen_adress_pa_sajten, hade_redan_adress, fel: ...
  reason TEXT,
  -- 'failed' provas om efter två veckor (högst tre försök totalt).
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.email_discovery_queue IS
  'Mejlutvinnarens kö: en rad per företag med hemsida men utan e-post. Status pending/processing/found/none/failed. Fylls av seed_email_discovery_queue(), töms av edge-funktionen discover_emails i små batchar.';

CREATE UNIQUE INDEX IF NOT EXISTS idx_email_discovery_queue_company
  ON public.email_discovery_queue (company_id);
CREATE INDEX IF NOT EXISTS idx_email_discovery_queue_claim
  ON public.email_discovery_queue (status, next_attempt_at);

ALTER TABLE public.email_discovery_queue ENABLE ROW LEVEL SECURITY;

-- Inloggade får läsa (status per företag i CRM/MC). Skrivning bara via
-- service_role-funktionerna nedan.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'email_discovery_queue'
      AND policyname = 'Authenticated can view email discovery queue'
  ) THEN
    CREATE POLICY "Authenticated can view email discovery queue"
      ON public.email_discovery_queue FOR SELECT
      TO authenticated
      USING (auth.role() = 'authenticated');
  END IF;
END $$;

REVOKE ALL ON public.email_discovery_queue FROM anon, authenticated;
GRANT SELECT ON public.email_discovery_queue TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. Seed / claim / complete / release
-- ---------------------------------------------------------------------------

-- Lägger till företag som har hemsida men saknar e-post och inte redan står i
-- kön, och väcker 'failed'-rader vars väntetid gått ut (högst 3 försök).
-- Idempotent: körs före varje tick. Returnerar antal nya + väckta rader.
CREATE OR REPLACE FUNCTION public.seed_email_discovery_queue()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_inserted integer;
  v_retried integer;
BEGIN
  INSERT INTO public.email_discovery_queue (company_id)
  SELECT c.id
  FROM public.companies c
  WHERE NULLIF(trim(c.website), '') IS NOT NULL
    AND NULLIF(trim(c.email), '') IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.email_discovery_queue q WHERE q.company_id = c.id
    )
  ON CONFLICT (company_id) DO NOTHING;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  UPDATE public.email_discovery_queue q
  SET status = 'pending', reason = NULL, claimed_at = NULL
  WHERE q.status = 'failed'
    AND q.attempts < 3
    AND q.next_attempt_at <= now();
  GET DIAGNOSTICS v_retried = ROW_COUNT;

  RETURN v_inserted + v_retried;
END;
$$;

-- Samma självläkande 15-minutersmönster som claim_backfill_batch.
CREATE OR REPLACE FUNCTION public.claim_email_discovery_batch(p_batch_size integer DEFAULT 5)
RETURNS SETOF public.email_discovery_queue
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  UPDATE public.email_discovery_queue
  SET status = 'pending', claimed_at = NULL
  WHERE status = 'processing'
    AND claimed_at < now() - interval '15 minutes';

  RETURN QUERY
  UPDATE public.email_discovery_queue q
  SET status = 'processing',
      claimed_at = now(),
      attempts = q.attempts + 1
  WHERE q.id IN (
    SELECT id FROM public.email_discovery_queue
    WHERE status = 'pending' AND next_attempt_at <= now()
    ORDER BY id
    FOR UPDATE SKIP LOCKED
    LIMIT LEAST(GREATEST(p_batch_size, 1), 10)
  )
  RETURNING q.*;
END;
$$;

-- Fencing token (p_claimed_at) som complete_backfill_item: en självläkt och
-- omclaimad rad skrivs inte över av ett gammalt anrop.
CREATE OR REPLACE FUNCTION public.complete_email_discovery_item(
  p_id bigint,
  p_status text,
  p_email text DEFAULT NULL,
  p_found_on text DEFAULT NULL,
  p_reason text DEFAULT NULL,
  p_claimed_at timestamptz DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF p_status NOT IN ('found', 'none', 'failed') THEN
    RAISE EXCEPTION 'complete_email_discovery_item: ogiltig status %', p_status;
  END IF;

  UPDATE public.email_discovery_queue
  SET status = p_status,
      email = CASE WHEN p_status = 'found' THEN p_email ELSE NULL END,
      found_on = CASE WHEN p_status = 'found' THEN p_found_on ELSE NULL END,
      reason = left(p_reason, 300),
      completed_at = now(),
      next_attempt_at = CASE WHEN p_status = 'failed'
                             THEN now() + interval '14 days'
                             ELSE next_attempt_at END
  WHERE id = p_id
    AND status = 'processing'
    AND (p_claimed_at IS NULL OR claimed_at = p_claimed_at);
END;
$$;

-- Lämnar tillbaka en claimad rad som inte hanns med (tidsbudget) eller som
-- bara torrkördes. Försöket räknas inte.
CREATE OR REPLACE FUNCTION public.release_email_discovery_item(
  p_id bigint,
  p_claimed_at timestamptz DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  UPDATE public.email_discovery_queue
  SET status = 'pending',
      claimed_at = NULL,
      attempts = GREATEST(attempts - 1, 0)
  WHERE id = p_id
    AND status = 'processing'
    AND (p_claimed_at IS NULL OR claimed_at = p_claimed_at);
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Tick + cron
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.run_discover_emails_tick()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  PERFORM public.seed_email_discovery_queue();

  -- Vakt (cron-dieten): väck inte edge-funktionen när det inte finns något
  -- att göra. 'processing' äldre än 15 min räknas, så självläkningen i
  -- claim_email_discovery_batch får sin chans.
  IF NOT EXISTS (
    SELECT 1 FROM public.email_discovery_queue
    WHERE (status = 'pending' AND next_attempt_at <= now())
       OR (status = 'processing' AND claimed_at < now() - interval '15 minutes')
  ) THEN
    RETURN;
  END IF;

  PERFORM public.run_lead_data_job('discover_emails', '{"batch_size":5}'::jsonb);
END;
$$;

-- Samma jobbnamn som tidigare ('17 */2 * * *', limit 30): cron.schedule med
-- ett befintligt namn uppdaterar jobbet i stället för att skapa ett nytt.
-- 5 företag var 10:e minut ≈ 30/timme; 245 skrapade bolag ≈ 8 timmar.
SELECT cron.schedule('discover-emails', '*/10 * * * *',
  $cron$SELECT public.run_discover_emails_tick()$cron$);

-- ---------------------------------------------------------------------------
-- 4. Tålig enrollment
-- ---------------------------------------------------------------------------
-- Ändringar mot 20260926150000_enroll_auto_enroll_guard.sql:
--  * varje kandidat körs i ett eget BEGIN … EXCEPTION-block. Ett fel blir en
--    'failed'-rad i sequence_run_log med felet, och körningen fortsätter;
--  * ogiltig adress (inte namn@domän.tld) eller saknat företagsnamn ger
--    'skipped_unverified' med orsak i detail.reason, i stället för att
--    skrivas in och falla senare;
--  * 'skipped_unverified' spärrar i 30 dagar som de andra hoppen, och ett
--    'failed' i enrollment-steget i ett dygn, så samma trasiga lead inte
--    loggas varje timme;
--  * returvärdet får 'invalid' och 'failed'.
CREATE OR REPLACE FUNCTION public.enroll_from_scan_results(
  p_limit INTEGER DEFAULT 20,
  p_dry_run BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  seq RECORD;
  cand RECORD;
  v_contact_id BIGINT;
  v_email TEXT;
  v_verdict JSONB;
  v_enrollment_id BIGINT;
  v_max_score INTEGER;
  v_min_score INTEGER;
  v_max_age INTEGER;
  v_include_none BOOLEAN;
  v_segments TEXT[];
  v_invalid_reason TEXT;
  n_considered INTEGER := 0;
  n_enrolled INTEGER := 0;
  n_would INTEGER := 0;
  n_suppressed INTEGER := 0;
  n_no_contact INTEGER := 0;
  n_invalid INTEGER := 0;
  n_failed INTEGER := 0;
  v_sequences TEXT[] := '{}';
BEGIN
  FOR seq IN
    SELECT * FROM public.sequences
    WHERE trigger_type = 'scan_result'
      AND (status = 'active' OR (p_dry_run AND status IN ('draft', 'active')))
      -- Sekvenser som fylls för hand (Outreach v5) hoppas över.
      AND COALESCE((trigger_config->>'auto_enroll')::boolean, true)
    ORDER BY id
  LOOP
    v_sequences := array_append(v_sequences, seq.name || ' (' || seq.status || ')');
    v_max_score := COALESCE((seq.trigger_config->>'max_score')::int, 50);
    v_min_score := COALESCE((seq.trigger_config->>'min_score')::int, 0);
    v_max_age := COALESCE((seq.trigger_config->>'max_scan_age_days')::int, 60);
    v_include_none := COALESCE((seq.trigger_config->>'include_no_website')::boolean, false);

    IF seq.trigger_config ? 'segments' THEN
      v_segments := ARRAY(
        SELECT jsonb_array_elements_text(seq.trigger_config->'segments'));
    ELSE
      v_segments := NULL;
    END IF;

    FOR cand IN
      SELECT ls.company_id, ls.total_score, c.email AS company_email,
             c.website, c.org_number, c.name
      FROM public.company_latest_scan ls
      JOIN public.companies c ON c.id = ls.company_id
      WHERE ls.total_score BETWEEN v_min_score AND v_max_score
        AND ls.scanned_at > now() - make_interval(days => v_max_age)
        AND (v_include_none OR COALESCE(c.website_quality, '') <> 'none')
        AND (v_segments IS NULL OR c.industry_segment = ANY(v_segments))
        AND NOT EXISTS (
          SELECT 1 FROM public.sequence_enrollments e
          WHERE e.sequence_id = seq.id
            AND (e.company_id = c.id
                 OR e.contact_id IN (SELECT id FROM public.contacts WHERE company_id = c.id))
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.sequence_run_log l
          WHERE l.sequence_id = seq.id AND l.company_id = c.id
            AND (
              (l.outcome IN ('skipped_suppressed', 'skipped_no_contact', 'skipped_unverified')
               AND l.created_at > now() - interval '30 days')
              OR (l.outcome = 'failed' AND l.action_type = 'enroll'
                  AND l.created_at > now() - interval '1 day')
            )
        )
      ORDER BY ls.total_score ASC, ls.scanned_at DESC
      LIMIT p_limit
    LOOP
      EXIT WHEN n_enrolled + n_would >= p_limit;
      n_considered := n_considered + 1;
      v_contact_id := NULL; v_email := NULL; v_enrollment_id := NULL;
      v_invalid_reason := NULL;

      BEGIN
        SELECT ct.id, lower(trim(el->>'email')) INTO v_contact_id, v_email
        FROM public.contacts ct,
             jsonb_array_elements(COALESCE(ct.email_jsonb, '[]'::jsonb)) el
        WHERE ct.company_id = cand.company_id AND COALESCE(el->>'email', '') <> ''
        ORDER BY ct.id
        LIMIT 1;

        IF v_contact_id IS NULL THEN
          v_email := NULLIF(lower(trim(cand.company_email)), '');
          IF v_email IS NULL OR position('@' in v_email) = 0 THEN
            n_no_contact := n_no_contact + 1;
            IF NOT p_dry_run THEN
              INSERT INTO public.sequence_run_log
                (sequence_id, company_id, step, action_type, outcome, detail)
              VALUES (seq.id, cand.company_id, 0, 'enroll', 'skipped_no_contact',
                      jsonb_build_object('company', cand.name, 'score', cand.total_score));
            END IF;
            CONTINUE;
          END IF;
        END IF;

        -- Ofullständigt eller tveksamt lead: hoppa över med orsak.
        IF NULLIF(trim(cand.name), '') IS NULL THEN
          v_invalid_reason := 'saknar_foretagsnamn';
        ELSIF v_email !~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$' THEN
          v_invalid_reason := 'ogiltig_adress';
        END IF;
        IF v_invalid_reason IS NOT NULL THEN
          n_invalid := n_invalid + 1;
          IF NOT p_dry_run THEN
            INSERT INTO public.sequence_run_log
              (sequence_id, contact_id, company_id, step, action_type, outcome, detail)
            VALUES (seq.id, v_contact_id, cand.company_id, 0, 'enroll', 'skipped_unverified',
                    jsonb_build_object('company', cand.name, 'email', v_email,
                                       'reason', v_invalid_reason));
          END IF;
          CONTINUE;
        END IF;

        v_verdict := public.is_suppressed(v_email, cand.website, cand.org_number, cand.company_id, true);
        IF (v_verdict->>'suppressed')::boolean THEN
          n_suppressed := n_suppressed + 1;
          IF NOT p_dry_run THEN
            INSERT INTO public.sequence_run_log
              (sequence_id, contact_id, company_id, step, action_type, outcome, reasons, detail)
            VALUES (seq.id, v_contact_id, cand.company_id, 0, 'enroll', 'skipped_suppressed',
                    ARRAY(SELECT jsonb_array_elements_text(v_verdict->'reasons')),
                    jsonb_build_object('company', cand.name, 'email', v_email));
          END IF;
          CONTINUE;
        END IF;

        IF p_dry_run THEN
          n_would := n_would + 1;
          CONTINUE;
        END IF;

        IF v_contact_id IS NULL THEN
          INSERT INTO public.contacts
            (first_name, last_name, email_jsonb, company_id, background, first_seen, last_seen)
          VALUES (
            split_part(v_email, '@', 1), '',
            jsonb_build_array(jsonb_build_object('email', v_email, 'type', 'Work')),
            cand.company_id,
            'Auto-skapad från företagets e-post för sekvensen "' || seq.name || '"',
            now(), now()
          )
          RETURNING id INTO v_contact_id;
        END IF;

        INSERT INTO public.sequence_enrollments
          (sequence_id, contact_id, company_id, current_step, status, next_action_at)
        VALUES (seq.id, v_contact_id, cand.company_id, 0, 'active', now())
        ON CONFLICT (sequence_id, contact_id) DO NOTHING
        RETURNING id INTO v_enrollment_id;
        IF v_enrollment_id IS NULL THEN CONTINUE; END IF;

        n_enrolled := n_enrolled + 1;
        INSERT INTO public.sequence_run_log
          (enrollment_id, sequence_id, contact_id, company_id, step, action_type, outcome, detail)
        VALUES (v_enrollment_id, seq.id, v_contact_id, cand.company_id, 0, 'enroll', 'enrolled',
                jsonb_build_object('company', cand.name, 'score', cand.total_score, 'email', v_email));
      EXCEPTION WHEN OTHERS THEN
        -- Kandidatens ändringar är redan återställda (blockets savepoint).
        -- Logga och gå vidare till nästa i stället för att fälla körningen.
        n_failed := n_failed + 1;
        IF NOT p_dry_run THEN
          INSERT INTO public.sequence_run_log
            (sequence_id, company_id, step, action_type, outcome, detail)
          VALUES (seq.id, cand.company_id, 0, 'enroll', 'failed',
                  jsonb_build_object('company', cand.name, 'error', left(SQLERRM, 300)));
        END IF;
      END;
    END LOOP;
  END LOOP;

  RETURN jsonb_build_object(
    'considered', n_considered,
    'enrolled', n_enrolled,
    'would_enroll', n_would,
    'suppressed', n_suppressed,
    'no_contact', n_no_contact,
    'invalid', n_invalid,
    'failed', n_failed,
    'sequences', v_sequences,
    'dry_run', p_dry_run
  );
END $$;

COMMENT ON FUNCTION public.enroll_from_scan_results IS
  'Scan-resultat → enrollment. trigger_config styr poängband, ålder, (valfritt) segments-filter och auto_enroll=false. Varje kandidat isoleras: fel loggas som failed, ofullständiga leads som skipped_unverified med detail.reason (20261216100000).';

-- Heartbeat med de nya räknarna; 'failed' när kandidater föll och ingen
-- skrevs in, så driftvakten ser det.
CREATE OR REPLACE FUNCTION public.run_enroll_from_scans()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_started TIMESTAMPTZ := now();
  v_result JSONB;
  v_run_id BIGINT;
  v_failed INTEGER;
BEGIN
  v_result := public.enroll_from_scan_results(20, false);
  v_failed := COALESCE((v_result->>'failed')::int, 0);
  INSERT INTO public.mc_job_heartbeats (job, status, started_at, finished_at, message, meta)
  VALUES ('enroll-from-scans',
          CASE WHEN v_failed > 0 AND COALESCE((v_result->>'enrolled')::int, 0) = 0
               THEN 'failed' ELSE 'ok' END,
          v_started, now(),
          format('%s enrollade, %s spärrade, %s utan kontakt, %s ofullständiga, %s fel',
                 v_result->>'enrolled', v_result->>'suppressed', v_result->>'no_contact',
                 v_result->>'invalid', v_result->>'failed'),
          v_result);
  -- mc_runs bara när något faktiskt hände.
  IF COALESCE((v_result->>'considered')::int, 0) > 0 THEN
    INSERT INTO public.mc_runs (agent_id, status, started_at, finished_at, summary)
    VALUES ('enroll-engine', 'succeeded', v_started, now(),
            format('%s kandidater: %s enrollade, %s spärrade, %s utan kontakt, %s ofullständiga, %s fel',
                   v_result->>'considered', v_result->>'enrolled',
                   v_result->>'suppressed', v_result->>'no_contact',
                   v_result->>'invalid', v_result->>'failed'))
    RETURNING id INTO v_run_id;
    INSERT INTO public.mc_agent_events (agent_id, run_id, event, tool, target)
    VALUES ('enroll-engine', v_run_id, 'run', 'enroll_from_scan_results', 'scan_result');
  END IF;
EXCEPTION WHEN OTHERS THEN
  INSERT INTO public.mc_job_heartbeats (job, status, started_at, finished_at, message)
  VALUES ('enroll-from-scans', 'failed', v_started, now(), left(SQLERRM, 500));
  INSERT INTO public.mc_runs (agent_id, status, started_at, finished_at, error)
  VALUES ('enroll-engine', 'failed', v_started, now(), left(SQLERRM, 500));
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Driftvakt
-- ---------------------------------------------------------------------------
-- En rad per kontroll. ok=false betyder att något behöver åtgärdas; problem
-- säger vad. Läsbar för inloggade (MC, en driftvakt) och för service_role.
CREATE OR REPLACE FUNCTION public.lead_chain_health()
RETURNS TABLE (check_name text, ok boolean, problem text, detail jsonb)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_job text;
  v_last record;
  v_fail_streak integer;
  v_pending integer;
  v_oldest_pending timestamptz;
  v_counts jsonb;
  v_last_done timestamptz;
BEGIN
  -- Heartbeat-jobb: senaste körningen och om de två senaste felade.
  FOREACH v_job IN ARRAY ARRAY['discover-emails', 'enrich-allabolag', 'enroll-from-scans'] LOOP
    SELECT h.status, h.finished_at, h.message INTO v_last
    FROM public.mc_job_heartbeats h
    WHERE h.job = v_job
    ORDER BY h.started_at DESC
    LIMIT 1;

    SELECT count(*) INTO v_fail_streak
    FROM (
      SELECT h.status FROM public.mc_job_heartbeats h
      WHERE h.job = v_job
      ORDER BY h.started_at DESC
      LIMIT 2
    ) last_two
    WHERE last_two.status = 'failed';

    check_name := v_job;
    detail := jsonb_build_object(
      'last_status', v_last.status,
      'last_finished_at', v_last.finished_at,
      'last_message', v_last.message);
    IF v_last.status IS NULL THEN
      -- discover-emails skriver bara heartbeat när kön har något, så "ingen
      -- heartbeat" är inget fel där; köns egen kontroll nedan fångar stopp.
      ok := v_job = 'discover-emails';
      problem := CASE WHEN ok THEN NULL ELSE 'ingen heartbeat alls' END;
    ELSIF v_fail_streak >= 2 THEN
      ok := false;
      problem := format('två misslyckade körningar i rad: %s', left(v_last.message, 200));
    ELSIF v_job <> 'discover-emails' AND v_last.finished_at < now() - interval '26 hours' THEN
      ok := false;
      problem := format('ingen körning sedan %s', v_last.finished_at);
    ELSE
      ok := true;
      problem := NULL;
    END IF;
    RETURN NEXT;
  END LOOP;

  -- Kön: står det saker och väntar utan att något blir klart?
  SELECT count(*), min(created_at) INTO v_pending, v_oldest_pending
  FROM public.email_discovery_queue
  WHERE status IN ('pending', 'processing') AND next_attempt_at <= now();
  SELECT max(completed_at) INTO v_last_done FROM public.email_discovery_queue;
  SELECT COALESCE(jsonb_object_agg(status, n), '{}'::jsonb) INTO v_counts
  FROM (SELECT status, count(*) AS n FROM public.email_discovery_queue GROUP BY status) s;

  check_name := 'email-discovery-queue';
  detail := v_counts || jsonb_build_object(
    'waiting', v_pending, 'oldest_waiting', v_oldest_pending, 'last_completed_at', v_last_done);
  IF v_pending > 0 AND v_oldest_pending < now() - interval '2 hours'
     AND (v_last_done IS NULL OR v_last_done < now() - interval '2 hours') THEN
    ok := false;
    problem := format('%s företag väntar men inget har blivit klart på över 2 timmar', v_pending);
  ELSE
    ok := true;
    problem := NULL;
  END IF;
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION public.lead_chain_health() IS
  'Leadkedjans hälsa: en rad per kontroll (discover-emails, enrich-allabolag, enroll-from-scans, email-discovery-queue). ok=false + problem när något står still eller felar.';

-- Discord-larm när någon kontroll är röd. Samma kanal som rapportkön.
CREATE OR REPLACE FUNCTION public.check_lead_chain_health()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_summary text;
BEGIN
  SELECT string_agg(format('• %s: %s', h.check_name, h.problem), E'\n')
  INTO v_summary
  FROM public.lead_chain_health() h
  WHERE NOT h.ok;

  IF v_summary IS NULL THEN
    RETURN;
  END IF;

  PERFORM public.notify_discord(
    'Leadkedjan står still eller felar',
    v_summary || E'\n\nDetaljer: SELECT * FROM public.lead_chain_health();',
    15158332,
    'check_lead_chain_health'
  );
END;
$$;

SELECT cron.schedule('lead-chain-health', '20 9 * * *',
  $cron$SELECT public.check_lead_chain_health()$cron$);

-- ---------------------------------------------------------------------------
-- Rättigheter (T-12/T-25): inga funktioner körbara för anon. Kömekaniken bara
-- för service_role; hälsoläsningen även för inloggade.
-- ---------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION public.seed_email_discovery_queue() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.claim_email_discovery_batch(integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.complete_email_discovery_item(bigint, text, text, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.release_email_discovery_item(bigint, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.run_discover_emails_tick() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.check_lead_chain_health() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.lead_chain_health() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.seed_email_discovery_queue() TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_email_discovery_batch(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_email_discovery_item(bigint, text, text, text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_email_discovery_item(bigint, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.run_discover_emails_tick() TO service_role;
GRANT EXECUTE ON FUNCTION public.check_lead_chain_health() TO service_role;
GRANT EXECUTE ON FUNCTION public.lead_chain_health() TO authenticated, service_role;
