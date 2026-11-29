// Karta pary i zgłoszenia z formularzy przesyłane przez skrypt arkusza szkoły (zasady z docs/decyzje.md,
// „Karta pary i zgłoszenia z formularzy”) na prawdziwej bazie, rolą app_user i przez withTenant().
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appTestDatabaseUrl, createOrg, createPool, createUser } from '../../db/tests/helpers.ts';
import type { FirmContext } from './bookings';
import { addClient, ClientError, clientFormEntries, instagramHandle } from './clients';
import { createDb, type Database } from './db';
import { cleanEntry, firmIdBySlug, importAuthorized, importFormEntries, weddingDateFrom, type FormEntryInput } from './form-import';

let owner: pg.Pool;
let db: Database;

beforeAll(() => {
  owner = createPool();
  db = createDb(appTestDatabaseUrl());
});

afterAll(async () => {
  await db.destroy();
  await owner.end();
});

interface Firm {
  orgId: string;
  staff: FirmContext;
}

async function createFirm(): Promise<Firm> {
  const orgId = await createOrg(owner);
  const ownerId = await createUser(owner);
  await owner.query("INSERT INTO memberships (organization_id, user_id, role) VALUES ($1, $2, 'owner')", [orgId, ownerId]);
  return { orgId, staff: { organizationId: orgId, userId: ownerId } };
}

const uniqueEmail = (name: string) => `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@example.com`;
let counter = 0;
const uniqueId = () => `tally${Date.now().toString(36)}${counter++}`;

/** Zgłoszenie z formularza „targi ślubne” tak, jak przesyła je skrypt arkusza. */
function entry(overrides: Partial<FormEntryInput> = {}): FormEntryInput {
  return {
    id: uniqueId(),
    form: 'PIERWSZY TANIEC – TARGI ŚLUBNE',
    submittedAt: '2026-10-04T09:30:21+02:00',
    firstName: 'Marta',
    lastName: 'Nowak',
    email: uniqueEmail('marta'),
    phone: '+48 600 100 200',
    answers: [
      { label: 'Jakie zajęcia Cię wstępnie interesują?', value: 'PIERWSZY TANIEC + KURS PRZYGOTOWAWCZY' },
      { label: 'W którym roku macie wesele?', value: '2027' },
      { label: 'Data ślubu', value: '19.06.2027' },
      { label: 'Piosenka do pierwszego tańca', value: 'Ed Sheeran – Perfect' },
      { label: 'Instagram', value: 'https://www.instagram.com/marta.tomek/' },
    ],
    ...overrides,
  };
}

async function clientsOf(orgId: string) {
  const { rows } = await owner.query<{
    id: string;
    user_id: string | null;
    display_name: string;
    email: string | null;
    phone: string | null;
    instagram: string | null;
    song: string | null;
    target_date: string | null;
    status: string;
    credit_limit: number;
    notes: string | null;
  }>(
    `SELECT id, user_id, display_name, email, phone, instagram, song, to_char(target_date, 'YYYY-MM-DD') AS target_date,
            status, credit_limit, notes
     FROM clients WHERE organization_id = $1 ORDER BY created_at`,
    [orgId],
  );
  return rows;
}

async function entriesOf(orgId: string) {
  const { rows } = await owner.query<{
    client_id: string;
    external_id: string;
    source: string;
    answers: unknown;
    payment_status: string | null;
    payment_amount: string | null;
  }>(
    'SELECT client_id, external_id, source, answers, payment_status, payment_amount FROM client_form_entries WHERE organization_id = $1',
    [orgId],
  );
  return rows;
}

