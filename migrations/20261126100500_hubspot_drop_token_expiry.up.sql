-- k9o-hubspot: the extension holds no HubSpot credential, so the token-expiry column is dropped. No cipher or token column exists in any earlier migration.
ALTER TABLE hubspot_sync_state DROP COLUMN IF EXISTS access_token_expires_at;
