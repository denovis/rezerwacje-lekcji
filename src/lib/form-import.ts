// Zgłoszenia z formularzy (Tally), które przesyła skrypt Google arkusza szkoły (etap 9, decyzja 29.11.2026).
//
// Zasady (docs/decyzje.md, „Karta pary i zgłoszenia z formularzy”):
//  * Na okres próbny arkusz zostaje głównym miejscem danych z formularzy. Skrypt przesyła każde zgłoszenie,
//    także ponownie (np. po zmianie w wierszu albo przy pełnej synchronizacji), więc import można powtarzać:
//    zgłoszenie (ID z Tally) to jeden wiersz w client_form_entries, a para jest jedna na adres e-mail.
//  * Para zgłoszenia: najpierw ta, do której zgłoszenie już należy; potem para z tym samym adresem e-mail;
//    inaczej nowa para (status nowy, nazwa z imienia i nazwiska, konto logowania jak przy dodaniu przez szkołę).
//  * Import tylko uzupełnia puste pola pary: telefon, Instagram, piosenkę i datę ślubu (z odpowiedzi formularza).
//    Nazwy, adresu e-mail, statusu, limitu ani notatek nie zmienia: to, co wpisała szkoła, zostaje.
//  * Płatność z arkusza (stan, kwota, data) widać w karcie pary, ale nie dopisuje lekcji na konto.
//  * Nowa para i nowe zgłoszenie trafiają do dziennika (client.imported, client_form.imported).
//  * Błędne zgłoszenie jest pomijane z powodem, a pozostałe z tej samej paczki się zapisują.
import { createHash, timingSafeEqual } from 'node:crypto';
import { sql } from 'kysely';
import { instagramHandle } from './clients';
import { withTenant, type Database, type Tx } from './db';
import { isLocalDate } from './local-time';

/** Zgłoszenie tak, jak przysyła je skrypt arkusza. */
export interface FormEntryInput {
  /** ID zgłoszenia z Tally. */
  id: string;
  /** Nazwa formularza, np. „PIERWSZY TANIEC – TARGI ŚLUBNE”. */
  form: string;
  submittedAt?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
  /** Wszystkie pytania i odpowiedzi, w kolejności z formularza. */
  answers?: { label: string; value: string }[];
  /** Płatność Stripe z arkusza, jeśli była. */
  payment?: { status?: string | null; amount?: string | null; paidAt?: string | null } | null;
}

export interface ImportReport {
  clientsCreated: number;
  clientsUpdated: number;
  entriesCreated: number;
  entriesUpdated: number;
  /** Pominięte zgłoszenia z powodem po polsku. */
  skipped: { id: string | null; reason: string }[];
}

/** Najwięcej zgłoszeń w jednym przesłaniu. */
export const MAX_ENTRIES = 500;
const MAX_ANSWERS = 100;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class SkipEntry extends Error {}

const text = (value: unknown, max: number): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') throw new SkipEntry('nieprawidłowe dane');
  const trimmed = String(value).trim();
  return trimmed ? trimmed.slice(0, max) : null;
};

const instant = (value: unknown): Date | null => {
  const raw = text(value, 64);
  if (!raw) return null;
  const date = new Date(raw);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** Data ślubu z odpowiedzi: „2027-06-19” albo „19.06.2027”; null, gdy to nie jest pełna data. */
export function weddingDateFrom(value: string): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const pl = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
  const date = iso ? value : pl ? `${pl[3]}-${pl[2]!.padStart(2, '0')}-${pl[1]!.padStart(2, '0')}` : null;
  return date && isLocalDate(date) ? date : null;
}

interface CleanEntry {
  externalId: string;
  source: string;
  submittedAt: Date | null;
  name: string;
  email: string | null;
  phone: string | null;
  answers: { label: string; value: string }[];
  instagram: string | null;
  song: string | null;
  targetDate: string | null;
  payment: { status: string | null; amount: string | null; paidAt: Date | null };
}