describe('Zgłoszenia z formularzy ze skryptu arkusza', () => {
  it('zgłoszenie z formularza zakłada nową parę z kontaktem, Instagramem, piosenką, datą ślubu i wszystkimi odpowiedziami', async () => {
    const firm = await createFirm();
    const sent = entry();

    const report = await importFormEntries(db, firm.orgId, [sent]);

    expect(report).toEqual({ clientsCreated: 1, clientsUpdated: 0, entriesCreated: 1, entriesUpdated: 0, skipped: [] });
    const [client] = await clientsOf(firm.orgId);
    expect(client).toMatchObject({
      display_name: 'Marta Nowak',
      email: sent.email,
      phone: '+48 600 100 200',
      instagram: 'marta.tomek',
      song: 'Ed Sheeran – Perfect',
      target_date: '2027-06-19',
      status: 'new',
      credit_limit: 0,
    });
    expect(client?.user_id).not.toBeNull();
    expect(await entriesOf(firm.orgId)).toEqual([
      {
        client_id: client!.id,
        external_id: sent.id,
        source: 'PIERWSZY TANIEC – TARGI ŚLUBNE',
        answers: sent.answers,
        payment_status: null,
        payment_amount: null,
      },
    ]);
  });

  it('powtórne przesłanie tego samego zgłoszenia niczego nie dubluje, a zmiany z arkusza aktualizują zgłoszenie', async () => {
    const firm = await createFirm();
    const sent = entry();
    await importFormEntries(db, firm.orgId, [sent]);

    const again = await importFormEntries(db, firm.orgId, [
      { ...sent, payment: { status: 'Zapłacone, zaproszenie wysłane', amount: '200,00 zł', paidAt: '2026-10-05T10:00:00+02:00' } },
    ]);

    expect(again).toEqual({ clientsCreated: 0, clientsUpdated: 0, entriesCreated: 0, entriesUpdated: 1, skipped: [] });
    expect(await clientsOf(firm.orgId)).toHaveLength(1);
    expect(await entriesOf(firm.orgId)).toMatchObject([{ payment_status: 'Zapłacone, zaproszenie wysłane', payment_amount: '200,00 zł' }]);
  });

  it('zgłoszenie z adresem pary, która już jest w szkole, trafia do niej (bez względu na wielkość liter)', async () => {
    const firm = await createFirm();
    const email = uniqueEmail('ewa');
    const { id } = await addClient(db, firm.staff, { displayName: 'Ewa i Jan', email });

    const report = await importFormEntries(db, firm.orgId, [entry({ email: email.toUpperCase() })]);

    expect(report).toMatchObject({ clientsCreated: 0, entriesCreated: 1 });
    expect((await clientsOf(firm.orgId)).map((c) => c.id)).toEqual([id]);
    expect((await entriesOf(firm.orgId))[0]?.client_id).toBe(id);
  });

  it('import nie zmienia nazwy, statusu, limitu ani notatek wpisanych przez szkołę, a uzupełnia tylko puste pola', async () => {
    const firm = await createFirm();
    const email = uniqueEmail('anna');
    await addClient(db, firm.staff, {
      displayName: 'Anna i Piotr',
      email,
      phone: '111 222 333',
      notes: 'Woli soboty',
      status: 'trusted',
      creditLimit: 2,
    });

    const report = await importFormEntries(db, firm.orgId, [entry({ email, firstName: 'Anna', lastName: 'Kowalska', phone: '999' })]);

    expect(report).toMatchObject({ clientsCreated: 0, clientsUpdated: 1 });
    expect((await clientsOf(firm.orgId))[0]).toMatchObject({
      display_name: 'Anna i Piotr',
      phone: '111 222 333',
      notes: 'Woli soboty',
      status: 'trusted',
      credit_limit: 2,
      instagram: 'marta.tomek',
      song: 'Ed Sheeran – Perfect',
      target_date: '2027-06-19',
    });
  });

  it('płatność z arkusza widać przy zgłoszeniu, ale nie dopisuje lekcji na konto pary', async () => {
    const firm = await createFirm();
    await importFormEntries(db, firm.orgId, [
      entry({ payment: { status: 'Zapłacone, zaproszenie wysłane', amount: '200,00 zł', paidAt: '2026-10-05T10:00:00+02:00' } }),
    ]);

    const [client] = await clientsOf(firm.orgId);
    const balance = await owner.query('SELECT balance FROM client_balances WHERE client_id = $1', [client!.id]);
    expect(balance.rows).toEqual([{ balance: 0 }]);
    const payments = await owner.query('SELECT count(*)::int AS n FROM payments WHERE organization_id = $1', [firm.orgId]);
    expect(payments.rows).toEqual([{ n: 0 }]);
  });

  it('zgłoszenie bez adresu e-mail zakłada parę bez konta, a ponowne przesłanie trafia do tej samej pary', async () => {
    const firm = await createFirm();
    const sent = entry({ email: null, phone: '+48 700 000 000' });

    await importFormEntries(db, firm.orgId, [sent]);
    await importFormEntries(db, firm.orgId, [sent]);

    const clients = await clientsOf(firm.orgId);
    expect(clients).toHaveLength(1);
    expect(clients[0]).toMatchObject({ user_id: null, email: null, phone: '+48 700 000 000' });
  });

  it('błędne zgłoszenie jest pomijane z powodem, a pozostałe z tej samej paczki się zapisują', async () => {
    const firm = await createFirm();

    const report = await importFormEntries(db, firm.orgId, [
      { form: 'Bez ID' },
      { id: 'zly-adres', form: 'Formularz', email: 'to nie jest adres' },
      'tekst zamiast zgłoszenia',
      entry(),
    ]);

    expect(report.entriesCreated).toBe(1);
    expect(report.skipped).toEqual([
      { id: null, reason: 'brak ID zgłoszenia' },
      { id: 'zly-adres', reason: 'nieprawidłowy adres e-mail' },
      { id: null, reason: 'zgłoszenie nie jest obiektem' },
    ]);
  });

  it('zgłoszenia jednej szkoły nie trafiają do innej, nawet z tym samym ID i adresem', async () => {
    const a = await createFirm();
    const b = await createFirm();
    const sent = entry();

    await importFormEntries(db, a.orgId, [sent]);
    await importFormEntries(db, b.orgId, [sent]);

    const [clientA] = await clientsOf(a.orgId);
    const [clientB] = await clientsOf(b.orgId);
    expect(clientA?.id).not.toBe(clientB?.id);
    expect((await entriesOf(a.orgId))[0]?.client_id).toBe(clientA?.id);
    expect((await entriesOf(b.orgId))[0]?.client_id).toBe(clientB?.id);
  });

  it('nieznany adres szkoły nie przyjmuje zgłoszeń', async () => {
    expect(await firmIdBySlug(db, 'nie-ma-takiej-szkoly')).toBeNull();
    expect(await firmIdBySlug(db, "zły adres'; --")).toBeNull();
  });

  it('skrypt musi podać właściwy klucz importu', () => {
    const key = 'klucz-importu-co-najmniej-24-znaki';
    expect(importAuthorized(key, `Bearer ${key}`)).toBe(true);
    expect(importAuthorized(key, 'Bearer inny-klucz-importu-24-znaki')).toBe(false);
    expect(importAuthorized(key, key)).toBe(false);
    expect(importAuthorized(key, null)).toBe(false);
    expect(importAuthorized(null, `Bearer ${key}`)).toBe(false);
  });

  it('data ślubu z odpowiedzi trafia do pary tylko jako pełna data', () => {
    expect(weddingDateFrom('19.06.2027')).toBe('2027-06-19');
    expect(weddingDateFrom('2027-06-19')).toBe('2027-06-19');
    expect(weddingDateFrom('2027')).toBeNull();
    expect(weddingDateFrom('31.02.2027')).toBeNull();
  });
});

