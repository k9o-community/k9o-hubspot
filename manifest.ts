/**
 * k9o-hubspot: a read-only sync status page for the Console, and three HubSpot calls for operators.
 *
 * Outbound: three operator routes, each one HubSpot call through the platform's egress on the `hubspot-api` role. The
 * credential is bound to the install in the Console and added by the platform; the extension holds none. Sending an email
 * is off until the install's settings turn it on. No webhook path is declared.
 *
 * Schema (k9o_<proj_id>_ext_hubspot):
 *   - hubspot_events, hubspot_contacts, hubspot_companies, hubspot_deals, hubspot_tickets, hubspot_sync_state: read by the status route
 *   - hubspot_rate_counters: calls made in a minute, for `outbound_api_rate_limit_per_minute`
 */

import type { Manifest } from "@k9o/extension-manifest";
import { MANIFEST_VERSION_V2_LAUNCH } from "@k9o/extension-manifest";

type HubspotManifest = Omit<Manifest, "requires"> & {
  readonly requires: ReadonlyArray<{
    readonly role: string;
    readonly shape: "oauth2_authorization_code";
    readonly credential_source: "install";
    readonly issuer: "hubspot";
    readonly destination_hosts: readonly string[];
    readonly oauth: { readonly provider: "hubspot"; readonly scopes: readonly string[] };
  }>;
};

export const HUBSPOT_ROLE = "hubspot-api";

