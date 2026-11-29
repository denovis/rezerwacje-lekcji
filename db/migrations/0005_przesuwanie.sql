-- =============================================================================
-- 0005: przesuwanie lekcji (etap 6)
-- =============================================================================
-- Lekcję można przesunąć na inny termin (przeciągnięciem w kalendarzu albo w okienku lekcji).
-- Rezerwacja zostaje tym samym wierszem w bookings (te same wpisy salda), zmienia się tylko czas
-- i czasem instruktor; przesunięcie zapisuje dziennik (audit_log, 'booking.moved').
--
-- Maile dotyczą konkretnego terminu lekcji:
--   * przypomnienie po przesunięciu ma przyjść jeszcze raz, już o nowym terminie,
--   * nowy rodzaj maila 'lesson_moved': para dostaje go, gdy lekcję przesunie szkoła.
-- Dlatego email_notifications dostaje subject_at (termin lekcji, którego dotyczy mail; NULL dla alertów)
-- i ten termin wchodzi do klucza „ten sam mail najwyżej raz”.

ALTER TYPE email_kind ADD VALUE 'lesson_moved';

ALTER TABLE email_notifications ADD COLUMN subject_at timestamptz;

-- Wysłane już przypomnienia dotyczą obecnego terminu lekcji.
UPDATE email_notifications n
SET subject_at = b.starts_at
FROM bookings b
WHERE n.kind = 'lesson_reminder' AND b.id = n.entity_id;

-- Ten sam mail o tym samym terminie do tej samej osoby najwyżej raz (NULL = alert bez terminu, też raz).
ALTER TABLE email_notifications DROP CONSTRAINT email_notifications_organization_id_kind_entity_id_recipien_key;
ALTER TABLE email_notifications
  ADD CONSTRAINT email_notifications_once UNIQUE NULLS NOT DISTINCT (organization_id, kind, entity_id, recipient, subject_at);
