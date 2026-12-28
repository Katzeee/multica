-- A delayed delivery must retain the session choice for this recipient.
ALTER TABLE comment_delivery_obligation
    ADD COLUMN IF NOT EXISTS force_fresh_session BOOLEAN NOT NULL DEFAULT false;
