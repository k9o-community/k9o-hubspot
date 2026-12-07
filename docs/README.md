# HubSpot

HubSpot gives the Console a read-only connection and sync page for a HubSpot portal, and gives operators three HubSpot calls: create a contact, update a deal and send a single email. It connects to HubSpot (`api.hubapi.com`). The status route reads tables in your project and makes no call to HubSpot. Each operator route makes one HubSpot call through the platform's credential egress, with the `hubspot-api` credential you bind to the install in the Console; the extension never holds it.

## Contents

1. [Quick start](#1-quick-start)
2. [What it does and does not do](#2-what-it-does-and-does-not-do)
3. [Requirements](#3-requirements)
4. [Install and configure](#4-install-and-configure)
5. [Troubleshooting](#5-troubleshooting)
6. [What it stores and where it sends data](#6-what-it-stores-and-where-it-sends-data)
7. [Limits](#7-limits)
8. [Placeholders](#8-placeholders)
9. [Where to go next](#9-where-to-go-next)

## 1. Quick start

1. Install the extension in your project and bind a `hubspot-api` credential to it in the Console ([section 4](#4-install-and-configure)).
2. Use an operator token with the role `PROJECT_VIEWER` or higher for the status route and `PROJECT_ADMIN` for the three operator routes ([section 3](#3-requirements)).
3. Install the client: `npm install @k9o/core`.

Call the extension through its handle. This example reads the connection and sync state of one portal and prints the refusal when the call is refused.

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

The call returns the counts and `per_event_type`, or is refused with `not_found` when `hubspot_sync_state` has no row for that portal. The [usage guide](usage-guide.md#2-make-a-hubspot-call) makes the three HubSpot calls. More files are in [snippets/](snippets/).

## 2. What it does and does not do

It does:

- Serve `GET /sync/status`, which returns one portal's counts and events by type from this extension's own tables, and a Console page that shows it. The answer is built from a fixed list of columns; event payloads, property values and the fields of contacts, companies, deals and tickets are not read.
- Serve three operator routes, each one HubSpot call: `POST /contacts`, `POST /deals/:deal_id/update` and `POST /email/send`. A call is built only from the fields the route lists, and the answer carries ids, times and a send status id only.
- Count HubSpot calls per minute in `hubspot_rate_counters` and refuse calls over the limit without sending them.
- Create seven tables in your project: `hubspot_events`, `hubspot_contacts`, `hubspot_companies`, `hubspot_deals`, `hubspot_tickets`, `hubspot_sync_state` and `hubspot_rate_counters`.

It does not:

- Write rows into the first six tables. The function registers no webhook path and no scheduled step, so nothing fills them. Until a row exists in `hubspot_sync_state` for a portal, the status route answers `404 not_found`.
- Receive HubSpot webhooks, connect or remove a portal, search HubSpot, delete or update contacts, companies or tickets, or set any contact property other than the five listed.
- Take a sender from a request. The From address of a sent email is the one on the HubSpot template; a request cannot set a sender, a copy or a blind copy.
- Hold a HubSpot credential.

## 3. Requirements

- An operator token with the `PROJECT_VIEWER` role or higher for the status route, and `PROJECT_ADMIN` for the three operator routes.
- A `hubspot-api` credential bound to the install in the Console, through HubSpot's own sign-in. It asks for four scopes: `oauth` (sign in), `crm.objects.contacts.write` (create contacts), `crm.objects.deals.write` (update deals) and `transactional-email` (send a single email). A scope is held once the connection is made, whatever a setting says: the connection grants `transactional-email`, and `POST /email/send`, which uses it, stays off until the operator turns on the `email_send_outbound_enabled` setting.
- The permissions the manifest requests: `tables` `read`, `write` and `schema` on the extension's own tables (`write` is for the call counter only), and `egress` `authenticated_send` on `hubspot-api`.
- The Console, to open the page at `/extensions-admin/hubspot/portals/:hub_id/state`.
- `@k9o/core`, the client the Quick start example imports.

## 4. Install and configure

Two settings, read on every call. A request body never sets one, and each needs a fresh sign-in step to change. A setting that cannot be read refuses the call. The extension has no install route.

| Setting | Type | Default | Range | Effect |
|---|---|---|---|---|
| `outbound_api_rate_limit_per_minute` | whole number | 100 | 1 to 100,000, or -1 | The most HubSpot calls this install makes in one minute; -1 turns the limit off. Calls over it answer `429 K9O_RATE_LIMITED` and are not sent. |
| `email_send_outbound_enabled` | on or off | off | on, off | While off, `POST /email/send` answers `403 K9O_FEATURE_DISABLED` and nothing is sent. |

Bind the `hubspot-api` credential in the Console. Roles per route:

| Route | Needs |
|---|---|
| `GET /sync/status?hubId=<hub-id>` | `PROJECT_VIEWER` or higher |
| `POST /contacts`, `POST /deals/:deal_id/update`, `POST /email/send` | `PROJECT_ADMIN` |

The Console page calls the status route for you. Every route is served at `<gateway-url>/@<project-slug>/extensions/hubspot/api<path>`, with the paths listed in `openapi.yaml`. See the [API reference](api-reference.md).

## 5. Troubleshooting

| You see | Cause | Fix |
|---|---|---|
| `404 not_found` on the status route | `hubspot_sync_state` has no row for that `hubId`. The extension writes none. | Nothing in the extension creates the row. |
| `400 invalid_request` | `hubId` is missing, or is not a 1 to 15 digit number. | Send the portal id. |
| `403 K9O_FEATURE_DISABLED` | The route's setting is off, or the settings could not be read. | Turn on Email sending in the install settings. |
| `409 K9O_STATE_CONFLICT`, reason `credential_not_bound` | No `hubspot-api` credential is bound to the install. Nothing was sent. | Bind the credential in the Console. |
| `429 K9O_RATE_LIMITED` | The per-minute limit is reached. Nothing was sent. | Wait a minute, or raise the setting. |
| `503 settings_unavailable` or `rate_counter_unavailable` | The settings or the call counter could not be read. Nothing was sent. | Try again. |
| `503 HUBSPOT_API_RATE_LIMITED` | HubSpot answered 429 or 503. | Try again later. |
| `502 K9O_UPSTREAM_UNAVAILABLE` | HubSpot answered with an error (the status is in `context`), or could not be reached. A 403 also lands here, whether the cause is a missing scope or the account. | Check the credential and its scopes. |
| `401` or `403` from the gateway | The token is missing or invalid, or its role is too low. | Use an operator token with the role. |

## 6. What it stores and where it sends data

**Stores**: one row per minute in `hubspot_rate_counters` (a minute number and a count). It reads six other tables of your project for the status route; their columns are in the [API reference](api-reference.md#3-tables).

**Sends**: each operator call goes to HubSpot only (`api.hubapi.com`, which you allow-list if your deployment restricts outbound traffic), through the platform's credential egress with the bound credential. A contact create sends the address and the optional name, company and phone you give. The extension never writes an address or a path to a log or an audit event. The audit event of a call names the route and the status class only.

## 7. Limits

| Limit | Value |
|---|---|
| HubSpot calls | at most `outbound_api_rate_limit_per_minute` per minute (default 100) |
| Rows read per page | 1,000 |
| Pages read per count | 10, so a count is exact up to 10,000 rows per table and portal |
| Events by type | taken from the newest 10,000 events of the portal |

## 8. Placeholders

| Placeholder | Meaning | Where to find it |
|---|---|---|
| `<gateway-url>`, `<project-slug>` | The project's gateway URL and project slug. | Given by the platform for your project. |
| `<org-slug>` | The slug of your organization. | Given by the platform for your project. |
| `K9O_API_KEY` | An API key of your project, read from the environment variable of that name. | Given by the platform for your project. |
| `<operator-token>` | An operator token with the role `PROJECT_VIEWER` or higher. | Issued to the operator in the Console. |
| `<hub-id>` | A HubSpot portal id: digits only, 1 to 15 digits, not starting with 0. | HubSpot. |

## 9. Where to go next

- [Usage guide](usage-guide.md): read a portal's status, and make the three calls.
- [API reference](api-reference.md): the routes, tables, settings and errors.
- [Snippets](snippets/): the code files the pages quote.
