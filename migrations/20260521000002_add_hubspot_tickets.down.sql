-- k9o-hubspot — revert hubspot_tickets entity table.

DROP INDEX IF EXISTS hubspot_tickets_by_deal;
DROP INDEX IF EXISTS hubspot_tickets_by_owner;
DROP INDEX IF EXISTS hubspot_tickets_by_status;
DROP TABLE IF EXISTS hubspot_tickets;
