// Odczyty do stron panelu: profil klienta z saldem, lekcje klienta i grafik szkoły.
// Klient widzi tylko swoje lekcje; listę klientów i cały grafik widzi szkoła (właściciel, admin).
// Instruktor z kontem logowania widzi lekcje, które sam prowadzi.
import { actorOf, BLOCKING_STATUSES, BookingError, loadFirmRules, type FirmContext } from './bookings';
import { withTenant, type Database, type Tx } from './db';
import type { AvailabilityExceptionKind, BookingStatus, ClientStatus, MemberRole } from './db-types';

export interface ClientProfile {
  id: string;
  displayName: string;
  status: ClientStatus;
  creditLimit: number;
  /** Saldo lekcji: suma wpisów w historii (credit_entries). */
  balance: number;
}

export interface FirmOverview {
  role: MemberRole | null;
  isStaff: boolean;
  client: ClientProfile | null;
  /** Aktywny instruktor połączony z kontem zalogowanej osoby (jej własny grafik). */
  instructor: { id: string; name: string } | null;
  services: { id: string; name: string; durationMinutes: number; creditCost: number; priceCents: number | null }[];
  instructors: { id: string; name: string }[];
  timeZone: string;
  cancelDeadlineHours: number;
  firstLessonPrepaid: boolean;
  paymentHoldMinutes: number;
  currency: string;
}

/** Aktywny instruktor połączony z kontem zalogowanej osoby (instructors.user_id). */
async function ownInstructor(tx: Tx, ctx: FirmContext): Promise<{ id: string; name: string } | null> {
  const row = await tx
    .selectFrom('instructors')
    .select(['id', 'name'])
    .where('organizationId', '=', ctx.organizationId)
    .where('userId', '=', ctx.userId)
    .where('active', '=', true)
    .executeTakeFirst();
  return row ?? null;
}

/** Podstawowe dane wybranej firmy z punktu widzenia zalogowanej osoby. */
export function firmOverview(db: Database, ctx: FirmContext): Promise<FirmOverview> {
  return withTenant(db, ctx, async (tx) => {
    const actor = await actorOf(tx, ctx);
    const rules = await loadFirmRules(tx, ctx.organizationId);
    const client = actor.ownClientId
      ? await tx
          .selectFrom('clients as c')
          .leftJoin('clientBalances as b', 'b.clientId', 'c.id')
          .select(['c.id', 'c.displayName', 'c.status', 'c.creditLimit', 'b.balance'])
          .where('c.id', '=', actor.ownClientId)
          .executeTakeFirst()
      : undefined;
    const services = await tx
      .selectFrom('services')
      .select(['id', 'name', 'durationMinutes', 'creditCost', 'priceCents'])
      .where('active', '=', true)
      // Pierwsza dodana usługa jest domyślna w kalendarzu; nowe usługi dochodzą za nią.
      .orderBy('createdAt')
      .orderBy('name')
      .execute();
    const instructors = await tx
      .selectFrom('instructors')
      .select(['id', 'name'])
      .where('active', '=', true)
      .orderBy('name')
      .execute();
    return {
      role: actor.role,
      isStaff: actor.isStaff,
      client: client ? { ...client, balance: client.balance ?? 0 } : null,
      instructor: await ownInstructor(tx, ctx),
      services,
      instructors,
      timeZone: rules.timeZone,
      cancelDeadlineHours: rules.cancelDeadlineHours,
      firstLessonPrepaid: rules.firstLessonPrepaid,
      paymentHoldMinutes: rules.paymentHoldMinutes,
      currency: (await tx.selectFrom('organizations').select('currency').where('id', '=', ctx.organizationId).executeTakeFirstOrThrow()).currency,
    };
  });
}

/** Strefa czasowa firmy (do przeliczenia daty i godziny wpisanej w formularzu). */
export function firmTimeZone(db: Database, ctx: FirmContext): Promise<string> {
  return withTenant(db, ctx, async (tx) => (await loadFirmRules(tx, ctx.organizationId)).timeZone);
}

export interface BookingRow {
  id: string;
  startsAt: Date;
  endsAt: Date;
  status: BookingStatus;
  clientId: string;
  clientName: string;
  instructorId: string;
  instructorName: string;
  serviceId: string;
  serviceName: string;
  /** Czeka na płatność do tej chwili (pending_payment). */
  holdExpiresAt: Date | null;
  /** Kwota płatności online za tę lekcję (w groszach), jeśli jest. */
  paymentAmountCents: number | null;
}

export interface BookingFilter {
  /** Tylko lekcje tego klienta. Klient zawsze widzi tylko swoje, bez względu na ten parametr. */
  clientId?: string;
  /** Lekcje, które prowadzi zalogowana osoba jako instruktor (pusta lista, gdy nie jest instruktorem). */
  asInstructor?: boolean;
  /** Lekcje zaczynające się od tej chwili (włącznie) … */
  from: Date;
  /** … i przed tą chwilą. */
  to?: Date;
  /** Domyślnie wszystkie poza wygasłymi blokadami płatności. */
  statuses?: BookingStatus[];
}

const VISIBLE_STATUSES: BookingStatus[] = ['pending_payment', 'confirmed', 'completed', 'no_show', 'cancelled', 'late_cancelled'];

/**
 * Lekcje od najwcześniejszej: dla klienta jego własne, dla szkoły wszystkie (albo wybranego klienta),
 * a z asInstructor lekcje, które prowadzi zalogowana osoba.
 */
