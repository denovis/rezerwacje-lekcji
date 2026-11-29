// Wiadomość do pary (zasady z docs/decyzje.md, „Wiadomość do pary”) na prawdziwej bazie, rolą app_user.
// Zamiast serwera SMTP i Brevo zbieramy wysłane maile i SMS-y w tablicach.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appTestDatabaseUrl, createOrg, createPool, createUser } from '../../db/tests/helpers.ts';
import type { FirmContext } from './bookings';
import { addClient } from './clients';
import { createDb, type Database } from './db';
import type { Email } from './email';
import { clientMessages, MessageError, sendClientMessage, type MessageDeps } from './messages';
import { brevoSms, BREVO_SMS_URL, smsParts, smsPhone, type Sms } from './sms';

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

/** Skrzynka i bramka SMS: zbierają wysyłki; fail = wysyłka kończy się błędem. */
function outbox(options: { sms?: boolean; fail?: boolean } = {}): MessageDeps & { emails: Email[]; sms: Sms[] } {
  const box = {
    emails: [] as Email[],
    sms: [] as Sms[],
    sendEmail: async (email: Email) => {
      if (options.fail) throw new Error('SMTP nie odpowiada');
      box.emails.push(email);
    },
    sendSms:
      options.sms === false
        ? null
        : async (sms: Sms) => {
            if (options.fail) throw new Error('Brevo odrzuciło SMS (402): brak środków');
            box.sms.push(sms);
          },
  };
  return box;
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    return err instanceof MessageError ? err.code : `inny błąd: ${String(err)}`;
  }
  return 'brak odmowy';
}

describe('Wiadomość do pary', () => {
  it('szkoła pisze do pary maila: wiadomość idzie na adres pary, odpowiedź trafia do szkoły, a wiadomość jest w historii', async () => {
    const firm = await createFirm();
    const email = uniqueEmail('ania');
    const { id } = await addClient(db, firm.staff, { displayName: 'Ania i Piotr', email });
    const box = outbox();

    const sent = await sendClientMessage(db, firm.staff, box, {
      clientId: id,
      channel: 'email',
      subject: ' Wiadomość od: Szkoła ',
      body: ' Dzień dobry, przesuwamy jutrzejszą lekcję na 18:00. ',
    });

    expect(sent).toMatchObject({ status: 'sent', recipient: email, error: null });
    expect(box.emails).toEqual([
      { to: email, subject: 'Wiadomość od: Szkoła', text: 'Dzień dobry, przesuwamy jutrzejszą lekcję na 18:00.', replyTo: firm.ownerEmail },
    ]);
    const history = await clientMessages(db, firm.staff, { clientId: id });
    expect(history).toMatchObject([
      { channel: 'email', recipient: email, subject: 'Wiadomość od: Szkoła', status: 'sent', author: firm.ownerEmail, error: null },
    ]);
  });

  it('szkoła wysyła parze SMS na pierwszy numer pary w formacie z kierunkowym', async () => {
    const firm = await createFirm();
    const { id } = await addClient(db, firm.staff, { displayName: 'Ola i Kuba', phone: '600 111 222, 600 333 444' });
    const box = outbox();

    const sent = await sendClientMessage(db, firm.staff, box, { clientId: id, channel: 'sms', body: 'Do zobaczenia jutro o 18:00!' });

    expect(sent).toMatchObject({ status: 'sent', recipient: '+48600111222' });
    expect(box.sms).toEqual([{ to: '+48600111222', text: 'Do zobaczenia jutro o 18:00!' }]);
    expect((await clientMessages(db, firm.staff, { clientId: id }))[0]).toMatchObject({ channel: 'sms', subject: null });
  });

  it('bez konta SMS (Brevo) szkoła może wysłać tylko maila', async () => {
    const firm = await createFirm();
    const { id } = await addClient(db, firm.staff, { displayName: 'Ewa i Jan', phone: '600 111 222' });

    expect(await refusal(sendClientMessage(db, firm.staff, outbox({ sms: false }), { clientId: id, channel: 'sms', body: 'Hej' }))).toBe(
      'sms_disabled',
    );
    expect(await clientMessages(db, firm.staff, { clientId: id })).toEqual([]);
  });

  it('para bez adresu e-mail albo bez poprawnego numeru dostaje odmowę z podpowiedzią, a nic nie trafia do historii', async () => {
    const firm = await createFirm();
    const noContact = await addClient(db, firm.staff, { displayName: 'Bez kontaktu' });
    const badPhone = await addClient(db, firm.staff, { displayName: 'Zły numer', phone: '12 34' });
    const box = outbox();

    expect(await refusal(sendClientMessage(db, firm.staff, box, { clientId: noContact.id, channel: 'email', subject: 'T', body: 'x' }))).toBe('no_email');
    expect(await refusal(sendClientMessage(db, firm.staff, box, { clientId: noContact.id, channel: 'sms', body: 'x' }))).toBe('no_phone');
    expect(await refusal(sendClientMessage(db, firm.staff, box, { clientId: badPhone.id, channel: 'sms', body: 'x' }))).toBe('invalid_phone');
    expect(box.emails.length + box.sms.length).toBe(0);
  });

  it('pusta albo za długa wiadomość i mail bez tematu dostają odmowę', async () => {
    const firm = await createFirm();
    const { id } = await addClient(db, firm.staff, { displayName: 'Para', email: uniqueEmail('para'), phone: '600 111 222' });
    const box = outbox();

    expect(await refusal(sendClientMessage(db, firm.staff, box, { clientId: id, channel: 'email', subject: 'T', body: '   ' }))).toBe('empty_body');
    expect(await refusal(sendClientMessage(db, firm.staff, box, { clientId: id, channel: 'email', subject: ' ', body: 'x' }))).toBe('empty_subject');
    expect(await refusal(sendClientMessage(db, firm.staff, box, { clientId: id, channel: 'sms', body: 'x'.repeat(301) }))).toBe('sms_too_long');
    expect(await refusal(sendClientMessage(db, firm.staff, box, { clientId: id, channel: 'email', subject: 'T', body: 'x'.repeat(5001) }))).toBe(
      'email_too_long',
    );
  });

  it('nieudana wysyłka zostaje w historii z błędem', async () => {
    const firm = await createFirm();
    const { id } = await addClient(db, firm.staff, { displayName: 'Para', phone: '+48 600 111 222' });

    const sent = await sendClientMessage(db, firm.staff, outbox({ fail: true }), { clientId: id, channel: 'sms', body: 'Hej' });

    expect(sent).toMatchObject({ status: 'failed', error: 'Brevo odrzuciło SMS (402): brak środków' });
    expect((await clientMessages(db, firm.staff, { clientId: id }))[0]).toMatchObject({
      status: 'failed',
      error: 'Brevo odrzuciło SMS (402): brak środków',
    });
  });

  it('pisać do pary i czytać historię może tylko szkoła, i tylko do pary swojej szkoły', async () => {
    const firm = await createFirm();
    const other = await createFirm();
    const { id } = await addClient(db, firm.staff, { displayName: 'Para', email: uniqueEmail('para') });
    const outsider = { organizationId: firm.orgId, userId: await createUser(owner) };

    expect(await refusal(sendClientMessage(db, outsider, outbox(), { clientId: id, channel: 'email', subject: 'T', body: 'x' }))).toBe('not_allowed');
    expect(await refusal(clientMessages(db, outsider, { clientId: id }))).toBe('not_allowed');
    expect(await refusal(sendClientMessage(db, other.staff, outbox(), { clientId: id, channel: 'email', subject: 'T', body: 'x' }))).toBe(
      'client_not_found',
    );
  });
});

