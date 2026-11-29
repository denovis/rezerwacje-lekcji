// Szkoła z kontem właścicielki na czystej bazie (etap 10a): bez par, lekcji i godzin pracy.
// Właścicielka loguje się swoim adresem i resztę ustawia w panelu (Ustawienia: instruktor, godziny, ceny).
// Używają tego: polecenie zakładające bazę na serwerze (db/setup-server-db.ts) i dane startowe do pracy lokalnej
// (db/seed-dev.ts). Działa jako właściciel bazy, w transakcji wywołującego. Powtórne uruchomienie niczego nie dubluje.
import type pg from 'pg';

export interface SchoolInput {
  name: string;
  /** Adres szkoły w aplikacji, np. „szkola-pierwszego-tanca” (/panel/<slug>). */
  slug: string;
  ownerEmail: string;
  /** Pierwszy instruktor (zmiana nazwy w Ustawieniach). */
  instructorName?: string;
}

export interface SchoolResult {
  organizationId: string;
  /** Konto właścicielki. */
  userId: string;
  instructorId: string;
  /** Instruktor powstał teraz (przy powtórnym uruchomieniu: false). */
  instructorCreated: boolean;
}

export const DEFAULT_SERVICE = 'Lekcja pierwszego tańca';
export const DEFAULT_INSTRUCTOR = 'Instruktor';

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Adres szkoły z nazwy: małe litery bez polskich znaków, słowa rozdzielone myślnikiem. */
export function slugFromName(name: string): string {
  return name
    .toLowerCase()
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function checkSchoolInput(input: SchoolInput): void {
  if (!input.name.trim()) throw new Error('Podaj nazwę szkoły.');
  if (!SLUG.test(input.slug)) throw new Error('Adres szkoły może mieć tylko małe litery, cyfry i myślniki, np. szkola-tanca.');
  if (!EMAIL.test(input.ownerEmail)) throw new Error(`„${input.ownerEmail}” nie wygląda na adres e-mail.`);
}

export async function setupSchool(client: pg.ClientBase, input: SchoolInput): Promise<SchoolResult> {
  checkSchoolInput(input);
  const org = await client.query<{ id: string }>(
    `INSERT INTO organizations (name, slug) VALUES ($1, $2)
     ON CONFLICT (slug) DO UPDATE SET name = excluded.name
     RETURNING id`,
    [input.name.trim(), input.slug],
  );
  const organizationId = org.rows[0]!.id;
  await client.query('INSERT INTO organization_settings (organization_id) VALUES ($1) ON CONFLICT DO NOTHING', [organizationId]);

  const user = await client.query<{ id: string }>(
    `INSERT INTO users (email) VALUES ($1)
     ON CONFLICT (email) DO UPDATE SET email = users.email
     RETURNING id`,
    [input.ownerEmail.trim()],
  );
  const userId = user.rows[0]!.id;
  await client.query(`INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [
    organizationId,
    userId,
  ]);

  // Usługa z domyślną długością lekcji (45 minut); cenę właścicielka ustawia w panelu.
  await client.query(
    `INSERT INTO services (organization_id, name)
     SELECT $1, $2
     WHERE NOT EXISTS (SELECT 1 FROM services WHERE organization_id = $1)`,
    [organizationId, DEFAULT_SERVICE],
  );

  // Pierwszy instruktor (tylko gdy szkoła nie ma jeszcze żadnego); godziny pracy ustawia się w panelu.
  const existing = await client.query<{ id: string }>(
    'SELECT id FROM instructors WHERE organization_id = $1 ORDER BY created_at LIMIT 1',
    [organizationId],
  );
  if (existing.rows[0]) return { organizationId, userId, instructorId: existing.rows[0].id, instructorCreated: false };
  const created = await client.query<{ id: string }>('INSERT INTO instructors (organization_id, name) VALUES ($1, $2) RETURNING id', [
    organizationId,
    input.instructorName?.trim() || DEFAULT_INSTRUCTOR,
  ]);
  return { organizationId, userId, instructorId: created.rows[0]!.id, instructorCreated: true };
}