export function listBookings(db: Database, ctx: FirmContext, filter: BookingFilter): Promise<BookingRow[]> {
  return withTenant(db, ctx, async (tx) => {
    const actor = await actorOf(tx, ctx);
    const instructor = filter.asInstructor ? await ownInstructor(tx, ctx) : null;
    const clientId = filter.asInstructor ? undefined : actor.isStaff ? filter.clientId : actor.ownClientId;
    if (filter.asInstructor ? !instructor : !actor.isStaff && !clientId) return [];

    let query = tx
      .selectFrom('bookings as b')
      .innerJoin('clients as c', 'c.id', 'b.clientId')
      .innerJoin('instructors as i', 'i.id', 'b.instructorId')
      .innerJoin('services as s', 's.id', 'b.serviceId')
      .leftJoin('payments as p', 'p.id', 'b.paymentId')
      .select([
        'b.id',
        'b.startsAt',
        'b.endsAt',
        'b.status',
        'b.clientId',
        'c.displayName as clientName',
        'b.instructorId',
        'i.name as instructorName',
        'b.serviceId',
        's.name as serviceName',
        'b.holdExpiresAt',
        'p.amountCents as paymentAmountCents',
      ])
      .where('b.startsAt', '>=', filter.from)
      .where('b.status', 'in', filter.statuses ?? VISIBLE_STATUSES);
    if (filter.to) query = query.where('b.startsAt', '<', filter.to);
    if (clientId) query = query.where('b.clientId', '=', clientId);
    if (instructor) query = query.where('b.instructorId', '=', instructor.id);
    return query.orderBy('b.startsAt').orderBy('i.name').execute();
  });
}

/** Zajęty czas instruktora (lekcja innej pary) bez żadnych danych tej pary. */
export interface BusyRow {
  startsAt: Date;
  endsAt: Date;
  instructorId: string;
  instructorName: string;
}

/**
 * Zajęte terminy innych par do kalendarza pary (etap 8): tylko czas i instruktor, bez nazwisk.
 * Lekcje zajmujące termin (jak w EXCLUDE), bez blokad na płatność, których czas już minął.
 * Para widzi zajęte terminy swojej szkoły; pozostali (szkoła, instruktor) dostają pustą listę.
 */
export function listBusyTimes(
  db: Database,
  ctx: FirmContext,
  range: { from: Date; to: Date; now?: Date },
): Promise<BusyRow[]> {
  const now = range.now ?? new Date();
  return withTenant(db, ctx, async (tx) => {
    const actor = await actorOf(tx, ctx);
    if (!actor.ownClientId) return [];
    return tx
      .selectFrom('bookings as b')
      .innerJoin('instructors as i', 'i.id', 'b.instructorId')
      .select(['b.startsAt', 'b.endsAt', 'b.instructorId', 'i.name as instructorName'])
      .where('b.organizationId', '=', ctx.organizationId)
      .where('b.clientId', '!=', actor.ownClientId)
      .where('b.status', 'in', BLOCKING_STATUSES)
      .where((eb) => eb.or([eb('b.status', '!=', 'pending_payment'), eb('b.holdExpiresAt', '>', now)]))
      .where('b.startsAt', '<', range.to)
      .where('b.endsAt', '>', range.from)
      .orderBy('b.startsAt')
      .execute();
  });
}

/** Aktywne pakiety lekcji firmy, w kolejności dodania (do kupienia online przez parę). */
export function activePackages(
  db: Database,
  ctx: FirmContext,
): Promise<{ id: string; name: string; credits: number; priceCents: number }[]> {
  return withTenant(db, ctx, (tx) =>
    tx
      .selectFrom('packages')
      .select(['id', 'name', 'credits', 'priceCents'])
      .where('organizationId', '=', ctx.organizationId)
      .where('active', '=', true)
      .orderBy('createdAt')
      .execute(),
  );
}

export interface ExceptionRow {
  id: string;
  kind: AvailabilityExceptionKind;
  instructorId: string;
  instructorName: string;
  startsAt: Date;
  endsAt: Date;
  note: string | null;
}

/** Aktywne urlopy, wolne i dodatkowe godziny aktywnych instruktorów w podanym czasie (tylko dla szkoły). */
export function listExceptions(db: Database, ctx: FirmContext, range: { from: Date; to: Date }): Promise<ExceptionRow[]> {
  return withTenant(db, ctx, async (tx) => {
    const actor = await actorOf(tx, ctx);
    if (!actor.isStaff) throw new BookingError('not_allowed');
    return tx
      .selectFrom('availabilityExceptions as e')
      .innerJoin('instructors as i', 'i.id', 'e.instructorId')
      .select(['e.id', 'e.kind', 'e.instructorId', 'i.name as instructorName', 'e.startsAt', 'e.endsAt', 'e.note'])
      .where('e.active', '=', true)
      .where('i.active', '=', true)
      .where('e.endsAt', '>', range.from)
      .where('e.startsAt', '<', range.to)
      .orderBy('e.startsAt')
      .execute();
  });
}

export interface ClientListItem {
  id: string;
  displayName: string;
  status: ClientStatus;
  balance: number;
}

/** Klienci firmy z saldem (tylko dla szkoły). */
export function listClients(db: Database, ctx: FirmContext): Promise<ClientListItem[]> {
  return withTenant(db, ctx, async (tx) => {
    const actor = await actorOf(tx, ctx);
    if (!actor.isStaff) throw new BookingError('not_allowed');
    const rows = await tx
      .selectFrom('clients as c')
      .leftJoin('clientBalances as b', 'b.clientId', 'c.id')
      .select(['c.id', 'c.displayName', 'c.status', 'b.balance'])
      .where('c.organizationId', '=', ctx.organizationId)
      .execute();
    return rows
      .map((row) => ({ ...row, balance: row.balance ?? 0 }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName, 'pl'));
  });
}
