/**
 * k9o-hubspot — webhook receiver.
 *
 * Deliveries are verified by the gateway (`hubspot-v3`) before they reach this module; nothing in this
 * file verifies a signature or holds the client secret.
 *
 * HubSpot delivers events as a JSON array — each element represents one
 * subscription event. The `eventId` field (numeric) is the dedupe key.
 *
 * Subscription event shape:
 *   {
 *     "eventId": 1234567890,
 *     "subscriptionId": 123456,
 *     "portalId": 654321,
 *     "appId": 19271,
 *     "occurredAt": 1574547687217,   // unix ms
 *     "subscriptionType": "contact.creation",
 *     "attemptNumber": 0,
 *     "objectId": 123456,
 *     "changeSource": "CRM",
 *     "changeFlag": "NEW",
 *     "propertyName": "...",         // present on propertyChange events
 *     "propertyValue": "..."         // present on propertyChange events
 *   }
 */

export type HubspotSubscriptionType =
  | "contact.creation"
  | "contact.deletion"
  | "contact.privacyDeletion"
  | "contact.propertyChange"
  | "contact.merge"
  | "company.creation"
  | "company.deletion"
  | "company.propertyChange"
  | "deal.creation"
  | "deal.deletion"
  | "deal.propertyChange"
  | "deal.associationChange"
  | "ticket.creation"
  | "ticket.deletion"
  | "ticket.propertyChange"
  | "email.delivery"
  | "email.open"
  | "email.click"
  | "email.bounce"
  | "email.unsubscribe"
  /**
   * Derived high-value event synthesized in-extension from
   * `deal.propertyChange` where `propertyName === "dealstage"`. Dual-emitted
   * alongside the raw event; gated by
   * `derived_deal_stage_changed_emission_enabled` feature flag.
   */
  | "deal.stage_changed"
  | "unknown";

export type HubspotObjectType =
  | "contact"
  | "company"
  | "deal"
  | "ticket"
  | "email"
  | "unknown";

export type NormalisedEvent = {
  subscriptionType: HubspotSubscriptionType;
  objectType: HubspotObjectType;
  /** Numeric dedupe key — use as idempotency key for event ledger inserts */
  eventId: number;
  subscriptionId: number;
  portalId: number;
  occurredAtMs: number;
  objectId: number;
  /** Populated on propertyChange events */
  propertyName: string;
  /** Populated on propertyChange events */
  propertyValue: string;
  changeSource: string;
  changeFlag: string;
  attemptNumber: number;
  payload: Record<string, unknown>;
  receivedAtMs: number;
};

const KNOWN_SUBSCRIPTION_TYPES = new Set<string>([
  "contact.creation",
  "contact.deletion",
  "contact.privacyDeletion",
  "contact.propertyChange",
  "contact.merge",
  "company.creation",
  "company.deletion",
  "company.propertyChange",
  "deal.creation",
  "deal.deletion",
  "deal.propertyChange",
  "deal.associationChange",
  "ticket.creation",
  "ticket.deletion",
  "ticket.propertyChange",
  "email.delivery",
  "email.open",
  "email.click",
  "email.bounce",
  "email.unsubscribe",
]);

function objectTypeFromSubscription(subType: string): HubspotObjectType {
  if (subType.startsWith("contact.")) return "contact";
  if (subType.startsWith("company.")) return "company";
  if (subType.startsWith("deal.")) return "deal";
  if (subType.startsWith("ticket.")) return "ticket";
  if (subType.startsWith("email.")) return "email";
  return "unknown";
}

// Signature verification is NOT done here. HubSpot v3 (HMAC-SHA256 over method + decoded URI + body +
// timestamp, keyed with the app client secret, 5-minute window) is verified by the gateway's `hubspot-v3`
// webhook verifier BEFORE dispatch, so this module never reads the client secret.
// `normaliseWebhookBatch` below must only ever be called on a delivery the gateway has already verified.

/**
 * normaliseWebhookBatch — parse and normalise a verified HubSpot webhook body.
 *
 * HubSpot delivers an array of events; returns one NormalisedEvent per element.
 * The gateway has already verified the delivery; the caller passes the parsed JSON body.
 */
