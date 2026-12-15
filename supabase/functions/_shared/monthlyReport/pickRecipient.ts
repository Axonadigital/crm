/**
 * Väljer rapportmottagare bland kundens kontakter — ren modul (vitest-bar).
 *
 * Bakgrund (granskning 2026-12-15): generate_monthly_reports sorterade
 * kontakterna på `created_at`, en kolumn som inte finns i `contacts`. Frågan
 * föll därför alltid, felet ignorerades och ALLA 32 november-utkast fick
 * recipient_email = NULL — trots att 14 av kunderna har en kontakt med e-post.
 * Ordningen tas nu från `first_seen` (äldsta kontakten först) och sorteras
 * även här så att resultatet inte beror på databasens radordning.
 */

export type RecipientContact = {
  id?: number | null;
  first_name?: string | null;
  last_name?: string | null;
  first_seen?: string | null;
  email_jsonb?: Array<{ email?: string | null; type?: string | null }> | null;
};

export type Recipient = { email: string | null; name: string | null };

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function nameOf(c: RecipientContact): string | null {
  return [c.first_name, c.last_name].filter(Boolean).join(" ").trim() || null;
}

function validEmails(c: RecipientContact) {
  return (c.email_jsonb ?? []).filter(
    (e): e is { email: string; type?: string | null } =>
      typeof e?.email === "string" && EMAIL_RE.test(e.email.trim()),
  );
}

/** Primär mottagare: äldsta kontakten med Work-mejl, annars första giltiga mejlet. */
export function pickRecipient(
  contacts: RecipientContact[] | null | undefined,
): Recipient {
  const sorted = [...(contacts ?? [])].sort((a, b) => {
    const ta = a.first_seen
      ? Date.parse(a.first_seen)
      : Number.POSITIVE_INFINITY;
    const tb = b.first_seen
      ? Date.parse(b.first_seen)
      : Number.POSITIVE_INFINITY;
    if (ta !== tb) return ta - tb;
    return (a.id ?? 0) - (b.id ?? 0);
  });
  for (const contact of sorted) {
    const work = validEmails(contact).find((e) => e.type === "Work");
    if (work) return { email: work.email.trim(), name: nameOf(contact) };
  }
  for (const contact of sorted) {
    const any = validEmails(contact)[0];
    if (any) return { email: any.email.trim(), name: nameOf(contact) };
  }
  return { email: null, name: null };
}
