# Plan prac

Jedna lista wszystkiego, co jest do zrobienia: etapy wersji 1 i pomysły na później.
Masz pomysł albo czegoś brakuje? Sprawdź tutaj. Jeśli tego nie ma, zgłoś, a dopiszemy to do właściwego etapu albo do „Na później”.
Jak aplikacja ma działać (zasady, reguły, technologia), opisuje [decyzje.md](decyzje.md).

Każdy etap to osobny PR. Gdy etap jest gotowy, zaznaczamy go tutaj w tym samym PR.

## Wersja 1

### Etap 1. Model danych: gotowe (PR #1)

- [x] Decyzje, tabele w SQL i testy bazy: saldo jako historia wpisów, rezerwacje bez nakładania się, wiele firm w jednej bazie.

### Etap 2. Szkielet aplikacji: gotowe (PR #2)

- [x] Logowanie linkiem z maila, wybór firmy, połączenie z bazą jako `app_user`, testy na GitHubie.

### Etap 3a. Kalendarz i rezerwacje: gotowe (PR #3)

- [x] Wolne terminy z reguł grafiku: lekcje jedna po drugiej, przyklejone do rezerwacji (bez dziur przed nią i po niej).
- [x] Rezerwacja z kontrolą salda i limitu; odwołanie ze zwrotem lekcji do terminu odwołania.
- [x] Kalendarz tygodniowy: siatka godzin jak w Google Calendar albo lista dni.
- [x] Para rezerwuje i odwołuje kliknięciem w kalendarzu.
- [x] Szkoła wpisuje lekcję dla klienta, także o dowolnej godzinie.
- [x] Commit i PR.

### Etap 3b. Ustawienia grafiku w panelu szkoły: gotowe (PR #4)

Strona „Ustawienia grafiku” (przycisk nad kalendarzem); wolne i dodatkowe godziny także prosto w kalendarzu.

- [x] Instruktorzy: dodawanie, zmiana nazwy, wyłączanie; adres e-mail, którym instruktor loguje się do swojego kalendarza.
- [x] Stałe godziny pracy instruktora, zmieniane od wybranego dnia.
- [x] Wyjątki: urlop, wolne, dodatkowe godziny (w kalendarzu: kliknięcie w puste miejsce, szary pas wolnego).
- [x] Reguły grafiku (przerwa, wyprzedzenie, horyzont, termin odwołania…) i usługi (nazwa, długość, ile lekcji zdejmuje).
- [x] Kalendarz instruktora: podgląd jego lekcji.
- [x] Commit i PR.

### Etap 3c. Klienci w panelu szkoły: gotowe (PR #5)

Strona „Klienci” (przycisk nad kalendarzem); nieobecność w okienku lekcji w kalendarzu.

- [x] Dodawanie pary (nazwa, e-mail, telefon, data ślubu, notatki); para loguje się potem tym adresem.
- [x] Zmiana statusu klienta (nowy, stały, zaufany) i limitu zejścia poniżej zera.
- [x] Historia lekcji klienta i ręczna korekta salda z notatką.
- [x] Lista osób na minusie.
- [x] Oznaczanie nieobecności (i cofanie pomyłki).
- [x] Domyślny limit zaufanego klienta (`default_trusted_credit_limit`) w ustawieniach grafiku, w części „Klienci”.
- [x] Commit i PR.

### Pierwsze wdrożenie: odłożone (decyzja 12.11.2026)

- [x] Decyzja ([decyzje.md](decyzje.md), „Technologia”): na razie aplikacja działa lokalnie; maile przez Brevo; na start bez domeny.
- [ ] Wdrożenie na serwer (polecany Render, Frankfurt), gdy aplikacja ma działać dla par przez internet.
- [ ] Zanim pary dostaną link do zapisów: na stronie zapisów informacja RODO (kto przetwarza dane i po co) i akceptacja regulaminu szkoły. Treść ustala właściciel (dopisane w etapie 4c; dziś strona zapisów zbiera dane bez takiej informacji).

### Wersja na start: tylko panel właścicielki (ustalenia 29.11.2026)

