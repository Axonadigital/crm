/**
 * Google Sheets-delen av import_google_sheet_leads.
 *
 * Läsning och återskrivning går båda via Sheets API med tjänstekontot, så
 * kalkylarket behöver inte vara publikt ("alla med länken"). Tidigare lästes
 * en publik CSV-export utan inloggning: var arket inte publikt fick man
 * Googles inloggningssida som "CSV" och importen hittade tyst noll rader.
 *
 * Idempotens: en rad importeras aldrig två gånger. Rader som redan är
 * markerade i arket, vars organisationsnummer redan finns i CRM:et eller
 * spärrlistan (i valfritt format, med eller utan bindestreck) eller som
 * förekommer två gånger i arket sorteras bort innan batchen väljs. Det gör
 * också att varje körning kommer framåt i arket i stället för att välja
 * samma redan importerade rader om och om igen.
 */

import {
  getServiceAccountAccessToken,
  GoogleIntegrationError,
  googleApiJson,
  safeErrorMessage,
  type ServiceAccount,
} from "./googleServiceAccount.ts";

export const GOOGLE_SHEETS_SCOPE =
  "https://www.googleapis.com/auth/spreadsheets";
const SHEETS_API = "https://sheets.googleapis.com/v4/spreadsheets";
const RESOURCE = "kalkylarket";
const LOOKUP_CHUNK_ROWS = 100;

export const SHEET_STATUS_COLUMNS = [
  "crm_import_status",
  "crm_imported_at",
  "crm_import_run_id",
  "crm_company_id",
] as const;

/** Statusar i arket som betyder att raden redan är hanterad för gott. */
const FINAL_SHEET_STATUSES = new Set(["imported", "duplicate"]);

export type SheetRow = {
  sourceRowNumber: number;
  rowRecord: Record<string, string>;
};

