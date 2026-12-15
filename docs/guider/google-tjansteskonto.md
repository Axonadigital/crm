# Google-tjänstekonto för kalendern och Sheets-importen

Den här guiden får två saker i CRM:et att fungera igen:

- **Kalendersynken**: möten du skapar, flyttar eller ställer in i CRM:ets kalender läggs automatiskt in i en Google-kalender. Synken går bara åt ett håll, från CRM till Google. Ändrar du något direkt i Google följer det inte med tillbaka.
- **Leadimporten från Google Sheets**: CRM:et läser nya bolag ur kalkylarket och skriver tillbaka i arket vilka rader som är importerade, så att samma rad aldrig importeras två gånger.

Båda använder samma nyckel: ett **tjänstekonto**. Det är ett Google-konto för en maskin, inte en person. Du delar kalendern och kalkylarket med kontots e-postadress ungefär som du delar med en kollega.

Räkna med ungefär 20 minuter. Du behöver kunna logga in på Google Cloud och Google Kalender/Drive som `info@axonadigital.se` och på Supabase.

> **Nyckeln är ett lösenord.** Filen du laddar ner i steg 4 ger full åtkomst till allt som delas med tjänstekontot. Skicka den aldrig i mejl, Slack, Discord eller chatt, och klistra inte in den i någon annan ruta än Supabase-rutan i steg 7. Radera filen från datorn när du är klar (steg 8).

---

## Steg 1: Öppna rätt Google Cloud-projekt

1. Gå till <https://console.cloud.google.com> och logga in som `info@axonadigital.se`.
2. Klicka på projektväljaren högst upp till vänster (bredvid "Google Cloud").
3. Välj Axonas befintliga projekt, alltså samma projekt som redan används för Gmail- och Search Console-kopplingarna. Skapa inget nytt projekt om det redan finns ett.
   - Finns det inget projekt: klicka **Nytt projekt**, döp det till `axona-crm` och klicka **Skapa**.

## Steg 2: Slå på de två API:erna

Projektet måste få prata med Kalender och Kalkylark.

1. Sök på **Google Calendar API** i sökfältet högst upp, öppna det och klicka **Aktivera**.
2. Sök på **Google Sheets API**, öppna det och klicka **Aktivera**.

Står det **Hantera** i stället för Aktivera är API:et redan på.

## Steg 3: Skapa tjänstekontot

1. Öppna menyn (☰) → **IAM och administratör** → **Tjänstkonton**.
2. Klicka **+ Skapa tjänstkonto**.
3. Namn: `crm-google-sync`. Beskrivning: `CRM: kalendersynk och leadimport`. Klicka **Skapa och fortsätt**.
4. Steget "Ge tjänstkontot åtkomst till projektet": **hoppa över det**. Kontot behöver ingen roll i projektet, bara de delningar du gör i steg 5 och 6. Klicka **Fortsätt** och sedan **Klar**.
5. Du ser nu kontot i listan. **Kopiera dess e-postadress**, den ser ut ungefär så här: `crm-google-sync@<projektnamn>.iam.gserviceaccount.com`. Du behöver den i steg 5 och 6.

## Steg 4: Skapa nyckeln (JSON-filen)

1. Klicka på tjänstekontot i listan → fliken **Nycklar**.
2. **Lägg till nyckel** → **Skapa ny nyckel** → välj **JSON** → **Skapa**.
3. En fil laddas ner automatiskt (namnet slutar på `.json`). Det är nyckeln. Lägg den på skrivbordet så du hittar den i steg 7.

**Om Google säger att nyckelskapande är blockerat** ("Service account key creation is disabled" / `iam.disableServiceAccountKeyCreation`): organisationen har en säkerhetsregel som stoppar nycklar. Den kan stängas av för det här projektet under **IAM och administratör → Organisationspolicyer**, men det kräver organisationsadministratör. Stanna där och be Claude om hjälp, gissa inte.

## Steg 5: Dela kalendern med tjänstekontot

Vi rekommenderar en egen kalender för CRM-möten, så att tjänstekontot inte får åtkomst till din privata kalender.

