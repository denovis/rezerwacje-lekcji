-- =============================================================================
-- 0007: wiadomość do pary (etap 7)
-- =============================================================================
-- Szkoła pisze do pary z karty pary: mailem albo SMS-em (Brevo, decyzja 13.11.2026).
-- Każda wiadomość ma tu swój wiersz: kto, kiedy, do kogo, którym kanałem, treść i czy doszła do wysyłki.
-- Wiersz powstaje przed wysyłką (status 'sending'), a po niej dostaje 'sent' albo 'failed' z błędem.
-- Nic nie kasujemy: historia wiadomości zostaje przy parze.

CREATE TYPE message_channel AS ENUM ('email', 'sms');
CREATE TYPE message_status AS ENUM ('sending', 'sent', 'failed');

CREATE TABLE client_messages (
  id              uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES organizations (id),
  client_id       uuid NOT NULL,
  channel         message_channel NOT NULL,
  recipient       text NOT NULL,                       -- adres e-mail albo numer telefonu (+48…)
  subject         text CHECK (length(subject) <= 200), -- temat maila; przy SMS-ie brak
  body            text NOT NULL CHECK (length(body) BETWEEN 1 AND 5000),
  status          message_status NOT NULL DEFAULT 'sending',
  error           text,
  sent_by         uuid NOT NULL REFERENCES users (id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, client_id) REFERENCES clients (organization_id, id),
  CONSTRAINT client_messages_email_has_subject CHECK (channel <> 'email' OR subject IS NOT NULL),
  CONSTRAINT client_messages_sent_has_date CHECK (status <> 'sent' OR sent_at IS NOT NULL)
);
CREATE INDEX client_messages_client ON client_messages (organization_id, client_id, created_at);

GRANT SELECT, INSERT, UPDATE ON client_messages TO app_user;  -- bez DELETE: nic nie kasujemy

ALTER TABLE client_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY client_messages_tenant ON client_messages
  USING (organization_id = current_org_id()) WITH CHECK (organization_id = current_org_id());
