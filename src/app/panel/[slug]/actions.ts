'use server';
// Akcje kalendarza: rezerwacja i odwołanie lekcji. Wywołuje je kalendarz w przeglądarce,
// a wynik (powodzenie albo komunikat po polsku) pokazuje bez przechodzenia na inną stronę.
// Każda akcja sama sprawdza logowanie i dostęp do firmy; zasady rezerwacji pilnuje src/lib/bookings.ts.
import { revalidatePath } from 'next/cache';
import {
  bookingErrorMessage,
  bookLesson,
  BookingError,
  cancelBooking,
  listFreeSlots,
  moveBooking,
  type FirmContext,
} from '../../../lib/bookings';
import { formatTime } from '../../../lib/format';
import { firmTimeZone } from '../../../lib/calendar';
import { openCheckout } from '../../../lib/checkout';
import { findMyFirm } from '../../../lib/firms';
import { isLocalDate, localToInstant, timeToMinutes } from '../../../lib/local-time';
import { PaymentError } from '../../../lib/payments';
import { server } from '../../../lib/server';
import { requireUser } from '../../../lib/session';

export type ActionResult =
  | { ok: true; refunded?: boolean; /** Pierwsza lekcja: adres strony płatności Stripe. */ checkoutUrl?: string }
  | { ok: false; error: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const failure = (code: Parameters<typeof bookingErrorMessage>[0]): ActionResult => ({ ok: false, error: bookingErrorMessage(code) });

async function firmContext(slug: string): Promise<FirmContext | null> {
  const user = await requireUser();
  const firm = await findMyFirm(server().db, user.id, slug);
  return firm ? { organizationId: firm.id, userId: user.id } : null;
}

export interface BookInput {
  slug: string;
  serviceId: string;
  clientId: string;
  instructorId: string;
  /** Wolny termin z kalendarza (ISO)… */
  startsAt?: string;
  /** …albo, dla szkoły, dowolny dzień i godzina w czasie lokalnym firmy. */
  date?: string;
  time?: string;
}

/** Rezerwacja wolnego terminu albo (szkoła) lekcji o dowolnej godzinie. */
export async function bookAction(input: BookInput): Promise<ActionResult> {
  const slug = text(input?.slug);
  const ctx = await firmContext(slug);
  if (!ctx) return failure('not_allowed');
  const [serviceId, clientId, instructorId] = [text(input.serviceId), text(input.clientId), text(input.instructorId)];
  if (![serviceId, clientId, instructorId].every((id) => UUID.test(id))) return failure('invalid_request');

  let startsAt: Date;
  if (input.startsAt !== undefined) {
    startsAt = new Date(text(input.startsAt));
  } else {
    const [date, time] = [text(input.date), text(input.time)];
    if (!isLocalDate(date) || !TIME.test(time)) return failure('invalid_time');
    startsAt = new Date(localToInstant(date, timeToMinutes(time), await firmTimeZone(server().db, ctx)));
  }
  if (Number.isNaN(startsAt.getTime())) return failure('invalid_time');

  const { db, payments, baseUrl } = server();
  try {
    const lesson = await bookLesson(db, ctx, { clientId, instructorId, serviceId, startsAt, payOnline: payments !== null });
    if (!lesson.payment || !payments) return { ok: true };
    // Pierwsza lekcja nowej pary: termin czeka na płatność, a para przechodzi na stronę płatności Stripe.
    return { ok: true, checkoutUrl: await openCheckout(db, payments, baseUrl, ctx, slug, lesson.payment.paymentId) };
  } catch (err) {
    if (err instanceof BookingError) return failure(err.code);
    if (err instanceof PaymentError) return { ok: false, error: err.message };
    throw err;
  } finally {
    // Kalendarz pobiera świeże dane także po odmowie (np. ktoś właśnie zajął termin).
    revalidatePath(`/panel/${slug}`);
  }
}

/** Odwołanie lekcji: w terminie lekcja wraca na konto, po terminie przepada. */
export async function cancelAction(input: { slug: string; bookingId: string }): Promise<ActionResult> {
  const slug = text(input?.slug);
  const ctx = await firmContext(slug);
  if (!ctx) return failure('not_allowed');
  const bookingId = text(input.bookingId);
  if (!UUID.test(bookingId)) return failure('booking_not_found');

  try {
    const result = await cancelBooking(server().db, ctx, { bookingId });
    return { ok: true, refunded: result.status === 'cancelled' };
  } catch (err) {
    if (err instanceof BookingError) return failure(err.code);
    throw err;
  } finally {
    revalidatePath(`/panel/${slug}`);
  }
}

export interface MoveInput {
  slug: string;
  bookingId: string;
  /** Wolny termin z kalendarza (ISO)… */
  startsAt?: string;
  /** …albo, dla szkoły, dowolny dzień i godzina w czasie lokalnym firmy. */
  date?: string;
  time?: string;
  /** Instruktor nowego terminu (wolny termin innego instruktora); domyślnie ten sam. */
  instructorId?: string;
}

/** Przesunięcie lekcji: przeciągnięcie w kalendarzu albo „Przenieś” w okienku lekcji. */
export async function moveAction(input: MoveInput): Promise<ActionResult> {
  const slug = text(input?.slug);
  const ctx = await firmContext(slug);
  if (!ctx) return failure('not_allowed');
  const bookingId = text(input.bookingId);
  if (!UUID.test(bookingId)) return failure('booking_not_found');
  const instructorId = input.instructorId === undefined ? undefined : text(input.instructorId);
  if (instructorId !== undefined && !UUID.test(instructorId)) return failure('invalid_request');

  let startsAt: Date;
  if (input.startsAt !== undefined) {
    startsAt = new Date(text(input.startsAt));
  } else {
    const [date, time] = [text(input.date), text(input.time)];
    if (!isLocalDate(date) || !TIME.test(time)) return failure('invalid_time');
    startsAt = new Date(localToInstant(date, timeToMinutes(time), await firmTimeZone(server().db, ctx)));
  }
  if (Number.isNaN(startsAt.getTime())) return failure('invalid_time');

  try {
    await moveBooking(server().db, ctx, { bookingId, startsAt, instructorId });
    return { ok: true };
  } catch (err) {
    if (err instanceof BookingError) return failure(err.code);
    throw err;
  } finally {
    revalidatePath(`/panel/${slug}`);
  }
}

export interface MoveOption {
  startsAt: string;
  /** Np. „17:30”. */
  timeLabel: string;
  instructorId: string;
  instructorName: string;
}

/** Wolne terminy jednego dnia dla usługi przesuwanej lekcji (okienko „Przenieś” u pary). */
export async function moveOptionsAction(input: {
  slug: string;
  serviceId: string;
  date: string;
}): Promise<{ ok: true; options: MoveOption[] } | { ok: false; error: string }> {
  const ctx = await firmContext(text(input?.slug));
  if (!ctx) return failure('not_allowed') as { ok: false; error: string };
  const [serviceId, date] = [text(input.serviceId), text(input.date)];
  if (!UUID.test(serviceId) || !isLocalDate(date)) return failure('invalid_request') as { ok: false; error: string };
  try {
    const db = server().db;
    const [slots, timeZone] = await Promise.all([listFreeSlots(db, ctx, { serviceId, from: date, to: date }), firmTimeZone(db, ctx)]);
    return {
      ok: true,
      options: slots.map((s) => ({
        startsAt: s.startsAt.toISOString(),
        timeLabel: formatTime(s.startsAt, timeZone),
        instructorId: s.instructorId,
        instructorName: s.instructorName,
      })),
    };
  } catch (err) {
    if (err instanceof BookingError) return failure(err.code) as { ok: false; error: string };
    throw err;
  }
}
