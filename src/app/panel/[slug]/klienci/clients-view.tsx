'use client';
// Strona Klienci: lista par z saldem i wyszukiwaniem, filtr „Na minusie” i okienko pary
// z kartą pary (lekcje, kontakt, ślub, piosenka, odpowiedzi z formularzy), wiadomością do pary (mail albo SMS),
// historią lekcji, wpłatą gotówką, ręczną korektą salda oraz danymi i statusem.
// Wynik zmian pokazuje dymek na dole ekranu.
import { useEffect, useState, useTransition, type FormEvent } from 'react';
import type { ClientHistory, ClientSummary, ClientsOverview, FormEntry } from '../../../../lib/clients';
import type { ClientStatus } from '../../../../lib/db-types';
import type { MessageHistoryItem } from '../../../../lib/messages';
import { isAppleMobile, smsHref, smsPhone } from '../../../../lib/sms';
import { CLIENT_STATUS_LABELS, formatDate, formatMoney, formatMoneyInput, lessonsLabel, parseMoney } from '../../../../lib/format';
import {
  adjustBalanceAction,
  cashPaymentAction,
  clientCardAction,
  clientHistoryAction,
  clientMessagesAction,
  saveClientAction,
  sendMessageAction,
  type CashPayload,
} from '../client-actions';
import { Modal, Toast, useAction, useToast } from '../ui';

type Filter = 'all' | 'debt';
type Tab = 'card' | 'message' | 'history' | 'cash' | 'adjust' | 'details';
type Dialog = { type: 'new' } | { type: 'client'; clientId: string };

const TABS: { tab: Tab; label: string }[] = [
  { tab: 'card', label: 'Karta' },
  { tab: 'message', label: 'Napisz' },
  { tab: 'history', label: 'Historia' },
  { tab: 'cash', label: 'Wpłata' },
  { tab: 'adjust', label: 'Korekta' },
  { tab: 'details', label: 'Dane' },
];

/** Cennik do formularza wpłaty: aktywne pakiety i cena pojedynczej lekcji. */
type Pricing = Pick<ClientsOverview, 'packages' | 'lessonPriceCents' | 'currency'>;

const STATUS_HINTS: Record<ClientStatus, string> = {
  new: 'Pierwszą lekcję rezerwuje z płatnością online albo z lekcjami na koncie.',
  regular: 'Rezerwuje, gdy ma lekcje na koncie.',
  trusted: 'Może zejść poniżej zera do swojego limitu i płacić na miejscu.',
};

/**
 * Kopiuje tekst do schowka. Niektóre przeglądarki (np. okna wbudowane w inne aplikacje) nie pozwalają
 * na navigator.clipboard; wtedy próbujemy starszym sposobem przez zaznaczone pole tekstowe.
 */
async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    const field = document.createElement('textarea');
    field.value = value;
    field.setAttribute('readonly', '');
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.append(field);
    field.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      field.remove();
    }
  }
}

/** Saldo ze znakiem plus dla dopisanych lekcji, np. „+5 lekcji”, „−1 lekcja”. */
const signed = (delta: number) => `${delta > 0 ? '+' : ''}${lessonsLabel(delta)}`;