export const manifest: HubspotManifest = {
  manifest_version: MANIFEST_VERSION_V2_LAUNCH,
  slug: "hubspot",
  name: "HubSpot",
  version: "1.8.2",
  publisher: {
    name: "Kilimanjaro",
    url: "https://kilimanjaro.dev"
  },
  description:
    "Shows a HubSpot portal's record counts and events in the Console, and gives operators three HubSpot calls: create a contact, update a deal and send a single email. The connection holds the transactional-email scope; sending stays off until its setting is on.",

  // The HubSpot credential, bound to the install in the Console (the issuer registry lists `oauth2_authorization_code` as the only
  // shape for issuer `hubspot`). Core holds it and adds it to each request; the extension names the request url and sets no credential header.
  requires: [
    {
      role: HUBSPOT_ROLE,
      shape: "oauth2_authorization_code",
      credential_source: "install",
      issuer: "hubspot",
      destination_hosts: ["api.hubapi.com"],
      oauth: { provider: "hubspot", scopes: ["oauth", "crm.objects.contacts.write", "crm.objects.deals.write", "transactional-email"] },
    },
  ],

  // Read per call from this install's own settings (`GET /config`); a setting that cannot be read refuses the call.
  install_config: [
    {
      key: "outbound_api_rate_limit_per_minute",
      label: "HubSpot calls per minute",
      description: "The most HubSpot calls this install makes in one minute. Calls over the limit are refused without being sent. -1 turns the limit off.",
      type: "integer",
      default: 100,
      min: 1,
      max: 100000,
      sentinels: [-1],
      protected: true,
    },
    {
      key: "email_send_outbound_enabled",
      label: "Email sending",
      description: "Allow operators to send a single email through this extension. Off by default; while it is off, a send is refused before anything is sent to HubSpot.",
      type: "boolean",
      default: false,
      protected: true,
    },
  ],

  permissions: [
    // No documents, collections, attributes or webhooks grants: a webhook subscription needs a declared verification scheme and a handler first.
    // The outbound calls: core adds the credential and checks the destination.
    { domain: "egress", action: "authenticated_send", qualifier: [HUBSPOT_ROLE] },
    { domain: "tables", action: "read", qualifier: "_self" },
    // `write` is for the per-minute call counter only.
    { domain: "tables", action: "write", qualifier: "_self" },
    { domain: "tables", action: "schema", qualifier: "_self" },
  ],
  external_endpoints: [
    {
      method: "GET",
      path: "/sync/status",
      auth: "operator-jwt",
      min_role: "PROJECT_VIEWER",
      description: "Connection and sync state of one connected HubSpot portal for the Console page: entity counts, events by type. Makes no HubSpot call.",
    },
    {
      method: "POST",
      path: "/contacts",
      auth: "operator-jwt",
      min_role: "PROJECT_ADMIN",
      description: "Create a contact from an email address and optional first name, last name, company and phone. One HubSpot call.",
    },
    {
      method: "POST",
      path: "/deals/:deal_id/update",
      auth: "operator-jwt",
      min_role: "PROJECT_ADMIN",
      description: "Update a deal's stage, amount or close date. One HubSpot call.",
    },
    {
      method: "POST",
      path: "/email/send",
      auth: "operator-jwt",
      min_role: "PROJECT_ADMIN",
      description: "Send one single email from a template to one address. The From address is the template's. Refused when the Email sending setting is off. One HubSpot call.",
    },
  ],
  surfaces: {
    // One page, "Connection and sync", read-only. The Console frames it (`bun run build:iframe` -> static/iframe/console/)
    // and owns connect and install, so there is no install route here.
    console: {
      routes: [
        "/extensions-admin/hubspot/portals/:hub_id/state",
      ],
      // `bundle` is required by the SDK's ConsoleSurface type and kept as in k9o-stripe; the page is the iframe below.
      bundle: "./dist/console.js",
      iframe_path: "iframe/console/index.html",
    },
    // `function` names the sandbox function that serves the Console BFF route and the outbound routes (no webhookIngress is declared).
    runtime_api: { spec: "./openapi.yaml", function: "host" },
    background_logic: {
      runtime_tier: "wasm",
      functions: [
        {
          name: "host",
          runtime: "bun",
          tier: "sandbox",
          entry_point: "function/main.ts",
          description: "Serves the Console sync status route and the three outbound routes; one HubSpot call per outbound route.",
        },
      ],
    },
  },
  schema: {
    tables: [
      "hubspot_events",
      "hubspot_contacts",
      "hubspot_companies",
      "hubspot_deals",
      "hubspot_tickets",
      "hubspot_sync_state",
      "hubspot_rate_counters",
    ],
    migrations: "./migrations/",
  },
  // Personal data, one entry per table. A `contact` subject is its email column.
  personal_data: [
    {
      table: "hubspot_contacts",
      subject_kind: "contact",
      subject_column: "email",
      columns: [
        { name: "email", class: "contact" },
        { name: "phone", class: "contact" },
        { name: "first_name", class: "identifier" },
        { name: "last_name", class: "identifier" },
        { name: "company", class: "content" },
        { name: "object_id", class: "identifier" },
      ],
    },
    // Company and deal records: no column names a person.
    { table: "hubspot_companies", no_personal_data: true },
    { table: "hubspot_deals", no_personal_data: true },
    // `subject` is free text and the table has no subject column (owner_id is a HubSpot staff user id).
    { table: "hubspot_tickets", no_personal_data: true },
    // Ids, subscription type, property name and times only: neither the raw webhook body nor the changed value is stored.
    { table: "hubspot_events", no_personal_data: true },
    { table: "hubspot_sync_state", no_personal_data: true },
    { table: "hubspot_rate_counters", no_personal_data: true },
  ],
  attribution: {
    built_by: "kilimanjaro",
  },
  listing: {
    tagline: "HubSpot sync status, contacts, deals and email.",
    documentation_url: "https://github.com/k9o-community/k9o-hubspot/docs/",
    description: `**A HubSpot status page for the Console, and three HubSpot calls for operators.** The Console page shows one portal's counts of contacts, companies, deals and tickets, and the events received by type, read from tables in your project. The status route makes no HubSpot call.

Operators with the project role PROJECT_ADMIN can create a contact, update a deal's stage, amount or close date and send a single email. Each route makes one HubSpot call through the platform's credential egress, with the \`hubspot-api\` credential you bind to the install in the Console; this extension never holds it. A call is built only from the fields the route lists, the answer carries ids, times and a send status id only, and a request never names a host.

**Email sending** is off until you turn it on; while off, a request is refused before anything is sent. A send names a template (\`email_id\`) and one address. The From address is the template's in HubSpot, and a request cannot set a sender, a copy or a blind copy. **HubSpot calls per minute** (100 by default, -1 for no limit) caps what this install sends. The send route is not reviewed before it runs.

The credential is bound through HubSpot's own sign-in and asks for four scopes: \`oauth\` (sign in), \`crm.objects.contacts.write\` (create contacts), \`crm.objects.deals.write\` (update deals) and \`transactional-email\` (send a single email). A scope is held once the connection is made, whatever a setting says: the connection grants \`transactional-email\`, and the send route that uses it stays off until the operator turns on the Email sending setting.`,
    categories_secondary: ["crm", "marketing", "sales"],
    keywords: ["hubspot", "crm", "marketing", "sync", "smb"],
  } as Manifest["listing"] & {
    readonly appIconUrl?: string;
    readonly bannerUrl?: string;
    readonly previewUrls?: readonly string[];
  },
};
