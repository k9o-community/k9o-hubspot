-- k9o-hubspot — initial schema (5 tables).

CREATE TABLE hubspot_events (
  event_id            BIGINT PRIMARY KEY,              -- HubSpot numeric eventId (dedupe key)
  subscription_id     BIGINT NOT NULL,
  subscription_type   TEXT NOT NULL,                   -- "contact.creation" / "deal.propertyChange" / ...
  object_type         TEXT NOT NULL,                   -- "contact" | "company" | "deal"
  portal_id           BIGINT NOT NULL,
  object_id           BIGINT NOT NULL,
  property_name       TEXT NOT NULL DEFAULT '',
  property_value      TEXT NOT NULL DEFAULT '',
  change_source       TEXT NOT NULL DEFAULT '',
  change_flag         TEXT NOT NULL DEFAULT '',
  attempt_number      INTEGER NOT NULL DEFAULT 0,
  payload             JSONB NOT NULL,
  occurred_at         TIMESTAMPTZ,                     -- derived from occurredAt unix ms
  received_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX hubspot_events_by_portal_received
  ON hubspot_events (portal_id, received_at DESC);
CREATE INDEX hubspot_events_by_object
  ON hubspot_events (portal_id, object_type, object_id, received_at DESC);
CREATE INDEX hubspot_events_by_type
  ON hubspot_events (subscription_type, received_at DESC);

CREATE TABLE hubspot_contacts (
  portal_id           BIGINT NOT NULL,
  object_id           BIGINT NOT NULL,
  email               TEXT NOT NULL DEFAULT '',
  first_name          TEXT NOT NULL DEFAULT '',
  last_name           TEXT NOT NULL DEFAULT '',
  phone               TEXT NOT NULL DEFAULT '',
  company             TEXT NOT NULL DEFAULT '',
  lifecycle_stage     TEXT NOT NULL DEFAULT '',
  last_event_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (portal_id, object_id)
);

-- Deduplication index on email within a portal
CREATE INDEX hubspot_contacts_by_email
  ON hubspot_contacts (portal_id, lower(email)) WHERE email <> '';
CREATE INDEX hubspot_contacts_by_lifecycle
  ON hubspot_contacts (portal_id, lifecycle_stage);

CREATE TABLE hubspot_companies (
  portal_id           BIGINT NOT NULL,
  object_id           BIGINT NOT NULL,
  name                TEXT NOT NULL DEFAULT '',
  domain              TEXT NOT NULL DEFAULT '',
  industry            TEXT NOT NULL DEFAULT '',
  city                TEXT NOT NULL DEFAULT '',
  country             TEXT NOT NULL DEFAULT '',
  last_event_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (portal_id, object_id)
);

CREATE INDEX hubspot_companies_by_domain
  ON hubspot_companies (portal_id, lower(domain)) WHERE domain <> '';

CREATE TABLE hubspot_deals (
  portal_id           BIGINT NOT NULL,
  object_id           BIGINT NOT NULL,
  deal_name           TEXT NOT NULL DEFAULT '',
  pipeline            TEXT NOT NULL DEFAULT '',
  deal_stage          TEXT NOT NULL DEFAULT '',
  amount              BIGINT NOT NULL DEFAULT 0,
  close_date          TEXT NOT NULL DEFAULT '',        -- ISO date YYYY-MM-DD
  is_closed           BOOLEAN NOT NULL DEFAULT false,
  last_event_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (portal_id, object_id)
);

CREATE INDEX hubspot_deals_by_stage
  ON hubspot_deals (portal_id, deal_stage);
CREATE INDEX hubspot_deals_open
  ON hubspot_deals (portal_id, is_closed) WHERE is_closed = false;

CREATE TABLE hubspot_sync_state (
  portal_id           BIGINT PRIMARY KEY,
  hub_domain          TEXT NOT NULL DEFAULT '',
  access_token_expires_at BIGINT NOT NULL DEFAULT 0,   -- unix seconds
  last_event_id       BIGINT,
  last_event_received TIMESTAMPTZ,
  installed_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