export function normaliseWebhookBatch(body: unknown): NormalisedEvent[] {
  const arr: unknown[] = Array.isArray(body) ? body : [body];
  return arr.map(item => normaliseOne(item as Record<string, unknown>));
}

/** An email address is stored trimmed and lower-cased, so an erasure that looks it up finds every copy. */
export function normaliseEmail(value: string): string {
  return value.trim().toLowerCase();
}

function normaliseOne(item: Record<string, unknown>): NormalisedEvent {
  const subTypeStr = String(item["subscriptionType"] ?? "");
  const subscriptionType: HubspotSubscriptionType = KNOWN_SUBSCRIPTION_TYPES.has(subTypeStr)
    ? (subTypeStr as HubspotSubscriptionType)
    : "unknown";

  return {
    subscriptionType,
    objectType: objectTypeFromSubscription(subTypeStr),
    eventId: Number(item["eventId"] ?? 0),
    subscriptionId: Number(item["subscriptionId"] ?? 0),
    portalId: Number(item["portalId"] ?? 0),
    occurredAtMs: Number(item["occurredAt"] ?? 0),
    objectId: Number(item["objectId"] ?? 0),
    propertyName: String(item["propertyName"] ?? ""),
    // The ledger's property_value and the contact row's email both come from here.
    propertyValue: String(item["propertyName"] ?? "") === "email" ? normaliseEmail(String(item["propertyValue"] ?? "")) : String(item["propertyValue"] ?? ""),
    changeSource: String(item["changeSource"] ?? ""),
    changeFlag: String(item["changeFlag"] ?? ""),
    attemptNumber: Number(item["attemptNumber"] ?? 0),
    payload: item,
    receivedAtMs: Date.now(),
  };
}

// ---------------------------------------------------------------------------
// Entity extractors — lightweight row shapes for materialised-view inserts
// ---------------------------------------------------------------------------

export type ContactRow = {
  portalId: number;
  objectId: number;
  email: string;
  firstName: string;
  lastName: string;
  phone: string;
  company: string;
  lifecycleStage: string;
  lastEventAtMs: number;
};

/**
 * extractContactRow — build a ContactRow from a contact event.
 *
 * HubSpot webhooks carry minimal property data (objectId + optional
 * propertyName/Value for propertyChange events). Full property hydration
 * happens via CRM v3 search on install backfill; here we capture what the
 * event delivers and populate sparse fields for partial upserts.
 */
export function extractContactRow(event: NormalisedEvent): ContactRow | null {
  if (event.objectType !== "contact") return null;
  return {
    portalId: event.portalId,
    objectId: event.objectId,
    email: event.propertyName === "email" ? normaliseEmail(event.propertyValue) : "",
    firstName: event.propertyName === "firstname" ? event.propertyValue : "",
    lastName: event.propertyName === "lastname" ? event.propertyValue : "",
    phone: event.propertyName === "phone" ? event.propertyValue : "",
    company: event.propertyName === "company" ? event.propertyValue : "",
    lifecycleStage: event.propertyName === "lifecyclestage" ? event.propertyValue : "",
    lastEventAtMs: event.receivedAtMs,
  };
}

export type CompanyRow = {
  portalId: number;
  objectId: number;
  name: string;
  domain: string;
  industry: string;
  city: string;
  country: string;
  lastEventAtMs: number;
};

export function extractCompanyRow(event: NormalisedEvent): CompanyRow | null {
  if (event.objectType !== "company") return null;
  return {
    portalId: event.portalId,
    objectId: event.objectId,
    name: event.propertyName === "name" ? event.propertyValue : "",
    domain: event.propertyName === "domain" ? event.propertyValue : "",
    industry: event.propertyName === "industry" ? event.propertyValue : "",
    city: event.propertyName === "city" ? event.propertyValue : "",
    country: event.propertyName === "country" ? event.propertyValue : "",
    lastEventAtMs: event.receivedAtMs,
  };
}

