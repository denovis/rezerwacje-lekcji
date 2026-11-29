// Przesuwanie lekcji (zasady z docs/decyzje.md, „Przesuwanie lekcji”) na prawdziwej bazie,
// widzianej tak jak przez aplikację: rola app_user i withTenant().
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addCredits,
  appTestDatabaseUrl,
  createClient,
  createInstructor,
  createOrg,
  createPool,
  createService,
  createUser,
  createWeeklyHours,
  insertBooking,
} from '../../db/tests/helpers.ts';
import { bookLesson, BookingError, cancelBooking, moveBooking, type FirmContext } from './bookings';
import { createDb, type Database } from './db';
import type { Email } from './email';
import { localToInstant, timeToMinutes } from './local-time';
import { sendFirmEmails } from './notifications';

const TZ = 'Europe/Warsaw';
const MONDAY = '2027-01-11'; // czas zimowy (UTC+1)
const TUESDAY = '2027-01-12';
const WEDNESDAY = '2027-01-13';
const at = (time: string, day = MONDAY) => new Date(localToInstant(day, timeToMinutes(time), TZ));
const NOW = at('09:00', '2027-01-04'); // tydzień wcześniej
const MINUTE = 60_000;

let owner: pg.Pool;
let db: Database;

beforeAll(() => {
  owner = createPool();
  db = createDb(appTestDatabaseUrl());
});

afterAll(async () => {
  await db.destroy();
  await owner.end();
});

interface Firm {
  orgId: string;
  ownerId: string;
  instructorId: string;
  serviceId: string;
  clientId: string;
  clientEmail: string;
  staff: FirmContext;
  client: FirmContext;
}

/** Szkoła: instruktorka Ola (codziennie 16:00–21:00), lekcja 45 minut, para z kontem i 5 lekcjami na koncie. */
async function createFirm(): Promise<Firm> {
  const orgId = await createOrg(owner);
  const ownerId = await createUser(owner);
  await owner.query("INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, $2, 'owner')", [orgId, ownerId]);
  const instructorId = await createInstructor(owner, orgId, 'Ola');
  await createWeeklyHours(owner, orgId, instructorId);
  const serviceId = await createService(owner, orgId, 45);
  const userId = await createUser(owner);
  const clientId = await createClient(owner, orgId, { userId, status: 'regular' });
  const { rows } = await owner.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [userId]);
  await addCredits(owner, orgId, clientId, 5, ownerId);
  return {
    orgId,
    ownerId,
    instructorId,
    serviceId,
    clientId,
    clientEmail: rows[0]!.email,
    staff: { organizationId: orgId, userId: ownerId },
    client: { organizationId: orgId, userId },
  };
}

/** Lekcja pary zarezerwowana przez szkołę (z wpisem w historii salda). */
async function lesson(firm: Firm, time: string, day = MONDAY): Promise<string> {
  const booked = await bookLesson(db, firm.staff, {
    clientId: firm.clientId,
    instructorId: firm.instructorId,
    serviceId: firm.serviceId,
    startsAt: at(time, day),
    now: NOW,
  });
  return booked.bookingId;
}

async function bookingRow(id: string) {
  const { rows } = await owner.query<{ starts_at: Date; ends_at: Date; blocks_until: Date; instructor_id: string; status: string }>(
    'SELECT starts_at, ends_at, blocks_until, instructor_id, status FROM bookings WHERE id = $1',
    [id],
  );
  return rows[0]!;
}

async function balance(clientId: string): Promise<number> {
  const { rows } = await owner.query<{ balance: number }>('SELECT balance FROM client_balances WHERE client_id = $1', [clientId]);
  return rows[0]?.balance ?? 0;
}

/** Kod odmowy (BookingError) albo opis innego wyniku. */
async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    return err instanceof BookingError ? err.code : `inny błąd: ${String(err)}`;
  }
  return 'brak odmowy';
}

