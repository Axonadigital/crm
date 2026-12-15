import { beforeAll, describe, expect, it } from "vitest";
import {
  GoogleSheetsClient,
  normalizeOrgNumber,
  orgNumberVariants,
  rowsFromSheetValues,
  selectNewRows,
} from "./sheetLeadImport";
import {
  GoogleIntegrationError,
  loadServiceAccount,
  type ServiceAccount,
} from "./googleServiceAccount";
import {
  fakeGoogle,
  json,
  makeFakeServiceAccountJson,
  tokenOk,
} from "./googleTestUtils";

let account: ServiceAccount;

beforeAll(async () => {
  account = loadServiceAccount(await makeFakeServiceAccountJson());
});

const SHEET_URL = "https://docs.google.com/spreadsheets/d/SHEET123/edit#gid=42";
const source = { sheet_url: SHEET_URL, sheet_gid: null };

const metadataRoute = {
  match: (url: string) => url.includes("SHEET123?fields="),
  respond: () =>
    json({
      sheets: [
        { properties: { sheetId: 0, title: "Annat" } },
        { properties: { sheetId: 42, title: "Leads" } },
      ],
    }),
};

const valuesRoute = (values: string[][]) => ({
  match: (url: string, method: string) =>
    method === "GET" && url.includes("/values/") && !url.includes("1%3A1"),
  respond: () => json({ values }),
});

describe("organisationsnummer", () => {
  it("normaliserar till NNNNNN-NNNN oavsett skrivsätt", () => {
    expect(normalizeOrgNumber("5566778899")).toBe("556677-8899");
    expect(normalizeOrgNumber("556677-8899")).toBe("556677-8899");
    expect(normalizeOrgNumber(" 556677 8899 ")).toBe("556677-8899");
    expect(normalizeOrgNumber("16556677-8899")).toBe("556677-8899");
    expect(normalizeOrgNumber("ABC")).toBe("ABC");
  });

  it("varianter täcker gamla lagrade format", () => {
    expect(orgNumberVariants("5566778899")).toEqual(
      expect.arrayContaining(["556677-8899", "5566778899"]),
    );
  });
});

describe("rowsFromSheetValues", () => {
  it("normaliserar rubriker, hoppar tomma rader men behåller radnummer", () => {
    const rows = rowsFromSheetValues([
      ["Namn", "Orgnr", "Län"],
      ["Bolag A", "5566778899", "Jämtland"],
      [],
      ["Bolag B", "5566778800"],
    ]);
    expect(rows).toEqual([
      {
        sourceRowNumber: 2,
        rowRecord: { namn: "Bolag A", orgnr: "5566778899", lan: "Jämtland" },
      },
      {
        sourceRowNumber: 4,
        rowRecord: { namn: "Bolag B", orgnr: "5566778800", lan: "" },
      },
    ]);
  });
});

describe("selectNewRows (idempotens)", () => {
  const rows = rowsFromSheetValues([
    ["namn", "orgnr", "crm_import_status"],
    ["Redan importerad", "1111111111", "imported"],
    ["Finns i CRM med bindestreck", "2222222222", ""],
    ["Ny 1", "3333333333", ""],
    ["Ny 1 igen i arket", "333333-3333", ""],
    ["Saknar orgnr", "", ""],
    ["Ny 2", "4444444444", ""],
    ["Ny 3", "5555555555", ""],
  ]);
  const inCrm = new Set(["222222-2222"]);

  it("väljer bara rader som inte redan finns, och kommer framåt", async () => {
    const lookups: string[][] = [];
    const selection = await selectNewRows(rows, {
      batchSize: 2,
      passesFilter: () => true,
      lookupKnown: async (variants) => {
        lookups.push(variants);
        return new Set(variants.filter((v) => inCrm.has(v)));
      },
    });
    expect(selection.candidates.map((r) => r.rowRecord.namn)).toEqual([
      "Ny 1",
      "Ny 2",
    ]);
    expect(selection.skippedAlreadyMarked).toBe(1);
    expect(selection.skippedKnown).toBe(1);
    expect(selection.skippedInSheetDuplicates).toBe(1);
    expect(selection.skippedUnmappable).toBe(1);
    // Uppslaget görs i klump, inte en fråga per rad.
    expect(lookups.length).toBe(1);
  });

  it("andra körningen efter import ger nästa rader, inte samma igen", async () => {
    const imported = new Set(["222222-2222", "333333-3333", "444444-4444"]);
    const selection = await selectNewRows(rows, {
      batchSize: 2,
      passesFilter: () => true,
      lookupKnown: async (variants) =>
        new Set(variants.filter((v) => imported.has(v))),
    });
    expect(selection.candidates.map((r) => r.rowRecord.namn)).toEqual(["Ny 3"]);
  });

  it("filter räknas separat", async () => {
    const selection = await selectNewRows(rows, {
      batchSize: 10,
      passesFilter: (row) => row.namn !== "Ny 2",
      lookupKnown: async () => new Set(),
    });
    expect(selection.skippedFiltered).toBe(1);
    expect(selection.candidates.map((r) => r.rowRecord.namn)).not.toContain(
      "Ny 2",
    );
  });
});