/** Sprawdza i porządkuje zgłoszenie; odpowiedzi rozpoznaje po treści pytania (Instagram, piosenka, data ślubu). */
export function cleanEntry(input: unknown): CleanEntry {
  if (!input || typeof input !== 'object') throw new SkipEntry('zgłoszenie nie jest obiektem');
  const e = input as Record<string, unknown>;
  const externalId = text(e.id, 100);
  if (!externalId) throw new SkipEntry('brak ID zgłoszenia');
  const source = text(e.form, 200);
  if (!source) throw new SkipEntry('brak nazwy formularza');
  const email = text(e.email, 254)?.toLowerCase() ?? null;
  if (email && !EMAIL.test(email)) throw new SkipEntry('nieprawidłowy adres e-mail');

  const rawAnswers = e.answers ?? [];
  if (!Array.isArray(rawAnswers) || rawAnswers.length > MAX_ANSWERS) throw new SkipEntry('nieprawidłowa lista odpowiedzi');
  const answers = rawAnswers
    .map((a) => {
      if (!a || typeof a !== 'object') throw new SkipEntry('nieprawidłowa odpowiedź');
      const { label, value } = a as Record<string, unknown>;
      return { label: text(label, 300) ?? '', value: text(value, 2000) ?? '' };
    })
    .filter((a) => a.label && a.value);

  let instagram: string | null = null;
  let song: string | null = null;
  let targetDate: string | null = null;
  for (const { label, value } of answers) {
    if (!instagram && /insta/i.test(label)) instagram = instagramHandle(value) ?? null;
    if (!song && /piosenk|utw[oó]r|song/i.test(label)) song = value.slice(0, 200);
    if (!targetDate && /data (ślubu|wesela)/i.test(label)) targetDate = weddingDateFrom(value);
  }

  const payment = e.payment && typeof e.payment === 'object' ? (e.payment as Record<string, unknown>) : {};
  const name = [text(e.firstName, 40), text(e.lastName, 40)].filter(Boolean).join(' ') || email || 'Para z formularza';
  return {
    externalId,
    source,
    submittedAt: instant(e.submittedAt),
    name: name.slice(0, 80),
    email,
    phone: text(e.phone, 40),
    answers,
    instagram,
    song,
    targetDate,
    payment: { status: text(payment.status, 200), amount: text(payment.amount, 50), paidAt: instant(payment.paidAt) },
  };
}

/** Para dla zgłoszenia: ta, do której należy, albo para z tym adresem; inaczej nowa. */
async function clientFor(tx: Tx, organizationId: string, entry: CleanEntry): Promise<{ id: string; created: boolean }> {
  const owned = await tx
    .selectFrom('clientFormEntries')
    .select('clientId')
    .where('organizationId', '=', organizationId)
    .where('externalId', '=', entry.externalId)
    .executeTakeFirst();
  if (owned) return { id: owned.clientId, created: false };
  if (!entry.email) return createClient(tx, organizationId, entry, null);

  // Konto logowania tego adresu (to samo, jeśli już jest), jak przy dodaniu pary przez szkołę.
  await tx.insertInto('users').values({ email: entry.email }).onConflict((oc) => oc.column('email').doNothing()).execute();
  const user = await tx.selectFrom('users').select('id').where('email', '=', entry.email).executeTakeFirstOrThrow();
  const existing = await tx
    .selectFrom('clients')
    .select('id')
    .where('organizationId', '=', organizationId)
    .where((eb) => eb.or([eb('email', '=', entry.email), eb('userId', '=', user.id)]))
    .executeTakeFirst();
  if (existing) return { id: existing.id, created: false };
  return createClient(tx, organizationId, entry, user.id);
}

async function createClient(tx: Tx, organizationId: string, entry: CleanEntry, userId: string | null) {
  // Dwa przesłania tego samego adresu naraz: unikalny indeks wpuści jedną parę, druga dostanie istniejącą.
  const row = await tx
    .insertInto('clients')
    .values({
      organizationId,
      userId,
      displayName: entry.name,
      email: entry.email,
      phone: entry.phone,
      instagram: entry.instagram,
      song: entry.song,
      targetDate: entry.targetDate,
      status: 'new',
      creditLimit: 0,
    })
    .onConflict((oc) => oc.doNothing())
    .returning('id')
    .executeTakeFirst();
  if (!row) {
    const existing = await tx
      .selectFrom('clients')
      .select('id')
      .where('organizationId', '=', organizationId)
      .where('email', '=', entry.email)
      .executeTakeFirstOrThrow();
    return { id: existing.id, created: false };
  }
  await tx
    .insertInto('auditLog')
    .values({
      organizationId,
      actorUserId: null,
      action: 'client.imported',
      entity: 'clients',
      entityId: row.id,
      data: JSON.stringify({ source: entry.source, externalId: entry.externalId, displayName: entry.name, email: entry.email }),
    })
    .execute();
  return { id: row.id, created: true };
}

