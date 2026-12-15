/**
 * Reservväg när en deal saknar kopplad kontakt: kundens äldsta kontakt.
 *
 * `contacts` har ingen `created_at` — tidigare sorterades på den kolumnen,
 * frågan föll tyst och reservvägen gav alltid null (offertautomationen
 * rapporterade då "No email found for contact" trots att kontakten fanns).
 * Samma fel som rättades i monthlyReport/pickRecipient.ts. Ordna på
 * `first_seen` (äldst först, okänd sist) och sedan `id` för stabil ordning.
 */

type OrderOptions = { ascending: boolean; nullsFirst?: boolean };

type ContactQuery = {
  eq: (column: string, value: unknown) => ContactQuery;
  order: (column: string, options: OrderOptions) => ContactQuery;
  limit: (count: number) => ContactQuery;
  maybeSingle: () => PromiseLike<{
    data: Record<string, unknown> | null;
    error: { message: string } | null;
  }>;
};

export type ContactClient = {
  from: (table: string) => { select: (columns: string) => ContactQuery };
};

export async function findFirstCompanyContact(
  supabase: ContactClient,
  companyId: number | string,
): Promise<Record<string, unknown> | null> {
  const { data, error } = await supabase
    .from("contacts")
    .select("*")
    .eq("company_id", companyId)
    .order("first_seen", { ascending: true, nullsFirst: false })
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error(
      `findFirstCompanyContact(${companyId}) misslyckades: ${error.message}`,
    );
    return null;
  }
  return data;
}