describe('Szkoła przesuwa lekcję', () => {
  it('szkoła przesuwa lekcję pary na inny termin: ta sama rezerwacja, saldo i historia bez zmian', async () => {
    const firm = await createFirm();
    const id = await lesson(firm, '16:00');
    const before = await balance(firm.clientId);

    const moved = await moveBooking(db, firm.staff, { bookingId: id, startsAt: at('18:00'), now: NOW });

    expect(moved).toMatchObject({ bookingId: id, unchanged: false });
    expect(await bookingRow(id)).toMatchObject({ starts_at: at('18:00'), ends_at: at('18:45'), status: 'confirmed' });
    expect(await balance(firm.clientId)).toBe(before);
    const { rows } = await owner.query('SELECT count(*)::int AS n FROM credit_entries WHERE booking_id = $1', [id]);
    expect(rows[0]).toEqual({ n: 1 });
    const audit = await owner.query<{ action: string; actor_user_id: string; data: Record<string, unknown> }>(
      "SELECT action, actor_user_id, data FROM audit_log WHERE entity_id = $1 AND action = 'booking.moved'",
      [id],
    );
    expect(audit.rows).toEqual([
      {
        action: 'booking.moved',
        actor_user_id: firm.ownerId,
        data: {
          from: at('16:00').toISOString(),
          to: at('18:00').toISOString(),
          previousInstructorId: firm.instructorId,
          instructorId: firm.instructorId,
          byStaff: true,
        },
      },
    ]);
  });

  it('szkoła przesuwa lekcję także poza godziny pracy, na białe pole w kalendarzu', async () => {
    const firm = await createFirm();
    const id = await lesson(firm, '16:00');

    await moveBooking(db, firm.staff, { bookingId: id, startsAt: at('09:15', TUESDAY), now: NOW });
    expect((await bookingRow(id)).starts_at).toEqual(at('09:15', TUESDAY));
  });

  it('szkoła nie przesunie lekcji na godzinę zajętą przez inną lekcję instruktora', async () => {
    const firm = await createFirm();
    const id = await lesson(firm, '16:00');
    await lesson(firm, '18:00');

    expect(await refusal(moveBooking(db, firm.staff, { bookingId: id, startsAt: at('17:30'), now: NOW }))).toBe('overlaps_booking');
    expect((await bookingRow(id)).starts_at).toEqual(at('16:00'));
  });

  it('przesunięcie zachowuje długość lekcji i przerwę po niej', async () => {
    const firm = await createFirm();
    await owner.query('UPDATE organization_settings SET buffer_minutes = 15 WHERE organization_id = $1', [firm.orgId]);
    const id = await lesson(firm, '16:00');

    await moveBooking(db, firm.staff, { bookingId: id, startsAt: at('19:00'), now: NOW });
    expect(await bookingRow(id)).toMatchObject({ ends_at: at('19:45'), blocks_until: at('20:00') });
  });

  it('szkoła przesuwa lekcję do innego instruktora', async () => {
    const firm = await createFirm();
    const kasia = await createInstructor(owner, firm.orgId, 'Kasia');
    const id = await lesson(firm, '16:00');

    await moveBooking(db, firm.staff, { bookingId: id, startsAt: at('16:00'), instructorId: kasia, now: NOW });
    expect((await bookingRow(id)).instructor_id).toBe(kasia);
  });

  it('nie da się przesunąć lekcji na godzinę, która już minęła, ani lekcji, która już się zaczęła', async () => {
    const firm = await createFirm();
    const id = await lesson(firm, '16:00');

    expect(await refusal(moveBooking(db, firm.staff, { bookingId: id, startsAt: at('08:00', '2027-01-04'), now: NOW }))).toBe(
      'move_to_past',
    );
    expect(await refusal(moveBooking(db, firm.staff, { bookingId: id, startsAt: at('18:00'), now: at('16:10') }))).toBe(
      'move_started',
    );
  });

  it('odwołanej lekcji nie można przesunąć', async () => {
    const firm = await createFirm();
    const id = await lesson(firm, '16:00');
    await cancelBooking(db, firm.staff, { bookingId: id, now: NOW });

    expect(await refusal(moveBooking(db, firm.staff, { bookingId: id, startsAt: at('18:00'), now: NOW }))).toBe('not_movable');
  });
});

