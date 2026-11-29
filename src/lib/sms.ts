// SMS do pary z telefonu osoby, która pisze (etap 7, decyzja 29.11.2026: bez płatnej bramki SMS).
// Aplikacja nie wysyła SMS-ów: przygotowuje numer pary i link „sms:”, który otwiera aplikację Wiadomości
// z numerem (i treścią). SMS wychodzi z numeru właścicielki albo instruktora i zostaje w jego telefonie.
// Bez kodu serwera: z tego pliku korzysta też komponent przeglądarki.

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

/**
 * Link otwierający aplikację Wiadomości z numerem i (opcjonalnie) treścią.
 * iPhone oczekuje „sms:numer&body=…”, a Android i inne „sms:numer?body=…”.
 */
export function smsHref(phone: string, body: string | null | undefined, ios: boolean): string {
  const text = (body ?? '').trim();
  return text ? `sms:${phone}${ios ? '&' : '?'}body=${encodeURIComponent(text)}` : `sms:${phone}`;
}

/** Czy przeglądarka działa na iPhonie albo iPadzie (iPad z iPadOS przedstawia się jak Mac z ekranem dotykowym). */
export function isAppleMobile(userAgent: string, maxTouchPoints: number): boolean {
  return /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}
