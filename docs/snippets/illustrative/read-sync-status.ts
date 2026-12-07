import { createClient } from "@k9o/core";

const k9o = createClient({
  apiKey: process.env.K9O_API_KEY,
  orgSlug: "<org-slug>",
  projectSlug: "<project-slug>",
});

const hubspot = k9o.extensions.get("hubspot");

try {
  // Read the connection and sync state of one connected HubSpot portal. Counts rows in your project's own tables; calls HubSpot nowhere.
  const state = await hubspot.sync.status({ query: { hubId: "<hub-id>" } });
  console.log(state.hub_domain, state.contact_count, state.open_deal_count, state.lag_seconds, state.per_event_type);
} catch (error) {
  // A refused call rejects, for example invalid_request (hubId missing or not digits) or not_found (no sync row for that portal).
  console.log(`HubSpot call refused: ${error instanceof Error ? error.message : error}`);
}
