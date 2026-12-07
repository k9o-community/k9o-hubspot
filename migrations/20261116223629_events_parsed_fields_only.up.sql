-- 1.7.6: hubspot_events keeps only the parsed fields; the raw webhook body and the changed property value are no longer stored.
ALTER TABLE hubspot_events DROP COLUMN payload;
ALTER TABLE hubspot_events DROP COLUMN property_value;
