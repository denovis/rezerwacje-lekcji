// SMS-y przez Brevo (etap 7, decyzja 13.11.2026: ten sam dostawca co maile; płatne SMS-y kupuje właściciel).
// Kod zna Brevo tylko przez ten plik. Bez klucza BREVO_API_KEY SMS-y są wyłączone (zostaje mail).
// API: POST https://api.brevo.com/v3/transactionalSMS/send, nagłówek api-key, numer z kierunkowym kraju.

export interface Sms {
  /** Numer z kierunkowym, np. +48600100200. */
  to: string;
  text: string;
}

export type SendSms = (sms: Sms) => Promise<void>;

export const BREVO_SMS_URL = 'https://api.brevo.com/v3/transactionalSMS/send';

/** Nadawca SMS-a w Brevo: 3–11 liter i cyfr, np. „Zakreceni”. */
export const SMS_SENDER = /^[A-Za-z0-9]{3,11}$/;

/** Wysyłka SMS-ów przez Brevo. Odpowiedź inna niż 2xx kończy się błędem z komunikatem Brevo. */
export function brevoSms(apiKey: string, sender: string, fetchImpl: typeof fetch = fetch): SendSms {
  return async ({ to, text }) => {
    const response = await fetchImpl(BREVO_SMS_URL, {
      method: 'POST',
      headers: { 'api-key': apiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender,
        recipient: to.replace(/^\+/, ''),
        content: text,
        type: 'transactional',
        // Polskie litery (ą, ę, ż…) wymagają kodowania Unicode; SMS ma wtedy do 70 znaków.
        unicodeEnabled: true,
      }),
    });
    if (!response.ok) {
      let detail = '';
      try {
        const body = (await response.json()) as { message?: unknown };
        if (typeof body.message === 'string') detail = body.message;
      } catch {
        // bez treści
      }
      throw new Error(`Brevo odrzuciło SMS (${response.status})${detail ? `: ${detail}` : ''}`);
    }
  };
}

/**
 * Numer do SMS-a z tego, co wpisano przy parze: „600 100 200”, „+48 600-100-200”, „0048 600 100 200”.
 * Z kilku numerów („600 111 222, 600 333 444”) bierze pierwszy. Numer bez kierunkowego traktujemy jako polski.
 * Null, gdy to nie wygląda na numer.
 */
export function smsPhone(input: string | null | undefined): string | null {
  const first = (input ?? '').split(/[,;/]|\boraz\b|\bi\b/)[0] ?? '';
  let digits = first.replace(/[\s\-().]/g, '');
  if (digits.startsWith('00')) digits = `+${digits.slice(2)}`;
  if (/^\d{9}$/.test(digits)) digits = `+48${digits}`;
  return /^\+\d{8,15}$/.test(digits) ? digits : null;
}

/** Ile SMS-ów zajmie tekst (z polskimi literami: 70 znaków albo 67 na część; bez nich: 160 albo 153). */
export function smsParts(text: string): number {
  if (!text) return 0;
  const unicode = /[^\x20-\x7E\n\r]/.test(text);
  const [single, part] = unicode ? [70, 67] : [160, 153];
  return text.length <= single ? 1 : Math.ceil(text.length / part);
}