describe('Para przesuwa swoją lekcję', () => {
  it('para przesuwa swoją lekcję na wolny termin', async () => {
    const firm = await createFirm();
    const id = await lesson(firm, '16:00');

    const moved = await moveBooking(db, firm.client, { bookingId: id, startsAt: at('17:30'), now: NOW });

    expect(moved.unchanged).toBe(false);
    expect((await bookingRow(id)).starts_at).toEqual(at('17:30'));
  });

  it('para przesuwa lekcję tylko na wolny termin z reguł grafiku', async () => {
    const firm = await createFirm();
    const id = await lesson(firm, '16:00');

    // 17:10 nie jest terminem z siatki (lekcje jedna po drugiej: 16:00, 16:45, 17:30…), 22:00 to poza godzinami pracy.
    expect(await refusal(moveBooking(db, firm.client, { bookingId: id, startsAt: at('17:10'), now: NOW }))).toBe('slot_unavailable');
    expect(await refusal(moveBooking(db, firm.client, { bookingId: id, startsAt: at('22:00'), now: NOW }))).toBe('slot_unavailable');
    expect((await bookingRow(id)).starts_at).toEqual(at('16:00'));
  });

  it('para może przesunąć lekcję o chwilę, na termin częściowo zajęty przez nią samą', async () => {
    const firm = await createFirm();
    await owner.query('UPDATE organization_settings SET back_to_back_slots = false WHERE organization_id = $1', [firm.orgId]);
    const id = await lesson(firm, '16:00');

    await moveBooking(db, firm.client, { bookingId: id, startsAt: at('16:30'), now: NOW });
    expect((await bookingRow(id)).starts_at).toEqual(at('16:30'));
  });

  it('para przesuwa lekcję tylko do terminu odwołania; później może to zrobić szkoła', async () => {
    const firm = await createFirm();
    const id = await lesson(firm, '16:00');

    // Termin odwołania: 24 godziny przed lekcją, czyli niedziela 16:00.
    expect(
      await refusal(moveBooking(db, firm.client, { bookingId: id, startsAt: at('17:30'), now: at('16:01', '2027-01-10') })),
    ).toBe('move_too_late');
    await moveBooking(db, firm.client, { bookingId: id, startsAt: at('17:30'), now: at('16:00', '2027-01-10') });
    await moveBooking(db, firm.staff, { bookingId: id, startsAt: at('19:00'), now: at('15:00') });
    expect((await bookingRow(id)).starts_at).toEqual(at('19:00'));
  });

  it('para nie przesunie cudzej lekcji', async () => {
    const firm = await createFirm();
    const other = await createClient(owner, firm.orgId, { status: 'trusted', creditLimit: 1 });
    const { rows } = await insertBooking(owner, {
      orgId: firm.orgId,
      instructorId: firm.instructorId,
      clientId: other,
      serviceId: firm.serviceId,
      start: at('16:00').toISOString(),
      end: at('16:45').toISOString(),
    });

    expect(await refusal(moveBooking(db, firm.client, { bookingId: rows[0]!.id, startsAt: at('17:30'), now: NOW }))).toBe(
      'booking_not_found',
    );
  });

  it('para nie przesunie lekcji na termin, który ktoś właśnie zajął', async () => {
    const firm = await createFirm();
    const id = await lesson(firm, '16:00');
    await lesson(firm, '17:30');

    expect(await refusal(moveBooking(db, firm.client, { bookingId: id, startsAt: at('17:30'), now: NOW }))).toBe('slot_unavailable');
  });
});

/** Skrzynka testowa: zbiera wysłane maile. */
function mailbox() {
  const sent: Email[] = [];
  return { sent, baseUrl: 'http://localhost:3000', sendEmail: async (email: Email) => void sent.push(email) };
}

