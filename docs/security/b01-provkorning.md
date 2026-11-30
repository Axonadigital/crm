# B01 – provkörningsplan (nya Supabase-nycklar i edge functions)

Gren: `feat/b01-secret-keys`. Produktion: `hgyusrlrzdahucljvqsz`.
Inga migrationer ingår. Kör `/safe-deploy` först och bekräfta backup.

## Vad som ändras

1. Edge functions använder `SUPABASE_SECRET_KEYS["default"]` (sb_secret) i
   första hand och `SUPABASE_SERVICE_ROLE_KEY` som reserv (`getServiceKey`).
   Anrop mellan functions skickar nyckeln som både `Authorization: Bearer` och
   `apikey` (`serverKeyHeaders`).
2. Fyra functions hade `verify_jwt = true` i produktion: `google_maps_scraper`,
   `import_google_sheet_leads`, `send_email` och `retry_quote_step`. Gatewayen
   släpper inte igenom en sb_secret-nyckel till dem, eftersom nyckeln inte är en JWT.
   De får nu `verify_jwt = false` i `supabase/config.toml` och kontrollerar
   själva anroparen med `authorizeServerOrTeamUser`. Den släpper bara igenom
   serverns nycklar eller cron-hemligheten (jämförs i konstant tid) och
   aktiva teammedlemmar (giltig session och en rad i `sales` som inte är
   disabled). Allt annat får 401 eller 403.
   - Skärpning: tidigare släppte `retry_quote_step`, `send_email` och
     `google_maps_scraper` igenom alla inloggade användare, även de utan rad i `sales`.
   - `import_google_sheet_leads`: cron-hemligheten jämförs nu i konstant tid.
     Serveranrop skickar cron-hemligheten vidare till `enrich_company`, eftersom
     den fortfarande kräver en JWT.

Inget av de fyra anropas i dag server-till-server med enbart en API-nyckel.
Alla anropas från CRM:et med användarens session. `import_google_sheet_leads`
anropas också via `x-cron-secret`. Bytet gör att de fortsätter fungera när
legacy-JWT:erna stängs av och sessionerna signeras med de nya nycklarna.

## Förutsättningar

- [ ] Dashboard → Settings → API Keys: det finns en secret key som heter `default`.
      Edge functions får då `SUPABASE_SECRET_KEYS` automatiskt. Du behöver inte sätta något secret.
- [ ] Legacy-nycklarna är fortfarande **aktiva**. Det är reserven och gör att
      det går att backa direkt.
- [ ] Deploy körs med Supabase CLI från grenens rot, så att `config.toml` läses.

## Deployordning

Mottagare först och anropare sist. Då tar ingen anropare emot en nyckel som
mottagaren ännu inte godtar. Mottagarna i produktion godtar redan sb_secret
(`collectServerKeys` läser `SUPABASE_SECRET_KEYS` sedan PR #37–#39).

```bash
REF=hgyusrlrzdahucljvqsz

# 1. Mottagaren: offert-PDF (verify_jwt=false redan)
npx supabase functions deploy generate_quote_pdf --project-ref $REF

# 2. De fyra som byter till verify_jwt=false + egen auth
npx supabase functions deploy google_maps_scraper import_google_sheet_leads \
  send_email retry_quote_step --project-ref $REF

# 3. Anroparna av generate_quote_pdf
npx supabase functions deploy orchestrate_proposal approve_proposal \
  save_quote_content save_quote_edits --project-ref $REF
```

Lägg **inte** till `--no-verify-jwt` för hand. `config.toml` styr alla fyra.

Kontrollera efter steg 2 (MCP `list_edge_functions` eller dashboarden) att de
fyra visar `verify_jwt: false`.

### Röktest efter steg 2 (curl)

```bash
URL=https://$REF.supabase.co/functions/v1
for fn in google_maps_scraper import_google_sheet_leads send_email retry_quote_step; do
  echo "$fn utan auth:";   curl -s -o /dev/null -w "%{http_code}\n" -X POST "$URL/$fn"
  echo "$fn fel token:";   curl -s -o /dev/null -w "%{http_code}\n" -X POST "$URL/$fn" \
    -H "Authorization: Bearer sb_secret_fel" -H "Content-Type: application/json" -d '{}'
done
```

Förväntat: `401` på alla. En `200` eller `400` utan giltig auth betyder STOPP:
rulla tillbaka direkt (se nedan).

I CRM:et, inloggad:
- Företag → Google Maps-sökning: en sökning ger resultat.
- Leadkällor → "Importera nästa batch" startar en körning (eller får ett
  vanligt affärsfel, inte 401).
- Kontakt → skicka mall-mejl till din egen adress.

## Verifiera ett offertflöde (efter steg 3)

Använd en intern testkund med din egen e-post. Skicka aldrig till en riktig kund.

1. Skapa eller välj en deal för testkunden och flytta den till steget som
   startar offertautomationen. Det kör `orchestrate_proposal` via
   pg_net-triggern med cron-hemligheten.
2. Kontrollera stegen:
   ```sql
   select step_name, status, error_message, metadata->>'triggered_by'
   from quote_pipeline_steps
   where quote_id = <id>
   order by started_at;
   ```
   Förväntat: textgenerering och `generate_pdf` = `success`, och `quotes.pdf_url` är satt.
3. Öppna förhandsvisningen, ändra en copy-text och spara. Det kör
   `save_quote_edits` → `generate_quote_pdf`. Ny PDF ska genereras utan fel.
4. Godkänn offerten (Discord eller CRM). Det kör `approve_proposal` →
   `generate_quote_pdf` och signeringsmejlet till din adress.
5. Offert → Pipeline-vyn: tryck "Försök igen" på `generate_pdf`. Det kör
   `retry_quote_step` med din session, som sedan anropar `generate_quote_pdf`
   med sb_secret. Det ska ge en ny rad med `success` och
   `metadata.triggered_by = crm_user`.
6. Loggar (MCP `query_logs`, edge-function): inga `401` mot `generate_quote_pdf`
   och inga `Ingen servernyckel`-fel de senaste 15 minuterna.

Allt grönt betyder att B01 är klar för funktionerna. Legacy-nycklarna kan
stängas av först när B132-inventeringen säger att inga andra anropare finns kvar.

## Backa

Legacy-nycklarna är kvar, så du kan backa direkt. Deploya samma functions
från `main`. Där saknar de fyra en `config.toml`-post, så `verify_jwt` blir `true` igen.

```bash
git switch main
npx supabase functions deploy google_maps_scraper import_google_sheet_leads \
  send_email retry_quote_step generate_quote_pdf orchestrate_proposal \
  approve_proposal save_quote_content save_quote_edits --project-ref $REF
```
