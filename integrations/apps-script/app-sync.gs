/**
 * Rezerwacje lekcji: przesyłanie zgłoszeń z arkusza „Zgłoszenia i płatności” do aplikacji
 * (decyzja 29.11.2026: arkusz → aplikacja, w jedną stronę; opis w docs/decyzje.md, „Karta pary…”).
 *
 * Dodatek do skryptu „Zaproszenia Tally”. Nie zmienia jego działania: tylko czyta arkusz.
 *  - Główna zakładka „Zgłoszenia”: imię i nazwisko, e-mail, telefon, formularz, status płatności, kwota,
 *    data płatności, uwagi i ID zgłoszenia (Tally).
 *  - Zakładki formularzy (zajęcia regularne, warsztaty…): wszystkie odpowiedzi; łączymy je po ID zgłoszenia.
 * Co 15 minut wysyła wszystkie zgłoszenia. Aplikacja zapisuje każde zgłoszenie raz (po ID z Tally),
 * więc powtórki niczego nie dublują, a zmiany w arkuszu (np. dopisane uwagi) trafiają do karty pary.
 *
 * Instalacja (raz):
 *  1. W projekcie skryptu: „+” przy Plikach → Skrypt → nazwa „Aplikacja” → wklej cały ten plik → Zapisz.
 *  2. Ustawienia projektu (koło zębate) → Właściwości skryptu → dodaj:
 *       APP_URL    adres aplikacji, np. https://twoja-aplikacja.onrender.com
 *       APP_TOKEN  klucz importu (ta sama wartość co IMPORT_TOKEN na serwerze aplikacji)
 *       APP_FIRM   adres szkoły w aplikacji, np. szkola-pierwszego-tanca
 *  3. Wybierz z listy funkcję installAppSync i kliknij Uruchom (Google zapyta o zgodę na łączenie z aplikacją).
 *     Od tej chwili syncToApp działa sama co 15 minut; wynik widać w „Wykonania”.
 */

var APP_SYNC = {
  /** Kolumny wspólne dla głównej zakładki i zakładek formularzy (reszta zakładki formularza to pytania). */
  COMMON: ['Data zgłoszenia', 'Status', 'Imię i nazwisko', 'E-mail', 'Telefon', 'ID zgłoszenia (Tally)'],
  ID: 'ID zgłoszenia (Tally)',
  /** Najwięcej zgłoszeń w jednym wysłaniu (aplikacja przyjmuje do 500). */
  BATCH: 200,
  TIME_ZONE: 'Europe/Warsaw',
  /** Format dat w arkuszu, np. „14.11.2026 15:49”. */
  DATE_FORMATS: ['dd.MM.yyyy HH:mm:ss', 'dd.MM.yyyy HH:mm', 'dd.MM.yyyy', 'yyyy-MM-dd HH:mm:ss', 'yyyy-MM-dd'],
};

/** Raz: zakłada wyzwalacz co 15 minut (bez dubli) i od razu wysyła wszystko. */
function installAppSync() {
  ScriptApp.getProjectTriggers()
    .filter(function (t) { return t.getHandlerFunction() === 'syncToApp'; })
    .forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('syncToApp').timeBased().everyMinutes(15).create();
  syncToApp();
}

/** Wysyła wszystkie zgłoszenia z arkusza do aplikacji. Błąd zatrzymuje wysyłkę; Google przyśle o nim maila. */
function syncToApp() {
  var props = PropertiesService.getScriptProperties();
  var url = String(props.getProperty('APP_URL') || '').replace(/\/+$/, '');
  var token = props.getProperty('APP_TOKEN');
  var firm = props.getProperty('APP_FIRM');
  if (!url || !token || !firm) throw new Error('Uzupełnij właściwości skryptu: APP_URL, APP_TOKEN i APP_FIRM.');

  var entries = appSyncEntries_();
  var total = { clientsCreated: 0, clientsUpdated: 0, entriesCreated: 0, entriesUpdated: 0, skipped: [] };
  for (var start = 0; start < entries.length; start += APP_SYNC.BATCH) {
    var response = UrlFetchApp.fetch(url + '/api/import/zgloszenia', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify({ firm: firm, entries: entries.slice(start, start + APP_SYNC.BATCH) }),
      muteHttpExceptions: true,
    });
    var code = response.getResponseCode();
    if (code !== 200) throw new Error('Aplikacja odpowiedziała ' + code + ': ' + response.getContentText().slice(0, 300));
    var report = JSON.parse(response.getContentText());
    ['clientsCreated', 'clientsUpdated', 'entriesCreated', 'entriesUpdated'].forEach(function (k) { total[k] += report[k] || 0; });
    total.skipped = total.skipped.concat(report.skipped || []);
  }
  console.log('Wysłano zgłoszeń: ' + entries.length + '. Nowe pary: ' + total.clientsCreated + ', uzupełnione pary: ' +
    total.clientsUpdated + ', nowe zgłoszenia: ' + total.entriesCreated + ', zaktualizowane: ' + total.entriesUpdated +
    (total.skipped.length ? '. Pominięte: ' + JSON.stringify(total.skipped) : '.'));
  return total;
}

