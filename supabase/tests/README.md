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

- Lägg aldrig till ett nytt namn i en baslista för att få grönt. Rätta
  migrationen i stället.
- När en gammal tabell eller funktion rättas: ta bort den ur listan.

## Känd brist: dubbla migrationsversioner

`20260817120000_deal_fortnox_recurring.sql` och
`20260817120000_feedback_images_and_edit.sql` har samma versionsnummer.
`supabase start` stoppar då med
`duplicate key value violates unique constraint "schema_migrations_pkey"`.
Migrationshistoriken i repot matchar inte produktionen, så filerna döps inte
om här. CI döper om den andra filen till `20260817120001_…` i sin egen
utcheckning. Lokalt kan du göra samma sak tillfälligt (utan att committa)
eller köra mot en kopia av `supabase/`.

Om din lokala stack startades före 2026-08-17 och aldrig återställts märker du
inget av detta, men `supabase db reset` kommer att stoppa på felet.

## Skrivtips

- Ange alltid beskrivningen (sista argumentet) i `policy_cmd_is` och
  `policy_roles_are`. Utan den väljer Postgres en annan överlagring.
- Byt roll med `SET LOCAL ROLE anon` / `authenticated` och avsluta med
  `RESET ROLE`. Sätt `request.jwt.claims` med `set_config` i ett `DO`-block
  så att `auth.uid()` returnerar en testanvändare utan att skriva ut något.
- Använd `throws_ok(..., '42501', ...)` för att visa att en åtgärd nekas.
