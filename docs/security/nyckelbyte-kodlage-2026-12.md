# Nyckelbytet: kodläge och miljövariabler (2026-12-15)

**Varför:** Supabase stänger av de gamla `anon`- och `service_role`-nycklarna
vid årsskiftet, och den gamla `service_role` har läckt (se
`nyckelbyte-2026-11.md`). Det här dokumentet säger exakt vilka variabler som
behövs när legacy är avstängd, och vad i koden som redan klarar bytet.
Gren: `fix/nya-supabase-nycklar`.

Inga nyckelvärden står här. Skriv aldrig in dem.

---

## 1. Kodläge i CRM-repot

| Del | Läge |
|---|---|
| `_shared/serverKeys.ts` | Enda stället som läser nyckelvariablerna. `getServiceKey` väljer i ordningen `SUPABASE_SECRET_KEYS["default"]` → `SUPABASE_SECRET_KEY` → `SB_SECRET_KEY` → `SUPABASE_SERVICE_ROLE_KEY` (legacy). `collectServerKeys` godtar alla nya varianter och legacy tills `LEGACY_SUPABASE_KEYS_DISABLED=true`. |
| `_shared/supabaseAdmin.ts` | Enda Supabase-klienten i edge functions. Använder `getServiceKey`. Loggar en varning vid kallstart om den kör på legacy-nyckeln (bara källans namn, aldrig nyckeln). |
| Anrop mellan funktioner (`approve_proposal`, `orchestrate_proposal`, `retry_quote_step`, `save_quote_content`, `save_quote_edits` → `generate_quote_pdf`) | `serverKeyHeaders(getServiceKey(Deno.env))`, alltså `Authorization: Bearer` + `apikey`. |
| Mottagare med egen kontroll (`generate_quote_pdf`, `orchestrate_proposal`, `approve_proposal`, `retry_quote_step`, `send_email`, `send_quote_for_signing`, `google_maps_scraper`, `import_google_sheet_leads`) | `authorizeServerOrTeamUser` / `isServerKey(collectServerKeys)`. Godtar `x-cron-secret`, servernyckel eller inloggad teammedlem. |
| pg_cron och DB-triggers | Skickar Vault `cron_secret` i `x-cron-secret`. Ingen trigger använder Vault `service_role_key` sedan 2026-11-29. |
| Användar-JWT | `_shared/authentication.ts` kontrollerar mot JWKS. Påverkas inte av bytet. |
| Frontend | Läser bara `VITE_SB_PUBLISHABLE_KEY`. Värdet byts, koden behöver inte ändras (supabase-js 2.90). |
| Vakt | `_shared/serverKeys.usage.test.ts` fäller bygget om en funktion läser `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `SUPABASE_SECRET_KEY(S)`, `SB_SECRET_KEY` eller publishable-variablerna direkt, eller skapar en egen `createClient`. |

**Ny flagga `LEGACY_SUPABASE_KEYS_DISABLED`:** funktioner med
`verify_jwt = false` kontrollerar Bearer-token själva. Om Supabase fortsätter
att lägga in `SUPABASE_SERVICE_ROLE_KEY` i miljön efter avstängningen skulle
vår egen kontroll annars fortsätta att godta den läckta nyckeln. Flaggan tar
bort legacy både som egen nyckel och som godtagen nyckel.

---

## 2. Miljövariabler efter bytet

### 2.1 Edge functions (Supabase → Edge Functions → Secrets)

| Variabel | Vem sätter den | Krävs | Kommentar |
|---|---|---|---|
| `SUPABASE_URL` | Supabase (automatiskt) | Ja | Oförändrad |
| `SUPABASE_SECRET_KEYS` | Supabase (automatiskt, JSON namn → `sb_secret_…`) | Ja, med nyckeln `default` | Används redan i prod (edge_logs visar `sb_secret_`-anrop från Deno) |
| `SUPABASE_DB_URL` | Supabase (automatiskt) | Ja (Kysely i `_shared/db.ts`) | Oförändrad |
| `SB_SECRET_KEY` | Vi | Nej, bara om `SUPABASE_SECRET_KEYS` någon gång saknas | Egna secrets får inte börja med `SUPABASE_` |
| `LEGACY_SUPABASE_KEYS_DISABLED` | Vi | Ja, **`true`** samma dag som legacy stängs av | Nytt |
| `CRON_SECRET` | Vi | Ja | Oförändrad, samma värde som Vault `cron_secret` |
| `SB_PUBLISHABLE_KEY` | Vi (deploy.yml sätter den) | Nej | Läses inte av någon funktion i dag; byt värdet till `sb_publishable_…` så inget gammalt ligger kvar |
| `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY` | Supabase (legacy) | Nej | Koden klarar sig utan dem |

### 2.2 Vault (databasen)

| Namn | Läge |
|---|---|
| `supabase_url`, `cron_secret`, `discord_webhook_url` | Behålls |
| `service_role_key` | Används inte. Radera ett dygn efter avstängningen |

### 2.3 CRM-frontend (Vercel `crm`) och GitHub Actions

| Var | Variabel | Nytt värde |
|---|---|---|
| Vercel prod + preview | `VITE_SB_PUBLISHABLE_KEY` | `sb_publishable_…` (`default`) |
| GitHub Actions secret | `SB_PUBLISHABLE_KEY` | samma, eftersom `deploy.yml` bygger med den |

### 2.4 Utanför CRM-repot (inte ändrat här)

| System | Variabel | Nytt värde |
|---|---|---|
| VPS `~/axona-brain/.env` | `SUPABASE_SERVICE_ROLE_KEY` | secret-nyckeln `vps` |
| VPS | `PUSH_SEND_SECRET` | ny slumpad hemlighet, se avsnitt 3 |
| Mission Control (Vercel + `.env.local`) | `SUPABASE_SERVICE_ROLE_KEY` | secret-nyckeln `mission-control` |
| Mission Control | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | `sb_publishable_…` |
| Mission Control | `PUSH_SEND_SECRET` | samma värde som på VPS:en |
| axona-scanner (Vercel) | `CRM_SUPABASE_SERVICE_ROLE_KEY` | secret-nyckeln `scanner` (skapa den) |
| Gideon (Fly.io), n8n, Isaks lokala `.env` | okänt | kontrollera; inget får ha kvar legacy |

---

## 3. `PUSH_SEND_SECRET` – vad som saknas

Det finns ingen push-kod i CRM-repot, så den här delen går inte att bygga på
den här grenen. Läge i de andra repona (lästa 2026-12-15, inte ändrade):

- **Mission Control** `app/api/push/send/route.ts`: jämför `x-service-key`
  med `process.env.SUPABASE_SERVICE_ROLE_KEY`. Ingen `PUSH_SEND_SECRET` finns.
- **VPS** `scripts/lib/mc.js` `sendPush`: skickar `x-service-key: KEY`, där
  `KEY` är VPS:ens service-nyckel.

Följden: när VPS:en får `vps`-nyckeln och MC får `mission-control`-nyckeln
slutar alla push-larm att fungera (401), eftersom de två jämför olika nycklar.
Felet syns inte någonstans, eftersom `sendPush` sväljer det.

**Ändring som behövs (två små grenar, MC och axona-brain):**

1. MC, `route.ts`: godta `x-push-secret` mot `PUSH_SEND_SECRET` i första hand.
   Under övergången även `x-service-key` mot `SUPABASE_SERVICE_ROLE_KEY`, men
   bara om `PUSH_SEND_SECRET` inte är satt. Konstanttidsjämförelse som i dag.
2. VPS, `mc.js`: skicka `x-push-secret: process.env.PUSH_SEND_SECRET` när den
   finns, annars som i dag.
3. Ordning vid utläggning: sätt `PUSH_SEND_SECRET` i MC och deploya, sätt den
   på VPS:en och `pm2 restart axona-crons --update-env`, kontrollera en push,
   byt sedan Supabase-nycklarna.

Sidofynd: `scripts/appliers/email_outreach.js` på VPS:en anropar
`mc_send_outreach`, som togs bort 2026-09-11 (svarar 404). Godkända
outreach-mejl via MC kan alltså inte skickas den vägen.

---

## 4. Ordning vid utläggning

1. `/safe-deploy`, sedan deploy av de edge functions som importerar
   `_shared/serverKeys.ts` eller `_shared/supabaseAdmin.ts` (i praktiken alla).
2. Kontrollera function-loggarna: ingen rad "supabaseAdmin: kör på legacy
   service_role". Finns den saknas `SUPABASE_SECRET_KEYS["default"]` – sätt
   `SB_SECRET_KEY` som reserv.
3. Byt nycklarna i 2.3 och 2.4 (och `PUSH_SEND_SECRET` enligt avsnitt 3).
4. Supabase-panelen → API Keys → Legacy: när "last used" visar ett dygn utan
   användning, Deactivate.
5. Samma dag: edge-secret `LEGACY_SUPABASE_KEYS_DISABLED=true` (ingen
   omdeploy behövs, secrets läses vid kallstart).
6. Ett dygn senare: radera Vault `service_role_key`.

Sidonot: `scripts/test-enrich.ts` har en publishable-nyckel hårdkodad.
Publishable-nycklar är publika per design, men den borde läsas från miljön.
