# Wdrożenie na próbę (Render, Neon, Brevo, cron-job.org)

Instrukcja krok po kroku dla darmowego wdrożenia na pierwsze 2–4 miesiące (decyzja 29.11.2026, [decyzje.md](decyzje.md), „Darmowe wdrożenie na próbę”). Zajmuje około godziny.

**Zasada:** hasła, klucze i adres bazy wpisujesz tylko w panelach usług (Render, Brevo, Neon) i w poleceniu z kroku 2. Nie zapisuj ich w pliku `.env` na komputerze, w repozytorium (jest publiczne) ani w czacie.

## Co będzie potrzebne

- Konta: Render (założone przez GitHub), Neon (projekt we Frankfurcie, AWS Europe Central 1), Brevo (z potwierdzonym nadawcą: nazwa szkoły i Gmail szkoły), cron-job.org.
- Na komputerze: aktualny kod z gałęzi `main` i Node.js (ten sam, którego używasz lokalnie).

## 1. Brevo: klucz do wysyłki maili

1. Brevo → nazwa konta w prawym górnym rogu → **SMTP i API** → zakładka **Klucze API** → **Wygeneruj nowy klucz API**. Nazwa, np. `rezerwacje-render`.
2. Skopiuj klucz (zaczyna się od `xkeysib-`). Brevo pokazuje go tylko raz; wkleisz go w Renderze w kroku 3.
   - Nie bierz klucza z zakładki SMTP (zaczyna się od `xsmtpsib-`): aplikacja go odrzuci.
3. Sprawdź w **Nadawcy, domeny i dedykowane IP** → **Nadawcy**, że Gmail szkoły ma status potwierdzony.

## 2. Neon: baza danych

1. Neon → projekt → **Dashboard** → **Connect**.
   - Branch: `production`, baza: `neondb`, rola: `neondb_owner`.
   - Wyłącz **Connection pooling** (w adresie nie ma wtedy `-pooler`).
   - Kliknij **Show password** i skopiuj cały adres (zaczyna się od `postgresql://`).
2. Na komputerze otwórz PowerShell w folderze projektu i uruchom po kolei:

   ```powershell
   git switch main
   ```

   ```powershell
   git pull
   ```

   ```powershell
   npm ci
   ```

   ```powershell
   npm run db:serwer
   ```

3. Polecenie zapyta o:
   - **adres bazy**: wklej adres z Neona;
   - **nazwę szkoły**, np. „Szkoła Pierwszego Tańca”;
   - **adres szkoły w aplikacji**: Enter przyjmie podpowiedź (np. `szkola-pierwszego-tanca`);
   - **e-mail właścicielki**: tym adresem będzie się logować;
   - **imię pierwszego instruktora**: można zmienić później w Ustawieniach.
4. Na końcu polecenie wypisze adres zaczynający się od `postgresql://app_user:`. To jest `APP_DATABASE_URL` do kroku 3. Skopiuj go od razu.
   - Polecenie można powtórzyć (niczego nie dubluje), ale każde uruchomienie ustawia nowe hasło: wtedy trzeba podmienić `APP_DATABASE_URL` w Renderze.

## 3. Render: serwer aplikacji

1. Render → **New** → **Web Service** → repozytorium `denovis/rezerwacje-lekcji`.
2. Ustawienia:

   | Pole | Wartość |
   | --- | --- |
   | Name | np. `rezerwacje-szkola` (adres będzie `https://rezerwacje-szkola.onrender.com`) |
   | Region | Frankfurt (EU Central) |
   | Branch | `main` |
   | Runtime | Node |
   | Build Command | `npm ci --include=dev && npm run build` |
   | Start Command | `npm start` |
   | Instance Type | Free |