1. Öppna <https://calendar.google.com> som `info@axonadigital.se`.
2. *(Rekommenderat)* Skapa en ny kalender: kugghjulet → **Inställningar** → **Lägg till kalender** → **Skapa ny kalender**. Namn: `Axona CRM-möten`. Klicka **Skapa kalender**.
3. Klicka på kalendern i vänsterspalten under **Inställningar för mina kalendrar**.
4. Gå till **Dela med specifika personer eller grupper** → **+ Lägg till personer och grupper**.
5. Klistra in tjänstekontots e-postadress från steg 3.
6. Behörighet: **Gör ändringar i händelser**. Det behövs för att CRM:et ska kunna lägga in, flytta och ställa in möten. "Visa alla händelseuppgifter" räcker inte. Klicka **Skicka**.
7. Scrolla ner till **Integrera kalender** och **kopiera Kalender-ID**. Det ser ut som `abc123...@group.calendar.google.com`. Du behöver det i steg 7.

## Steg 6: Dela kalkylarket med tjänstekontot

1. Öppna leadkalkylarket i Google Sheets (samma ark som står som importkälla i CRM:et under **Lead-importkällor**).
2. Klicka **Dela** uppe till höger.
3. Klistra in tjänstekontots e-postadress och välj **Redigerare**. Redigerare behövs eftersom CRM:et skriver tillbaka fyra statuskolumner längst till höger (`crm_import_status`, `crm_imported_at`, `crm_import_run_id`, `crm_company_id`). Det är de kolumnerna som gör att samma rad aldrig importeras två gånger. Ändra eller töm dem inte.
4. Bocka ur **Meddela personer** och klicka **Dela**.
5. Under **Allmän åtkomst**: ändra till **Begränsad** om det står "Alla som har länken". Arket behöver inte längre vara öppet för alla. CRM:et loggar in med tjänstekontot.

## Steg 7: Lägg in hemligheterna i Supabase

1. Gå till <https://supabase.com/dashboard> och öppna CRM-projektet (ref `hgyusrlrzdahucljvqsz`).
2. Vänstermenyn: **Edge Functions** → **Secrets** (kan heta "Manage secrets").
3. Lägg till hemligheterna nedan, en i taget. Klicka **Save** efter varje.

| Namn | Värde |
|---|---|
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Hela innehållet i JSON-filen från steg 4. Öppna filen i Anteckningar/TextEdit, markera allt (Ctrl/Cmd+A), kopiera och klistra in. Det ska börja med `{` och sluta med `}`. |
| `GOOGLE_CALENDAR_ID` | Kalender-ID:t från steg 5, punkt 7. |

Kontrollera stavningen på namnen, eftersom de måste stämma exakt. Är `GOOGLE_CALENDAR_ID` redan satt sedan tidigare och pekar på en annan kalender: byt till den nya kalenderns ID.

## Steg 8: Radera nyckelfilen från datorn

Nyckeln finns nu säkert i Supabase. Radera JSON-filen från skrivbordet **och töm papperskorgen**. Behöver du en ny nyckel senare skapar du en ny enligt steg 4. En gammal fil ska aldrig återanvändas.

## Steg 9: Kontrollera att det fungerar

Koden som visar status och testknappar måste vara utlagd (det sköter Claude/Isak). Sedan:

**Kalendern**

1. Öppna CRM:et → **Kalender**.
2. Överst finns en statusrad: **Google-kalendern**. Klicka **Testa kopplingen**.
3. Grönt "Fungerar – Kalendern nås (Axona CRM-möten)" betyder klart.
4. Skapa ett testmöte i CRM:et en timme fram i tiden och kontrollera att det dyker upp i Google-kalendern inom någon sekund. Ställ sedan in mötet i CRM:et. Det ska försvinna eller markeras som inställt i Google.

**Leadimporten**

