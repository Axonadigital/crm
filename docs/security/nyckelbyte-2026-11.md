# Nyckelbyte efter läckan i axona-brain (2026-11-29)

**Varför:** två filer med produktionsnycklar (`.env.bak-20260921-1116` och
`.env.bak-20261029-0340`) har legat i git på `origin/main` i `axona-brain`
sedan september. Hashjämförelse 2026-11-29 visar att den läckta
`SUPABASE_SERVICE_ROLE_KEY` är **samma nyckel som produktionen använder i dag**
(Vault-hemligheten `service_role_key` har samma hash). Alla nycklar i filerna
räknas som giltiga tills de är bytta.

**Tidsgräns oavsett läckan:** Supabase stänger av de gamla `anon`- och
`service_role`-nycklarna i slutet av 2026. CRM:et måste flytta till de nya
nycklarna (`sb_publishable_…`, `sb_secret_…`) före dess.

Inga nyckelvärden står i det här dokumentet. Skriv aldrig in dem här.

---

## Del 1: Supabase (`service_role` och `anon`)

Supabase-nycklarna byts genom att allt flyttas till nya nycklar, och sedan
stängs de gamla av. Avstängningen går att ångra i panelen.

### Vem använder de gamla nycklarna i dag

| Var | Variabel | Nyckel | Byts till |
|---|---|---|---|
| Edge functions (sätts av Supabase) | `SUPABASE_SERVICE_ROLE_KEY` | service_role | `SUPABASE_SECRET_KEYS["default"]` (sätts också av Supabase) — kräver kodändring, se 1.2 |
| Vault | `service_role_key` | service_role | **används inte längre** — se 1.3 |
| VPS (`~/axona-brain/.env`, PM2-miljön) | `SUPABASE_SERVICE_ROLE_KEY` | service_role | ny secret-nyckel `vps` |
| Mission Control (Vercel, prod + preview) | `SUPABASE_SERVICE_ROLE_KEY` | service_role | ny secret-nyckel `mission-control` |
| Mission Control lokalt (`~/mission-control/.env.local`, läses även av `content-video/scripts/studio_till_mc.py`) | `SUPABASE_SERVICE_ROLE_KEY` | service_role | samma som raden ovan |
| CRM-frontend (Vercel) | `VITE_SB_PUBLISHABLE_KEY` | **anon (gammal JWT)**, bekräftat i publicerad kod | `sb_publishable_…` (`default`) |
| Mission Control (Vercel) | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | troligen anon | `sb_publishable_…` |
| Okänt, kontrollera | skannern (Vercel `axona-scanner`), n8n, Isaks lokala `.env` | ? | |

En nyckel per system gör att nästa läcka bara kräver ett byte.

### 1.1 Skapa nya nycklar (Supabase-panelen → Settings → API Keys)
- Secret keys: skapa `vps` och `mission-control` (`default` finns redan).
- Publishable: `default` finns redan.

### 1.2 Edge functions (kod, Claude gör det)
`_shared/supabaseAdmin.ts` och de fem ställen som läser
`SUPABASE_SERVICE_ROLE_KEY` direkt ska använda `SUPABASE_SECRET_KEYS["default"]`,
med den gamla nyckeln som reserv tills den är avstängd. Funktionernas
inloggningskontroll (`_shared/serverKeys.ts`) godtar redan båda sorterna.
Deploy via `/safe-deploy`.

### 1.3 Vault (klart 2026-11-29)
Triggern `trigger_proposal_generation` skickar sedan migration
`20261129210000_proposal_trigger_cron_secret` Vault `cron_secret` i
`x-cron-secret` i stället för `service_role_key`. Vault `service_role_key`
(den läckta nyckeln) används därför inte av något. Radera den i Vault när
legacy-nycklarna stängs av.

### 1.4 VPS (Rasmus eller Isak)
```bash
# På VPS:en, i ~/axona-brain
nano .env          # SUPABASE_SERVICE_ROLE_KEY=<vps-nyckeln>
pm2 restart axona-crons --update-env
pm2 logs axona-crons --lines 50   # leta efter 401
```
Kontrollera att heartbeat-rader fortsätter komma i Mission Control.

