-- B04 (docs/marketing-platform-plan.md §8.5.4 steg 4, D-02): frysflagga för
-- Google Ads-ändringar som bara service role kan sätta.
--
-- Varför en ny tabell och inte mc_settings: mc_settings har policyn
-- "for all to authenticated using (true) with check (true)", så vilken
-- inloggad användare som helst kan ändra den. Frysflaggan ska bara gå att
-- ändra med service role (SQL-editorn eller ett skript med service_role).
--
-- Läsare: scripts/crons/mc-applier.js och scripts/appliers/ads_change.js i
-- axona-brain (körs på VPS:en med service role). Båda är fail-closed: saknas
-- raden, går den inte att läsa eller är enabled inte exakt false, körs ingen
-- Ads-ändring. Att häva frysningen kräver alltså en uttrycklig rad med
-- enabled = false.
--
-- Bara en ny tabell och en ny rad. Inga befintliga tabeller, kolumner eller
-- rader rörs.

CREATE TABLE IF NOT EXISTS public.app_flags (
  key        text PRIMARY KEY,
  enabled    boolean NOT NULL,
  reason     text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text
);

COMMENT ON TABLE public.app_flags IS
  'Driftflaggor som bara service role får ändra. Inloggade får läsa. '
  'ads_change_frozen = true stoppar alla Google Ads-skrivningar (B04, D-02).';

ALTER TABLE public.app_flags ENABLE ROW LEVEL SECURITY;

-- Inga rättigheter för anon. authenticated får bara läsa. service_role går
-- förbi RLS och behåller sina standardrättigheter.
REVOKE ALL ON TABLE public.app_flags FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.app_flags TO authenticated;
GRANT ALL ON TABLE public.app_flags TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'app_flags'
      AND policyname = 'app_flags_select_authenticated'
  ) THEN
    CREATE POLICY "app_flags_select_authenticated"
      ON public.app_flags
      FOR SELECT
      TO authenticated
      USING (true);
  END IF;
END
$$;

-- Avsiktligt INGEN insert/update/delete-policy: utan policy och utan grant
-- kan varken anon eller authenticated skriva, oavsett vad klienten skickar.

-- Startläge: fryst (D-02). ON CONFLICT DO NOTHING så att en senare manuell
-- ändring aldrig skrivs över om filen körs igen.
INSERT INTO public.app_flags (key, enabled, reason, updated_by)
VALUES (
  'ads_change_frozen',
  true,
  'D-02: ads_change fryst under MVP och portal v1 (B04)',
  'migration 20261130120000'
)
ON CONFLICT (key) DO NOTHING;
