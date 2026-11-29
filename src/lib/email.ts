// Wysyłka maili.
// Na serwerze przez API Brevo (BREVO_API_KEY, połączenie HTTPS): darmowy Render od września 2025 blokuje porty SMTP.
// Lokalnie przez Mailpit (SMTP_URL z docker-compose, podgląd na http://localhost:8025).
// Bez żadnego z nich mail trafia tylko do logu serwera (na serwerze aplikacja wtedy nie wystartuje, src/lib/config.ts).
import nodemailer from 'nodemailer';

export interface Email {
  to: string;
  subject: string;
  text: string;
  /** Adres, na który trafi odpowiedź (np. osoba, która pisze do pary). Bez niego: MAIL_REPLY_TO. */
  replyTo?: string;
}

export type SendEmail = (email: Email) => Promise<void>;

export const BREVO_SEND_URL = 'https://api.brevo.com/v3/smtp/email';

export interface MailerOptions {
  /** Klucz API Brevo (xkeysib-…); ma pierwszeństwo przed SMTP. */
  brevoApiKey?: string | undefined;
  smtpUrl?: string | undefined;
  /** Nadawca, np. „Szkoła Pierwszego Tańca <szkola@gmail.com>”. */
  from: string;
  /** Domyślny adres do odpowiedzi (np. Gmail szkoły), gdy mail nie ma własnego. */
  replyTo?: string | undefined;
  /** Do testów: zamiast prawdziwego fetch. */
  fetch?: typeof fetch;
}

export function createMailer(options: MailerOptions): SendEmail {
  const send = rawMailer(options);
  return (email) => send(email.replyTo || !options.replyTo ? email : { ...email, replyTo: options.replyTo });
}

function rawMailer(options: MailerOptions): SendEmail {
  if (options.brevoApiKey) return brevoMailer(options.brevoApiKey, options.from, options.fetch ?? fetch);
  if (options.smtpUrl) {
    const transport = nodemailer.createTransport(options.smtpUrl);
    return async (email) => {
      await transport.sendMail({ from: options.from, ...email });
    };
  }
  return async (email) => {
    console.info(`[mail do ${email.to}] ${email.subject}\n${email.text}`);
  };
}