1. Öppna CRM:et → **Lead-importkällor**.
2. Statusraden överst: **Google Sheets** → **Testa kopplingen**. Grönt "Kalkylarket nås (flik ...)" betyder klart.
3. Kör en liten import: skriv `5` i batchstorlek och klicka **Importera nästa batch**.
4. Öppna kalkylarket. De fem raderna ska ha fått `imported` eller `duplicate` i kolumnen `crm_import_status`.
5. Klicka **Importera nästa batch** igen. Den ska ta *nästa* rader, aldrig samma rader igen.

Samma statusrader syns också för driftvakten i Mission Control (jobben `calendar_sync` och `import_google_sheet_leads`).

### Om statusraden är röd

| Meddelandet säger | Betyder | Gör så här |
|---|---|---|
| "hemligheten GOOGLE_SERVICE_ACCOUNT_JSON saknas" | Steg 7 är inte gjort eller namnet är felstavat | Gör om steg 7, kontrollera namnet |
| "GOOGLE_CALENDAR_ID saknas" | Kalender-ID:t saknas | Steg 5 punkt 7 och steg 7 |
| "är inte giltig JSON" / "saknar client_email eller private_key" | Bara en del av filen kom med | Klistra in hela filinnehållet igen |
| "Google godkände inte tjänstekontot" | Nyckeln är raderad i Google eller fel | Skapa en ny nyckel (steg 4), byt hemligheten (steg 7) |
| "Google nekade åtkomst till kalendern/kalkylarket (403)" | Inte delat, för låg behörighet eller API:et avstängt | Steg 5/6 (rätt e-postadress, "Gör ändringar i händelser" resp. "Redigerare") och steg 2 |
| "Google hittade inte kalendern/kalkylarket" | Fel ID/länk, eller inte delat (Google svarar då "hittades inte") | Kontrollera kalender-ID:t / länken i importkällan och delningen |
| "Google svarade inte som väntat (429/5xx)" | Tillfälligt fel hos Google | Vänta en stund och testa igen |

Ett möte som inte kom in i Google visar en röd rad "Inte i Google-kalendern: ..." i kalendern. När kopplingen fungerar igen läggs mötet in i Google nästa gång du ändrar det.

---

## Valfritt: Meet-länkar och inbjudningar till deltagare

Ett tjänstekonto får av säkerhetsskäl **inte** skicka inbjudningar eller skapa Google Meet-möten i eget namn. Utan nästa steg gäller därför:

- mötet hamnar i Google-kalendern, och deltagarna står i beskrivningen,
- men deltagarna får ingen inbjudan och det skapas ingen Meet-länk automatiskt.

Vill ni ha inbjudningar och Meet-länkar måste tjänstekontot få agera som `info@axonadigital.se` ("domänomfattande delegering"). Det ger kontot rätt att hantera *hela* den användarens kalender, så gör det bara om ni behöver det.

1. Google Cloud → **IAM och administratör** → **Tjänstkonton** → klicka på `crm-google-sync` → kopiera **Unikt id** (en lång sifferserie).
2. Logga in på <https://admin.google.com> som Workspace-administratör → **Säkerhet** → **Åtkomst- och datakontroll** → **API-kontroller** → **Hantera domänomfattande delegering** → **Lägg till ny**.
3. Klient-id: sifferserien från punkt 1. OAuth-omfång: `https://www.googleapis.com/auth/calendar`. Klicka **Godkänn**.
4. Supabase → Secrets: lägg till `GOOGLE_CALENDAR_IMPERSONATE` = `info@axonadigital.se`.
5. Testa igen enligt steg 9.

## Byta nyckel senare (rotation)

1. Skapa en ny nyckel enligt steg 4.
2. Byt värdet på `GOOGLE_SERVICE_ACCOUNT_JSON` i Supabase (steg 7).
3. Klicka **Testa kopplingen** på båda ställena (steg 9). Grönt = den nya nyckeln fungerar.
4. Google Cloud → tjänstekontot → **Nycklar** → radera den **gamla** nyckeln (den med äldst datum).
5. Radera den nedladdade filen (steg 8).

Delningarna i steg 5 och 6 behöver inte göras om. De sitter på tjänstekontots e-postadress, inte på nyckeln.