/** Zgoda z formularzy szkoły (długa treść; skrót, żeby test był czytelny). */
const CONSENT =
  'Wysyłając zgłoszenie akceptuje regulamin dostępny na stronie internetowej www.studiozakreceni.pl oraz wyrażam zgodę na przetwarzanie moich danych osobowych…';

describe('Prawdziwe formularze szkoły (nagłówki zakładek z 29.11.2026, dane wymyślone)', () => {
  it('zgłoszenie z formularza zajęć regularnych: data ślubu, propozycje utworów, e-mail i telefony z odpowiedzi trafiają do pary', async () => {
    const firm = await createFirm();
    const email = uniqueEmail('kasia');
    await importFormEntries(db, firm.orgId, [
      entry({
        form: 'Zajęcia regularne',
        firstName: 'Kasia Testowa',
        lastName: null,
        email: null,
        phone: null,
        answers: [
          { label: 'Data Waszego ślubu:', value: '2027-06-19' },
          { label: 'Adres e-mail jednej osoby z pary:', value: email },
          { label: 'Wasze numery telefonów', value: '600 111 222, 600 333 444' },
          { label: 'Miejsce Waszego wesela (nazwa + miejscowość):', value: 'Dwór Testowy, Gliwice' },
          { label: 'Z którą instruktorką chcielibyście mieć lekcje?', value: 'Ania' },
          { label: 'Który pakiet lekcji pierwszego tańca wybieracie? (jest możliwość zmiany wybranego pakietu).', value: 'Pakiet 5 lekcji' },
          {
            label: 'Wasze propozycje utworów do pierwszego tańca (można wymienić kilka, jeśli nie macie - napiszcie "nie wiem"):',
            value: 'Ed Sheeran – Perfect; John Legend – All of Me',
          },
          { label: CONSENT, value: 'TAK' },
        ],
      }),
    ]);

    expect((await clientsOf(firm.orgId))[0]).toMatchObject({
      display_name: 'Kasia Testowa',
      email,
      phone: '600 111 222, 600 333 444',
      target_date: '2027-06-19',
      song: 'Ed Sheeran – Perfect; John Legend – All of Me',
    });
    const answers = (await entriesOf(firm.orgId))[0]?.answers as { label: string; value: string }[];
    expect(answers.map((a) => a.label)).toContain('Miejsce Waszego wesela (nazwa + miejscowość):');
    expect(answers.at(-1)).toEqual({ label: 'Zgoda na regulamin i przetwarzanie danych', value: 'TAK' });
  });

  it('propozycja utworu „nie wiem” nie zostaje piosenką pary, ale zostaje w odpowiedziach', async () => {
    const firm = await createFirm();
    await importFormEntries(db, firm.orgId, [
      entry({ answers: [{ label: 'Wasze propozycje utworów do pierwszego tańca (…)', value: 'nie wiem' }] }),
    ]);

    expect((await clientsOf(firm.orgId))[0]?.song).toBeNull();
    expect((await entriesOf(firm.orgId))[0]?.answers).toEqual([{ label: 'Wasze propozycje utworów do pierwszego tańca (…)', value: 'nie wiem' }]);
  });

  it('zgłoszenie na warsztaty z drugą osobą zakłada parę z obojgiem, a powtórzona zgoda trafia do karty raz', async () => {
    const firm = await createFirm();
    await importFormEntries(db, firm.orgId, [
      entry({
        form: 'Warsztaty',
        firstName: 'Anna Kowalska',
        lastName: null,
        answers: [
          { label: 'Nazwisko', value: 'Kowalska' },
          { label: 'Imię i nazwisko drugiej osoby:', value: 'Piotr' },
          { label: 'Nazwisko (2)', value: 'Nowak' },
          { label: 'Rok ślubu:', value: '2027' },
          { label: CONSENT, value: 'TRUE' },
          { label: CONSENT, value: 'TRUE' },
        ],
      }),
    ]);

    expect((await clientsOf(firm.orgId))[0]).toMatchObject({ display_name: 'Anna Kowalska i Piotr Nowak', target_date: null });
    const answers = (await entriesOf(firm.orgId))[0]?.answers as { label: string; value: string }[];
    expect(answers.filter((a) => a.label === 'Zgoda na regulamin i przetwarzanie danych')).toHaveLength(1);
  });

  it('gdy druga osoba ma już nazwisko w jednym polu, nazwiska nie dopisujemy drugi raz', () => {
    const entryWithFullPartner = cleanEntry({
      id: 'w1',
      form: 'Warsztaty',
      firstName: 'Anna Kowalska',
      answers: [
        { label: 'Imię i nazwisko drugiej osoby:', value: 'Piotr Nowak' },
        { label: 'Nazwisko (2)', value: 'Nowak' },
      ],
    });
    expect(entryWithFullPartner.name).toBe('Anna Kowalska i Piotr Nowak');
  });
});