function brevoMailer(apiKey: string, from: string, doFetch: typeof fetch): SendEmail {
  const sender = parseMailbox(from);
  return async (email) => {
    const response = await doFetch(BREVO_SEND_URL, {
      method: 'POST',
      headers: { 'api-key': apiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender,
        to: [{ email: email.to }],
        ...(email.replyTo ? { replyTo: { email: email.replyTo } } : {}),
        subject: email.subject,
        textContent: email.text,
        // Wersja HTML z klikalnymi linkami: bez niej Brevo samo zamienia tekst na HTML.
        htmlContent: textToHtml(email.text),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      let message = detail;
      try {
        message = (JSON.parse(detail) as { message?: string }).message ?? detail;
      } catch {
        // Odpowiedź nie jest JSON-em: pokazujemy ją tak, jak przyszła.
      }
      throw new Error(`Brevo nie przyjęło maila (${response.status}): ${message.slice(0, 300) || 'brak opisu'}`);
    }
  };
}

/** „Nazwa <adres@x.pl>” albo sam adres → nadawca w formacie Brevo. */
export function parseMailbox(value: string): { name?: string; email: string } {
  const match = value.trim().match(/^(.*?)\s*<([^<>\s]+@[^<>\s]+)>$/);
  if (!match) return { email: value.trim() };
  const name = match[1]!.trim().replace(/^"(.*)"$/, '$1').trim();
  return name ? { name, email: match[2]! } : { email: match[2]! };
}

/** Tekst maila jako prosty HTML: znaki specjalne zabezpieczone, nowe linie zachowane, adresy jako linki. */
export function textToHtml(text: string): string {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const linked = escaped.replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, (url) => `<a href="${url}">${url}</a>`);
  return `<div style="font-family:sans-serif;font-size:15px;line-height:1.5">${linked.replace(/\r?\n/g, '<br>\n')}</div>`;
}

export function magicLinkEmail(to: string, url: string, minutes: number): Email {
  return {
    to,
    subject: 'Link do logowania',
    text: [
      'Dzień dobry,',
      '',
      'kliknij poniższy link, aby zalogować się do rezerwacji lekcji:',
      url,
      '',
      `Link działa przez ${minutes} minut i można go użyć tylko raz.`,
      'Jeśli to nie Ty prosisz o logowanie, zignoruj tę wiadomość.',
    ].join('\n'),
  };
}

// --- Maile z zadań w tle (etap 5b, src/lib/notifications.ts) ------------------------------------------
// Daty i kwoty przychodzą już sformatowane po polsku (format.ts), w czasie lokalnym firmy.

export interface LessonReminder {
  to: string;
  firmName: string;
  serviceName: string;
  /** Np. „piątek, 15 stycznia”. */
  day: string;
  /** Np. „16:00”. */
  start: string;
  end: string;
  instructorName: string;
  /** Do kiedy odwołanie zwraca lekcję, np. „14 stycznia, 16:00”; null, gdy ten czas już minął. */
  cancelUntil: string | null;
  calendarUrl: string;
}

export function lessonReminderEmail(r: LessonReminder): Email {
  return {
    to: r.to,
    subject: `Przypomnienie o lekcji: ${r.day}, ${r.start}`,
    text: [
      'Dzień dobry,',
      '',
      `${r.firmName} przypomina o Waszej lekcji:`,
      `${r.serviceName}, ${r.day}, ${r.start}–${r.end}`,
      `Instruktor: ${r.instructorName}`,
      '',
      r.cancelUntil
        ? `Jeśli nie możecie przyjść, odwołajcie lekcję w kalendarzu do ${r.cancelUntil}. Wtedy lekcja wróci na Wasze konto.`
        : 'Termin odwołania ze zwrotem lekcji już minął.',
      `Kalendarz i Wasze lekcje: ${r.calendarUrl}`,
      '',
      'Do zobaczenia!',
      r.firmName,
    ].join('\n'),
  };
}

export interface LatePaymentAlert {
  to: string;
  firmName: string;
  clientName: string;
  /** Np. „200,00 zł”. */
  amount: string;
  /** Termin lekcji, na którą była płatność, np. „15 stycznia, 16:00”; null przy pakiecie. */
  lesson: string | null;
  clientUrl: string;
}

export function latePaymentEmail(a: LatePaymentAlert): Email {
  return {
    to: a.to,
    subject: `Płatność po czasie: ${a.clientName}`,
    text: [
      'Dzień dobry,',
      '',
      `para ${a.clientName} zapłaciła online ${a.amount}${a.lesson ? ` za lekcję ${a.lesson}` : ''}, ale płatność dotarła po czasie i termin wrócił już do puli.`,
      'Lekcja jest na koncie pary do wykorzystania. Umówcie z parą nowy termin albo wpiszcie lekcję w kalendarzu, jeśli dawny termin jest jeszcze wolny.',
      '',
      `Para w panelu szkoły: ${a.clientUrl}`,
      '',
      `Wiadomość z rezerwacji lekcji: ${a.firmName}.`,
    ].join('\n'),
  };
}

export interface ClientRegisteredAlert {
  to: string;
  firmName: string;
  clientName: string;
  email: string | null;
  phone: string | null;
  /** Np. „19 czerwca 2027”; null, gdy para nie podała. */
  weddingDate: string | null;
  clientUrl: string;
}

export function clientRegisteredEmail(a: ClientRegisteredAlert): Email {
  return {
    to: a.to,
    subject: `Nowa para zapisała się: ${a.clientName}`,
    text: [
      'Dzień dobry,',
      '',
      'nowa para zapisała się sama na stronie zapisów szkoły:',
      a.clientName,
      `E-mail: ${a.email ?? 'brak'}`,
      `Telefon: ${a.phone ?? 'brak'}`,
      `Data ślubu: ${a.weddingDate ?? 'nie podano'}`,
      '',
      `Para ma status „nowa”. Para w panelu szkoły: ${a.clientUrl}`,
      '',
      `Wiadomość z rezerwacji lekcji: ${a.firmName}.`,
    ].join('\n'),
  };
}

export interface LessonMovedNotice {
  to: string;
  firmName: string;
  serviceName: string;
  /** Poprzedni termin, np. „piątek, 15 stycznia, 16:00”. */
  previous: string;
  /** Nowy termin: dzień i godziny, np. „sobota, 16 stycznia”, „17:00”, „17:45”. */
  day: string;
  start: string;
  end: string;
  instructorName: string;
  calendarUrl: string;
}

export function lessonMovedEmail(m: LessonMovedNotice): Email {
  return {
    to: m.to,
    subject: `Zmiana terminu lekcji: ${m.day}, ${m.start}`,
    text: [
      'Dzień dobry,',
      '',
      `Termin Waszej lekcji się zmienił (${m.firmName}). Nowy termin:`,
      `${m.serviceName}, ${m.day}, ${m.start}–${m.end}`,
      `Instruktor: ${m.instructorName}`,
      '',
      `Poprzedni termin: ${m.previous}.`,
      `Jeśli nowy termin Wam nie pasuje, skontaktujcie się ze szkołą. Kalendarz i Wasze lekcje: ${m.calendarUrl}`,
      '',
      'Do zobaczenia!',
      m.firmName,
    ].join('\n'),
  };
}