/** Zgłoszenia z arkusza w formacie aplikacji: główna zakładka + odpowiedzi z zakładki formularza (po ID z Tally). */
function appSyncEntries_() {
  var ss = appSyncSpreadsheet_();
  var mainName = typeof SHEET_TAB !== 'undefined' ? SHEET_TAB : 'Zgłoszenia';
  var main = ss.getSheetByName(mainName);
  if (!main) throw new Error('Brak zakładki „' + mainName + '” w arkuszu zgłoszeń.');

  // Odpowiedzi z zakładek formularzy, po ID zgłoszenia.
  var answersById = {};
  ss.getSheets().forEach(function (tab) {
    if (tab.getName() === mainName) return;
    var table = appSyncTable_(tab);
    var idCol = table.header.indexOf(APP_SYNC.ID);
    if (idCol < 0) return;
    table.rows.forEach(function (row) {
      var id = String(row[idCol] || '').trim();
      if (!id) return;
      answersById[id] = table.header
        .map(function (label, col) { return { label: String(label || '').trim(), value: String(row[col] || '').trim() }; })
        .filter(function (a, col) { return APP_SYNC.COMMON.indexOf(table.header[col]) < 0 && a.label && a.value; });
    });
  });

  var table = appSyncTable_(main);
  var col = function (name) { return table.header.indexOf(name); };
  var cell = function (row, name) { var i = col(name); return i < 0 ? '' : String(row[i] || '').trim(); };
  return table.rows
    .filter(function (row) { return cell(row, APP_SYNC.ID); })
    .map(function (row) {
      var id = cell(row, APP_SYNC.ID);
      var answers = (answersById[id] || []).slice();
      if (cell(row, 'Uwagi')) answers.push({ label: 'Uwagi', value: cell(row, 'Uwagi') });
      return {
        id: id,
        form: cell(row, 'Formularz') || 'Formularz',
        submittedAt: appSyncIso_(cell(row, 'Data zgłoszenia')),
        firstName: cell(row, 'Imię i nazwisko'),
        lastName: '',
        email: cell(row, 'E-mail'),
        phone: cell(row, 'Telefon'),
        answers: answers,
        payment: {
          status: cell(row, 'Status'),
          amount: cell(row, 'Kwota'),
          paidAt: appSyncIso_(cell(row, 'Data płatności')),
        },
      };
    });
}

/** Arkusz zgłoszeń: ten sam, którego używa skrypt „Zaproszenia Tally” (SHEET_ID). */
function appSyncSpreadsheet_() {
  if (typeof sheet_ === 'function') return sheet_().spreadsheet;
  var id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!id) throw new Error('Nie znaleziono arkusza zgłoszeń (brak SHEET_ID we właściwościach skryptu).');
  return SpreadsheetApp.openById(id);
}

/** Nagłówek i wiersze zakładki jako tekst, tak jak widać je w arkuszu. */
function appSyncTable_(tab) {
  var lastRow = tab.getLastRow();
  var lastCol = tab.getLastColumn();
  if (lastRow < 1 || lastCol < 1) return { header: [], rows: [] };
  var values = tab.getRange(1, 1, lastRow, lastCol).getDisplayValues();
  return {
    header: values[0].map(function (h) { return String(h).trim(); }),
    rows: values.slice(1),
  };
}

/** Data z arkusza (np. „14.11.2026 15:49”) jako ISO z czasem polskim; pusta albo nieczytelna → null. */
function appSyncIso_(text) {
  if (!text) return null;
  for (var i = 0; i < APP_SYNC.DATE_FORMATS.length; i++) {
    try {
      var date = Utilities.parseDate(text, APP_SYNC.TIME_ZONE, APP_SYNC.DATE_FORMATS[i]);
      return Utilities.formatDate(date, APP_SYNC.TIME_ZONE, "yyyy-MM-dd'T'HH:mm:ssXXX");
    } catch (err) {
      // następny format
    }
  }
  return null;
}