### 1.5 Mission Control (Vercel, Claude kan göra det via Vercel-kopplingen)
- `SUPABASE_SERVICE_ROLE_KEY` = `mission-control`-nyckeln
- `NEXT_PUBLIC_SUPABASE_ANON_KEY` = `sb_publishable_…`
- Ny deploy. Logga in och öppna inkorgen.
- Larmen från VPS:en (`/api/push/send`) jämför `x-service-key` mot
  `SUPABASE_SERVICE_ROLE_KEY`. VPS:en och MC måste därför bytas samtidigt.
  Bättre: egen `PUSH_SEND_SECRET` (öppen punkt i axona.md).

### 1.6 CRM-frontend (Vercel)
- `VITE_SB_PUBLISHABLE_KEY` = `sb_publishable_…`, ny deploy, logga in.

### 1.7 Stäng av de gamla nycklarna
Panelen → API Keys → Legacy → "last used". När inget använt dem på ett
dygn: Deactivate. Går att återaktivera om något missats.

---

## Del 2: Övriga nycklar i de läckta filerna (Rasmus eller Isak)

Byt i den här ordningen. Den farligaste nyckeln kommer först.

| # | Nyckel | Var den byts | Var den sedan ska in |
|---|---|---|---|
| 1 | `SITE_GH_TOKEN` (klassisk PAT, `repo`, skriver i kundrepon) | GitHub → Settings → Developer settings → Tokens: radera, skapa fine-grained med bara de repon och `contents`/`pull_requests` som `seo_finding` behöver | VPS `.env` |
| 2 | `GOOGLE_ADS_REFRESH_TOKEN`, `GOOGLE_ADS_CLIENT_SECRET` | Google Cloud → Credentials: ny klienthemlighet, ta bort den gamla; återkalla appen på myaccount.google.com/permissions och kör OAuth-flödet igen | VPS `.env` |
| 3 | `GOOGLE_ADS_DEVELOPER_TOKEN` | Ads → API Center → Reset token | VPS `.env` |
| 4 | `VERCEL_TOKEN` | vercel.com/account/tokens: radera, skapa ny med kort livslängd | VPS `.env` |
| 5 | `GMAIL_APP_PASSWORD` | myaccount.google.com/apppasswords: ta bort, skapa ny | VPS `.env` |
| 6 | `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `GMAIL_MCP_CREDENTIALS`, `GOOGLE_CALENDAR_MCP_CREDENTIALS` | ny klienthemlighet + återkalla och godkänn igen | VPS `.env` och MCP-konfigurationen |
| 7 | `BRAIN_GH_TOKEN` | GitHub: radera, skapa ny (`contents:read`) | VPS `.env`, Vercel (MC) |
| 8 | `CLAUDE_CODE_OAUTH_TOKEN` (bara i september-filen) | `claude setup-token` på VPS:en igen; logga ut gamla sessioner | VPS `.env` |
| 9 | `DISCORD_WEBHOOK_URL` | Discord → kanalinställningar → Integrationer → radera webhooken, skapa ny | VPS `.env`, Supabase secrets, Vault `discord_webhook_url` |
| 10 | `CALENDAR_ICS_URLS` (hemliga kalenderlänkar) | Google Kalender → Inställningar → "Återställ" hemlig adress | VPS `.env` |

Efter varje byte: `pm2 restart axona-crons --update-env` och kontrollera
heartbeat i Mission Control.

---

## Del 3: Stoppa läckan (gren `fix/stop-env-leak` i axona-brain)
- `.gitignore` täcker nu alla `.env`-varianter och obsidian-git-filerna (klart).
- De fyra filerna tas ur git (`git rm --cached`; de ligger kvar lokalt).
- Historiken behöver inte skrivas om när nycklarna är bytta, eftersom gamla
  nycklar då är värdelösa. Det sparar en force-push mot `main` som VPS:en
  pushar till varje dag.

## Del 4: Klart när
- [ ] Alla rader i del 1 och del 2 bytta
- [ ] Legacy-nycklarna avstängda i Supabase
- [ ] Inga 401 i VPS-loggen, edge function-loggarna eller Mission Control på ett dygn
- [ ] Punkten i `~/axona-brain/todos/axona.md` avbockad
