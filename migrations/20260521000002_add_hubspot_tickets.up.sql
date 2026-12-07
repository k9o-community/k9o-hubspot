-- k9o-hubspot — add hubspot_tickets entity table (6-table footprint).

CREATE TABLE hubspot_tickets (
  portal_id             BIGINT NOT NULL,
  object_id             BIGINT NOT NULL,
  subject               TEXT NOT NULL DEFAULT '',
  status                TEXT NOT NULL DEFAULT '',
  pipeline              TEXT NOT NULL DEFAULT '',
  pipeline_stage        TEXT NOT NULL DEFAULT '',
  owner_id              BIGINT,
  associated_deal_id    BIGINT,
  priority              TEXT NOT NULL DEFAULT '',
  last_event_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (portal_id, object_id)
);

CREATE INDEX hubspot_tickets_by_status
  ON hubspot_tickets (portal_id, status);
CREATE INDEX hubspot_tickets_by_owner
  ON hubspot_tickets (portal_id, owner_id) WHERE owner_id IS NOT NULL;
CREATE INDEX hubspot_tickets_by_deal
  ON hubspot_tickets (portal_id, associated_deal_id) WHERE associated_deal_id IS NOT NULL;
