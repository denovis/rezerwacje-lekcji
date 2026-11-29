'use client';
// Okienko kalendarza: rezerwacja wolnego terminu, wpisanie lekcji o dowolnej godzinie (szkoła),
// wolne i dodatkowe godziny instruktora (szkoła), szczegóły lekcji z odwołaniem i nieobecnością (szkoła)
// oraz przesunięcie lekcji: potwierdzenie po przeciągnięciu albo wybór nowego terminu w okienku.
// Wynik akcji pokazujemy na miejscu, bez przechodzenia na inną stronę.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { formatLocalDay, lessonsLabel } from '../../../lib/format';
import type { CalendarException, CalendarLesson, CalendarSlot, WeekData } from '../../../lib/week-layout';
import { bookAction, cancelAction, moveAction, moveOptionsAction, type MoveOption } from './actions';
import { markNoShowAction, undoNoShowAction } from './client-actions';
import { cancelPendingAction, resumePaymentAction } from './payment-actions';
import { EXCEPTION_TITLES, ExceptionDetails, ExceptionForm, exceptionAddedMessage, type ExceptionKind } from './exception-form';
import { addExceptionAction, cancelExceptionAction } from './setup-actions';
import { Modal, useAction } from './ui';

/** Nowy termin przeciągniętej lekcji. */
export interface MoveTarget {
  date: string;
  /** Początek w minutach od północy (czas lokalny firmy). */
  start: number;
  /** Wolny termin (para): dokładny początek i instruktor tego terminu. */
  startsAt?: string;
  instructorId?: string;
  instructorName?: string;
}

export type DialogState =
  | { type: 'slot'; slot: CalendarSlot }
  | { type: 'new'; date: string; time: string }
  | { type: 'lesson'; lesson: CalendarLesson }
  | { type: 'move'; lesson: CalendarLesson; target: MoveTarget }
  | { type: 'exception'; exception: CalendarException };

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
/** Np. „pon., 11 stycznia, 17:00–17:45”. */
const whenLabel = (date: string, start: number, length: number) => `${formatLocalDay(date)}, ${clock(start)}–${clock(start + length)}`;

interface Props {
  state: DialogState;
  data: WeekData;
  slug: string;
  onClose: () => void;
  /** Akcja się udała: zamknij okienko i pokaż komunikat. */
  onDone: (message: string) => void;
}

/** Co szkoła wpisuje po kliknięciu w puste miejsce: lekcję, wolne albo dodatkowe godziny. */
type NewKind = 'lesson' | ExceptionKind;

const NEW_KINDS: { kind: NewKind; label: string }[] = [
  { kind: 'lesson', label: 'Lekcja' },
  { kind: 'unavailable', label: EXCEPTION_TITLES.unavailable },
  { kind: 'extra', label: EXCEPTION_TITLES.extra },
];