export function ClientsView({
  overview,
  debtorIds,
  slug,
  openClientId,
  signUpUrl,
  firmName,
}: {
  overview: ClientsOverview;
  debtorIds: string[];
  slug: string;
  openClientId: string | null;
  /** Strona, na której nowe pary zapisują się same (etap 4c). */
  signUpUrl: string;
  /** Nazwa szkoły (domyślny temat maila do pary). */
  firmName: string;
}) {
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [dialog, setDialog] = useState<Dialog | null>(openClientId ? { type: 'client', clientId: openClientId } : null);
  const [message, setMessage] = useToast();

  const close = () => {
    setDialog(null);
    // Okienko otwarte z kalendarza (?para=…) nie otwiera się ponownie po odświeżeniu strony.
    if (window.location.search.includes('para=')) window.history.replaceState(null, '', window.location.pathname);
  };
  const done = (text: string) => {
    close();
    setMessage({ kind: 'ok', text });
  };

  const debtors = debtorIds.map((id) => overview.clients.find((c) => c.id === id)).filter((c): c is ClientSummary => !!c);
  const term = search.trim().toLowerCase();
  const shown = (filter === 'debt' ? debtors : overview.clients).filter(
    (c) => !term || [c.displayName, c.email ?? '', c.phone ?? ''].some((value) => value.toLowerCase().includes(term)),
  );
  const current = dialog?.type === 'client' ? overview.clients.find((c) => c.id === dialog.clientId) : undefined;

  const copySignUpUrl = async () => {
    const copied = await copyText(signUpUrl);
    setMessage(
      copied
        ? { kind: 'ok', text: 'Skopiowano link do zapisów. Wklejcie go parom, np. na stronę szkoły.' }
        : { kind: 'error', text: 'Nie udało się skopiować linku. Zaznacz go i skopiuj ręcznie.' },
    );
  };

  return (
    <>
      <Toast message={message} onHide={() => setMessage(null)} />

      <p className="small signup-link">
        <span className="muted">Nowe pary zapisują się same pod adresem: </span>
        <a href={signUpUrl} target="_blank" rel="noreferrer">
          {signUpUrl}
        </a>{' '}
        <button type="button" className="link-button accent" onClick={copySignUpUrl}>
          Kopiuj link
        </button>
      </p>

      <div className="clients-toolbar">
        <input
          type="search"
          className="search"
          placeholder="Szukaj: nazwa, e-mail, telefon"
          aria-label="Szukaj pary"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="segmented" role="tablist" aria-label="Które pary">
          <button type="button" role="tab" aria-selected={filter === 'all'} onClick={() => setFilter('all')}>
            Wszystkie ({overview.clients.length})
          </button>
          <button type="button" role="tab" aria-selected={filter === 'debt'} onClick={() => setFilter('debt')}>
            Na minusie ({debtors.length})
          </button>
        </div>
        <button type="button" onClick={() => setDialog({ type: 'new' })}>
          + Dodaj parę
        </button>
      </div>

      {shown.length === 0 ? (
        <p className="muted">
          {overview.clients.length === 0
            ? 'Szkoła nie ma jeszcze klientów. Dodaj pierwszą parę.'
            : filter === 'debt' && !term
              ? 'Nikt nie jest na minusie.'
              : 'Nie znaleziono pary.'}
        </p>
      ) : (
        <ul className="row-list">
          {shown.map((client) => (
            <li key={client.id}>
              <button type="button" className="row-button client-row" onClick={() => setDialog({ type: 'client', clientId: client.id })}>
                <span>
                  <strong>{client.displayName}</strong>
                  <span className="muted small client-meta">
                    {CLIENT_STATUS_LABELS[client.status]}
                    {client.status === 'trusted' ? ` (limit −${client.creditLimit})` : ''}
                    {client.nextLesson ? ` · najbliższa lekcja: ${client.nextLesson}` : ''}
                    {client.hasAccount ? '' : ' · bez konta'}
                  </span>
                </span>
                <span className={`client-balance${client.balance < 0 ? ' negative' : ''}`}>{lessonsLabel(client.balance)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {dialog?.type === 'new' ? (
        <NewClientDialog slug={slug} defaultLimit={overview.defaultTrustedCreditLimit} onClose={close} onDone={done} />
      ) : current ? (
        <ClientDialog
          key={current.id}
          client={current}
          slug={slug}
          defaultLimit={overview.defaultTrustedCreditLimit}
          pricing={overview}
          firmName={firmName}
          onClose={close}
          onDone={done}
        />
      ) : null}
    </>
  );
}

function NewClientDialog({
  slug,
  defaultLimit,
  onClose,
  onDone,
}: {
  slug: string;
  defaultLimit: number;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { pending, error, run } = useAction();
  return (
    <Modal onClose={onClose} pending={pending} error={error}>
      <h2>Nowa para</h2>
      <ClientForm
        client={null}
        defaultLimit={defaultLimit}
        pending={pending}
        onSave={(payload) =>
          run(
            () => saveClientAction({ slug, ...payload }),
            () =>
              onDone(
                payload.email
                  ? `Dodano parę: ${payload.displayName.trim()}. Może się zalogować adresem ${payload.email.trim()}.`
                  : `Dodano parę: ${payload.displayName.trim()}.`,
              ),
          )
        }
      />
    </Modal>
  );
}

function ClientDialog({
  client,
  slug,
  defaultLimit,
  pricing,
  firmName,
  onClose,
  onDone,
}: {
  client: ClientSummary;
  slug: string;
  defaultLimit: number;
  pricing: Pricing;
  firmName: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { pending, error, run } = useAction();
  const [tab, setTab] = useState<Tab>('card');

  return (
    <Modal onClose={onClose} pending={pending} error={error}>
      <h2>{client.displayName}</h2>
      <p className="muted small">
        {CLIENT_STATUS_LABELS[client.status]} · na koncie{' '}
        <strong className={client.balance < 0 ? 'negative' : ''}>{lessonsLabel(client.balance)}</strong>
        {client.email ? ` · ${client.email}` : ''}
        {client.phone ? ` · ${client.phone}` : ''}
      </p>
      <div className="segmented dialog-kinds" role="tablist" aria-label="Para">
        {TABS.map(({ tab: value, label }) => (
          <button key={value} type="button" role="tab" aria-selected={tab === value} onClick={() => setTab(value)} disabled={pending}>
            {label}
          </button>
        ))}
      </div>
      {tab === 'card' ? (
        <ClientCard slug={slug} client={client} onEdit={() => setTab('details')} onWrite={() => setTab('message')} />
      ) : tab === 'message' ? (
        <MessageTab slug={slug} client={client} firmName={firmName} />
      ) : tab === 'history' ? (
        <HistoryList slug={slug} clientId={client.id} />
      ) : tab === 'cash' ? (
        <CashForm
          balance={client.balance}
          pricing={pricing}
          pending={pending}
          onSave={(payload, summary) =>
            run(
              () => cashPaymentAction({ slug, clientId: client.id, ...payload }),
              (result) =>
                onDone(`Przyjęto gotówkę: ${client.displayName}, ${summary}. Na koncie: ${lessonsLabel(result.balance ?? 0)}.`),
            )
          }
        />
      ) : tab === 'adjust' ? (
        <AdjustForm
          balance={client.balance}
          pending={pending}
          onSave={(delta, note) =>
            run(
              () => adjustBalanceAction({ slug, clientId: client.id, delta, note }),
              (result) =>
                onDone(`Zapisano korektę: ${client.displayName}, ${signed(delta)}. Na koncie: ${lessonsLabel(result.balance ?? 0)}.`),
            )
          }
        />
      ) : (
        <ClientForm
          client={client}
          defaultLimit={defaultLimit}
          pending={pending}
          onSave={(payload) =>
            run(() => saveClientAction({ slug, clientId: client.id, ...payload }), () => onDone(`Zapisano: ${payload.displayName.trim()}.`))
          }
        />
      )}
    </Modal>
  );
}

/** Data ślubu (RRRR-MM-DD) po polsku, np. „19 czerwca 2027”. */
const weddingLabel = (date: string) => `${formatDate(new Date(`${date}T12:00:00Z`), 'UTC')} ${date.slice(0, 4)}`;

/**
 * Karta pary: wszystko o parze w jednym miejscu. Lekcje na koncie i najbliższa lekcja, kontakt (telefon z SMS-em,
 * e-mail, Instagram), ślub i piosenka, notatki oraz zgłoszenia z formularzy (z arkusza szkoły) ze wszystkimi odpowiedziami.
 */
function ClientCard({
  slug,
  client,
  onEdit,
  onWrite,
}: {
  slug: string;
  client: ClientSummary;
  onEdit: () => void;
  onWrite: () => void;
}) {
  const [entries, setEntries] = useState<FormEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    clientCardAction({ slug, clientId: client.id }).then((result) => {
      if (!active) return;
      if (result.ok) setEntries(result.entries);
      else setError(result.error);
    });
    return () => {
      active = false;
    };
  }, [slug, client.id]);

  const tel = client.phone ? client.phone.replace(/[^+\d]/g, '') : '';
  const missing = <span className="muted">—</span>;
  return (
    <div className="client-card">
      <dl className="card-facts">
        <dt>Na koncie</dt>
        <dd>
          <strong className={client.balance < 0 ? 'negative' : ''}>{lessonsLabel(client.balance)}</strong>
          {client.nextLesson ? <span className="muted"> · najbliższa lekcja: {client.nextLesson}</span> : null}
        </dd>
        <dt>Telefon</dt>
        <dd>
          {client.phone ? (
            <>
              <a href={`tel:${tel}`}>{client.phone}</a> · <a href={`sms:${tel}`}>SMS</a>
            </>
          ) : (
            missing
          )}
        </dd>
        <dt>E-mail</dt>
        <dd>{client.email ? <a href={`mailto:${client.email}`}>{client.email}</a> : missing}</dd>
        <dt>Instagram</dt>
        <dd>
          {client.instagram ? (
            <a href={`https://www.instagram.com/${client.instagram}/`} target="_blank" rel="noreferrer">
              @{client.instagram}
            </a>
          ) : (
            missing
          )}
        </dd>
        <dt>Data ślubu</dt>
        <dd>{client.targetDate ? weddingLabel(client.targetDate) : missing}</dd>
        <dt>Piosenka</dt>
        <dd>{client.song ?? missing}</dd>
        {client.notes ? (
          <>
            <dt>Notatki</dt>
            <dd className="card-notes">{client.notes}</dd>
          </>
        ) : null}
      </dl>
      <p className="small card-links">
        <button type="button" className="link-button accent" onClick={onWrite}>
          Napisz do pary ›
        </button>
        <button type="button" className="link-button accent" onClick={onEdit}>
          Zmień dane pary ›
        </button>
      </p>

      <h3>Zgłoszenia z formularzy</h3>
      {error ? (
        <p className="alert">{error}</p>
      ) : entries === null ? (
        <p className="muted small">Wczytuję…</p>
      ) : entries.length === 0 ? (
        <p className="muted small">Brak zgłoszeń z formularzy. Pojawią się tu, gdy skrypt arkusza szkoły prześle je do aplikacji.</p>
      ) : (
        <div className="form-entries">
          {entries.map((entry, index) => (
            <details key={entry.id} className="form-entry" open={index === 0}>
              <summary>
                <strong>{entry.source}</strong>
                <span className="muted small">
                  {[entry.submittedLabel, entry.payment ? [entry.payment.status, entry.payment.amount].filter(Boolean).join(', ') : null]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </summary>
              {entry.answers.length > 0 ? (
                <dl className="form-answers">
                  {entry.answers.map((answer, i) => (
                    <div key={i} className="form-answer">
                      <dt>{answer.label}</dt>
                      <dd>{answer.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="muted small">Zgłoszenie bez odpowiedzi.</p>
              )}
              {entry.payment?.paidLabel ? <p className="muted small">Zapłacono: {entry.payment.paidLabel}</p> : null}
            </details>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Wiadomość do pary (etap 7): przełącznik Mail / SMS.
 *  * Mail wysyła aplikacja (z historią wysłanych maili poniżej).
 *  * SMS idzie z telefonu osoby, która pisze (decyzja 29.11.2026, bez płatnej bramki): przycisk otwiera aplikację
 *    Wiadomości z numerem pary i treścią wpisaną tutaj (treść jest opcjonalna, można ją napisać w telefonie).
 */
function MessageTab({ slug, client, firmName }: { slug: string; client: ClientSummary; firmName: string }) {
  const email = client.email;
  const phone = smsPhone(client.phone);
  const [channel, setChannel] = useState<'email' | 'sms'>(!email && phone ? 'sms' : 'email');
  const [subject, setSubject] = useState(`Wiadomość od: ${firmName}`);
  const [body, setBody] = useState('');
  const [result, setResult] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [history, setHistory] = useState<MessageHistoryItem[] | null>(null);
  const [ios, setIos] = useState(false);
  const [pending, startTransition] = useTransition();

  const load = async () => {
    const loaded = await clientMessagesAction({ slug, clientId: client.id });
    setHistory(loaded.ok ? loaded.messages : []);
  };
  useEffect(() => {
    void load();
    // iPhone zapisuje treść w linku SMS inaczej niż Android.
    setIos(isAppleMobile(navigator.userAgent, navigator.maxTouchPoints));
  }, [slug, client.id]); // historia tej pary: wczytujemy przy otwarciu i po każdym mailu

  const send = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setResult(null);
    startTransition(async () => {
      const sent = await sendMessageAction({ slug, clientId: client.id, subject, body });
      if (sent.ok) {
        setBody('');
        setResult({ kind: 'ok', text: `Wysłano maila na ${sent.recipient}.` });
      } else {
        setResult({ kind: 'error', text: sent.error });
      }
      await load();
    });
  };

  return (
    <div className="message-tab">
      <div className="segmented message-channel" role="tablist" aria-label="Jak napisać">
        <button type="button" role="tab" aria-selected={channel === 'email'} onClick={() => setChannel('email')} disabled={pending}>
          Mail
        </button>
        <button type="button" role="tab" aria-selected={channel === 'sms'} onClick={() => setChannel('sms')} disabled={pending}>
          SMS
        </button>
      </div>

      {channel === 'email' ? (
        <form onSubmit={send}>
          <p className="muted small">
            Do: {email ?? 'brak adresu'}
            {email ? ' · odpowiedź pary przyjdzie na Twój adres' : ''}
          </p>
          <div className="form-grid">
            <label htmlFor="message-subject">Temat</label>
            <input id="message-subject" type="text" maxLength={200} value={subject} onChange={(e) => setSubject(e.target.value)} required />
            <label htmlFor="message-body" className="span-2">
              Treść
            </label>
            <textarea
              id="message-body"
              className="span-2"
              rows={6}
              maxLength={5000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              required
            />
          </div>
          {email ? null : <p className="small muted">Para nie ma adresu e-mail. Dopisz go w zakładce „Dane” albo napisz SMS.</p>}
          <div className="modal-actions">
            <button type="submit" disabled={pending || !email || !body.trim()}>
              {pending ? 'Wysyłam…' : 'Wyślij maila'}
            </button>
          </div>
          {result ? (
            <p className={result.kind === 'ok' ? 'notice' : 'alert'} role="status">
              {result.text}
            </p>
          ) : null}
        </form>
      ) : (
        <div>
          <p className="muted small">Do: {phone ?? client.phone ?? 'brak numeru'} · SMS pójdzie z Twojego telefonu i numeru</p>
          <div className="form-grid">
            <label htmlFor="message-sms" className="span-2">
              Treść <span className="muted small field-optional">(opcjonalnie, możesz ją też napisać w telefonie)</span>
            </label>
            <textarea id="message-sms" className="span-2" rows={3} value={body} onChange={(e) => setBody(e.target.value)} />
          </div>
          {phone ? null : (
            <p className="small muted">
              {client.phone
                ? 'Numer pary nie wygląda na numer komórki (np. 600 100 200). Popraw go w zakładce „Dane”.'
                : 'Para nie ma numeru telefonu. Dopisz go w zakładce „Dane” albo wyślij maila.'}
            </p>
          )}
          <div className="modal-actions">
            {phone ? (
              <a className="button-link" href={smsHref(phone, body, ios)}>
                Napisz SMS w telefonie
              </a>
            ) : (
              <button type="button" disabled>
                Napisz SMS w telefonie
              </button>
            )}
          </div>
          <p className="muted small">Otwiera aplikację Wiadomości z numerem pary. SMS zostaje w Twoim telefonie, nie w historii poniżej.</p>
        </div>
      )}

      <h3>Wysłane maile</h3>
      {history === null ? (
        <p className="muted small">Wczytuję…</p>
      ) : history.length === 0 ? (
        <p className="muted small">Jeszcze nie wysłano żadnego maila.</p>
      ) : (
        <ul className="message-history">
          {history.map((m) => (
            <li key={m.id} className={`message-item ${m.status}`}>
              <span className="small">
                <strong>{m.channel === 'sms' ? 'SMS' : 'Mail'}</strong> · {m.whenLabel} · do {m.recipient}
                {m.author ? ` · od ${m.author}` : ''}
                {m.status === 'failed' ? ' · nie wysłano' : m.status === 'sending' ? ' · w trakcie' : ''}
              </span>
              {m.subject ? <strong className="small">{m.subject}</strong> : null}
              <span className="message-body">{m.body}</span>
              {m.error ? <span className="small negative">{m.error}</span> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function HistoryList({ slug, clientId }: { slug: string; clientId: string }) {
  const [history, setHistory] = useState<ClientHistory | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    clientHistoryAction({ slug, clientId }).then((result) => {
      if (!active) return;
      if (result.ok) setHistory(result.history);
      else setError(result.error);
    });
    return () => {
      active = false;
    };
  }, [slug, clientId]);

  if (error) return <p className="alert">{error}</p>;
  if (!history) return <p className="muted history-loading">Wczytuję historię…</p>;
  if (history.entries.length === 0) return <p className="muted">Brak wpisów: para nie miała jeszcze lekcji ani wpłat.</p>;

  return (
    <ol className="history">
      {history.entries.map((entry) => (
        <li key={entry.id} className={entry.bookingStatus === 'no_show' ? 'no-show' : undefined}>
          <div>
            <strong>{entry.reasonLabel}</strong>
            {entry.details ? <span className="history-details">{entry.details}</span> : null}
            <span className="muted small">
              {entry.when}
              {entry.author ? ` · ${entry.author}` : ''}
            </span>
          </div>
          <div className="history-amount">
            <strong className={entry.delta < 0 ? 'negative' : 'positive'}>{signed(entry.delta)}</strong>
            <span className="muted small">saldo {entry.balanceAfter}</span>
          </div>
        </li>
      ))}
    </ol>
  );
}

function AdjustForm({
  balance,
  pending,
  onSave,
}: {
  balance: number;
  pending: boolean;
  onSave: (delta: number, note: string) => void;
}) {
  const [direction, setDirection] = useState<1 | -1>(1);
  const [count, setCount] = useState('1');
  const [note, setNote] = useState('');
  const amount = Number(count);
  const valid = Number.isInteger(amount) && amount > 0;
  const delta = valid ? direction * amount : 0;

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSave(delta, note);
      }}
    >
      <div className="segmented dialog-kinds" role="tablist" aria-label="Rodzaj korekty">
        <button type="button" role="tab" aria-selected={direction === 1} onClick={() => setDirection(1)}>
          Dopisz lekcje
        </button>
        <button type="button" role="tab" aria-selected={direction === -1} onClick={() => setDirection(-1)}>
          Odejmij lekcje
        </button>
      </div>
      <div className="form-grid">
        <label htmlFor="adjust-count">Ile lekcji</label>
        <input
          id="adjust-count"
          type="number"
          inputMode="numeric"
          min={1}
          max={50}
          value={count}
          onChange={(e) => setCount(e.target.value)}
          required
        />
        <label htmlFor="adjust-note">Notatka</label>
        <input
          id="adjust-note"
          type="text"
          maxLength={500}
          value={note}
          placeholder="np. zwrot lekcji odwołanej przez szkołę"
          onChange={(e) => setNote(e.target.value)}
          required
        />
        <p className="muted small span-2">
          Na koncie: {lessonsLabel(balance)}
          {valid ? ` · po korekcie: ${lessonsLabel(balance + delta)}` : ''}. Korekta to nowy wpis w historii z autorem i
          notatką; wcześniejszych wpisów nie zmieniamy.
        </p>
      </div>
      <div className="modal-actions">
        <button type="submit" disabled={pending || !valid}>
          {pending ? 'Zapisuję…' : `Zapisz korektę (${valid ? signed(delta) : '—'})`}
        </button>
      </div>
    </form>
  );
}

interface ClientFields {
  displayName: string;
  email: string;
  phone: string;
  instagram: string;
  song: string;
  targetDate: string;
  notes: string;
  status: ClientStatus;
  creditLimit: number | null;
}

function ClientForm({
  client,
  defaultLimit,
  pending,
  onSave,
}: {
  client: ClientSummary | null;
  defaultLimit: number;
  pending: boolean;
  onSave: (payload: ClientFields) => void;
}) {
  const [displayName, setDisplayName] = useState(client?.displayName ?? '');
  const [email, setEmail] = useState(client?.email ?? '');
  const [phone, setPhone] = useState(client?.phone ?? '');
  const [instagram, setInstagram] = useState(client?.instagram ?? '');
  const [song, setSong] = useState(client?.song ?? '');
  const [targetDate, setTargetDate] = useState(client?.targetDate ?? '');
  const [notes, setNotes] = useState(client?.notes ?? '');
  const [status, setStatus] = useState<ClientStatus>(client?.status ?? 'new');
  const [limit, setLimit] = useState(String(client?.status === 'trusted' ? client.creditLimit : defaultLimit));
  const trusted = status === 'trusted';

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSave({ displayName, email, phone, instagram, song, targetDate, notes, status, creditLimit: trusted ? Number(limit) : null });
      }}
    >
      <div className="form-grid">
        <label htmlFor="client-name">Nazwa pary</label>
        <input
          id="client-name"
          type="text"
          maxLength={80}
          placeholder="np. Anna i Piotr"
          value={displayName}
          onChange={(e) => setDisplayName(e.target.value)}
          required
          autoFocus={!client}
        />
        <label htmlFor="client-email">E-mail</label>
        <input id="client-email" type="email" placeholder="do logowania" value={email} onChange={(e) => setEmail(e.target.value)} />
        <label htmlFor="client-phone">Telefon</label>
        <input id="client-phone" type="tel" maxLength={40} value={phone} onChange={(e) => setPhone(e.target.value)} />
        <label htmlFor="client-instagram">Instagram</label>
        <input
          id="client-instagram"
          type="text"
          maxLength={120}
          placeholder="nazwa profilu albo link"
          value={instagram}
          onChange={(e) => setInstagram(e.target.value)}
        />
        <label htmlFor="client-date">Data ślubu</label>
        <input id="client-date" type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} />
        <label htmlFor="client-song">Piosenka</label>
        <input
          id="client-song"
          type="text"
          maxLength={200}
          placeholder="np. Ed Sheeran – Perfect"
          value={song}
          onChange={(e) => setSong(e.target.value)}
        />
        <label htmlFor="client-notes">Notatki</label>
        <textarea id="client-notes" rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        <label htmlFor="client-status">Status</label>
        <select id="client-status" value={status} onChange={(e) => setStatus(e.target.value as ClientStatus)}>
          {(['new', 'regular', 'trusted'] as const).map((value) => (
            <option key={value} value={value}>
              {CLIENT_STATUS_LABELS[value]}
            </option>
          ))}
        </select>
        <p className="muted small span-2">{STATUS_HINTS[status]}</p>
        <label htmlFor="client-limit" className={trusted ? undefined : 'muted'}>
          Limit
        </label>
        <span className="unit-input">
          <input
            id="client-limit"
            type="number"
            inputMode="numeric"
            min={0}
            max={20}
            value={trusted ? limit : '0'}
            disabled={!trusted}
            onChange={(e) => setLimit(e.target.value)}
            required
          />
          lekcji poniżej zera
        </span>
        {client ? null : (
          <p className="muted small span-2">Z adresem e-mail para loguje się linkiem z maila i sama rezerwuje lekcje.</p>
        )}
      </div>
      <div className="modal-actions">
        <button type="submit" disabled={pending}>
          {pending ? 'Zapisuję…' : client ? 'Zapisz' : 'Dodaj parę'}
        </button>
      </div>
    </form>
  );
}

/** Wpłata gotówką: pakiet albo pojedyncze lekcje; kwota podpowiada się z cennika, ale można ją zmienić (np. rabat). */
function CashForm({
  balance,
  pricing,
  pending,
  onSave,
}: {
  balance: number;
  pricing: Pricing;
  pending: boolean;
  onSave: (payload: Omit<CashPayload, 'slug' | 'clientId'>, summary: string) => void;
}) {
  const SINGLE = 'single';
  const suggestion = (choice: string, count: string): string => {
    const pkg = pricing.packages.find((p) => p.id === choice);
    if (pkg) return formatMoneyInput(pkg.priceCents);
    const n = Number(count);
    return pricing.lessonPriceCents !== null && Number.isInteger(n) && n > 0 ? formatMoneyInput(pricing.lessonPriceCents * n) : '';
  };
  const firstChoice = pricing.packages[0]?.id ?? SINGLE;
  const [choice, setChoice] = useState(firstChoice);
  const [count, setCount] = useState('1');
  const [amount, setAmount] = useState(() => suggestion(firstChoice, '1'));
  const [amountEdited, setAmountEdited] = useState(false);
  const [note, setNote] = useState('');

  const pkg = pricing.packages.find((p) => p.id === choice) ?? null;
  const credits = pkg ? pkg.credits : Number(count);
  const amountCents = parseMoney(amount);
  const valid = Number.isInteger(credits) && credits >= 1 && credits <= 100 && amountCents !== null;
  const summary = valid ? `${formatMoney(amountCents, pricing.currency)}${pkg ? `, ${pkg.name}` : ''}, +${lessonsLabel(credits)}` : '';
  const change = (nextChoice: string, nextCount: string) => {
    setChoice(nextChoice);
    setCount(nextCount);
    // Kwota idzie za cennikiem, dopóki szkoła sama jej nie zmieni.
    if (!amountEdited) setAmount(suggestion(nextChoice, nextCount));
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        onSave({ packageId: pkg?.id ?? null, credits: pkg ? null : credits, amountCents, note }, summary);
      }}
    >
      <div className="form-grid">
        <label htmlFor="cash-what">Za co</label>
        <select id="cash-what" value={choice} onChange={(e) => change(e.target.value, count)}>
          {pricing.packages.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · {lessonsLabel(p.credits)} · {formatMoney(p.priceCents, pricing.currency)}
            </option>
          ))}
          <option value={SINGLE}>Pojedyncze lekcje</option>
        </select>
        {pkg ? null : (
          <>
            <label htmlFor="cash-count">Ile lekcji</label>
            <input
              id="cash-count"
              type="number"
              inputMode="numeric"
              min={1}
              max={100}
              value={count}
              onChange={(e) => change(choice, e.target.value)}
              required
            />
          </>
        )}
        <label htmlFor="cash-amount">Kwota</label>
        <span className="unit-input">
          <input
            id="cash-amount"
            type="text"
            inputMode="decimal"
            placeholder="np. 900"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setAmountEdited(true);
            }}
            required
          />
          zł
        </span>
        <label htmlFor="cash-note">Notatka</label>
        <input id="cash-note" type="text" maxLength={500} placeholder="opcjonalnie" value={note} onChange={(e) => setNote(e.target.value)} />
        <p className="muted small span-2">
          Na koncie: {lessonsLabel(balance)}
          {valid ? ` · po wpłacie: ${lessonsLabel(balance + credits)}` : ''}. Wpłata zapisuje, kto przyjął gotówkę, kwotę i liczbę
          lekcji.
          {pricing.packages.length === 0 ? ' Pakiety lekcji dodasz w Ustawieniach.' : ''}
        </p>
      </div>
      <div className="modal-actions">
        <button type="submit" disabled={pending || !valid}>
          {pending ? 'Zapisuję…' : valid ? `Przyjmij gotówkę: ${summary}` : 'Przyjmij gotówkę'}
        </button>
      </div>
    </form>
  );
}