- [x] Na start aplikacji używa tylko właścicielka szkoły, żeby sprawdzić, czy jest wygodna. Nic nie wyłączamy: strony zapisów i logowania par po prostu nie udostępniamy parom (decyzja 29.11.2026).
- [ ] Aplikacja na iPhonie właścicielki (zgłoszone 24.11.2026): strona na serwerze z ikonką na ekranie głównym (wybrane 29.11.2026, etap 10b); aplikacja w App Store na później.
  - Ikonka na ekran główny iPhone'a (manifest aplikacji), wygląd i przeciąganie palcem sprawdzone w Safari na iPhonie.
  - Logowanie kodem z maila (6 cyfr) zamiast samego linku: na iPhonie link z maila otwiera się w Safari, a nie w aplikacji z ikonki, więc właścicielka nie byłaby w niej zalogowana (zauważone 29.11.2026).
- [x] Pierwsze 2–4 miesiące za darmo, żeby sprawdzić, czy właścicielka będzie z aplikacji korzystać (decyzja 29.11.2026).
- [x] Darmowe wdrożenie na próbę (potwierdzone 29.11.2026, przygotowanie w etapach 10a–10c): aplikacja na darmowym serwerze Render, baza na darmowym planie Neon we Frankfurcie (darmowa baza Rendera wygasa po 30 dniach), maile przez darmowe Brevo, a darmowy cron (np. cron-job.org) co kilka minut budzi serwer, żeby nie zasypiał.
  - Do zrobienia w kodzie: etap 10a (serwer, baza, maile), 10b (iPhone) i 10c (kopia zapasowa).
  - Konta: Render, Neon i cron-job.org założone 29.11.2026, Brevo w trakcie (tylko maile, SMS-ów w Brevo nie kupujemy).
  - Bazę na Neonie zakładamy naszymi migracjami i rolą `app_user`, a adresy bazy wpisujemy tylko w panelu Rendera. Gotowego polecenia z Neona („Set up this app on Neon”) nie używamy, bo zapisuje hasło bazy produkcyjnej w lokalnym `.env` (29.11.2026).
  - Nadawca maili w Brevo: nazwa szkoły i jej adres na Gmailu (szkoła ma tylko Gmaila, 29.11.2026). Brevo pokazuje wtedy w polu „Od” nazwę szkoły z adresem technicznym Brevo zamiast Gmaila, a maile częściej trafiają do spamu. Na próbę, gdy maile dostaje głównie właścicielka, to wystarczy.
  - [ ] Zanim pary zaczną dostawać maile z aplikacji: własna domena szkoły (kilkadziesiąt zł rocznie) uwierzytelniona w Brevo, np. rezerwacje@nazwaszkoly.pl; skrzynka w tej domenie nie jest potrzebna, odpowiedzi idą na Gmaila szkoły.
  - Po okresie próbnym: płatny serwer (orientacyjnie ok. 30 zł/mies., baza może zostać na darmowym planie) albo inny dostawca.
- [ ] Dane par z arkusza właścicielki na Dysku Google (pary, kontakty, piosenki): przeniesienie do aplikacji, a na początku arkusz zostaje w użyciu i część danych uzupełniamy w nim, żeby właścicielka przyzwyczajała się do systemu (zgłoszone 24.11.2026). Zakres i sposób do ustalenia po obejrzeniu arkusza.
  - Dziś (stan 29.11.2026): para wypełnia formularz Tally, skrypt Google „Zaproszenia Tally” zapisuje zgłoszenie w arkuszu „Zgłoszenia i płatności” (zakładka zbiorcza i zakładka formularza ze wszystkimi odpowiedziami), przekierowuje do płatności Stripe, a po płatności zmienia status i wysyła zaproszenie.
  - Decyzja 29.11.2026 (na okres próbny): arkusz zostaje głównym miejscem danych par, a skrypt dodatkowo przesyła każde nowe zgłoszenie, płatność i zmianę w wierszu do aplikacji (w jedną stronę: arkusz → aplikacja). Aplikacja zapisuje parę po adresie e-mail, a wszystkie odpowiedzi z formularza pokazuje w karcie pary (etap 9). Lekcje, saldo i kalendarz są tylko w aplikacji.
  - Po okresie próbnym: Tally i Stripe prosto do aplikacji, a arkusz najwyżej jako automatyczna kopia dla wygody.
  - Skrypt może wysyłać dane dopiero do aplikacji na serwerze (aplikacja na komputerze nie jest widoczna z internetu). Prawdziwy arkusz i skrypt są na innym koncie Google niż arkusz testowy.
  - Budowa arkusza (od właściciela, 29.11.2026): każde zgłoszenie trafia do głównej zakładki „Zgłoszenia” (Data zgłoszenia, Status, Imię i nazwisko, E-mail, Telefon, Formularz, Kwota, Data płatności, Uwagi, ID zgłoszenia (Tally), ID płatności (Stripe)) i do zakładki swojego formularza: te same pierwsze kolumny i ID zgłoszenia, a dalej pytania formularza (dziś zajęcia regularne i warsztaty).
  - [x] Dodatek do skryptu gotowy: `integrations/apps-script/app-sync.gs` (co 15 minut przesyła zgłoszenia z obu rodzajów zakładek; instrukcja w pliku).
  - [ ] Wkleić dodatek do skryptu na koncie szkoły i ustawić adres aplikacji i klucz, gdy aplikacja będzie na serwerze.

