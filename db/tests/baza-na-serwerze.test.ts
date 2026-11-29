// Zakładanie bazy na serwerze (npm run db:serwer, etap 10a) na prawdziwym PostgreSQL.
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serverDbUrls, setupServerDb } from '../setup-server-db.ts';
import { DEFAULT_SERVICE, slugFromName } from '../setup-school.ts';
import { appTestDatabaseUrl, createPool, testDatabaseUrl } from './helpers.ts';

let pool: pg.Pool;

beforeAll(() => {
  pool = createPool();
});

afterAll(async () => {
  await pool.end();
});

describe('Baza na serwerze', () => {
  it('adres aplikacji powstaje z adresu bazy z Neona: ta sama baza, konto app_user z nowym hasłem i szyfrowane połączenie', () => {
    const neon = 'postgresql://neondb_owner:tajne@ep-cool-name-123.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require';
    const { ownerUrl, appUrl } = serverDbUrls(neon, 'noweHaslo_123');

    expect(ownerUrl).toBe('postgresql://neondb_owner:tajne@ep-cool-name-123.eu-central-1.aws.neon.tech/neondb?sslmode=require');
    expect(appUrl).toBe('postgresql://app_user:noweHaslo_123@ep-cool-name-123.eu-central-1.aws.neon.tech/neondb?sslmode=require');
    // Bez sslmode w adresie szyfrowanie i tak jest włączone.
    expect(serverDbUrls('postgres://wlasciciel:x@db.example.com/baza', 'h').appUrl).toBe(
      'postgres://app_user:h@db.example.com/baza?sslmode=require',
    );
  });

  it('polecenie nie przyjmie adresu bez hasła, adresu konta app_user ani czegoś, co nie jest adresem bazy', () => {
    expect(() => serverDbUrls('neondb_owner@host/baza', 'h')).toThrow('To nie jest adres bazy');
    expect(() => serverDbUrls('https://console.neon.tech/app/projects', 'h')).toThrow('postgresql://');
    expect(() => serverDbUrls('postgresql://neondb_owner@host.neon.tech/neondb', 'h')).toThrow('brakuje użytkownika albo hasła');
    expect(() => serverDbUrls('postgresql://app_user:x@host.neon.tech/neondb', 'h')).toThrow('właściciela bazy');
  });

  it('adres szkoły w aplikacji powstaje z nazwy: małe litery bez polskich znaków, słowa rozdzielone myślnikiem', () => {
    expect(slugFromName('Szkoła Pierwszego Tańca')).toBe('szkola-pierwszego-tanca');
    expect(slugFromName('  Łódzka Szkoła Tańca „Źdźbło” nr 2 ')).toBe('lodzka-szkola-tanca-zdzblo-nr-2');
  });

  it('założenie bazy na serwerze daje właścicielce szkołę z usługą i instruktorem, bez par i lekcji; aplikacja bez firmy nic nie widzi, a powtórka niczego nie dubluje', async () => {
    const school = { name: 'Szkoła na Serwerze', slug: 'szkola-na-serwerze', ownerEmail: 'wlascicielka.serwer@example.com', instructorName: 'Ola' };
    // Lokalnie hasło app_user zostaje takie samo jak w testach (rola jest wspólna dla całego serwera bazy).
    const first = await setupServerDb(testDatabaseUrl(), appTestDatabaseUrl(), school);
    const second = await setupServerDb(testDatabaseUrl(), appTestDatabaseUrl(), school);

    expect(first.migrations).toEqual([]); // baza testowa ma już wszystkie migracje
    expect(second.school).toEqual({ ...first.school, instructorCreated: false });
    expect(first.school.instructorCreated).toBe(true);

    const { rows } = await pool.query(
      `SELECT
         (SELECT count(*)::int FROM organizations WHERE slug = $1) AS schools,
         (SELECT array_agg(role::text) FROM memberships WHERE organization_id = $2) AS roles,
         (SELECT array_agg(name) FROM services WHERE organization_id = $2) AS services,
         (SELECT array_agg(name) FROM instructors WHERE organization_id = $2) AS instructors,
         (SELECT count(*)::int FROM availability_rules WHERE organization_id = $2) AS hours,
         (SELECT count(*)::int FROM clients WHERE organization_id = $2) AS clients,
         (SELECT count(*)::int FROM credit_entries WHERE organization_id = $2) AS credits`,
      [school.slug, first.school.organizationId],
    );
    expect(rows[0]).toEqual({ schools: 1, roles: ['owner'], services: [DEFAULT_SERVICE], instructors: ['Ola'], hours: 0, clients: 0, credits: 0 });
  });

  it('błędne dane szkoły zatrzymują zakładanie z czytelnym komunikatem', async () => {
    const bad = { name: 'Szkoła', slug: 'Zły Adres', ownerEmail: 'wlascicielka@example.com' };
    await expect(setupServerDb(testDatabaseUrl(), appTestDatabaseUrl(), bad)).rejects.toThrow('małe litery, cyfry i myślniki');
    await expect(
      setupServerDb(testDatabaseUrl(), appTestDatabaseUrl(), { ...bad, slug: 'dobry-adres', ownerEmail: 'bez-malpy' }),
    ).rejects.toThrow('nie wygląda na adres e-mail');
  });
});
