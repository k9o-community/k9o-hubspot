ALTER TABLE hubspot_events ADD COLUMN property_value TEXT NOT NULL DEFAULT '';
ALTER TABLE hubspot_events ADD COLUMN payload JSONB NOT NULL DEFAULT '{}';