/** Zapisuje jedno zgłoszenie w jednej transakcji. */
function importOne(db: Database, organizationId: string, entry: CleanEntry, now: Date) {
  return withTenant(db, { organizationId, userId: null }, async (tx) => {
    const client = await clientFor(tx, organizationId, entry);

    // Uzupełniamy tylko puste pola: to, co wpisała szkoła, zostaje.
    let updated = false;
    if (!client.created) {
      const current = await tx
        .selectFrom('clients')
        .select(['phone', 'instagram', 'song', (eb) => eb.fn<string | null>('to_char', [eb.ref('targetDate'), eb.val('YYYY-MM-DD')]).as('targetDate')])
        .where('id', '=', client.id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      const fill = {
        ...(current.phone === null && entry.phone ? { phone: entry.phone } : {}),
        ...(current.instagram === null && entry.instagram ? { instagram: entry.instagram } : {}),
        ...(current.song === null && entry.song ? { song: entry.song } : {}),
        ...(current.targetDate === null && entry.targetDate ? { targetDate: entry.targetDate } : {}),
      };
      if (Object.keys(fill).length > 0) {
        await tx.updateTable('clients').set(fill).where('id', '=', client.id).execute();
        updated = true;
      }
    }

    const saved = await tx
      .insertInto('clientFormEntries')
      .values({
        organizationId,
        clientId: client.id,
        source: entry.source,
        externalId: entry.externalId,
        submittedAt: entry.submittedAt,
        answers: JSON.stringify(entry.answers),
        paymentStatus: entry.payment.status,
        paymentAmount: entry.payment.amount,
        paidAt: entry.payment.paidAt,
      })
      .onConflict((oc) =>
        oc.columns(['organizationId', 'externalId']).doUpdateSet((eb) => ({
          source: eb.ref('excluded.source'),
          submittedAt: eb.ref('excluded.submittedAt'),
          answers: eb.ref('excluded.answers'),
          paymentStatus: eb.ref('excluded.paymentStatus'),
          paymentAmount: eb.ref('excluded.paymentAmount'),
          paidAt: eb.ref('excluded.paidAt'),
          updatedAt: now,
        })),
      )
      // xmax = 0: wiersz właśnie wstawiony (nie zaktualizowany).
      .returning(['id', sql<boolean>`(xmax = 0)`.as('inserted')])
      .executeTakeFirstOrThrow();
    if (saved.inserted) {
      await tx
        .insertInto('auditLog')
        .values({
          organizationId,
          actorUserId: null,
          action: 'client_form.imported',
          entity: 'client_form_entries',
          entityId: saved.id,
          data: JSON.stringify({ source: entry.source, externalId: entry.externalId, clientId: client.id }),
        })
        .execute();
    }
    return { clientCreated: client.created, clientUpdated: updated, entryCreated: saved.inserted };
  });
}

/** Szkoła po adresie (slug); null, gdy nie ma takiej. */
export async function firmIdBySlug(db: Database, slug: string): Promise<string | null> {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) return null;
  const firm = await withTenant(db, { organizationId: null, userId: null }, (tx) =>
    tx.selectFrom('organizations').select('id').where('slug', '=', slug).executeTakeFirst(),
  );
  return firm?.id ?? null;
}

/**
 * Zapisuje paczkę zgłoszeń z arkusza w szkole. Każde zgłoszenie osobno: błędne jest pomijane z powodem,
 * a pozostałe się zapisują.
 */
export async function importFormEntries(
  db: Database,
  organizationId: string,
  entries: unknown[],
  now: Date = new Date(),
): Promise<ImportReport> {
  const report: ImportReport = { clientsCreated: 0, clientsUpdated: 0, entriesCreated: 0, entriesUpdated: 0, skipped: [] };
  for (const raw of entries.slice(0, MAX_ENTRIES)) {
    let entry: CleanEntry;
    try {
      entry = cleanEntry(raw);
    } catch (err) {
      if (!(err instanceof SkipEntry)) throw err;
      const id = raw && typeof raw === 'object' && typeof (raw as { id?: unknown }).id === 'string' ? (raw as { id: string }).id : null;
      report.skipped.push({ id, reason: err.message });
      continue;
    }
    const result = await importOne(db, organizationId, entry, now);
    if (result.clientCreated) report.clientsCreated++;
    if (result.clientUpdated) report.clientsUpdated++;
    if (result.entryCreated) report.entriesCreated++;
    else report.entriesUpdated++;
  }
  for (const raw of entries.slice(MAX_ENTRIES)) {
    const id = raw && typeof raw === 'object' && typeof (raw as { id?: unknown }).id === 'string' ? (raw as { id: string }).id : null;
    report.skipped.push({ id, reason: `za dużo zgłoszeń w jednym przesłaniu (najwyżej ${MAX_ENTRIES})` });
  }
  return report;
}

/** Nagłówek „Authorization: Bearer …” zgadza się z kluczem importu (porównanie w stałym czasie). */
export function importAuthorized(expected: string | null, header: string | null): boolean {
  if (!expected || !header?.startsWith('Bearer ')) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(header.slice('Bearer '.length).trim()), digest(expected));
}