/** Dziennik zapisuje czas bazy; w testach maili przesunięcie „dzieje się” w podanej chwili. */
async function movedAt(bookingId: string, when: Date): Promise<void> {
  await owner.query("UPDATE audit_log SET created_at = $2 WHERE entity_id = $1 AND action = 'booking.moved'", [bookingId, when]);
}

describe('Mail o zmianie terminu', () => {
  it('para dostaje maila, gdy szkoła przesunie jej lekcję', async () => {
    const firm = await createFirm();
    const id = await lesson(firm, '16:00', WEDNESDAY);
    await moveBooking(db, firm.staff, { bookingId: id, startsAt: at('18:00', WEDNESDAY), now: NOW });
    await movedAt(id, NOW);
    const box = mailbox();

    await sendFirmEmails(db, firm.orgId, box, new Date(NOW.getTime() + MINUTE));

    expect(box.sent).toHaveLength(1);
    expect(box.sent[0]).toMatchObject({ to: firm.clientEmail, subject: 'Zmiana terminu lekcji: środa, 13 stycznia, 18:00' });
    expect(box.sent[0]!.text).toContain('Lekcja pierwszego tańca, środa, 13 stycznia, 18:00–18:45');
    expect(box.sent[0]!.text).toContain('Poprzedni termin: środa, 13 stycznia, 16:00.');

    await sendFirmEmails(db, firm.orgId, box, new Date(NOW.getTime() + 2 * MINUTE));
    expect(box.sent).toHaveLength(1);
  });

  it('przesunięcie przez parę nie wysyła maila o zmianie terminu', async () => {
    const firm = await createFirm();
    const id = await lesson(firm, '16:00', WEDNESDAY);
    await moveBooking(db, firm.client, { bookingId: id, startsAt: at('17:30', WEDNESDAY), now: NOW });
    await movedAt(id, NOW);
    const box = mailbox();

    await sendFirmEmails(db, firm.orgId, box, new Date(NOW.getTime() + MINUTE));
    expect(box.sent).toEqual([]);
  });

  it('przy dwóch przesunięciach z rzędu mail idzie tylko o ostatnim terminie', async () => {
    const firm = await createFirm();
    const id = await lesson(firm, '16:00', WEDNESDAY);
    await moveBooking(db, firm.staff, { bookingId: id, startsAt: at('18:00', WEDNESDAY), now: NOW });
    await moveBooking(db, firm.staff, { bookingId: id, startsAt: at('19:00', WEDNESDAY), now: NOW });
    await movedAt(id, NOW);
    const box = mailbox();

    await sendFirmEmails(db, firm.orgId, box, new Date(NOW.getTime() + MINUTE));
    expect(box.sent.map((m) => m.subject)).toEqual(['Zmiana terminu lekcji: środa, 13 stycznia, 19:00']);
  });

  it('po przesunięciu przypomnienie przychodzi jeszcze raz, już o nowym terminie', async () => {
    const firm = await createFirm();
    const id = await lesson(firm, '16:00', TUESDAY);
    const box = mailbox();
    await sendFirmEmails(db, firm.orgId, box, at('16:00')); // 24 h przed wtorkową lekcją
    expect(box.sent.map((m) => m.subject)).toEqual(['Przypomnienie o lekcji: wtorek, 12 stycznia, 16:00']);

    await moveBooking(db, firm.staff, { bookingId: id, startsAt: at('16:00', WEDNESDAY), now: at('16:05') });
    await movedAt(id, at('16:05'));
    await sendFirmEmails(db, firm.orgId, box, at('16:00', TUESDAY));

    expect(box.sent.map((m) => m.subject)).toEqual([
      'Przypomnienie o lekcji: wtorek, 12 stycznia, 16:00',
      'Przypomnienie o lekcji: środa, 13 stycznia, 16:00',
      'Zmiana terminu lekcji: środa, 13 stycznia, 16:00',
    ]);
  });
});
