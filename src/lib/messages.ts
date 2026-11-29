// Wiadomość do pary (etap 7): szkoła pisze do pary z karty pary, mailem albo SMS-em (Brevo).
//
// Zasady (docs/decyzje.md, „Wiadomość do pary”):
//  * Pisze tylko szkoła (właściciel, admin), do pary swojej szkoły.
//  * Mail idzie na adres pary (z profilu, a bez niego z konta), z tematem; odpowiedź pary trafia na adres osoby,
//    która pisze (Reply-To).
//  * SMS idzie na numer pary w formacie z kierunkowym (np. +48600100200; z kilku numerów pierwszy), najwyżej
//    MAX_SMS_LENGTH znaków. Bez konta Brevo (BREVO_API_KEY) SMS-y są wyłączone.
//  * Każda wiadomość trafia do historii pary przed wysyłką (status 'sending'), a po niej dostaje 'sent' albo
//    'failed' z błędem. Nic nie kasujemy.
import { actorOf, type FirmContext } from './bookings';
import { withTenant, type Database } from './db';
import type { MessageChannel } from './db-types';
import type { SendEmail } from './email';
import { formatDate, formatTime } from './format';
import { localDateOf } from './local-time';
import { smsPhone, type SendSms } from './sms';

const MESSAGES = {
  not_allowed: 'Wiadomości do par wysyła tylko właściciel albo administrator szkoły.',
  client_not_found: 'Nie znaleziono pary.',
  invalid_request: 'Nieprawidłowe dane formularza. Odśwież stronę i spróbuj ponownie.',
  no_email: 'Para nie ma adresu e-mail. Dopisz go w zakładce „Dane” albo wyślij SMS.',
  no_phone: 'Para nie ma numeru telefonu. Dopisz go w zakładce „Dane” albo wyślij maila.',
  invalid_phone: 'Numer pary nie wygląda na numer komórki (np. 600 100 200 albo +48 600 100 200). Popraw go w zakładce „Dane”.',
  sms_disabled: 'SMS-y nie są jeszcze włączone: potrzebne jest konto Brevo z kupionymi SMS-ami. Na razie wyślij maila.',
  empty_body: 'Napisz treść wiadomości.',
  email_too_long: 'Mail może mieć najwyżej 5000 znaków.',
  sms_too_long: 'SMS może mieć najwyżej 300 znaków.',
  empty_subject: 'Wpisz temat maila.',
  subject_too_long: 'Temat może mieć najwyżej 200 znaków.',
} as const;

export type MessageErrorCode = keyof typeof MESSAGES;

/** Odmowa przy wiadomości do pary; komunikat po polsku można pokazać użytkownikowi. */
export class MessageError extends Error {
  constructor(readonly code: MessageErrorCode) {
    super(MESSAGES[code]);
    this.name = 'MessageError';
  }
}

export const MAX_EMAIL_LENGTH = 5000;
export const MAX_SMS_LENGTH = 300;

export interface MessageDeps {
  sendEmail: SendEmail;
  /** Null: SMS-y wyłączone (brak konta Brevo). */
  sendSms: SendSms | null;
}

export interface MessageInput {
  clientId: string;
  channel: MessageChannel;
  /** Temat maila (przy SMS-ie pomijany). */
  subject?: string | null;
  body: string;
}

export interface SentMessage {
  id: string;
  status: 'sent' | 'failed';
  /** Adres albo numer, na który poszła wiadomość. */
  recipient: string;
  /** Błąd wysyłki (np. odmowa Brevo), gdy status = 'failed'. */
  error: string | null;
}

/**
 * Wysyła wiadomość do pary i zapisuje ją w historii. Odmowy zgodne z zasadami rzucają MessageError;
 * błąd samej wysyłki (SMTP, Brevo) nie rzuca: wiadomość zostaje w historii jako 'failed' z błędem.
 */
