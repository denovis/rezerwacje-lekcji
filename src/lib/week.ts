// Tydzień w kalendarzu panelu: lekcje, wolne terminy i zakres godzin, w czasie lokalnym firmy.
// Klient widzi swoje lekcje i wolne terminy; szkoła (właściciel, admin) lekcje wszystkich klientów,
// a sam instruktor lekcje, które prowadzi.
import { sql } from 'kysely';
import { BLOCKING_STATUSES, cancelDeadline, listFreeSlots, type FirmContext, type OpenSlot } from './bookings';
import {
  activePackages,
  firmOverview,
  listBookings,
  listBusyTimes,
  listClients,
  listExceptions,
  type BookingRow,
  type BusyRow,
  type ClientListItem,
  type ExceptionRow,
  type FirmOverview,
} from './calendar';
import { withTenant, type Database } from './db';
import type { BookingStatus } from './db-types';
import {
  BOOKING_STATUS_LABELS,
  CLIENT_STATUS_LABELS,
  formatDate,
  formatDay,
  formatMoney,
  formatTime,
  formatWeekdayShort,
  formatWeekRange,
  lessonsLabel,
} from './format';
import { addDays, isLocalDate, isoWeekday, localDateOf, localTimeOf, localToInstant, timeToMinutes } from './local-time';
import { canMarkNoShow } from './clients';
import { periodLabel } from './schedule-setup';
import {
  gridRange,
  type CalendarBusy,
  type CalendarException,
  type CalendarLesson,
  type CalendarSlot,
  type Timed,
  type WeekData,
} from './week-layout';

const FULL_DAY = 24 * 60;

/** Poniedziałek tygodnia, w którym jest podany dzień. */
export function mondayOf(date: string): string {
  return addDays(date, 1 - isoWeekday(date));
}

/** Minuty od północy dnia `date` w strefie firmy; chwila z następnego dnia to 24:00. */
function minutesInDay(instant: Date, date: string, timeZone: string): number {
  const day = localDateOf(instant.getTime(), timeZone);
  if (day > date) return FULL_DAY;
  if (day < date) return 0;
  return timeToMinutes(localTimeOf(instant.getTime(), timeZone));
}

export interface WeekQuery {
  /** Dowolny dzień tygodnia (RRRR-MM-DD); domyślnie dzisiejszy tydzień. */
  week?: string;
  serviceId?: string;
  /** Szkoła ma płatności online (klucz Stripe): nowa para płaci za pierwszą lekcję online i może kupić pakiet. */
  onlinePayments?: boolean;
  now?: Date;
}

/**
 * Dane tygodnia do kalendarza: dla szkoły cały grafik, dla klienta jego lekcje i wolne terminy,
 * a dla samego instruktora (bez profilu klienta) lekcje, które prowadzi — tylko do podglądu.
 * Null, gdy zalogowana osoba nie jest ani szkołą, ani klientem, ani aktywnym instruktorem z kontem.
 */