### Etap 4a. Ceny, pakiety i gotówka: gotowe (PR #6)

Etap 4 podzielony 12.11.2026 na trzy PR-y; 4a nie wymaga konta Stripe.

- [x] W ustawieniach: cena pojedynczej lekcji w usłudze.
- [x] Pakiety lekcji w ustawieniach: nazwa, liczba lekcji, cena; wyłączanie.
- [x] Gotówka w panelu: kto przyjął, ile zł, ile lekcji (pakiet albo pojedyncze lekcje).
- [x] Strona „Ustawienia grafiku” nazywa się teraz „Ustawienia” (są tam też ceny i pakiety).
- [x] Commit i PR.

### Etap 4b. Płatności online (Stripe): gotowe (PR #7)

Wymaga konta Stripe w trybie testowym (zakłada właściciel).

- [x] Stripe Checkout: BLIK, karta, Przelewy24.
- [x] Pierwsza lekcja nowej pary: termin czeka na płatność, a nieopłacony wraca do puli; para może dokończyć płatność albo zrezygnować.
- [x] Kupno pakietu lekcji online.
- [x] Webhook Stripe: płatność dopisuje lekcje na konto (najwyżej raz); to samo sprawdzenie przy powrocie ze strony płatności.
- [x] W ustawieniach: czas blokady terminu na płatność (`payment_hold_minutes`) (dopisane w etapie 3b).
- [x] Commit i PR.

### Etap 4c. Samodzielna rejestracja nowej pary: gotowe (PR #8)

Strona zapisów szkoły `/zapisy/<adres szkoły>`; link do niej szkoła ma na stronie Klienci.

- [x] Samodzielna rejestracja nowej pary na stronie szkoły (wcześniej bez etapu; pasuje po 4b, bo nowa para płaci za pierwszą lekcję online).
- [x] Najpierw adres e-mail i link z maila, potem dane pary (nazwa, telefon, data ślubu); po zapisie para trafia prosto do kalendarza.
- [x] Bez dubli: para z profilem w szkole od razu trafia do kalendarza; osoba z rolą w szkole nie zapisuje się jako para.
- [x] Na stronie Klienci: link do zapisów z przyciskiem „Kopiuj link”.
- [x] Commit i PR.

Etap 5 podzielony 13.11.2026 na dwa PR-y: 5a zmienia statusy w tle (bez maili), 5b wysyła maile.

### Etap 5a. Zadania w tle: gotowe (PR #9)

Serwer aplikacji co minutę sprawdza wszystkie firmy, a po starcie od razu nadrabia to, co wypadło, gdy aplikacja nie działała.

- [x] Wygasanie blokad terminu na czas płatności.
- [x] Lekcja po swoim końcu zmienia się na „odbytą”.
- [x] Para po pierwszej odbytej lekcji staje się stała.
- [x] W ustawieniach: włączanie automatycznych zmian statusów (`auto_complete_lessons`, `auto_promote_after_first_lesson`) (dopisane w etapie 3b).
- [x] Commit i PR.

### Etap 5b. Maile: gotowe (PR #10)

Wymaga etapu 5a (maile wysyłają zadania w tle).