export async function sendClientMessage(
  db: Database,
  ctx: FirmContext,
  deps: MessageDeps,
  input: MessageInput,
  now: Date = new Date(),
): Promise<SentMessage> {
  if (input.channel !== 'email' && input.channel !== 'sms') throw new MessageError('invalid_request');
  const body = (input.body ?? '').trim();
  if (!body) throw new MessageError('empty_body');
  if (input.channel === 'email' && body.length > MAX_EMAIL_LENGTH) throw new MessageError('email_too_long');
  if (input.channel === 'sms' && body.length > MAX_SMS_LENGTH) throw new MessageError('sms_too_long');
  const subject = input.channel === 'email' ? (input.subject ?? '').trim() : null;
  if (input.channel === 'email' && !subject) throw new MessageError('empty_subject');
  if (subject && subject.length > 200) throw new MessageError('subject_too_long');
  if (input.channel === 'sms' && !deps.sendSms) throw new MessageError('sms_disabled');

  const prepared = await withTenant(db, ctx, async (tx) => {
    const actor = await actorOf(tx, ctx);
    if (!actor.isStaff) throw new MessageError('not_allowed');
    const client = await tx
      .selectFrom('clients as c')
      .leftJoin('users as u', 'u.id', 'c.userId')
      .select((eb) => ['c.id', 'c.phone', eb.fn.coalesce('c.email', 'u.email').as('email')])
      .where('c.organizationId', '=', ctx.organizationId)
      .where('c.id', '=', input.clientId)
      .executeTakeFirst();
    if (!client) throw new MessageError('client_not_found');

    let recipient: string;
    if (input.channel === 'email') {
      if (!client.email) throw new MessageError('no_email');
      recipient = client.email;
    } else {
      if (!client.phone) throw new MessageError('no_phone');
      const phone = smsPhone(client.phone);
      if (!phone) throw new MessageError('invalid_phone');
      recipient = phone;
    }
    const sender = await tx.selectFrom('users').select('email').where('id', '=', ctx.userId).executeTakeFirst();
    const row = await tx
      .insertInto('clientMessages')
      .values({
        organizationId: ctx.organizationId,
        clientId: client.id,
        channel: input.channel,
        recipient,
        subject,
        body,
        sentBy: ctx.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return { id: row.id, recipient, replyTo: sender?.email ?? undefined };
  });

  // Wysyłka poza transakcją bazy; wynik zapisujemy zaraz po niej.
  let error: string | null = null;
  try {
    if (input.channel === 'email') {
      await deps.sendEmail({ to: prepared.recipient, subject: subject!, text: body, replyTo: prepared.replyTo });
    } else {
      await deps.sendSms!({ to: prepared.recipient, text: body });
    }
  } catch (err) {
    error = (err instanceof Error ? err.message : String(err)).slice(0, 500) || 'Nieznany błąd';
  }
  await withTenant(db, ctx, (tx) =>
    tx
      .updateTable('clientMessages')
      .set(error === null ? { status: 'sent', sentAt: now, error: null } : { status: 'failed', error })
      .where('id', '=', prepared.id)
      .execute(),
  );
  return { id: prepared.id, status: error === null ? 'sent' : 'failed', recipient: prepared.recipient, error };
}

export interface MessageHistoryItem {
  id: string;
  channel: MessageChannel;
  recipient: string;
  subject: string | null;
  body: string;
  status: 'sending' | 'sent' | 'failed';
  error: string | null;
  /** Kto wysłał (e-mail). */
  author: string | null;
  /** Np. „29 listopada 2026, 12:40”. */
  whenLabel: string;
}

/** Historia wiadomości do pary, od najnowszej (tylko dla szkoły). */
export function clientMessages(db: Database, ctx: FirmContext, input: { clientId: string }): Promise<MessageHistoryItem[]> {
  return withTenant(db, ctx, async (tx) => {
    const actor = await actorOf(tx, ctx);
    if (!actor.isStaff) throw new MessageError('not_allowed');
    const { timeZone } = await tx
      .selectFrom('organizations')
      .select('timezone as timeZone')
      .where('id', '=', ctx.organizationId)
      .executeTakeFirstOrThrow();
    const rows = await tx
      .selectFrom('clientMessages as m')
      .leftJoin('users as u', 'u.id', 'm.sentBy')
      .select(['m.id', 'm.channel', 'm.recipient', 'm.subject', 'm.body', 'm.status', 'm.error', 'm.createdAt', 'u.email as author'])
      .where('m.organizationId', '=', ctx.organizationId)
      .where('m.clientId', '=', input.clientId)
      .orderBy('m.createdAt', 'desc')
      .orderBy('m.id')
      .execute();
    return rows.map((r) => ({
      id: r.id,
      channel: r.channel,
      recipient: r.recipient,
      subject: r.subject,
      body: r.body,
      status: r.status,
      error: r.error,
      author: r.author,
      whenLabel: `${formatDate(r.createdAt, timeZone)} ${localDateOf(r.createdAt.getTime(), timeZone).slice(0, 4)}, ${formatTime(r.createdAt, timeZone)}`,
    }));
  });
}