export function CalendarDialog({ state, data, slug, onClose, onDone }: Props) {
  const { pending, error, run } = useAction();
  const [newKind, setNewKind] = useState<NewKind>('lesson');
  const [moving, setMoving] = useState(false);

  const move = (lesson: CalendarLesson, where: Omit<Parameters<typeof moveAction>[0], 'slug' | 'bookingId'>, label: string) =>
    run(
      () => moveAction({ slug, bookingId: lesson.id, ...where }),
      () =>
        onDone(
          data.isStaff
            ? `Przeniesiono lekcję: ${lesson.clientName}, ${label}. Para dostanie maila o nowym terminie.`
            : `Przeniesiono lekcję na ${label}.`,
        ),
    );

  let body;
  if (state.type === 'move') {
    const { lesson, target } = state;
    const label = whenLabel(target.date, target.start, lesson.end - lesson.start);
    body = (
      <>
        <h2>Przenieść lekcję?</h2>
        <p className="muted">{data.isStaff ? `${lesson.clientName} · ${lesson.serviceName}` : lesson.serviceName}</p>
        <p className="move-from">
          Z: <span className="capitalize">{lesson.dateLabel}</span>, {lesson.timeLabel}
        </p>
        <p>
          Na: <strong>{label}</strong>
          {target.instructorName && target.instructorName !== lesson.instructorName ? ` · ${target.instructorName}` : ''}
        </p>
        {data.isStaff ? <p className="small muted">Para dostanie maila o nowym terminie.</p> : null}
        <div className="modal-actions">
          <button
            type="button"
            autoFocus
            disabled={pending}
            onClick={() =>
              move(
                lesson,
                target.startsAt
                  ? { startsAt: target.startsAt, instructorId: target.instructorId }
                  : { date: target.date, time: clock(target.start) },
                label,
              )
            }
          >
            {pending ? 'Przenoszę…' : 'Przenieś'}
          </button>
        </div>
      </>
    );
  } else if (state.type === 'lesson' && moving) {
    body = <MoveForm lesson={state.lesson} data={data} slug={slug} pending={pending} onMove={(where, label) => move(state.lesson, where, label)} />;
  } else if (state.type === 'lesson') {
    const cancel = () =>
      run(
        () => cancelAction({ slug, bookingId: state.lesson.id }),
        (result) =>
          onDone(
            result.refunded
              ? `Lekcja odwołana i wróciła na konto${data.isStaff ? ' klienta' : ''}.`
              : 'Lekcja odwołana po terminie, więc przepada.',
          ),
      );
    const lesson = state.lesson;
    const noShow = () =>
      lesson.noShow === 'undo'
        ? run(
            () => undoNoShowAction({ slug, bookingId: lesson.id }),
            () => onDone(`Cofnięto nieobecność: ${lesson.clientName}, ${lesson.timeLabel}.`),
          )
        : run(
            () => markNoShowAction({ slug, bookingId: lesson.id }),
            () => onDone(`Oznaczono nieobecność: ${lesson.clientName}, ${lesson.timeLabel}. Lekcja przepada.`),
          );
    const payment = {
      pay: () =>
        run(
          () => resumePaymentAction({ slug, bookingId: lesson.id }),
          (result) => {
            if (result.checkoutUrl) window.location.assign(result.checkoutUrl);
          },
        ),
      resign: () =>
        run(
          () => cancelPendingAction({ slug, bookingId: lesson.id }),
          () => onDone('Zrezygnowano z lekcji. Termin wrócił do puli.'),
        ),
    };
    body = (
      <LessonDetails
        lesson={lesson}
        data={data}
        slug={slug}
        pending={pending}
        onCancel={cancel}
        onNoShow={noShow}
        onStartMove={() => setMoving(true)}
        payment={payment}
      />
    );
  } else if (state.type === 'exception') {
    const exception = state.exception;
    body = (
      <ExceptionDetails
        kind={exception.kind}
        periodLabel={exception.periodLabel}
        instructorName={exception.instructorName}
        note={exception.note}
        pending={pending}
        onCancel={() =>
          run(
            () => cancelExceptionAction({ slug, exceptionId: exception.id }),
            () => onDone(`Odwołano: ${EXCEPTION_TITLES[exception.kind].toLowerCase()}, ${exception.periodLabel}.`),
          )
        }
      />
    );
  } else {
    const kinds = state.type === 'new' && data.isStaff;
    body = (
      <>
        {kinds ? (
          <div className="segmented dialog-kinds" role="tablist" aria-label="Co wpisać">
            {NEW_KINDS.map(({ kind, label }) => (
              <button
                key={kind}
                type="button"
                role="tab"
                aria-selected={newKind === kind}
                onClick={() => setNewKind(kind)}
                disabled={pending}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}
        {state.type === 'new' && newKind !== 'lesson' ? (
          <>
            <h2>{newKind === 'unavailable' ? 'Wolne instruktora' : 'Dodatkowe godziny pracy'}</h2>
            <ExceptionForm
              key={newKind}
              kind={newKind}
              instructors={data.instructors}
              defaults={{ instructorId: data.instructors[0]?.id ?? '', date: state.date, time: state.time }}
              pending={pending}
              onSubmit={(payload, summary) =>
                run(
                  () => addExceptionAction({ slug, ...payload }),
                  (result) => onDone(exceptionAddedMessage(payload.kind, summary, result.lessonsInside ?? 0)),
                )
              }
            />
          </>
        ) : (
          <BookingForm
            state={state}
            data={data}
            pending={pending}
            onBook={(input, summary) =>
              run(
                () => bookAction({ slug, serviceId: data.service?.id ?? '', ...input }),
                (result) => {
                  // Pierwsza lekcja nowej pary: termin czeka, a para płaci na stronie Stripe.
                  if (result.checkoutUrl) window.location.assign(result.checkoutUrl);
                  else onDone(`Zarezerwowano: ${summary}.`);
                },
              )
            }
          />
        )}
      </>
    );
  }

  return (
    <Modal onClose={onClose} pending={pending} error={error}>
      {body}
    </Modal>
  );
}

function LessonDetails({
  lesson,
  data,
  slug,
  pending,
  onCancel,
  onNoShow,
  onStartMove,
  payment,
}: {
  lesson: CalendarLesson;
  data: WeekData;
  slug: string;
  pending: boolean;
  onCancel: () => void;
  onNoShow: () => void;
  onStartMove: () => void;
  payment: { pay: () => void; resign: () => void };
}) {
  // Szkoła i instruktor widzą parę, klient rodzaj lekcji.
  const forSchool = data.isStaff || data.isInstructor;
  return (
    <>
      <h2>{forSchool ? lesson.clientName : lesson.serviceName}</h2>
      <p>
        <strong className="capitalize">{lesson.dateLabel}</strong>, {lesson.timeLabel}
      </p>
      <p className="muted">
        {forSchool ? `${lesson.serviceName} · ` : ''}
        {data.isInstructor ? '' : `${lesson.instructorName} · `}
        {lesson.statusLabel}
      </p>
      {data.isStaff ? (
        <p className="small">
          <Link href={`/panel/${slug}/klienci?para=${lesson.clientId}`}>Karta pary: kontakt, saldo, piosenka ›</Link>
        </p>
      ) : null}
      {lesson.pendingPayment ? (
        <div className="modal-actions">
          <p className="small">
            Termin czeka na płatność do {lesson.pendingPayment.untilLabel}. Płacisz BLIK-iem, kartą albo Przelewy24; po
            zapłacie lekcja jest zarezerwowana.
          </p>
          <button type="button" onClick={payment.pay} disabled={pending}>
            {pending ? 'Chwileczkę…' : `Zapłać${lesson.pendingPayment.amountLabel ? `: ${lesson.pendingPayment.amountLabel}` : ''}`}
          </button>
          <button type="button" className="secondary danger-outline" onClick={payment.resign} disabled={pending}>
            Zrezygnuj z lekcji
          </button>
        </div>
      ) : null}
      {lesson.noShow === 'mark' ? (
        <div className="modal-actions">
          <p className="small">Para nie przyszła? Po oznaczeniu nieobecności lekcja przepada (nie wraca na konto).</p>
          <button type="button" className="secondary danger-outline" onClick={onNoShow} disabled={pending}>
            {pending ? 'Zapisuję…' : 'Oznacz nieobecność'}
          </button>
        </div>
      ) : lesson.noShow === 'undo' ? (
        <div className="modal-actions">
          <p className="small">Oznaczone pomyłkowo? Lekcja wróci do poprzedniego statusu.</p>
          <button type="button" className="secondary" onClick={onNoShow} disabled={pending}>
            {pending ? 'Zapisuję…' : 'Cofnij nieobecność'}
          </button>
        </div>
      ) : null}
      {lesson.move ? (
        <div className="modal-actions">
          <p className="small">
            {lesson.move.until
              ? `Lekcję możecie sami przesunąć do ${lesson.move.until}: przeciągnijcie ją w kalendarzu na wolny termin albo wybierzcie nowy termin tutaj.`
              : 'Przeciągnij lekcję w kalendarzu na inną godzinę albo wybierz nowy termin tutaj.'}
          </p>
          <button type="button" className="secondary" onClick={onStartMove} disabled={pending}>
            Przenieś na inny termin
          </button>
        </div>
      ) : null}
      {lesson.cancel ? (
        <div className="modal-actions">
          <p className="small">
            {lesson.cancel.refundable
              ? `Odwołanie do ${lesson.cancel.deadlineLabel} zwraca lekcję na konto.`
              : 'Termin odwołania ze zwrotem minął: po odwołaniu lekcja przepadnie.'}
          </p>
          <button type="button" className="danger" onClick={onCancel} disabled={pending}>
            {pending ? 'Odwołuję…' : lesson.cancel.refundable ? 'Odwołaj lekcję' : 'Odwołaj (lekcja przepadnie)'}
          </button>
        </div>
      ) : data.isInstructor && lesson.status === 'confirmed' ? (
        <p className="small muted">Lekcję odwołuje para albo szkoła.</p>
      ) : null}
    </>
  );
}

/** Nowy termin lekcji wybrany w okienku: szkoła wpisuje dzień i godzinę, para wybiera wolny termin. */
function MoveForm({
  lesson,
  data,
  slug,
  pending,
  onMove,
}: {
  lesson: CalendarLesson;
  data: WeekData;
  slug: string;
  pending: boolean;
  onMove: (where: { startsAt?: string; date?: string; time?: string; instructorId?: string }, label: string) => void;
}) {
  const length = lesson.end - lesson.start;
  const [date, setDate] = useState(lesson.date);
  const [time, setTime] = useState(clock(lesson.start));
  const [instructorId, setInstructorId] = useState(lesson.instructorId);
  const [options, setOptions] = useState<MoveOption[] | null>(null);
  const [chosen, setChosen] = useState<MoveOption | null>(null);
  const many = data.instructors.length > 1;

  // Para wybiera z wolnych terminów wybranego dnia (dla usługi tej lekcji).
  useEffect(() => {
    if (data.isStaff || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    let active = true;
    setOptions(null);
    setChosen(null);
    moveOptionsAction({ slug, serviceId: lesson.serviceId, date }).then((result) => {
      if (active) setOptions(result.ok ? result.options : []);
    });
    return () => {
      active = false;
    };
  }, [date, data.isStaff, slug, lesson.serviceId]);

  const header = (
    <>
      <h2>Przenieś lekcję</h2>
      <p className="muted">
        {data.isStaff ? `${lesson.clientName} · ` : ''}
        <span className="capitalize">{lesson.dateLabel}</span>, {lesson.timeLabel}
      </p>
    </>
  );

  if (data.isStaff) {
    const minutes = /^\d{2}:\d{2}$/.test(time) ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) : 0;
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onMove(
            { date, time, instructorId: instructorId !== lesson.instructorId ? instructorId : undefined },
            whenLabel(date, minutes, length),
          );
        }}
      >
        {header}
        <div className="form-grid">
          <label htmlFor="move-date">Dzień</label>
          <input id="move-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          <label htmlFor="move-time">Godzina</label>
          <input id="move-time" type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} required autoFocus />
          {many ? (
            <>
              <label htmlFor="move-instructor">Instruktor</label>
              <select id="move-instructor" value={instructorId} onChange={(e) => setInstructorId(e.target.value)}>
                {data.instructors.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </select>
            </>
          ) : null}
          <p className="muted small span-2">Także poza godzinami pracy, jeśli lekcja nie nachodzi na inną. Para dostanie maila.</p>
        </div>
        <div className="modal-actions">
          <button type="submit" disabled={pending}>
            {pending ? 'Przenoszę…' : 'Przenieś'}
          </button>
        </div>
      </form>
    );
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!chosen) return;
        const start = Number(chosen.timeLabel.slice(0, 2)) * 60 + Number(chosen.timeLabel.slice(3, 5));
        onMove({ startsAt: chosen.startsAt, instructorId: chosen.instructorId }, whenLabel(date, start, length));
      }}
    >
      {header}
      <div className="form-grid">
        <label htmlFor="move-date">Dzień</label>
        <input id="move-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
      </div>
      {options === null ? (
        <p className="muted small">Szukam wolnych terminów…</p>
      ) : options.length === 0 ? (
        <p className="muted small">Tego dnia nie ma wolnych terminów. Wybierz inny dzień.</p>
      ) : (
        <div className="agenda-slots move-options" role="radiogroup" aria-label="Wolne terminy">
          {options.map((option) => (
            <button
              key={`${option.instructorId}|${option.startsAt}`}
              type="button"
              role="radio"
              aria-checked={chosen?.startsAt === option.startsAt && chosen.instructorId === option.instructorId}
              className="slot-chip"
              onClick={() => setChosen(option)}
            >
              {option.timeLabel}
              {many ? ` · ${option.instructorName}` : ''}
            </button>
          ))}
        </div>
      )}
      <div className="modal-actions">
        <button type="submit" disabled={pending || !chosen}>
          {pending ? 'Przenoszę…' : chosen ? `Przenieś na ${chosen.timeLabel}` : 'Wybierz wolny termin'}
        </button>
      </div>
    </form>
  );
}