export async function loadWeek(db: Database, ctx: FirmContext, query: WeekQuery = {}): Promise<WeekData | null> {
  const now = query.now ?? new Date();
  const overview = await firmOverview(db, ctx);
  const asInstructor = !overview.isStaff && !overview.client && overview.instructor !== null;
  if (!overview.isStaff && !overview.client && !asInstructor) return null;

  const timeZone = overview.timeZone;
  const today = localDateOf(now.getTime(), timeZone);
  const weekStart = mondayOf(query.week && isLocalDate(query.week) ? query.week : today);
  const weekEnd = addDays(weekStart, 6);
  // Instruktor nie rezerwuje, więc nie widzi wolnych terminów ani wyboru usługi.
  const services = asInstructor ? [] : overview.services;
  const service = services.find((s) => s.id === query.serviceId) ?? services[0] ?? null;
  const clientId = overview.client?.id;
  const upcomingStatuses: BookingStatus[] = ['pending_payment', 'confirmed'];

  const weekRange = {
    from: new Date(localToInstant(weekStart, 0, timeZone)),
    to: new Date(localToInstant(addDays(weekEnd, 1), 0, timeZone)),
  };

  const [bookings, openSlots, clients, upcoming, workHours, exceptionRows, busyRows] = await Promise.all([
    listBookings(db, ctx, { clientId: overview.isStaff ? undefined : clientId, asInstructor, ...weekRange }),
    service ? listFreeSlots(db, ctx, { serviceId: service.id, from: weekStart, to: weekEnd, now }) : Promise.resolve<OpenSlot[]>([]),
    overview.isStaff ? listClients(db, ctx) : Promise.resolve<ClientListItem[]>([]),
    clientId || asInstructor
      ? listBookings(db, ctx, { clientId, asInstructor, from: now, statuses: upcomingStatuses })
      : Promise.resolve<BookingRow[]>([]),
    // Instruktor widzi siatkę dopasowaną do swoich godzin pracy.
    workHoursRange(db, ctx, today, asInstructor ? overview.instructor?.id : undefined),
    overview.isStaff ? listExceptions(db, ctx, weekRange) : Promise.resolve<ExceptionRow[]>([]),
    // Para widzi też terminy zajęte przez inne pary (bez nazwisk); szkoła i tak widzi wszystkie lekcje.
    overview.client && !overview.isStaff ? listBusyTimes(db, ctx, { ...weekRange, now }) : Promise.resolve<BusyRow[]>([]),
  ]);
  const packages = overview.client && query.onlinePayments ? await activePackages(db, ctx) : [];

  const lessons = bookings.map((booking): CalendarLesson => {
    const date = localDateOf(booking.startsAt.getTime(), timeZone);
    const deadline = cancelDeadline(booking.startsAt, overview.cancelDeadlineHours);
    const cancellable = !asInstructor && booking.status === 'confirmed' && booking.startsAt > now;
    // Blokada na czas płatności, która już minęła, nie trzyma terminu, choć w bazie zmieni się na „expired”
    // dopiero przy kolejnej rezerwacji albo po zdarzeniu ze Stripe.
    const holdOver = booking.status === 'pending_payment' && booking.holdExpiresAt !== null && booking.holdExpiresAt <= now;
    const status = holdOver ? 'expired' : booking.status;
    const ownPending = status === 'pending_payment' && overview.client?.id === booking.clientId && !overview.isStaff;
    return {
      id: booking.id,
      date,
      start: minutesInDay(booking.startsAt, date, timeZone),
      end: minutesInDay(booking.endsAt, date, timeZone),
      timeLabel: `${formatTime(booking.startsAt, timeZone)}–${formatTime(booking.endsAt, timeZone)}`,
      dateLabel: formatDay(booking.startsAt, timeZone),
      status,
      statusLabel: BOOKING_STATUS_LABELS[status],
      blocksCalendar: BLOCKING_STATUSES.includes(status),
      clientId: booking.clientId,
      clientName: booking.clientName,
      instructorId: booking.instructorId,
      instructorName: booking.instructorName,
      serviceId: booking.serviceId,
      serviceName: booking.serviceName,
      // Szkoła przesuwa każdą zarezerwowaną lekcję przed jej początkiem; para swoją do terminu odwołania.
      move: !cancellable
        ? null
        : overview.isStaff
          ? { until: null }
          : now.getTime() <= deadline.getTime()
            ? { until: `${formatDate(deadline, timeZone)}, godz. ${formatTime(deadline, timeZone)}` }
            : null,
      noShow: !overview.isStaff
        ? null
        : booking.status === 'no_show'
          ? 'undo'
          : canMarkNoShow(booking.status, booking.startsAt, now)
            ? 'mark'
            : null,
      pendingPayment:
        ownPending && booking.holdExpiresAt
          ? {
              untilLabel: formatTime(booking.holdExpiresAt, timeZone),
              amountLabel: booking.paymentAmountCents !== null ? formatMoney(booking.paymentAmountCents, overview.currency) : null,
            }
          : null,
      cancel: cancellable
        ? {
            refundable: now.getTime() <= deadline.getTime(),
            deadlineLabel: `${formatDate(deadline, timeZone)}, godz. ${formatTime(deadline, timeZone)}`,
          }
        : null,
    };
  });

  const slots = openSlots.map((slot): CalendarSlot => {
    const date = localDateOf(slot.startsAt.getTime(), timeZone);
    return {
      key: `${slot.instructorId}|${slot.startsAt.toISOString()}`,
      instructorId: slot.instructorId,
      instructorName: slot.instructorName,
      startsAt: slot.startsAt.toISOString(),
      date,
      start: minutesInDay(slot.startsAt, date, timeZone),
      end: minutesInDay(slot.endsAt, date, timeZone),
      timeLabel: `${formatTime(slot.startsAt, timeZone)}–${formatTime(slot.endsAt, timeZone)}`,
      dateLabel: formatDay(slot.startsAt, timeZone),
    };
  });

  const busy = busyRows.map((row): CalendarBusy => {
    const date = localDateOf(row.startsAt.getTime(), timeZone);
    return {
      key: `${row.instructorId}|${row.startsAt.toISOString()}`,
      date,
      start: minutesInDay(row.startsAt, date, timeZone),
      end: minutesInDay(row.endsAt, date, timeZone),
      instructorName: row.instructorName,
    };
  });

  // Wpis na kilka dni (np. urlop) to osobny blok w każdym dniu tygodnia, którego dotyczy.
  const exceptions: CalendarException[] = [];
  for (const row of exceptionRows) {
    for (let date = weekStart; date <= weekEnd; date = addDays(date, 1)) {
      const dayStart = localToInstant(date, 0, timeZone);
      const dayEnd = localToInstant(addDays(date, 1), 0, timeZone);
      const from = Math.max(row.startsAt.getTime(), dayStart);
      const to = Math.min(row.endsAt.getTime(), dayEnd);
      if (from >= to) continue;
      exceptions.push({
        key: `${row.id}|${date}`,
        id: row.id,
        kind: row.kind,
        date,
        start: minutesInDay(new Date(from), date, timeZone),
        end: minutesInDay(new Date(to), date, timeZone),
        instructorId: row.instructorId,
        instructorName: row.instructorName,
        periodLabel: periodLabel(row.startsAt, row.endsAt, timeZone),
        note: row.note,
      });
    }
  }

  const days = Array.from({ length: 7 }, (_, index) => {
    const date = addDays(weekStart, index);
    const noon = new Date(localToInstant(date, 12 * 60, timeZone));
    return {
      date,
      weekdayShort: formatWeekdayShort(noon, timeZone),
      dayOfMonth: Number(date.slice(8, 10)),
      label: formatDay(noon, timeZone),
      isToday: date === today,
      isPast: date < today,
    };
  });

  const next = upcoming[0];
  return {
    timeZone,
    weekStart,
    previousWeek: addDays(weekStart, -7),
    nextWeek: addDays(weekStart, 7),
    currentWeek: mondayOf(today),
    title: formatWeekRange(weekStart, weekEnd),
    days,
    now: { date: today, minutes: minutesInDay(now, today, timeZone) },
    // Dodatkowe godziny poszerzają siatkę jak godziny pracy; wolne i urlop nie.
    range: gridRange(workHours, [
      ...lessons.filter((l) => l.blocksCalendar),
      ...slots,
      ...busy,
      ...exceptions.filter((e) => e.kind === 'extra'),
    ]),
    isStaff: overview.isStaff,
    isInstructor: asInstructor,
    client: overview.client
      ? {
          id: overview.client.id,
          balance: overview.client.balance,
          balanceLabel: lessonsLabel(overview.client.balance),
          creditLimit: overview.client.creditLimit,
          firstLessonPayment: firstLessonPayment(overview, service, query.onlinePayments === true),
        }
      : null,
    onlinePackages: packages.map((p) => ({
      id: p.id,
      name: p.name,
      creditsLabel: lessonsLabel(p.credits),
      priceLabel: formatMoney(p.priceCents, overview.currency),
    })),
    upcoming: next
      ? {
          count: upcoming.length,
          nextLabel: `${formatDay(next.startsAt, timeZone)}, ${formatTime(next.startsAt, timeZone)}`,
          nextWeek: mondayOf(localDateOf(next.startsAt.getTime(), timeZone)),
        }
      : null,
    clients: clients.map((c) => ({
      id: c.id,
      name: c.displayName,
      label: `${c.displayName} · ${CLIENT_STATUS_LABELS[c.status]} · ${lessonsLabel(c.balance)}`,
      balance: c.balance,
    })),
    instructors: overview.instructors,
    services: services.map((s) => ({ id: s.id, name: s.name })),
    service,
    lessons,
    slots,
    busy,
    exceptions,
  };
}

