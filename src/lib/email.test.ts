// Wysyłka maili przez API Brevo (etap 10a). Zamiast prawdziwego Brevo: podstawiony fetch, który zapisuje zapytania.
import { describe, expect, it } from 'vitest';
import { BREVO_SEND_URL, createMailer, magicLinkEmail, parseMailbox, textToHtml } from './email';

const KEY = `xkeysib-${'a'.repeat(20)}`;

function fakeBrevo(status = 201, body = '{"messageId":"<1@brevo>"}') {
  const calls: { url: string; init: RequestInit }[] = [];
  const doFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(body, { status });
  }) as typeof fetch;
  return { calls, doFetch };
}

describe('Maile przez Brevo', () => {
  it('mail idzie przez API Brevo od nazwy szkoły na adres odbiorcy, z adresem do odpowiedzi szkoły, a link w mailu da się kliknąć', async () => {
    const brevo = fakeBrevo();
    const send = createMailer({
      brevoApiKey: KEY,
      smtpUrl: 'smtp://localhost:1025', // Brevo ma pierwszeństwo przed SMTP
      from: 'Szkoła Pierwszego Tańca <szkola@gmail.com>',
      replyTo: 'szkola@gmail.com',
      fetch: brevo.doFetch,
    });

    await send(magicLinkEmail('wlascicielka@example.com', 'https://rezerwacje.onrender.com/api/auth/magic-link/verify?token=abc&x=1', 15));

    expect(brevo.calls).toHaveLength(1);
    const { url, init } = brevo.calls[0]!;
    expect(url).toBe(BREVO_SEND_URL);
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ 'api-key': KEY, 'content-type': 'application/json' });
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      sender: { name: 'Szkoła Pierwszego Tańca', email: 'szkola@gmail.com' },
      to: [{ email: 'wlascicielka@example.com' }],
      replyTo: { email: 'szkola@gmail.com' },
      subject: 'Link do logowania',
    });
    expect(body.textContent).toContain('https://rezerwacje.onrender.com/api/auth/magic-link/verify?token=abc&x=1');
    expect(body.htmlContent).toContain(
      '<a href="https://rezerwacje.onrender.com/api/auth/magic-link/verify?token=abc&amp;x=1">',
    );
  });

  it('wiadomość do pary odpowiada na adres osoby, która pisała, a nie na domyślny adres szkoły', async () => {
    const brevo = fakeBrevo();
    const send = createMailer({ brevoApiKey: KEY, from: 'Szkoła <szkola@gmail.com>', replyTo: 'szkola@gmail.com', fetch: brevo.doFetch });

    await send({ to: 'para@example.com', subject: 'Wiadomość od: Szkoła', text: 'Hej', replyTo: 'instruktorka@example.com' });

    expect(JSON.parse(String(brevo.calls[0]!.init.body)).replyTo).toEqual({ email: 'instruktorka@example.com' });
  });

  it('odmowa Brevo (np. zły klucz albo niepotwierdzony nadawca) jest błędem wysyłki z komunikatem od Brevo', async () => {
    const brevo = fakeBrevo(401, '{"code":"unauthorized","message":"Key not found"}');
    const send = createMailer({ brevoApiKey: KEY, from: 'Szkoła <szkola@gmail.com>', fetch: brevo.doFetch });

    await expect(send({ to: 'para@example.com', subject: 'T', text: 'x' })).rejects.toThrow('Brevo nie przyjęło maila (401): Key not found');
  });

  it('nadawcę zapisanego jako „Nazwa <adres>” albo sam adres Brevo dostaje jako nazwę i adres', () => {
    expect(parseMailbox('Szkoła Pierwszego Tańca <szkola@gmail.com>')).toEqual({ name: 'Szkoła Pierwszego Tańca', email: 'szkola@gmail.com' });
    expect(parseMailbox('"Szkoła, Tańca" <szkola@gmail.com>')).toEqual({ name: 'Szkoła, Tańca', email: 'szkola@gmail.com' });
    expect(parseMailbox(' szkola@gmail.com ')).toEqual({ email: 'szkola@gmail.com' });
  });

  it('wersja HTML maila zabezpiecza znaki specjalne, zachowuje nowe linie i nie wciąga kropki na końcu zdania do linku', () => {
    expect(textToHtml('<b>Ania & Piotr</b>\nKalendarz: https://x.pl/panel.')).toBe(
      '<div style="font-family:sans-serif;font-size:15px;line-height:1.5">&lt;b&gt;Ania &amp; Piotr&lt;/b&gt;<br>\n' +
        'Kalendarz: <a href="https://x.pl/panel">https://x.pl/panel</a>.</div>',
    );
  });
});
