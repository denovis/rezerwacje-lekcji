// Jedno polecenie zakłada bazę na serwerze (etap 10a, np. darmowy Neon):
//   1. migracje (db/migrations),
//   2. losowe hasło dla roli app_user (aplikacja loguje się tylko nią, więc działa RLS),
//   3. szkoła z kontem właścicielki, bez danych testowych (db/setup-school.ts),
//   4. próba połączenia tak jak aplikacja,
// a na końcu wypisuje APP_DATABASE_URL do wpisania w panelu Rendera.
//
//   npm run db:serwer
//
// Pyta o adres bazy (z Neona: Connect → adres właściciela bazy) i dane szkoły. Nie czyta pliku .env, żeby adres
// bazy na serwerze nie pomylił się z bazą na tym komputerze, i niczego nie zapisuje na dysku.
// Można je powtórzyć (niczego nie dubluje), ale każde uruchomienie ustawia nowe hasło app_user: wtedy trzeba
// podmienić APP_DATABASE_URL w Renderze.
import { randomBytes } from 'node:crypto';
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { enableAppLogin } from './app-login.ts';
import { migrate } from './migrate.ts';
import { setupSchool, slugFromName, type SchoolInput, type SchoolResult } from './setup-school.ts';

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Adres właściciela bazy (jak podał Neon) i adres aplikacji: ta sama baza, rola app_user z podanym hasłem.
 * Poza tym komputerem oba z szyfrowaniem (sslmode=require), bo aplikacja na serwerze bez niego nie wystartuje.
 */
export function serverDbUrls(input: string, appPassword: string): { ownerUrl: string; appUrl: string } {
  let owner: URL;
  try {
    owner = new URL(input.trim());
  } catch {
    throw new Error('To nie jest adres bazy. Powinien wyglądać tak: postgresql://użytkownik:hasło@host/baza?sslmode=require');
  }
  if (!['postgres:', 'postgresql:'].includes(owner.protocol)) {
    throw new Error('Adres bazy musi zaczynać się od postgresql:// albo postgres://');
  }
  const user = decodeURIComponent(owner.username);
  if (!user || !owner.password) throw new Error('W adresie bazy brakuje użytkownika albo hasła (w Neonie: Connect → „Show password”).');
  if (user === 'app_user') throw new Error('Podaj adres właściciela bazy (w Neonie zwykle neondb_owner), a nie app_user.');
  if (!LOCAL_HOSTS.includes(owner.hostname) && owner.searchParams.get('sslmode') !== 'verify-full') {
    owner.searchParams.set('sslmode', 'require');
  }
  // channel_binding z adresu Neona nie jest potrzebny bibliotece pg; zostawiamy tylko szyfrowanie.
  owner.searchParams.delete('channel_binding');
  const app = new URL(owner.toString());
  app.username = 'app_user';
  app.password = appPassword;
  return { ownerUrl: owner.toString(), appUrl: app.toString() };
}

export interface ServerDbReport {
  /** Migracje zastosowane teraz (przy powtórnym uruchomieniu pusta lista). */
  migrations: string[];
  school: SchoolResult;
}

/** Zakłada bazę: migracje, logowanie app_user, szkoła, a na koniec sprawdza połączenie jak aplikacja. */
export async function setupServerDb(ownerUrl: string, appUrl: string, school: SchoolInput): Promise<ServerDbReport> {
  const migrations = await migrate(ownerUrl);
  await enableAppLogin(ownerUrl, appUrl);

  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  let result: SchoolResult;
  try {
    await owner.query('BEGIN');
    result = await setupSchool(owner, school);
    await owner.query('COMMIT');
  } catch (err) {
    await owner.query('ROLLBACK');
    throw err;
  } finally {
    await owner.end();
  }

  // Próba jak aplikacja: app_user loguje się nowym hasłem, a bez ustawionej firmy nie widzi szkoły (RLS działa).
  const app = new pg.Client({ connectionString: appUrl });
  await app.connect();
  try {
    const { rows } = await app.query<{ me: string; members: number }>(
      'SELECT current_user AS me, (SELECT count(*)::int FROM memberships) AS members',
    );
    if (rows[0]?.me !== 'app_user') throw new Error(`Aplikacja zalogowała się jako ${rows[0]?.me}, a powinna jako app_user.`);
    if (rows[0].members !== 0) throw new Error('Bez ustawionej firmy aplikacja widzi dane firm: RLS nie działa. Nie wdrażaj.');
  } finally {
    await app.end();
  }
  return { migrations, school: result };
}

// Uruchomienie z linii poleceń: pytania po kolei.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Odpowiedzi czytamy linia po linii: działa przy wpisywaniu i przy odpowiedziach podanych z pliku.
  const rl = createInterface({ input: stdin, output: stdout, terminal: Boolean(stdin.isTTY) });
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (question: string, fallback = ''): Promise<string> => {
    stdout.write(fallback ? `${question} [${fallback}]: ` : `${question}: `);
    const answer = await lines.next();
    if (answer.done) throw new Error('przerwano przed podaniem wszystkich danych.');
    return String(answer.value).trim() || fallback;
  };
  try {
    console.log('Zakładanie bazy na serwerze. Adres bazy znajdziesz w Neonie: Dashboard → Connect (rola właściciela, np. neondb_owner).');
    const input = await ask('Adres bazy');
    const { ownerUrl, appUrl } = serverDbUrls(input, randomBytes(24).toString('base64url'));
    const name = await ask('Nazwa szkoły');
    const slug = await ask('Adres szkoły w aplikacji', slugFromName(name));
    const ownerEmail = await ask('E-mail właścicielki (nim będzie się logować)');
    const instructorName = await ask('Imię pierwszego instruktora', 'Instruktor');

    const report = await setupServerDb(ownerUrl, appUrl, { name, slug, ownerEmail, instructorName });
    console.log(
      report.migrations.length > 0 ? `Migracje: ${report.migrations.join(', ')}.` : 'Migracje: baza była już aktualna.',
    );
    console.log(`Szkoła „${name}” gotowa (/panel/${slug}), właścicielka: ${ownerEmail}.`);
    console.log('Aplikacja połączyła się z bazą jako app_user, a bez ustawionej firmy nie widzi żadnych danych.');
    console.log('\nWpisz w Renderze (Environment) jako APP_DATABASE_URL, nigdzie indziej go nie zapisuj:\n');
    console.log(appUrl);
    console.log('\nPoprzednie hasło app_user (jeśli było) przestało działać.');
  } catch (err) {
    console.error(`Nie udało się: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  } finally {
    rl.close();
  }
}
