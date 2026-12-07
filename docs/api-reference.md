# HubSpot API reference

Every route, table and error of HubSpot. For orientation, see the [README](README.md).

The extension has one function, `host`, served by the `bun` runtime in the sandbox tier. It handles four routes. It declares no schedule and no webhook ingress, has two settings, and writes one audit event per outbound call.

## Contents

1. [Functions](#1-functions)
2. [Routes](#2-routes)
3. [Tables](#3-tables)
4. [Schedules](#4-schedules)
5. [Settings](#5-settings)
6. [Events the extension writes](#6-events-the-extension-writes)
7. [Errors](#7-errors)

## 1. Functions

`host` serves the routes in section 2. It exposes no other function.

## 2. Routes

URL of every route: `<gateway-url>/@<project-slug>/extensions/hubspot/api<path>`. The three operator routes need `PROJECT_ADMIN`, make one HubSpot call each and never retry. A request body never names a host or a url and never changes a setting; a field a route does not list is ignored.

### `GET /sync/status`

Handle method: `sync.status`

Returns one portal's connection and sync state from this extension's tables. It calls HubSpot nowhere.

| | |
|---|---|
| Called by | operator token, and the Console page |
| Needs | `PROJECT_VIEWER` or higher |
| Idempotent | yes (read only) |
| Limits | 1,000 rows a page, 10 pages a count |

**Input** (query)

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `hubId` | string | yes | | A HubSpot portal id: 1 to 15 digits, first digit 1 to 9. |

**Output** (`200`). Times are unix seconds. A field with no value is omitted.

| Field | Type | Notes |
|---|---|---|
| `hub_id` | integer | The portal id. |
| `hub_domain` | string | From `hubspot_sync_state.hub_domain`; empty when unset. |
| `installed_at` | integer | From `installed_at`. |
| `last_event_at` | integer | From `last_event_received`. |
| `last_event_id` | integer | From `last_event_id`. |
| `lag_seconds` | integer | Now minus `last_event_at`, at least 0. Present only with `last_event_at`. |
| `contact_count`, `company_count`, `deal_count`, `ticket_count` | integer | Rows of the portal in the table. |
| `open_deal_count` | integer | Deals with `is_closed` false. |
| `per_event_type` | array of object | `{ subscription_type, events_received, last_event_at? }`, most events first, then by name. Events with an empty `subscription_type` are skipped. |

**Errors**

| Code | Status | When | What to do |
|---|---|---|---|
| `invalid_request` | 400 | `hubId` missing, or not 1 to 15 digits. | Send the portal id. |
| `not_found` | 404 | No `hubspot_sync_state` row for the portal. | None in this extension: it writes no rows. |

The error body is `{ "code", "message" }`. A row from another portal is never counted, even if the table service ignores the filter.

**Example**: `snippets/illustrative/read-sync-status.ts`, curl `snippets/illustrative/read-sync-status.sh`

### Operator routes

Each answers `{ "error": { "code", "message", "context" } }` on failure. HubSpot's own text is never passed on, and no `Retry-After` is passed on.

**`POST /contacts`** (Handle method: `contacts.create`): creates a contact. Body: `email` (one plain address, at most 254 characters, required), `firstname` and `lastname` (1 to 100 characters), `company` (1 to 255), `phone` (1 to 40 of digits and `+ ( ) . -` and spaces). No other property is accepted. Answer `201`: `{ id, created_at }`, each `null` when HubSpot's value is not in the expected form.

**`POST /deals/:deal_id/update`** (Handle method: `deals.update`): updates a deal. `deal_id` is 1 to 18 digits, not starting with 0. Body, at least one of: `dealstage` (1 to 100 characters), `amount` (a number from 0 to 1,000,000,000,000), `closedate` (an ISO 8601 date and time). Answer `200`: `{ id, updated_at, dealstage }`.


**`POST /email/send`** (Handle method: `email.send`): sends one single email. Body: `email_id` (a positive whole number, the template), `to` (one address), `contact_properties` and `custom_properties` (each at most 20 entries; a name is 1 to 64 letters, digits or underscore; a value is a string of 1 to 500 characters). `from`, `cc` and `bcc` are not accepted; the From address is the template's. The HubSpot call is `POST /marketing/transactional/2026-09/single-email/send`, which needs the `transactional-email` scope; `cc`, `bcc` and `replyTo` go out as empty lists. Off until `email_send_outbound_enabled` is on. Answer `200`: `{ status_id }`.

| Code | Status | When |
|---|---|---|
| `INVALID_REQUEST_BODY` | 400 | A field is missing, too long or not in its pattern. Nothing was sent or counted. |
| `K9O_FEATURE_DISABLED` | 403 | The send setting is off or unreadable. Nothing was sent or counted. |
| `K9O_STATE_CONFLICT` | 409 | `context.reason` is `credential_not_bound`. One attempt, nothing sent. |
| `K9O_RATE_LIMITED` | 429 | The per-minute limit is reached. Nothing was sent. |
| `settings_unavailable`, `rate_counter_unavailable` | 503 | The settings or the call counter could not be read or written. Nothing was sent. |
| `HUBSPOT_API_RATE_LIMITED` | 503 | HubSpot answered 429 or 503. |
| `HUBSPOT_ENTITY_NOT_FOUND` | 404 | HubSpot answered 404. |
| `K9O_VALIDATION_ERROR` | 400 | HubSpot answered 400. Fixed text. |
| `K9O_UPSTREAM_UNAVAILABLE` | 502 | HubSpot answered 401, 403, 410 or a 5xx, or could not be reached. `context.status` holds the status, and nothing else of HubSpot's answer. |

## 3. Tables

Seven tables, created by the migrations in `migrations/`. The extension reads the first six for the status route and writes none of them; it writes `hubspot_rate_counters`. Each read returns up to 1,000 rows a page.

| Table | Key | Columns |
|---|---|---|
| `hubspot_events` | `event_id` | `subscription_id`, `subscription_type`, `object_type`, `portal_id`, `object_id`, `property_name`, `change_source`, `change_flag`, `attempt_number`, `occurred_at`, `received_at`. Indexes by portal and time, by object, by type. |
| `hubspot_contacts` | `portal_id`, `object_id` | `email`, `first_name`, `last_name`, `phone`, `company`, `lifecycle_stage`, `last_event_at`. Indexes on lower-case email and lifecycle stage. |
| `hubspot_companies` | `portal_id`, `object_id` | `name`, `domain`, `industry`, `city`, `country`, `last_event_at`. Index on lower-case domain. |
| `hubspot_deals` | `portal_id`, `object_id` | `deal_name`, `pipeline`, `deal_stage`, `amount`, `close_date`, `is_closed`, `last_event_at`. Indexes by stage and open deals. |
| `hubspot_tickets` | `portal_id`, `object_id` | `subject`, `status`, `pipeline`, `pipeline_stage`, `owner_id`, `associated_deal_id`, `priority`, `last_event_at`. |
| `hubspot_sync_state` | `portal_id` | `hub_domain`, `last_event_id`, `last_event_received`, `installed_at`. |
| `hubspot_rate_counters` | `minute_bucket` | `count`. One row for the current minute; the row of the minute before is removed. No personal data. |

Text columns default to empty, `is_closed` to false, `amount` to 0. The route selects only `portal_id`, `is_closed`, `subscription_type` and `received_at` from the entity and event tables, and `portal_id`, `hub_domain`, `last_event_id`, `last_event_received` and `installed_at` from `hubspot_sync_state`. Retention: no purge is declared.

## 4. Schedules

None.

## 5. Settings

Read on every call from the install's own settings; a value that cannot be read refuses the call and nothing falls back to a default. A request body never sets one. Each is protected, so a change needs a fresh sign-in step.

| Key | Type | Default | Notes |
|---|---|---|---|
| `outbound_api_rate_limit_per_minute` | integer | 100 | 1 to 100,000; -1 for no limit. |
| `email_send_outbound_enabled` | boolean | false | Gates `POST /email/send`. |

## 6. Events the extension writes

One audit event after each outbound call attempt: `extension.hubspot.outbound_call`, with `route` (`contacts.create`, `deals.update` or `email.send`) and `status_class` (`2xx`, `4xx`, `5xx` or `unsent`). It carries no body, address, path or HubSpot answer, and writing it is best effort: a failure does not change the answer. A call refused before it is sent writes none.

## 7. Errors

| Code | Status | Meaning | Retry |
|---|---|---|---|
| `invalid_request` | 400 | `hubId` missing or not a portal id. | After a fix. |
| `not_found` | 404 | No sync row for the portal. | No. |

The gateway answers `401` and `403` before a request reaches the extension. Errors of the operator routes are in section 2.
