// Ustawienia aplikacji ze zmiennych środowiskowych (lokalnie z pliku .env, wzór w .env.example).

export interface AppConfig {
  /** Połączenie z bazą jako app_user — dzięki temu RLS działa dla każdego zapytania. */
  appDatabaseUrl: string;
  /** Adres aplikacji, np. http://localhost:3000. */
  baseUrl: string;
  /** Klucz do podpisywania ciasteczek sesji. */
  authSecret: string;
  /** Klucz API Brevo (xkeysib-…): maile na serwerze. Ma pierwszeństwo przed SMTP. */
  brevoApiKey: string | undefined;
  /** Serwer SMTP (lokalnie Mailpit); bez niego i bez Brevo maile trafiają tylko do logu. */
  smtpUrl: string | undefined;
  /** Nadawca maili. */
  mailFrom: string;
  /** Domyślny adres do odpowiedzi na maile z aplikacji (np. Gmail szkoły). */
  mailReplyTo: string | undefined;
  /** Co ile minut działają zadania w tle (lokalnie co minutę, na darmowej bazie rzadziej). */
  backgroundIntervalMinutes: number;
  /** Klucz Stripe (sk_test_… lokalnie); bez niego płatności online są wyłączone. */
  stripeSecretKey: string | undefined;
  /** Sekret podpisu webhooków Stripe (whsec_…); bez niego webhook odrzuca zdarzenia. */
  stripeWebhookSecret: string | undefined;
  /** Klucz, którym skrypt arkusza szkoły przesyła zgłoszenia z formularzy; bez niego import jest wyłączony. */
  importToken: string | undefined;
}

export function readConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`Brak zmiennej środowiskowej ${name}. Skopiuj .env.example do .env i uzupełnij.`);
    return value;
  };

  const appDatabaseUrl = required('APP_DATABASE_URL');
  const dbUser = decodeURIComponent(new URL(appDatabaseUrl).username);
  if (dbUser !== 'app_user') {
    // Inne konto (np. właściciel bazy) omija RLS — wtedy firmy widziałyby nawzajem swoje dane.
    throw new Error(`APP_DATABASE_URL musi używać konta app_user, a używa „${dbUser}”.`);
  }

  const authSecret = required('BETTER_AUTH_SECRET');
  if (authSecret.length < 32) throw new Error('BETTER_AUTH_SECRET musi mieć co najmniej 32 znaki.');

  const baseUrl = required('BETTER_AUTH_URL');
  const stripeSecretKey = env.STRIPE_SECRET_KEY || undefined;
  if (stripeSecretKey && !/^(sk|rk)_(test|live)_/.test(stripeSecretKey)) {
    throw new Error('STRIPE_SECRET_KEY musi zaczynać się od sk_test_ (klucz testowy) albo sk_live_.');
  }
  // Prawdziwe pieniądze tylko na serwerze z prawdziwym adresem, nigdy z komputera, na którym pracujemy.
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname);
  if (stripeSecretKey && /_live_/.test(stripeSecretKey) && local) {
    throw new Error('Lokalnie używaj testowego klucza Stripe (sk_test_…), nie produkcyjnego.');
  }
  const stripeWebhookSecret = env.STRIPE_WEBHOOK_SECRET || undefined;
  if (stripeWebhookSecret && !stripeWebhookSecret.startsWith('whsec_')) {
    throw new Error('STRIPE_WEBHOOK_SECRET musi zaczynać się od whsec_.');
  }

  const importToken = env.IMPORT_TOKEN || undefined;
  if (importToken && importToken.length < 24) {
    throw new Error('IMPORT_TOKEN musi mieć co najmniej 24 znaki (losowy ciąg, np. z: openssl rand -base64 24).');
  }

  const brevoApiKey = env.BREVO_API_KEY || undefined;
  if (brevoApiKey && !brevoApiKey.startsWith('xkeysib-')) {
    throw new Error(
      'BREVO_API_KEY musi być kluczem API z Brevo (zaczyna się od xkeysib-, Brevo → SMTP i API → Klucze API), a nie kluczem SMTP (xsmtpsib-).',
    );
  }
  const smtpUrl = env.SMTP_URL || undefined;
  const mailReplyTo = env.MAIL_REPLY_TO || undefined;
  if (mailReplyTo && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(mailReplyTo)) {
    throw new Error('MAIL_REPLY_TO musi być adresem e-mail, np. szkola@gmail.com.');
  }

  const interval = env.BACKGROUND_INTERVAL_MINUTES || '1';
  const backgroundIntervalMinutes = Number(interval);
  if (!/^\d+$/.test(interval) || backgroundIntervalMinutes < 1 || backgroundIntervalMinutes > 60) {
    throw new Error('BACKGROUND_INTERVAL_MINUTES musi być liczbą minut od 1 do 60.');
  }

  // Na serwerze (adres aplikacji inny niż komputer, na którym pracujemy) pilnujemy rzeczy, bez których aplikacja
  // działałaby tylko pozornie.
  if (!local) {
    // Bez wysyłki maili link do logowania trafiłby tylko do logu serwera i nikt by się nie zalogował.
    if (!brevoApiKey && !smtpUrl) {
      throw new Error('Na serwerze ustaw BREVO_API_KEY (albo SMTP_URL): bez wysyłki maili nikt się nie zaloguje.');
    }
    if (!env.MAIL_FROM) throw new Error('Na serwerze ustaw MAIL_FROM, np. "Nazwa szkoły <szkola@gmail.com>".');
    // Baza poza tym komputerem: tylko połączenie szyfrowane.
    const db = new URL(appDatabaseUrl);
    const dbLocal = ['localhost', '127.0.0.1', '[::1]'].includes(db.hostname);
    const sslmode = db.searchParams.get('sslmode');
    if (!dbLocal && !['require', 'verify-ca', 'verify-full'].includes(sslmode ?? '')) {
      throw new Error('Na serwerze połączenie z bazą musi być szyfrowane: dopisz ?sslmode=require do APP_DATABASE_URL.');
    }
  }

  return {
    appDatabaseUrl,
    baseUrl,
    authSecret,
    brevoApiKey,
    smtpUrl,
    mailFrom: env.MAIL_FROM || 'Rezerwacje lekcji <rezerwacje@localhost>',
    mailReplyTo,
    backgroundIntervalMinutes,
    stripeSecretKey,
    stripeWebhookSecret,
    importToken,
  };
}
