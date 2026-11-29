// Strona do budzenia serwera (etap 10a).
import { describe, expect, it } from 'vitest';
import { GET } from './route';

describe('Budzenie serwera', () => {
  it('strona do budzenia serwera odpowiada „ok” bez łączenia z bazą i bez zapisywania w pamięci podręcznej', async () => {
    // Moduł nie importuje bazy ani ustawień serwera, więc odpowiada także bez APP_DATABASE_URL.
    const response = GET();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('ok');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});
