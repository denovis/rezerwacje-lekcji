// Ustawienia aplikacji ze zmiennych środowiskowych (lokalnie z pliku .env, wzór w .env.example).

export interface AppConfig {
  /** Połączenie z bazą jako app_user — dzięki temu RLS działa dla każdego zapytania. */
  appDatabaseUrl: string;
  /** Adres aplikacji, np. http://localhost:3000. */
  baseUrl: string;
  /** Klucz do podpisywania ciasteczek sesji. */
  authSecret: string;
  /** Serwer SMTP; bez niego maile trafiają tylko do logu. */
  smtpUrl: string | undefined;
  /** Nadawca maili. */
  mailFrom: string;
  /** Klucz Stripe (sk_test_… lokalnie); bez niego płatności online są wyłączone. */
  stripeSecretKey: string | undefined;
  /** Sekret podpisu webhooków Stripe (whsec_…); bez niego webhook odrzuca zdarzenia. */
  stripeWebhookSecret: string | undefined;
  /** Klucz, którym skrypt arkusza szkoły przesyła zgłoszenia z formularzy; bez niego import jest wyłączony. */
  importToken: string | undefined;
  /** Klucz API Brevo do SMS-ów; bez niego SMS-y są wyłączone (wiadomości do par idą tylko mailem). */
  brevoApiKey: string | undefined;
  /** Nadawca SMS-ów (3–11 liter i cyfr), np. Zakreceni. */
  smsSender: string | undefined;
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
  const smsSender = env.SMS_SENDER || undefined;
  if (brevoApiKey && !smsSender) throw new Error('Do SMS-ów przez Brevo potrzebny jest też SMS_SENDER (nadawca, np. Zakreceni).');
  if (smsSender && !/^[A-Za-z0-9]{3,11}$/.test(smsSender)) {
    throw new Error('SMS_SENDER: od 3 do 11 liter i cyfr, bez spacji i polskich znaków (np. Zakreceni).');
  }

  return {
    appDatabaseUrl,
    baseUrl,
    authSecret,
    smtpUrl: env.SMTP_URL || undefined,
    mailFrom: env.MAIL_FROM || 'Rezerwacje lekcji <rezerwacje@localhost>',
    stripeSecretKey,
    stripeWebhookSecret,
    importToken,
    brevoApiKey,
    smsSender,
  };
}
