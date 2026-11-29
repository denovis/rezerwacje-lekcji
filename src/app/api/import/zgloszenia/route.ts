// Zgłoszenia z formularzy Tally od skryptu Google arkusza szkoły (etap 9, decyzja 29.11.2026).
//
// POST /api/import/zgloszenia z nagłówkiem „Authorization: Bearer <IMPORT_TOKEN>” i treścią JSON:
//   { "firm": "<adres szkoły>", "entries": [ { "id", "form", "submittedAt", "firstName", "lastName", "email",
//     "phone", "answers": [{ "label", "value" }], "payment": { "status", "amount", "paidAt" } } ] }
// Odpowiedź: raport, ile par i zgłoszeń dodano albo zaktualizowano i co pominięto (z powodem).
// Zasady zapisu: src/lib/form-import.ts (powtórne przesłanie niczego nie dubluje).
import { firmIdBySlug, importAuthorized, importFormEntries } from '../../../../lib/form-import';
import { server } from '../../../../lib/server';

export async function POST(request: Request): Promise<Response> {
  const { db, importToken } = server();
  if (!importToken) return Response.json({ error: 'Import wyłączony: brak IMPORT_TOKEN w ustawieniach serwera.' }, { status: 503 });
  if (!importAuthorized(importToken, request.headers.get('authorization'))) {
    return Response.json({ error: 'Zły albo brakujący klucz importu.' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Treść musi być w formacie JSON.' }, { status: 400 });
  }
  const { firm, entries } = (body ?? {}) as { firm?: unknown; entries?: unknown };
  if (typeof firm !== 'string' || !Array.isArray(entries)) {
    return Response.json({ error: 'Potrzebne pola: „firm” (adres szkoły) i „entries” (lista zgłoszeń).' }, { status: 400 });
  }
  const organizationId = await firmIdBySlug(db, firm);
  if (!organizationId) return Response.json({ error: `Nie ma szkoły o adresie „${firm.slice(0, 80)}”.` }, { status: 404 });

  const report = await importFormEntries(db, organizationId, entries);
  return Response.json(report);
}
