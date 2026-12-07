ALTER TABLE hubspot_sync_state ADD COLUMN IF NOT EXISTS access_token_expires_at BIGINT NOT NULL DEFAULT 0;