- [x] Przypomnienie mailem przed lekcją.
- [x] W ustawieniach: kiedy wysłać przypomnienie (`reminder_hours_before`) (dopisane w etapie 3b).
- [x] Alert dla szkoły o płatności, która dotarła po zwolnieniu terminu (mail do właścicieli i administratorów) (dopisane w etapie 4b).
- [x] Mail do szkoły o nowej parze, która zapisała się sama (dopisane w etapie 4c).
- [x] Commit i PR.

### Etap 6. Przesuwanie lekcji przeciąganiem: gotowe (PR #11)

Zgłoszone 11.11.2026 (wtedy na później), przeniesione do etapów 13.11.2026 na prośbę właściciela.

- [x] Szkoła przeciąga kafelek lekcji w kalendarzu na inny termin, także na białe pola (poza godzinami pracy), byle lekcja nie nachodziła na inną lekcję instruktora.
- [x] Para przeciąga swoją lekcję w kalendarzu na inny wolny termin.
- [x] Przeciąganie działa także na telefonie (dotykiem) i w widoku listy jest zastępcze „Przenieś” w okienku lekcji (tam też przeniesienie do innego tygodnia).
- [x] Para przesuwa lekcję tylko do terminu odwołania (jak odwołanie ze zwrotem); później tylko szkoła (decyzja 13.11.2026).
- [x] Gdy szkoła przesunie lekcję pary, para dostaje maila ze starym i nowym terminem (decyzja 13.11.2026), a przypomnienie przychodzi o nowym terminie.
- [x] Commit i PR.
- Limit przełożeń zostaje na później.

### Etap 7. Wiadomość do pary: gotowe (PR #15)

Zgłoszone 13.11.2026.

- [x] Szkoła klika parę (strona Klienci albo okienko lekcji) i pisze do niej wiadomość; przełącznik „Mail / SMS”.
- [x] Historia wysłanych maili przy parze (kto, kiedy, do kogo, treść).
- [x] SMS z telefonu właścicielki albo instruktora, bez płatnej bramki (decyzja 29.11.2026, zamiast SMS-ów przez Brevo z 13.11.2026): „SMS” otwiera aplikację Wiadomości z numerem pary (i treścią, jeśli wpisana w aplikacji). SMS wychodzi z numeru osoby, która pisze, i zostaje w jej telefonie.
- [x] Commit i PR.

### Etap 8. Kalendarz pary bez dziur: gotowe (PR #14)

Zgłoszone 24.11.2026.

- [x] W kalendarzu pary zajęte terminy innych par widać jako szare pola „zajęte” (bez nazwisk), żeby grafik nie wyglądał jak ser szwajcarski.
- [x] Commit i PR.

### Etap 9. Karta pary: gotowe (PR #12)

Zgłoszone 24.11.2026.

- [x] Kliknięcie pary (Klienci, okienko lekcji) otwiera kartę z informacjami: lekcje na koncie, telefon, Instagram, data ślubu, piosenka i inne dane z arkusza właścicielki.
- [x] Nowe pola pary według arkusza (np. Instagram, piosenka); dane trafiają do aplikacji z arkusza, a nie z nowych formularzy (decyzja 29.11.2026).
- [x] Przyjmowanie zgłoszeń ze skryptu arkusza (`/api/import/zgloszenia`, klucz `IMPORT_TOKEN`): para po adresie e-mail, wszystkie odpowiedzi z formularza i stan płatności w karcie, bez dubli.
- [x] Commit i PR.
- Dodatek do skryptu „Zaproszenia Tally” jest gotowy (`integrations/apps-script/app-sync.gs`); wkleja się go po wdrożeniu (część „Wersja na start”).
- Do ustalenia: czy płatność z Tally i Stripe ma sama dopisywać lekcje (ile lekcji daje która kwota).

### Etap 10a. Serwer na próbę (Render, Neon, Brevo): gotowe (PR #16)

Przygotowanie kodu do darmowego wdrożenia na próbę (część „Wersja na start”). Zaczęte 29.11.2026.

