// Strona do budzenia serwera (etap 10a). Darmowy serwer Render usypia po 15 minutach bez ruchu, więc cron-job.org
// wchodzi tu co 10 minut. Odpowiedź nie łączy się z bazą, żeby darmowa baza Neon mogła w tym czasie usypiać;
// bazę budzą tylko zadania w tle (co BACKGROUND_INTERVAL_MINUTES) i prawdziwe użycie aplikacji.
//
// GET /api/ping → 200 „ok”
export const dynamic = 'force-dynamic';

export function GET(): Response {
  return new Response('ok', { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
}
