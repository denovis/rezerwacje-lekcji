// Ustawienia aplikacji: zabezpieczenia przed błędną konfiguracją.
import { describe, expect, it } from 'vitest';
import { readConfig } from './config';

const valid = {
  APP_DATABASE_URL: 'postgres://app_user:haslo@localhost:5433/rezerwacje',
  BETTER_AUTH_URL: 'http://localhost:3000',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
};

/** Ustawienia aplikacji na serwerze (np. Render): prawdziwy adres, maile przez Brevo, nadawca. */
const onServer = {
  ...valid,
  BETTER_AUTH_URL: 'https://rezerwacje.example.com',
  BREVO_API_KEY: `xkeysib-${'k'.repeat(20)}`,
  MAIL_FROM: 'Szkoła Pierwszego Tańca <szkola@gmail.com>',
};

describe('Ustawienia aplikacji', () => {
  it('poprawne ustawienia są przyjmowane, a maile bez SMTP trafiają do logu', () => {
    const config = readConfig(valid);
    expect(config.appDatabaseUrl).toBe(valid.APP_DATABASE_URL);
    expect(config.smtpUrl).toBeUndefined();
  });

  it('aplikacja nie wystartuje, gdy łączy się z bazą innym kontem niż app_user', () => {
    expect(() =>
      readConfig({ ...valid, APP_DATABASE_URL: 'postgres://postgres:postgres@localhost:5433/rezerwacje' }),
    ).toThrow('APP_DATABASE_URL musi używać konta app_user');
  });

  it('bez klucza Stripe płatności online są wyłączone', () => {
    expect(readConfig(valid)).toMatchObject({ stripeSecretKey: undefined, stripeWebhookSecret: undefined });
    const fake = { STRIPE_SECRET_KEY: `sk_test_${'x'.repeat(24)}`, STRIPE_WEBHOOK_SECRET: `whsec_${'y'.repeat(24)}` };
    expect(readConfig({ ...valid, ...fake })).toMatchObject({ stripeSecretKey: fake.STRIPE_SECRET_KEY });
  });

  it('lokalnie aplikacja nie wystartuje z produkcyjnym kluczem Stripe ani ze źle wklejonym kluczem', () => {
    expect(() => readConfig({ ...valid, STRIPE_SECRET_KEY: `sk_live_${'x'.repeat(24)}` })).toThrow('testowego klucza Stripe');
    expect(() => readConfig({ ...valid, STRIPE_SECRET_KEY: `pk_test_${'x'.repeat(24)}` })).toThrow('STRIPE_SECRET_KEY');
    expect(() => readConfig({ ...valid, STRIPE_WEBHOOK_SECRET: 'sekret' })).toThrow('whsec_');
    // Na serwerze z prawdziwym adresem klucz produkcyjny jest dozwolony.
    const live = { ...onServer, STRIPE_SECRET_KEY: `sk_live_${'x'.repeat(24)}` };
    expect(readConfig(live).stripeSecretKey).toBe(live.STRIPE_SECRET_KEY);
  });

  it('na serwerze aplikacja nie wystartuje bez wysyłki maili i nadawcy, bo nikt nie dostałby linku do logowania', () => {
    expect(readConfig(onServer)).toMatchObject({ brevoApiKey: onServer.BREVO_API_KEY, mailFrom: onServer.MAIL_FROM });
    expect(() => readConfig({ ...onServer, BREVO_API_KEY: undefined })).toThrow('nikt się nie zaloguje');
    expect(readConfig({ ...onServer, BREVO_API_KEY: undefined, SMTP_URL: 'smtp://smtp.example.com:587' }).smtpUrl).toBeDefined();
    expect(() => readConfig({ ...onServer, MAIL_FROM: undefined })).toThrow('MAIL_FROM');
    // Lokalnie bez maili można pracować: trafiają do logu.
    expect(readConfig(valid)).toMatchObject({ brevoApiKey: undefined, smtpUrl: undefined });
  });

  it('klucz Brevo musi być kluczem API (xkeysib-), a nie kluczem SMTP', () => {
    expect(() => readConfig({ ...valid, BREVO_API_KEY: `xsmtpsib-${'x'.repeat(20)}` })).toThrow('xkeysib-');
  });

  it('na serwerze aplikacja nie wystartuje bez szyfrowanego połączenia z bazą', () => {
    const neon = 'postgresql://app_user:haslo@ep-x.eu-central-1.aws.neon.tech/neondb';
    expect(() => readConfig({ ...onServer, APP_DATABASE_URL: neon })).toThrow('sslmode=require');
    expect(() => readConfig({ ...onServer, APP_DATABASE_URL: `${neon}?sslmode=disable` })).toThrow('sslmode=require');
    expect(readConfig({ ...onServer, APP_DATABASE_URL: `${neon}?sslmode=require` }).appDatabaseUrl).toContain('neon.tech');
  });

  it('adres do odpowiedzi na maile musi być adresem e-mail', () => {
    expect(readConfig({ ...valid, MAIL_REPLY_TO: 'szkola@gmail.com' }).mailReplyTo).toBe('szkola@gmail.com');
    expect(() => readConfig({ ...valid, MAIL_REPLY_TO: 'Szkoła <szkola@gmail.com>' })).toThrow('MAIL_REPLY_TO');
  });

  it('zadania w tle domyślnie co minutę, a na serwerze co tyle minut, ile ustawiono (od 1 do 60)', () => {
    expect(readConfig(valid).backgroundIntervalMinutes).toBe(1);
    expect(readConfig({ ...valid, BACKGROUND_INTERVAL_MINUTES: '30' }).backgroundIntervalMinutes).toBe(30);
    for (const wrong of ['0', '61', '1.5', 'pół godziny']) {
      expect(() => readConfig({ ...valid, BACKGROUND_INTERVAL_MINUTES: wrong })).toThrow('od 1 do 60');
    }
  });

  it('bez klucza importu zgłoszenia z arkusza są wyłączone, a klucz musi mieć co najmniej 24 znaki', () => {
    expect(readConfig(valid).importToken).toBeUndefined();
    expect(() => readConfig({ ...valid, IMPORT_TOKEN: 'za-krotki' })).toThrow('IMPORT_TOKEN musi mieć co najmniej 24 znaki');
    expect(readConfig({ ...valid, IMPORT_TOKEN: 'k'.repeat(24) }).importToken).toBe('k'.repeat(24));
  });

  it('aplikacja nie wystartuje bez klucza logowania albo z kluczem krótszym niż 32 znaki', () => {
    expect(() => readConfig({ ...valid, BETTER_AUTH_SECRET: undefined })).toThrow('BETTER_AUTH_SECRET');
    expect(() => readConfig({ ...valid, BETTER_AUTH_SECRET: 'za-krotki' })).toThrow('co najmniej 32 znaki');
  });
});