- [x] Maile przez API Brevo (HTTPS), bo darmowy Render od września 2025 blokuje porty SMTP; lokalnie dalej Mailpit. Na serwerze aplikacja nie wystartuje bez ustawionej wysyłki maili, bo właścicielka nie dostałaby linku do logowania.
- [x] Adres do odpowiedzi (Gmail szkoły) we wszystkich mailach z aplikacji, bo adres „Od” podmienia Brevo i odpowiedź pary by przepadła. Wiadomość do pary dalej odpowiada na adres osoby, która pisała.
- [x] Zadania w tle co tyle minut, ile ustawi zmienna (na serwerze co 30, lokalnie co minutę), żeby darmowa baza mogła usypiać.
- [x] Strona do budzenia serwera bez zapytań do bazy (`/api/ping`, cron-job.org co 10 minut).
- [x] Na serwerze aplikacja łączy się z bazą tylko szyfrowanym połączeniem (SSL).
- [x] Jedno polecenie zakłada bazę na Neonie (`npm run db:serwer`): migracje, hasło dla `app_user` i szkoła z kontem właścicielki, bez danych testowych. Sprawdzone na czystej bazie lokalnie; uprawnienia konta Neona sprawdzimy przy wdrożeniu.
- [x] Instrukcja wdrożenia krok po kroku ([wdrozenie.md](wdrozenie.md)).
- [x] Commit i PR.

### Etap 10b. iPhone: ikonka i logowanie kodem z maila: zaplanowane

- [ ] Ikonka na ekran główny iPhone'a i logowanie kodem z maila (opis w części „Wersja na start”).
- [ ] Wygląd i przeciąganie palcem sprawdzone w Safari na iPhonie.

### Etap 10c. Kopia zapasowa bazy: zaplanowane

- [ ] Kopia bazy raz w tygodniu, bo darmowy Neon trzyma historię zmian tylko przez krótki czas. Do ustalenia, gdzie trzymać kopię: repozytorium jest publiczne, więc nie na GitHubie (zauważone 29.11.2026).

## Na później (po wersji 1)

- Lista rezerwowa i otwieranie grafiku partiami.
- Nadawca i adres do odpowiedzi maili osobno dla każdej szkoły (dziś wspólne dla całej aplikacji: `MAIL_FROM`, `MAIL_REPLY_TO`), gdy aplikacji zacznie używać druga szkoła (zauważone 29.11.2026).
- Limit przełożeń na pakiet, ostrzeżenia po późnych odwołaniach, automatyczna utrata statusu zaufanego, potwierdzanie lekcji.
- Ważność pakietów.
- Automatyczne SMS-y (np. przypomnienia SMS-em) wymagają płatnej bramki SMS; właściciel na razie nie chce za nią płacić (29.11.2026). Ręczny SMS do pary idzie z telefonu (etap 7).
- Synchronizacja z Google Calendar, vouchery, eksport do Excela albo na endpoint.
- Nadpisywanie reguł grafiku dla instruktora albo usługi.
- Dostęp do panelu (zauważone w etapie 3b): dodawanie administratorów i odbieranie roli. Wyłączony instruktor albo instruktor bez adresu e-mail zachowuje rolę w firmie, ale nie widzi już żadnych lekcji.
- Klienci (zauważone w etapie 3c): dodanie nowej pary prosto z okienka „Nowa lekcja” w kalendarzu; oznaczanie nieobecności przez instruktora na jego lekcjach; ukrywanie par, które skończyły kurs (tabela `clients` nie ma jeszcze flagi `active`).
- Zapisy nowych par (zauważone w etapie 4c): wyłącznik zapisów w ustawieniach szkoły (dziś każda szkoła ma stronę zapisów); łączenie dwóch profili tej samej pary, np. dodanej przez szkołę bez adresu e-mail, która potem zapisała się sama.
- Godziny pracy instruktorów w tle kalendarza szkoły (np. szare tło poza godzinami pracy) i zaznaczanie wolnego przeciągnięciem po siatce.
- Stripe Connect i zakładanie firm przez stronę.
- Aplikacja w App Store (zapytanie 29.11.2026): na start aplikacja internetowa z ikonką na ekranie głównym iPhone'a. Wersję z App Store można zrobić później z tej samej aplikacji (opakowanie, np. Capacitor), gdy będzie konkretny powód, np. sprzedaż innym szkołom albo powiadomienia. Wymaga konta Apple Developer (ok. 99 USD rocznie), budowania na Macu albo w usłudze w chmurze i przeglądu przez Apple.
- Do sprawdzenia przed sprzedażą:
  - z księgową: paragony i kasa fiskalna, zwłaszcza przy gotówce;
  - RODO: umowa powierzenia przetwarzania danych z każdą firmą.