describe("GoogleSheetsClient", () => {
  it("ok: läser rätt flik via Sheets API med token (inte publik CSV)", async () => {
    const google = fakeGoogle([
      tokenOk,
      metadataRoute,
      valuesRoute([
        ["Namn", "Orgnr"],
        ["Bolag A", "5566778899"],
      ]),
    ]);
    const client = new GoogleSheetsClient(account, source, google.fetchImpl);
    const rows = await client.readRows();
    expect(rows).toHaveLength(1);
    const read = google.calls.find((c) => c.url.includes("/values/"));
    expect(read?.url).toContain(encodeURIComponent("'Leads'"));
    expect(read?.authorization).toBe("Bearer ya29.fake-access-token");
    expect(google.calls.some((c) => c.url.includes("export?format=csv"))).toBe(
      false,
    );
  });

  it.each([
    [401, "google_auth_denied"],
    [403, "google_forbidden"],
    [404, "google_not_found"],
  ])("Google svarar %i vid läsning: kastar %s", async (status, code) => {
    const google = fakeGoogle([
      tokenOk,
      {
        match: () => true,
        respond: () => json({ error: { message: "denied" } }, status),
      },
    ]);
    const client = new GoogleSheetsClient(account, source, google.fetchImpl);
    await expect(client.readRows()).rejects.toMatchObject({ code });
    await expect(client.readRows()).rejects.toBeInstanceOf(
      GoogleIntegrationError,
    );
  });

  it("ogiltig länk ger tydligt fel utan anrop till Google-API:t", async () => {
    const google = fakeGoogle([tokenOk]);
    const client = new GoogleSheetsClient(
      account,
      { sheet_url: "https://example.com/inte-ett-ark", sheet_gid: null },
      google.fetchImpl,
    );
    await expect(client.readRows()).rejects.toMatchObject({
      code: "google_not_found",
    });
  });

  it("återskrivning: lägger till statuskolumner och markerar rader", async () => {
    const google = fakeGoogle([
      tokenOk,
      metadataRoute,
      {
        match: (url, method) => method === "GET" && url.includes("1%3A1"),
        respond: () => json({ values: [["Namn", "Orgnr"]] }),
      },
      { match: (_url, method) => method === "PUT", respond: () => json({}) },
      {
        match: (url) => url.includes("values:batchUpdate"),
        respond: () => json({ totalUpdatedRows: 2 }),
      },
    ]);
    const client = new GoogleSheetsClient(account, source, google.fetchImpl);
    const result = await client.writeBack(7, [
      {
        sourceRowNumber: 2,
        status: "imported",
        companyId: 10,
        importedAt: "2026-12-15",
      },
      {
        sourceRowNumber: 3,
        status: "duplicate",
        companyId: 11,
        importedAt: null,
      },
    ]);
    expect(result).toEqual({
      status: "success",
      rows_marked: 2,
      rows_failed: 0,
      error: null,
    });
    const put = google.calls.find((c) => c.method === "PUT");
    expect(JSON.parse(put?.body ?? "{}").values[0]).toEqual([
      "Namn",
      "Orgnr",
      "crm_import_status",
      "crm_imported_at",
      "crm_import_run_id",
      "crm_company_id",
    ]);
    const batch = JSON.parse(
      google.calls.find((c) => c.url.includes("batchUpdate"))?.body ?? "{}",
    );
    expect(batch.data[0].range).toBe("'Leads'!C2:F2");
    expect(batch.data[0].values[0]).toEqual([
      "imported",
      "2026-12-15",
      "7",
      "10",
    ]);
  });

  it("återskrivning som nekas (403) rapporteras som failed med orsak, kastar inte", async () => {
    const google = fakeGoogle([
      tokenOk,
      metadataRoute,
      {
        match: (url, method) => method === "GET" && url.includes("1%3A1"),
        respond: () =>
          json({
            values: [
              [
                "Namn",
                "Orgnr",
                "crm_import_status",
                "crm_imported_at",
                "crm_import_run_id",
                "crm_company_id",
              ],
            ],
          }),
      },
      {
        match: (url) => url.includes("batchUpdate"),
        respond: () => json({ error: { message: "read only" } }, 403),
      },
    ]);
    const client = new GoogleSheetsClient(account, source, google.fetchImpl);
    const result = await client.writeBack(1, [
      {
        sourceRowNumber: 2,
        status: "imported",
        companyId: 1,
        importedAt: null,
      },
    ]);
    expect(result.status).toBe("failed");
    expect(result.error).toContain("403");
    expect(result.error).not.toContain("ya29");
  });
});
