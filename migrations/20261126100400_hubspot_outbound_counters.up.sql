-- k9o-hubspot: a small counter table, no personal data.
--   hubspot_rate_counters: calls made in one minute of the install (outbound_api_rate_limit_per_minute); minute_bucket is whole minutes since the epoch.
CREATE TABLE hubspot_rate_counters (
  minute_bucket BIGINT PRIMARY KEY,
  count         INTEGER NOT NULL DEFAULT 0
);