export function normalizeHeader(header: string) {
  return header
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/**
 * Organisationsnummer i standardform NNNNNN-NNNN. Tolvsiffriga nummer med
 * sekelsiffror (16/19/20) kortas till tio. Annat än tio siffror lämnas som det
 * var (utan blanksteg), så att inget nummer kastas bort.
 */
export function normalizeOrgNumber(raw: string | null | undefined): string {
  const compact = (raw ?? "").replace(/\s+/g, "").trim();
  let digits = compact.replace(/\D/g, "");
  if (digits.length === 12 && /^(16|19|20)/.test(digits)) {
    digits = digits.slice(2);
  }
  if (digits.length === 10) {
    return `${digits.slice(0, 6)}-${digits.slice(6)}`;
  }
  return compact;
}

/** Alla skrivsätt som samma nummer kan ligga lagrat med i databasen. */
export function orgNumberVariants(raw: string): string[] {
  const canonical = normalizeOrgNumber(raw);
  const digits = canonical.replace(/\D/g, "");
  const variants = new Set([canonical, raw.replace(/\s+/g, "").trim()]);
  if (digits.length === 10) {
    variants.add(digits);
  }
  return [...variants].filter(Boolean);
}

export function rowOrgNumber(row: Record<string, string>): string {
  return (
    row.orgnr ||
    row.org_number ||
    row.organisationsnummer ||
    row.organizationsnummer ||
    ""
  ).trim();
}

export function rowCompanyName(row: Record<string, string>): string {
  return (row.namn || row.name || row.foretagsnamn || "").trim();
}

/** Gör om Sheets API:s values-matris till rader med normaliserade rubriker. */
export function rowsFromSheetValues(values: unknown): SheetRow[] {
  if (!Array.isArray(values) || values.length < 2) return [];
  const headers = (values[0] as unknown[]).map((h) =>
    normalizeHeader(String(h ?? "")),
  );
  const rows: SheetRow[] = [];
  values.slice(1).forEach((rawRow, index) => {
    const cells = Array.isArray(rawRow) ? rawRow : [];
    if (!cells.some((cell) => String(cell ?? "").trim().length > 0)) return;
    const rowRecord: Record<string, string> = {};
    headers.forEach((header, column) => {
      if (!header) return;
      rowRecord[header] = String(cells[column] ?? "").trim();
    });
    rows.push({ sourceRowNumber: index + 2, rowRecord });
  });
  return rows;
}

export function isAlreadyMarkedInSheet(row: Record<string, string>): boolean {
  return FINAL_SHEET_STATUSES.has(
    (row.crm_import_status ?? "").trim().toLowerCase(),
  );
}

export type RowSelection = {
  candidates: SheetRow[];
  skippedUnmappable: number;
  skippedFiltered: number;
  skippedAlreadyMarked: number;
  skippedKnown: number;
  skippedInSheetDuplicates: number;
};

/**
 * Väljer upp till batchSize rader som verkligen är nya. `lookupKnown` får en
 * lista med skrivsätt och ska returnera de som redan finns (CRM + spärrlista).
 */
export async function selectNewRows(
  rows: SheetRow[],
  options: {
    batchSize: number;
    passesFilter: (row: Record<string, string>) => boolean;
    lookupKnown: (variants: string[]) => Promise<Set<string>>;
  },
): Promise<RowSelection> {
  const selection: RowSelection = {
    candidates: [],
    skippedUnmappable: 0,
    skippedFiltered: 0,
    skippedAlreadyMarked: 0,
    skippedKnown: 0,
    skippedInSheetDuplicates: 0,
  };
  const seen = new Set<string>();

  for (let start = 0; start < rows.length; start += LOOKUP_CHUNK_ROWS) {
    if (selection.candidates.length >= options.batchSize) break;

    const chunk: Array<{ row: SheetRow; canonical: string }> = [];
    for (const row of rows.slice(start, start + LOOKUP_CHUNK_ROWS)) {
      const orgNumber = rowOrgNumber(row.rowRecord);
      if (!orgNumber || !rowCompanyName(row.rowRecord)) {
        selection.skippedUnmappable++;
        continue;
      }
      if (isAlreadyMarkedInSheet(row.rowRecord)) {
        selection.skippedAlreadyMarked++;
        continue;
      }
      if (!options.passesFilter(row.rowRecord)) {
        selection.skippedFiltered++;
        continue;
      }
      chunk.push({ row, canonical: normalizeOrgNumber(orgNumber) });
    }
    if (chunk.length === 0) continue;

    const known = await options.lookupKnown([
      ...new Set(
        chunk.flatMap(({ row }) =>
          orgNumberVariants(rowOrgNumber(row.rowRecord)),
        ),
      ),
    ]);

    for (const { row, canonical } of chunk) {
      if (selection.candidates.length >= options.batchSize) break;
      if (seen.has(canonical)) {
        selection.skippedInSheetDuplicates++;
        continue;
      }
      seen.add(canonical);
      const variants = orgNumberVariants(rowOrgNumber(row.rowRecord));
      if (variants.some((variant) => known.has(variant))) {
        selection.skippedKnown++;
        continue;
      }
      selection.candidates.push(row);
    }
  }

  return selection;
}

export function extractGoogleSheetId(sheetUrl: string) {
  try {
    const url = new URL(sheetUrl);
    const match = url.pathname.match(/\/spreadsheets\/d\/([^/]+)/);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

function sheetGidFrom(sheetUrl: string, sheetGid: string | null) {
  if (sheetGid) return sheetGid;
  try {
    const url = new URL(sheetUrl);
    return (
      url.searchParams.get("gid") ||
      new URLSearchParams(url.hash.replace(/^#/, "")).get("gid")
    );
  } catch {
    return null;
  }
}

export function escapeSheetName(sheetName: string) {
  return `'${sheetName.replace(/'/g, "''")}'`;
}

export function toColumnLetter(index: number) {
  let current = index + 1;
  let letter = "";
  while (current > 0) {
    const remainder = (current - 1) % 26;
    letter = String.fromCharCode(65 + remainder) + letter;
    current = Math.floor((current - 1) / 26);
  }
  return letter;
}

export type RowWriteback = {
  sourceRowNumber: number;
  status: string;
  companyId: number | null;
  importedAt: string | null;
};

export type SheetWritebackResult = {
  status: "not_attempted" | "success" | "partial" | "failed";
  rows_marked: number;
  rows_failed: number;
  error: string | null;
};

export class GoogleSheetsClient {
  private token: string | null = null;
  private tab: { spreadsheetId: string; sheetTitle: string } | null = null;

  constructor(
    private readonly account: ServiceAccount,
    private readonly source: { sheet_url: string; sheet_gid: string | null },
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async accessToken() {
    if (!this.token) {
      this.token = await getServiceAccountAccessToken(
        this.account,
        [GOOGLE_SHEETS_SCOPE],
        { fetchImpl: this.fetchImpl },
      );
    }
    return this.token;
  }

  /** Hittar kalkylarket och fliken. Kontrollerar samtidigt behörigheten. */
  async resolveTab() {
    if (this.tab) return this.tab;
    const spreadsheetId = extractGoogleSheetId(this.source.sheet_url);
    if (!spreadsheetId) {
      throw new GoogleIntegrationError(
        "google_not_found",
        "Länken till kalkylarket är ogiltig: den ska se ut som https://docs.google.com/spreadsheets/d/<id>/edit.",
      );
    }
    const metadata = await googleApiJson<{
      sheets?: Array<{ properties?: { sheetId?: number; title?: string } }>;
    }>(
      `${SHEETS_API}/${spreadsheetId}?fields=sheets(properties(sheetId,title))`,
      { accessToken: await this.accessToken(), fetchImpl: this.fetchImpl },
      RESOURCE,
    );
    const gid = sheetGidFrom(this.source.sheet_url, this.source.sheet_gid);
    const sheets = metadata.sheets ?? [];
    const match =
      gid != null
        ? sheets.find((sheet) => String(sheet.properties?.sheetId) === gid)
        : sheets[0];
    const sheetTitle = match?.properties?.title;
    if (!sheetTitle) {
      throw new GoogleIntegrationError(
        "google_not_found",
        `Fliken (gid ${gid ?? "första"}) finns inte i kalkylarket. Kontrollera länken.`,
      );
    }
    this.tab = { spreadsheetId, sheetTitle };
    return this.tab;
  }

  async readRows(): Promise<SheetRow[]> {
    const { spreadsheetId, sheetTitle } = await this.resolveTab();
    const range = encodeURIComponent(escapeSheetName(sheetTitle));
    const payload = await googleApiJson<{ values?: unknown[][] }>(
      `${SHEETS_API}/${spreadsheetId}/values/${range}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`,
      { accessToken: await this.accessToken(), fetchImpl: this.fetchImpl },
      RESOURCE,
    );
    return rowsFromSheetValues(payload.values ?? []);
  }

  private async ensureStatusColumns() {
    const { spreadsheetId, sheetTitle } = await this.resolveTab();
    const accessToken = await this.accessToken();
    const headerRange = encodeURIComponent(
      `${escapeSheetName(sheetTitle)}!1:1`,
    );
    const headerPayload = await googleApiJson<{ values?: string[][] }>(
      `${SHEETS_API}/${spreadsheetId}/values/${headerRange}`,
      { accessToken, fetchImpl: this.fetchImpl },
      RESOURCE,
    );
    const headers = Array.isArray(headerPayload.values?.[0])
      ? headerPayload.values[0].map(String)
      : [];
    const missing = SHEET_STATUS_COLUMNS.filter((c) => !headers.includes(c));
    const nextHeaders = [...headers, ...missing];

    if (missing.length > 0) {
      const a1 = `${escapeSheetName(sheetTitle)}!A1:${toColumnLetter(nextHeaders.length - 1)}1`;
      await googleApiJson(
        `${SHEETS_API}/${spreadsheetId}/values/${encodeURIComponent(a1)}?valueInputOption=RAW`,
        {
          method: "PUT",
          accessToken,
          fetchImpl: this.fetchImpl,
          body: JSON.stringify({
            range: a1,
            majorDimension: "ROWS",
            values: [nextHeaders],
          }),
        },
        RESOURCE,
      );
    }

    return nextHeaders.indexOf(SHEET_STATUS_COLUMNS[0]);
  }

  /** Skriver importstatus per rad tillbaka till arket. Kastar aldrig. */
  async writeBack(
    runId: number,
    rows: RowWriteback[],
  ): Promise<SheetWritebackResult> {
    if (rows.length === 0) {
      return {
        status: "not_attempted",
        rows_marked: 0,
        rows_failed: 0,
        error: null,
      };
    }
    try {
      const { spreadsheetId, sheetTitle } = await this.resolveTab();
      const startIndex = await this.ensureStatusColumns();
      const startColumn = toColumnLetter(startIndex);
      const endColumn = toColumnLetter(
        startIndex + SHEET_STATUS_COLUMNS.length - 1,
      );
      const data = rows.map((row) => ({
        range: `${escapeSheetName(sheetTitle)}!${startColumn}${row.sourceRowNumber}:${endColumn}${row.sourceRowNumber}`,
        majorDimension: "ROWS",
        values: [
          [
            row.status,
            row.importedAt ?? "",
            String(runId),
            row.companyId != null ? String(row.companyId) : "",
          ],
        ],
      }));
      const result = await googleApiJson<{ totalUpdatedRows?: number }>(
        `${SHEETS_API}/${spreadsheetId}/values:batchUpdate`,
        {
          method: "POST",
          accessToken: await this.accessToken(),
          fetchImpl: this.fetchImpl,
          body: JSON.stringify({ valueInputOption: "RAW", data }),
        },
        RESOURCE,
      );
      const updated = Number(result.totalUpdatedRows ?? 0);
      if (updated >= rows.length) {
        return {
          status: "success",
          rows_marked: rows.length,
          rows_failed: 0,
          error: null,
        };
      }
      return {
        status: "partial",
        rows_marked: updated,
        rows_failed: rows.length - updated,
        error: `Bara ${updated} av ${rows.length} rader markerades i kalkylarket.`,
      };
    } catch (error) {
      return {
        status: "failed",
        rows_marked: 0,
        rows_failed: rows.length,
        error: `Kunde inte markera raderna i kalkylarket: ${safeErrorMessage(error, "okänt fel")}`,
      };
    }
  }
}