export type DealRow = {
  portalId: number;
  objectId: number;
  dealName: string;
  pipeline: string;
  dealStage: string;
  amount: number;
  closeDate: string; // ISO date YYYY-MM-DD
  isClosed: boolean;
  lastEventAtMs: number;
};

export function extractDealRow(event: NormalisedEvent): DealRow | null {
  if (event.objectType !== "deal") return null;
  const closeDate = event.propertyName === "closedate" ? event.propertyValue : "";
  const stageValue = event.propertyName === "dealstage" ? event.propertyValue : "";
  return {
    portalId: event.portalId,
    objectId: event.objectId,
    dealName: event.propertyName === "dealname" ? event.propertyValue : "",
    pipeline: event.propertyName === "pipeline" ? event.propertyValue : "",
    dealStage: stageValue,
    amount: event.propertyName === "amount" ? Number(event.propertyValue) || 0 : 0,
    closeDate,
    isClosed: stageValue === "closedwon" || stageValue === "closedlost",
    lastEventAtMs: event.receivedAtMs,
  };
}

export type TicketRow = {
  portalId: number;
  objectId: number;
  subject: string;
  status: string;
  pipeline: string;
  pipelineStage: string;
  ownerId: number | null;
  associatedDealId: number | null;
  priority: string;
  lastEventAtMs: number;
};

export function extractTicketRow(event: NormalisedEvent): TicketRow | null {
  if (event.objectType !== "ticket") return null;
  const ownerRaw = event.propertyName === "hubspot_owner_id" ? Number(event.propertyValue) : NaN;
  const dealRaw = event.propertyName === "hs_primary_associated_deal_id" ? Number(event.propertyValue) : NaN;
  return {
    portalId: event.portalId,
    objectId: event.objectId,
    subject: event.propertyName === "subject" ? event.propertyValue : "",
    status: event.propertyName === "hs_ticket_status" ? event.propertyValue : "",
    pipeline: event.propertyName === "hs_pipeline" ? event.propertyValue : "",
    pipelineStage: event.propertyName === "hs_pipeline_stage" ? event.propertyValue : "",
    ownerId: Number.isFinite(ownerRaw) ? ownerRaw : null,
    associatedDealId: Number.isFinite(dealRaw) ? dealRaw : null,
    priority: event.propertyName === "hs_ticket_priority" ? event.propertyValue : "",
    lastEventAtMs: event.receivedAtMs,
  };
}

export type EmailEventRow = {
  portalId: number;
  /** HubSpot recipient email property — populated when the webhook carries it. */
  recipient: string;
  /** `delivery` | `open` | `click` | `bounce` | `unsubscribe` */
  action: string;
  /** HubSpot email send ID (objectId on email.* webhooks). */
  emailSendId: number;
  occurredAtMs: number;
};

export function extractEmailEvent(event: NormalisedEvent): EmailEventRow | null {
  if (event.objectType !== "email") return null;
  const action = event.subscriptionType.startsWith("email.")
    ? event.subscriptionType.slice("email.".length)
    : "";
  const recipient = typeof event.payload["recipient"] === "string"
    ? String(event.payload["recipient"])
    : "";
  return {
    portalId: event.portalId,
    recipient,
    action,
    emailSendId: event.objectId,
    occurredAtMs: event.occurredAtMs,
  };
}

/**
 * deriveDealStageChanged — synthesize a `deal.stage_changed` event from a raw
 * `deal.propertyChange` where `propertyName === "dealstage"`. Returns `null`
 * for any other input. Dual-emitted alongside the raw event;
 * caller gates on `derived_deal_stage_changed_emission_enabled` feature flag.
 */
export function deriveDealStageChanged(event: NormalisedEvent): NormalisedEvent | null {
  if (event.subscriptionType !== "deal.propertyChange") return null;
  if (event.propertyName !== "dealstage") return null;
  // Synthesized event — same numeric eventId as the raw source; ledger
  // dedupe composite is (portalId, subscriptionId, eventId, subscriptionType)
  // so the derived row coexists with the raw deal.propertyChange row.
  return { ...event, subscriptionType: "deal.stage_changed" };
}