interface BookPayload {
  clientId: string;
  instructorId: string;
  startsAt?: string;
  date?: string;
  time?: string;
}

function BookingForm({
  state,
  data,
  pending,
  onBook,
}: {
  state: Extract<DialogState, { type: 'slot' | 'new' }>;
  data: WeekData;
  pending: boolean;
  onBook: (input: BookPayload, summary: string) => void;
}) {
  // Szkoła z jednym klientem nie musi go wybierać.
  const onlyClient = data.clients.length === 1 ? data.clients[0]!.id : '';
  const [clientId, setClientId] = useState(data.isStaff ? onlyClient : (data.client?.id ?? ''));
  const [date, setDate] = useState(state.type === 'new' ? state.date : '');
  const [time, setTime] = useState(state.type === 'new' ? state.time : '');
  const [instructorId, setInstructorId] = useState(
    state.type === 'slot' ? state.slot.instructorId : (data.instructors[0]?.id ?? ''),
  );
  const service = data.service;
  const many = data.instructors.length > 1;

  if (!service) return <p>Szkoła nie ma jeszcze żadnej usługi do rezerwacji.</p>;

  const dayLabel = (value: string) => data.days.find((d) => d.date === value)?.label ?? value;
  const clientName = data.clients.find((c) => c.id === clientId)?.name;
  const when = state.type === 'slot' ? `${state.slot.dateLabel}, ${state.slot.timeLabel.slice(0, 5)}` : `${dayLabel(date)}, ${time}`;
  const balanceAfter = data.client ? data.client.balance - service.creditCost : null;

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const where = state.type === 'slot' ? { startsAt: state.slot.startsAt } : { date, time };
        onBook({ clientId, instructorId, ...where }, clientName ? `${clientName}, ${when}` : when);
      }}
    >
      <h2>{data.isStaff ? 'Nowa lekcja' : 'Zarezerwować lekcję?'}</h2>

      {state.type === 'slot' ? (
        <>
          <p>
            <strong className="capitalize">{state.slot.dateLabel}</strong>, {state.slot.timeLabel}
          </p>
          <p className="muted">
            {service.name} · {state.slot.instructorName}
          </p>
        </>
      ) : (
        <div className="form-grid">
          <label htmlFor="lesson-date">Dzień</label>
          <input id="lesson-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
          <label htmlFor="lesson-time">Godzina</label>
          <input id="lesson-time" type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} required />
          {many ? (
            <>
              <label htmlFor="lesson-instructor">Instruktor</label>
              <select id="lesson-instructor" value={instructorId} onChange={(e) => setInstructorId(e.target.value)}>
                {data.instructors.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </select>
            </>
          ) : null}
          <p className="muted small span-2">
            {service.name}, {service.durationMinutes} min. Szkoła może wpisać lekcję także poza godzinami pracy, jeśli nie
            nachodzi na inną.
          </p>
        </div>
      )}

      {data.isStaff ? (
        <div className="form-grid">
          <label htmlFor="lesson-client">Klient</label>
          <select id="lesson-client" value={clientId} onChange={(e) => setClientId(e.target.value)} required autoFocus>
            <option value="" disabled>
              Wybierz klienta…
            </option>
            {data.clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
      ) : data.client?.firstLessonPayment ? (
        <p className="small">
          Pierwszą lekcję płacicie online: BLIK, karta albo Przelewy24. Termin czeka na płatność{' '}
          {data.client.firstLessonPayment.holdMinutes} minut, a po zapłacie lekcja jest zarezerwowana.
        </p>
      ) : data.client && balanceAfter !== null ? (
        <p>
          Na koncie: <strong>{data.client.balanceLabel}</strong>
          {balanceAfter >= -data.client.creditLimit ? ` · po rezerwacji: ${lessonsLabel(balanceAfter)}` : null}
        </p>
      ) : null}

      <div className="modal-actions">
        <button type="submit" disabled={pending} autoFocus={!data.isStaff}>
          {pending
            ? data.client?.firstLessonPayment
              ? 'Przechodzę do płatności…'
              : 'Rezerwuję…'
            : data.client?.firstLessonPayment
              ? `Zarezerwuj i zapłać: ${data.client.firstLessonPayment.amountLabel}`
              : 'Zarezerwuj'}
        </button>
      </div>
    </form>
  );
}