/**
 * Płatność za pierwszą lekcję: nowa para bez lekcji na koncie (pierwsza lekcja płatna online), szkoła ma
 * płatności online, a usługa ma cenę. Wtedy rezerwacja czeka na płatność, zamiast kończyć się odmową.
 */
function firstLessonPayment(
  overview: FirmOverview,
  service: FirmOverview['services'][number] | null,
  onlinePayments: boolean,
): { amountLabel: string; holdMinutes: number } | null {
  const client = overview.client;
  if (!client || !service || !onlinePayments || service.priceCents === null) return null;
  if (client.status !== 'new' || !overview.firstLessonPrepaid) return null;
  if (client.balance - service.creditCost >= -client.creditLimit) return null;
  return { amountLabel: formatMoney(service.priceCents, overview.currency), holdMinutes: overview.paymentHoldMinutes };
}

/**
 * Od najwcześniejszego początku do najpóźniejszego końca stałych godzin pracy aktywnych instruktorów,
 * obowiązujących dziś albo później (bez godzin, które już się skończyły albo zastąpiły je nowe).
 */
function workHoursRange(db: Database, ctx: FirmContext, today: string, instructorId?: string): Promise<Timed | null> {
  return withTenant(db, ctx, async (tx) => {
    let query = tx
      .selectFrom('availabilityRules as r')
      .innerJoin('instructors as i', 'i.id', 'r.instructorId')
      .select((eb) => [eb.fn.min<string | null>('r.startTime').as('start'), eb.fn.max<string | null>('r.endTime').as('end')])
      .where('i.active', '=', true)
      .where('r.active', '=', true)
      .where((eb) => eb.or([eb('r.validTo', 'is', null), eb('r.validTo', '>=', sql<Date>`${today}::date`)]));
    if (instructorId) query = query.where('r.instructorId', '=', instructorId);
    const row = await query.executeTakeFirst();
    if (!row?.start || !row.end) return null;
    return { start: timeToMinutes(row.start), end: timeToMinutes(row.end) };
  });
}
