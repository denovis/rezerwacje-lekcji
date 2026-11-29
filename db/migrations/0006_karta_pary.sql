-- =============================================================================
-- 0006: karta pary i zgłoszenia z formularzy (etap 9)
-- =============================================================================
-- Na okres próbny dane par przychodzą z arkusza szkoły: formularz Tally → skrypt Google → arkusz,
-- a skrypt przesyła każde zgłoszenie (z płatnością Stripe) także do aplikacji (decyzja 29.11.2026).
--
--   * clients dostaje dwa pola z karty pary: Instagram i piosenkę do pierwszego tańca,
--   * client_form_entries trzyma zgłoszenia z formularzy: wszystkie odpowiedzi (pytanie → odpowiedź),
--     nazwę formularza, datę i stan płatności z arkusza. Jedno zgłoszenie (ID z Tally) to jeden wiersz,
--     więc ponowne przesłanie niczego nie dubluje. Płatność z arkusza nie dopisuje lekcji na konto;
--     lekcje dopisuje szkoła (Wpłata), dopóki nie ustalimy, ile lekcji daje która płatność.
-- Nic nie kasujemy: aplikacja może zgłoszenia tylko dodawać i zmieniać.

ALTER TABLE clients
  ADD COLUMN instagram text CHECK (length(instagram) <= 60),   -- nazwa profilu bez @
  ADD COLUMN song      text CHECK (length(song) <= 200);       -- piosenka do pierwszego tańca

CREATE TABLE client_form_entries (
  id              uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations (id),
  client_id       uuid NOT NULL,
  source          text NOT NULL CHECK (length(source) BETWEEN 1 AND 200),  -- nazwa formularza
  external_id     text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 100), -- ID zgłoszenia z Tally
  submitted_at    timestamptz,
  answers         jsonb NOT NULL DEFAULT '[]'::jsonb,       -- [{"label": pytanie, "value": odpowiedź}, …] w kolejności z formularza
  payment_status  text,                                     -- stan płatności jak w arkuszu, np. „Zapłacone, zaproszenie wysłane”
  payment_amount  text,                                     -- kwota jak w arkuszu, np. „200,00 zł”
  paid_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  -- Jedno zgłoszenie z formularza najwyżej raz w szkole (ponowne przesłanie aktualizuje ten sam wiersz).
  UNIQUE (organization_id, external_id),
  CONSTRAINT client_form_entries_answers_array CHECK (jsonb_typeof(answers) = 'array'),
  FOREIGN KEY (organization_id, client_id) REFERENCES clients (organization_id, id)
);
CREATE INDEX client_form_entries_client ON client_form_entries (organization_id, client_id, submitted_at);

GRANT SELECT, INSERT, UPDATE ON client_form_entries TO app_user;  -- bez DELETE: nic nie kasujemy

ALTER TABLE client_form_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY client_form_entries_tenant ON client_form_entries
  USING (organization_id = current_org_id()) WITH CHECK (organization_id = current_org_id());