describe('Numery i SMS-y przez Brevo', () => {
  it('numer pary zamieniamy na format z kierunkowym, a z kilku numerów bierzemy pierwszy', () => {
    expect(smsPhone('600 111 222')).toBe('+48600111222');
    expect(smsPhone('+48 600-111-222')).toBe('+48600111222');
    expect(smsPhone('0048 (600) 111 222')).toBe('+48600111222');
    expect(smsPhone('600 111 222; 600 333 444')).toBe('+48600111222');
    expect(smsPhone('+44 7700 900123')).toBe('+447700900123');
    expect(smsPhone('12 34')).toBeNull();
    expect(smsPhone('')).toBeNull();
  });

  it('licznik SMS-ów: z polskimi literami 70 znaków na SMS, bez nich 160', () => {
    expect(smsParts('')).toBe(0);
    expect(smsParts('a'.repeat(160))).toBe(1);
    expect(smsParts('a'.repeat(161))).toBe(2);
    expect(smsParts('ą'.repeat(70))).toBe(1);
    expect(smsParts('ą'.repeat(71))).toBe(2);
  });

  it('SMS idzie do Brevo z kluczem, nadawcą, numerem bez plusa i polskimi literami; odmowa Brevo to błąd z komunikatem', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const ok = brevoSms('klucz-api', 'Zakreceni', (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ messageId: 1 }), { status: 201 });
    }) as typeof fetch);
    await ok({ to: '+48600111222', text: 'Cześć!' });

    expect(calls[0]?.url).toBe(BREVO_SMS_URL);
    expect(calls[0]?.init.headers).toMatchObject({ 'api-key': 'klucz-api' });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      sender: 'Zakreceni',
      recipient: '48600111222',
      content: 'Cześć!',
      type: 'transactional',
      unicodeEnabled: true,
    });

    const refused = brevoSms('klucz-api', 'Zakreceni', (async () =>
      new Response(JSON.stringify({ message: 'Not enough credits' }), { status: 402 })) as typeof fetch);
    await expect(refused({ to: '+48600111222', text: 'x' })).rejects.toThrow('Brevo odrzuciło SMS (402): Not enough credits');
  });
});
