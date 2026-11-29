// Wiadomość do pary (etap 7): szkoła pisze do pary z karty pary.
//
// Zasady (docs/decyzje.md, „Wiadomość do pary”):
//  * Pisze tylko szkoła (właściciel, admin), do pary swojej szkoły.
//  * Mail wysyła aplikacja na adres pary (z profilu, a bez niego z konta), z tematem; odpowiedź pary trafia na adres
//    osoby, która pisze (Reply-To).
//  * SMS idzie z telefonu osoby, która pisze (decyzja 29.11.2026, bez płatnej bramki): aplikacja tylko otwiera
//    aplikację Wiadomości z numerem pary (src/lib/sms.ts), więc SMS-ów tu nie wysyłamy ani nie zapisujemy.
//  * Każdy mail trafia do historii pary przed wysyłką (status 'sending'), a po niej dostaje 'sent' albo 'failed'
//    z błędem. Nic nie kasujemy.
import { actorOf, type FirmContext } from './bookings';
import { withTenant, type Database } from './db';
import type { MessageChannel } from './db-types';
import type { SendEmail } from './email';
import { formatDate, formatTime } from './format';
import { localDateOf } from './local-time';

const MESSAGES = {
  not_allowed: 'Wiadomości do par wysyła tylko właściciel albo administrator szkoły.',
  client_not_found: 'Nie znaleziono pary.',
  no_email: 'Para nie ma adresu e-mail. Dopisz go w zakładce „Dane” albo napisz SMS z telefonu.',
  empty_body: 'Napisz treść wiadomości.',
  email_too_long: 'Mail może mieć najwyżej 5000 znaków.',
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

export interface EmailMessageInput {
  clientId: string;
  subject: string;
  body: string;
}

export interface SentMessage {
  id: string;
  status: 'sent' | 'failed';
  /** Adres, na który poszedł mail. */
  recipient: string;
  /** Błąd wysyłki (np. serwer poczty nie odpowiada), gdy status = 'failed'. */
  error: string | null;
}

/**
 * Wysyła maila do pary i zapisuje go w historii. Odmowy zgodne z zasadami rzucają MessageError;
 * błąd samej wysyłki (SMTP) nie rzuca: mail zostaje w historii jako 'failed' z błędem.
 */
export async function sendClientEmail(
  db: Database,
  ctx: FirmContext,
  sendEmail: SendEmail,
  input: EmailMessageInput,
  now: Date = new Date(),
): Promise<SentMessage> {
  const body = (input.body ?? '').trim();
  if (!body) throw new MessageError('empty_body');
  if (body.length > MAX_EMAIL_LENGTH) throw new MessageError('email_too_long');
  const subject = (input.subject ?? '').trim();
  if (!subject) throw new MessageError('empty_subject');
  if (subject.length > 200) throw new MessageError('subject_too_long');

  const prepared = await withTenant(db, ctx, async (tx) => {
    const actor = await actorOf(tx, ctx);
    if (!actor.isStaff) throw new MessageError('not_allowed');
    const client = await tx
      .selectFrom('clients as c')
      .leftJoin('users as u', 'u.id', 'c.userId')
      .select((eb) => ['c.id', eb.fn.coalesce('c.email', 'u.email').as('email')])
      .where('c.organizationId', '=', ctx.organizationId)
      .where('c.id', '=', input.clientId)
      .executeTakeFirst();
    if (!client) throw new MessageError('client_not_found');
    if (!client.email) throw new MessageError('no_email');
    const sender = await tx.selectFrom('users').select('email').where('id', '=', ctx.userId).executeTakeFirst();
    const row = await tx
      .insertInto('clientMessages')
      .values({
        organizationId: ctx.organizationId,
        clientId: client.id,
        channel: 'email',
        recipient: client.email,
        subject,
        body,
        sentBy: ctx.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return { id: row.id, recipient: client.email, replyTo: sender?.email ?? undefined };
  });

  // Wysyłka poza transakcją bazy; wynik zapisujemy zaraz po niej.
  let error: string | null = null;
  try {
    await sendEmail({ to: prepared.recipient, subject, text: body, replyTo: prepared.replyTo });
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
