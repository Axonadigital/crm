# Databastester (pgTAP)

Tester som körs direkt i Postgres mot en lokal Supabase, efter att alla
migrationer i `supabase/migrations/` har körts. De låser fast säkerheten i
databasen så att en ny migration inte kan öppna ett hål utan att bygget blir
rött. Backlograd B10 i `docs/marketing-platform-plan.md` (testerna T-12, T-24
och T-25).

## Köra lokalt

```bash
npx supabase start      # om stacken inte redan är igång
npx supabase test db    # kör alla filer i supabase/tests/
```

Testerna körs i en transaktion som rullas tillbaka, så de ändrar ingen data.
De körs aldrig mot produktion: `supabase test db` använder den lokala
databasen om du inte uttryckligen anger en annan.

I CI körs de av jobbet `test-db` i `.github/workflows/check.yml` på varje PR
och push till `main`.

## Filerna

| Fil                                          | Vad den låser                                                                                                                                           |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `database/001_security_rpc_execute.test.sql` | anon kan inte köra någon `SECURITY DEFINER`-funktion (T-12), och exakt de 36 funktionerna från `20261129015915_revoke_public_rpc_execute.sql`            |
| `database/002_security_rls_and_grants.test.sql` | RLS på alla tabeller, inga anon-rättigheter utom `init_state`, vyer med `security_invoker`, `integration_tokens` utan policyer, `call_logs` bara för inloggade |
| `database/003_guard_new_objects.test.sql`    | Spärrar för nya objekt: T-24 (ingen `USING (true)`) och T-25 (uttrycklig `REVOKE`/`GRANT` på nya tabeller och funktioner)                               |
| `database/004_security_invoker_execute.test.sql` | De 19 `SECURITY INVOKER`-funktionerna från `20261130130000_revoke_anon_execute_invoker_functions.sql`: anon nej, authenticated och service_role ja |
| `database/150_ops_health_guard.test.sql` | Driftvakten: fejkade pg_net-svar (546/500/timeout) och gamla Fortnox-/rapportkörningar blir larm, inget larm när allt är grönt, ingen krasch utan webhook, en sammanfattning per körning, dedup per fel och dygn |
| `database/151_leadkedjan_email_discovery_queue.test.sql` | Leadkedjan (`20261216100000`): mejlutvinningskön (rättigheter, claim/complete/release, fencing, återförsök), tålig `enroll_from_scan_results` och driftvakten `lead_chain_health()` |
| `database/900_example_new_table_and_function.test.sql` | Mönsterexempel att kopiera för varje ny tabell och funktion                                                                                     |

## Lägga till tester för en ny tabell eller funktion

Varje migration som skapar en tabell eller funktion får en egen testfil.

1. Kopiera mönstret:
   `cp supabase/tests/database/900_example_new_table_and_function.test.sql supabase/tests/database/1xx_<namn>.test.sql`
2. Ta bort avsnittet `FIXTUR` (din migration skapar objekten).
3. Skriv in de policyer, roller och rättigheter du vill ha. Testet är facit,
   inte en kopia av migrationen.
4. Uppdatera `plan(n)` till antalet tester.
5. Kör `npx supabase test db`.

Migrationen ska alltid innehålla:

```sql
ALTER TABLE public.x ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.x FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.x TO authenticated;  -- bara det som behövs

REVOKE EXECUTE ON FUNCTION public.f(...) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.f(...) TO authenticated;    -- eller service_role
```

Varför: Supabases standardrättigheter ger `authenticated` alla rättigheter på
nya tabeller, och Postgres ger `PUBLIC` (alltså även `anon`) `EXECUTE` på nya
funktioner.

## Baslistorna i 003

`003_guard_new_objects.test.sql` innehåller listor över tabeller och
funktioner som fanns 2026-11-30 och inte följer reglerna (känd skuld). Allt
som inte står i listorna måste följa reglerna.

Funktionslistan är tom sedan 2026-11-30: ingen funktion i
`public`/`private`/`portal` får vara körbar för anon. Kvar finns listorna för
tabeller.

- Lägg aldrig till ett nytt namn i en baslista för att få grönt. Rätta
  migrationen i stället.
- När en gammal tabell eller funktion rättas: ta bort den ur listan.

## Dubbla migrationsversioner

`20260817120000_deal_fortnox_recurring.sql` och `feedback_images_and_edit`
hade tidigare samma versionsnummer, och då stoppade `supabase start` med
`duplicate key value violates unique constraint "schema_migrations_pkey"`.
Den senare heter nu `20260817120001_feedback_images_and_edit.sql` (innehållet
är oförändrat). I produktionen är den registrerad som `20260817101448` och
`deal_fortnox_recurring` finns inte i produktionens historik, så bytet
påverkar inte produktionen. Historiken matchar ändå inte produktionen, så
migrationer läggs på där med MCP `apply_migration`, aldrig med CLI-push.

CI-jobbet `test-db` fallerar med ett tydligt fel om två filer får samma
version igen.

## Skrivtips

- Ange alltid beskrivningen (sista argumentet) i `policy_cmd_is` och
  `policy_roles_are`. Utan den väljer Postgres en annan överlagring.
- Byt roll med `SET LOCAL ROLE anon` / `authenticated` och avsluta med
  `RESET ROLE`. Sätt `request.jwt.claims` med `set_config` i ett `DO`-block
  så att `auth.uid()` returnerar en testanvändare utan att skriva ut något.
- Använd `throws_ok(..., '42501', ...)` för att visa att en åtgärd nekas.