3. **Environment Variables** (przycisk **Add Environment Variable** przy każdej):

   | Zmienna | Wartość |
   | --- | --- |
   | `APP_DATABASE_URL` | adres z kroku 2 (`postgresql://app_user:…`) |
   | `BETTER_AUTH_URL` | adres usługi, np. `https://rezerwacje-szkola.onrender.com` (bez `/` na końcu) |
   | `BETTER_AUTH_SECRET` | przycisk **Generate** (losowy klucz) |
   | `BREVO_API_KEY` | klucz z kroku 1 (`xkeysib-…`) |
   | `MAIL_FROM` | `Nazwa szkoły <gmail.szkoly@gmail.com>` (ten sam adres co nadawca w Brevo) |
   | `MAIL_REPLY_TO` | Gmail szkoły |
   | `BACKGROUND_INTERVAL_MINUTES` | `30` |
   | `IMPORT_TOKEN` | przycisk **Generate** (klucz dla skryptu arkusza, krok 6) |

4. **Advanced** → **Health Check Path**: `/api/ping`.
5. **Create Web Service**. Pierwsze budowanie trwa kilka minut; w zakładce **Logs** na końcu pojawi się „Ready”.
   - Jeśli w logach jest „Brak zmiennej…” albo „Na serwerze ustaw…”, popraw wskazaną zmienną w **Environment** (Render sam uruchomi aplikację ponownie).

## 4. Pierwsze logowanie

1. Otwórz adres aplikacji z Rendera i podaj e-mail właścicielki.
2. Mail z linkiem przyjdzie od nazwy szkoły. Za pierwszym razem może trafić do spamu: oznacz go jako „To nie spam”.
3. Po zalogowaniu: **Ustawienia** → godziny pracy instruktora, ceny i pakiety.

## 5. cron-job.org: budzik serwera

Darmowy Render usypia po 15 minutach bez ruchu. Budzik wchodzi co 10 minut na stronę, która nie łączy się z bazą.

1. cron-job.org → **Create cronjob**.
2. Title: `Budzik rezerwacji`; URL: adres aplikacji z `/api/ping` na końcu, np. `https://rezerwacje-szkola.onrender.com/api/ping`.
3. Execution schedule: **Every 10 minutes**. Zapisz.
4. Po kilkunastu minutach w historii zadania powinno być „200 OK”.

## 6. Skrypt arkusza szkoły

Według instrukcji na początku pliku `integrations/apps-script/app-sync.gs`. Właściwości skryptu:

- `APP_URL`: adres aplikacji z Rendera;
- `APP_TOKEN`: wartość `IMPORT_TOKEN` z Rendera (Environment → oko przy zmiennej);
- `APP_FIRM`: adres szkoły w aplikacji z kroku 2 (np. `szkola-pierwszego-tanca`).

Potem uruchom `installAppSync`. Zgłoszenia z arkusza pojawią się w aplikacji w ciągu 15 minut.

## 7. iPhone

Safari → adres aplikacji → **Udostępnij** → **Do ekranu początkowego**. Własna ikonka i logowanie kodem z maila będą w etapie 10b; do tego czasu logowanie działa w Safari.

## Gdy coś nie działa

- **Nie przychodzi mail z linkiem:**
  - Render → **Logs**, szukaj „Brevo”;
  - Brevo → **Transakcyjne** → **Logi**;
  - jeśli Brevo pisze o nieznanym adresie IP („unrecognised IP address”): Brevo → **Bezpieczeństwo** → **Autoryzowane adresy IP** → dodaj adresy z Rendera (usługa → **Connect** → **Outbound**) albo wyłącz blokowanie.
- **Pierwsze otwarcie trwa około minuty:** serwer spał, czyli budzik z kroku 5 nie działa albo jeszcze go nie ma.
- **Limity darmowych planów:**
  - Render: 750 godzin miesięcznie, czyli tyle, ile trzeba dla jednej usługi działającej cały czas;
  - Neon: ograniczony czas pracy bazy w miesiącu (widać w **Monitoring**), dlatego zadania w tle są co 30 minut;
  - Brevo: 300 maili dziennie.
