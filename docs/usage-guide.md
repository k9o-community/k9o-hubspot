# HubSpot usage guide

This guide has two tasks: reading a portal's status, and making the three HubSpot calls. The calls are in the [API reference](api-reference.md); the placeholders are in the [README](README.md#8-placeholders). The calls need `PROJECT_VIEWER` or higher for the status route, `PROJECT_ADMIN` for the operator routes. A handle method sends one request to the extension's declared route, with the caller's credential, and the gateway admits operator sessions only.

## Contents

1. [Read a portal's connection and sync state](#1-read-a-portals-connection-and-sync-state)
2. [Make a HubSpot call](#2-make-a-hubspot-call)

## 1. Read a portal's connection and sync state

**Goal**: see how many contacts, companies, deals and tickets a portal has in your project's tables, and which event types arrived.

**Before you start**: the extension is enabled in the project, and `hubspot_sync_state` holds a row for the portal. The extension writes no rows; the route answers `404 not_found` until a row exists.

1. Call `sync.status` on the extension's handle with `hubId: "<hub-id>"` (the route `GET /sync/status`), or open the Console page `/extensions-admin/hubspot/portals/<hub-id>/state`, which makes the same call.

`snippets/illustrative/read-sync-status.ts`

Illustrative: shows the shape of the call. Replace the placeholders for your project.

```ts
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
```

`snippets/illustrative/read-sync-status.sh`

```sh
# Illustrative: shows the shape of the call. Replace the placeholders for your project.
curl -X GET "<gateway-url>/@<project-slug>/extensions/hubspot/api/sync/status?hubId=<hub-id>" \
  -H "Authorization: Bearer <operator-token>"
```

**Check**: `200` with `hub_id`, `hub_domain`, the five counts, and `per_event_type`, most events first. `lag_seconds` is the age of the last event received. The Console page shows it as "Receiving events" under 15 minutes, "Quiet for a while" under 24 hours, and "No recent events" after that; with no event time it shows "No events yet".

**When it goes wrong**: `404 not_found` (no row for that portal in `hubspot_sync_state`); `400 invalid_request` (`hubId` missing, or not 1 to 15 digits starting 1 to 9).

## 2. Make a HubSpot call

**Goal**: create a contact, update a deal or send a single email.

**Before you start**: a `hubspot-api` credential is bound to the install in the Console, and your token has the `PROJECT_ADMIN` role. For an email send, turn on **Email sending** in the install settings first; it is off by default.

1. Send the request to `<gateway-url>/@<project-slug>/extensions/hubspot/api<path>`. Create a contact with `POST /contacts` and the body `{ "email": "ada@example.com", "firstname": "Ada" }`.
2. Update a deal with `POST /deals/<deal-id>/update` and a body such as `{ "dealstage": "closedwon" }`.
3. Send an email with `POST /email/send` and `{ "email_id": 123456, "to": "ada@example.com", "contact_properties": { "firstname": "Ada" } }`. The From address is the one on the template in HubSpot.

**Check**: the answer carries ids, times and a send status id only. A refused call says `Nothing was sent.`

**When it goes wrong**: see the troubleshooting table in the [README](README.md#5-troubleshooting).

## More operations

| Operation | Route | Platform SDK | curl |
|---|---|---|---|
| `contacts.create` | `POST /contacts` | [SDK](snippets/illustrative/contacts-create.ts) | [curl](snippets/illustrative/contacts-create.sh) |
| `deals.update` | `POST /deals/{deal_id}/update` | [SDK](snippets/illustrative/deals-update.ts) | [curl](snippets/illustrative/deals-update.sh) |
| `email.send` | `POST /email/send` | [SDK](snippets/illustrative/email-send.ts) | [curl](snippets/illustrative/email-send.sh) |