describe('Karta pary', () => {
  it('karta pary pokazuje zgłoszenia od najnowszego, z odpowiedziami i płatnością', async () => {
    const firm = await createFirm();
    const email = uniqueEmail('karta');
    await importFormEntries(db, firm.orgId, [
      entry({ email, form: 'Targi', submittedAt: '2026-10-04T09:30:00+02:00' }),
      entry({
        email,
        form: 'Pierwsza lekcja',
        submittedAt: '2026-11-14T15:49:00+01:00',
        answers: [{ label: 'Skąd o nas wiecie?', value: 'Instagram' }],
        payment: { status: 'Zapłacone, zaproszenie wysłane', amount: '200,00 zł', paidAt: '2026-11-14T15:51:00+01:00' },
      }),
    ]);
    const [client] = await clientsOf(firm.orgId);

    const card = await clientFormEntries(db, firm.staff, { clientId: client!.id });

    expect(card.map((e) => e.source)).toEqual(['Pierwsza lekcja', 'Targi']);
    expect(card[0]).toMatchObject({
      submittedLabel: '14 listopada 2026, 15:49',
      answers: [{ label: 'Skąd o nas wiecie?', value: 'Instagram' }],
      payment: { status: 'Zapłacone, zaproszenie wysłane', amount: '200,00 zł', paidLabel: '14 listopada 2026, 15:51' },
    });
    expect(card[1]?.payment).toBeNull();
  });

  it('kartę pary widzi tylko szkoła', async () => {
    const firm = await createFirm();
    await importFormEntries(db, firm.orgId, [entry()]);
    const [client] = await clientsOf(firm.orgId);

    const outsider = { organizationId: firm.orgId, userId: await createUser(owner) };
    await expect(clientFormEntries(db, outsider, { clientId: client!.id })).rejects.toMatchObject({ code: 'not_allowed' });
  });

  it('szkoła wpisuje parze Instagram (nazwę, @nazwę albo link) i piosenkę', async () => {
    const firm = await createFirm();
    await addClient(db, firm.staff, { displayName: 'Ola i Kuba', instagram: '@ola.kuba', song: 'John Legend – All of Me' });
    expect((await clientsOf(firm.orgId))[0]).toMatchObject({ instagram: 'ola.kuba', song: 'John Legend – All of Me' });

    await expect(addClient(db, firm.staff, { displayName: 'Zła para', instagram: 'to nie profil!' })).rejects.toBeInstanceOf(ClientError);
    expect(instagramHandle('https://www.instagram.com/anna.piotr/?hl=pl')).toBe('anna.piotr');
    expect(instagramHandle('  ')).toBeNull();
  });
});
