// Wiadomość do pary (zasady z docs/decyzje.md, „Wiadomość do pary”) na prawdziwej bazie, rolą app_user.
// Maile zbieramy w tablicy zamiast serwera SMTP. SMS-y wysyła telefon, więc tu sprawdzamy tylko numer i link „sms:”.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appTestDatabaseUrl, createOrg, createPool, createUser } from '../../db/tests/helpers.ts';
import type { FirmContext } from './bookings';
import { addClient } from './clients';
import { createDb, type Database } from './db';
import type { Email } from './email';
import { clientMessages, MessageError, sendClientEmail } from './messages';
import { isAppleMobile, smsHref, smsPhone } from './sms';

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
  ownerEmail: string;
  staff: FirmContext;
}

async function createFirm(): Promise<Firm> {
  const orgId = await createOrg(owner);
  const ownerId = await createUser(owner);
  await owner.query("INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, $2, 'owner')", [orgId, ownerId]);
  const { rows } = await owner.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [ownerId]);
  return { orgId, ownerEmail: rows[0]!.email, staff: { organizationId: orgId, userId: ownerId } };
}

const uniqueEmail = (name: string) => `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.com`;

/** Skrzynka testowa: zbiera wysłane maile; fail = serwer poczty nie odpowiada. */
function mailbox(fail = false) {
  const sent: Email[] = [];
  const sendEmail = async (email: Email) => {
    if (fail) throw new Error('SMTP nie odpowiada');
    sent.push(email);
  };
  return { sent, sendEmail };
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    return err instanceof MessageError ? err.code : `inny błąd: ${String(err)}`;
  }
  return 'brak odmowy';
}

describe('Wiadomość do pary mailem', () => {
  it('szkoła pisze do pary maila: idzie na adres pary, odpowiedź trafia do szkoły, a mail jest w historii', async () => {
    const firm = await createFirm();
    const email = uniqueEmail('ania');
    const { id } = await addClient(db, firm.staff, { displayName: 'Ania i Piotr', email });
    const box = mailbox();

    const sent = await sendClientEmail(db, firm.staff, box.sendEmail, {
      clientId: id,
      subject: ' Wiadomość od: Szkoła ',
      body: ' Dzień dobry, przesuwamy jutrzejszą lekcję na 18:00. ',
    });

    expect(sent).toMatchObject({ status: 'sent', recipient: email, error: null });
    expect(box.sent).toEqual([
      { to: email, subject: 'Wiadomość od: Szkoła', text: 'Dzień dobry, przesuwamy jutrzejszą lekcję na 18:00.', replyTo: firm.ownerEmail },
    ]);
    expect(await clientMessages(db, firm.staff, { clientId: id })).toMatchObject([
      { channel: 'email', recipient: email, subject: 'Wiadomość od: Szkoła', status: 'sent', author: firm.ownerEmail, error: null },
    ]);
  });

  it('para bez adresu e-mail dostaje odmowę z podpowiedzią, a nic nie trafia do historii', async () => {
    const firm = await createFirm();
    const { id } = await addClient(db, firm.staff, { displayName: 'Bez adresu', phone: '600 111 222' });

    expect(await refusal(sendClientEmail(db, firm.staff, mailbox().sendEmail, { clientId: id, subject: 'T', body: 'x' }))).toBe('no_email');
    expect(await clientMessages(db, firm.staff, { clientId: id })).toEqual([]);
  });

  it('pusta albo za długa wiadomość i mail bez tematu dostają odmowę', async () => {
    const firm = await createFirm();
    const { id } = await addClient(db, firm.staff, { displayName: 'Para', email: uniqueEmail('para') });
    const { sendEmail } = mailbox();

    expect(await refusal(sendClientEmail(db, firm.staff, sendEmail, { clientId: id, subject: 'T', body: '   ' }))).toBe('empty_body');
    expect(await refusal(sendClientEmail(db, firm.staff, sendEmail, { clientId: id, subject: ' ', body: 'x' }))).toBe('empty_subject');
    expect(await refusal(sendClientEmail(db, firm.staff, sendEmail, { clientId: id, subject: 'T', body: 'x'.repeat(5001) }))).toBe(
      'email_too_long',
    );
  });

  it('nieudana wysyłka maila zostaje w historii z błędem', async () => {
    const firm = await createFirm();
    const { id } = await addClient(db, firm.staff, { displayName: 'Para', email: uniqueEmail('para') });

    const sent = await sendClientEmail(db, firm.staff, mailbox(true).sendEmail, { clientId: id, subject: 'T', body: 'Hej' });

    expect(sent).toMatchObject({ status: 'failed', error: 'SMTP nie odpowiada' });
    expect((await clientMessages(db, firm.staff, { clientId: id }))[0]).toMatchObject({ status: 'failed', error: 'SMTP nie odpowiada' });
  });

  it('pisać do pary i czytać historię może tylko szkoła, i tylko do pary swojej szkoły', async () => {
    const firm = await createFirm();
    const other = await createFirm();
    const { id } = await addClient(db, firm.staff, { displayName: 'Para', email: uniqueEmail('para') });
    const outsider = { organizationId: firm.orgId, userId: await createUser(owner) };
    const { sendEmail } = mailbox();

    expect(await refusal(sendClientEmail(db, outsider, sendEmail, { clientId: id, subject: 'T', body: 'x' }))).toBe('not_allowed');
    expect(await refusal(clientMessages(db, outsider, { clientId: id }))).toBe('not_allowed');
    expect(await refusal(sendClientEmail(db, other.staff, sendEmail, { clientId: id, subject: 'T', body: 'x' }))).toBe('client_not_found');
  });
});

describe('SMS z telefonu (bez bramki SMS)', () => {
  it('numer pary zamieniamy na format z kierunkowym, a z kilku numerów bierzemy pierwszy', () => {
    expect(smsPhone('600 111 222')).toBe('+48600111222');
    expect(smsPhone('+48 600-111-222')).toBe('+48600111222');
    expect(smsPhone('0048 (600) 111 222')).toBe('+48600111222');
    expect(smsPhone('600 111 222; 600 333 444')).toBe('+48600111222');
    expect(smsPhone('+44 7700 900123')).toBe('+447700900123');
    expect(smsPhone('12 34')).toBeNull();
    expect(smsPhone('')).toBeNull();
  });

  it('SMS otwiera aplikację Wiadomości z numerem pary i treścią zapisaną tak, jak oczekuje iPhone albo Android', () => {
    expect(smsHref('+48600111222', '', true)).toBe('sms:+48600111222');
    expect(smsHref('+48600111222', 'Do zobaczenia o 18:00!', true)).toBe('sms:+48600111222&body=Do%20zobaczenia%20o%2018%3A00!');
    expect(smsHref('+48600111222', 'Cześć', false)).toBe('sms:+48600111222?body=Cze%C5%9B%C4%87');
  });

  it('iPhone i iPad rozpoznajemy także wtedy, gdy iPad przedstawia się jak Mac', () => {
    expect(isAppleMobile('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5)).toBe(true);
    expect(isAppleMobile('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe(true);
    expect(isAppleMobile('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe(false);
    expect(isAppleMobile('Mozilla/5.0 (Linux; Android 15; Pixel 9)', 5)).toBe(false);
  });
});
