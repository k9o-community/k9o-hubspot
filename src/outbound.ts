/**
 * k9o-hubspot: the one HubSpot call behind each outbound route, and the checks every request passes first.
 *
 * The request goes out through the injected egress fetch (`credentials.send` on the `hubspot-api` role); core adds the
 * credential. Nothing here holds a secret or sets a credential header. The url strings are built against
 * https://api.hubapi.com only as the request url; the binding decides where the call really goes.
 *
 * One call per route, no retry. A HubSpot answer is read into a closed set of fields by the route; no HubSpot body or
 * text is passed on. Errors:
 *   - 429, or 503                                   -> 503 HUBSPOT_API_RATE_LIMITED
 *   - 404                                           -> 404 HUBSPOT_ENTITY_NOT_FOUND
 *   - 400                                           -> 400 K9O_VALIDATION_ERROR, fixed text
 *   - anything else not 2xx (401, 403, 410, 5xx)    -> 502 K9O_UPSTREAM_UNAVAILABLE, with the status only
 *   - the role is not bound (core refuses the send) -> 409 K9O_STATE_CONFLICT, reason credential_not_bound
 */
import type { EgressFetch } from "./credentials.ts";
import { HUBSPOT_ERROR_CODE, HUBSPOT_ERROR_HTTP_STATUS } from "./errors.ts";

export const HUBSPOT_API = "https://api.hubapi.com";

/** A HubSpot record id: digits, no leading zero, up to 18. "." and ".." and a leading dot cannot match. */
export const ID_RE = /^[1-9][0-9]{0,17}$/;
/** One plain address: no display name, no list. */
export const EMAIL_RE = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}$/;
const PHONE_RE = /^[0-9+() .-]*$/;
const PROP_KEY_RE = /^[A-Za-z0-9_]{1,64}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** The caps. HubSpot's own caps are not verified from code; these are ours. */
export const CAPS = {
  email: 254,
  name: 100,
  company: 255,
  phone: 40,
  dealstage: 100,
  amountMax: 1e12,
  propertyKeys: 20,
  propertyValue: 500,
} as const;

export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export type Fail = { ok: false; code: string; message: string };
export type Parsed<T> = { ok: true; value: T } | Fail;
const bad = (message: string): Fail => ({ ok: false, code: "INVALID_REQUEST_BODY", message });

export function id(raw: unknown, what: string): Parsed<string> {
  if (typeof raw !== "string" || !ID_RE.test(raw)) return bad(`${what} must be a whole number of 1 to 18 digits that does not start with 0`);
  return { ok: true, value: raw };
}

export function address(raw: unknown, key: string): Parsed<string> {
  if (typeof raw !== "string" || raw.length > CAPS.email || !EMAIL_RE.test(raw)) return bad(`${key} must be one plain email address of at most ${CAPS.email} characters`);
  return { ok: true, value: raw };
}

/** An optional text field: absent is fine, present must be a string of 1 to `max` characters. */
export function optText(b: Record<string, unknown>, key: string, max: number, re?: RegExp): Parsed<string | undefined> {
  const v = b[key];
  if (v === undefined) return { ok: true, value: undefined };
  if (typeof v !== "string" || v.trim() === "" || [...v].length > max || (re !== undefined && !re.test(v))) return bad(`${key} must be a string of 1 to ${max} characters`);
  return { ok: true, value: v };
}

export function optPhone(b: Record<string, unknown>): Parsed<string | undefined> {
  return optText(b, "phone", CAPS.phone, PHONE_RE);
}

/** `amount`: a finite number from 0 to 1e12. */
export function optAmount(b: Record<string, unknown>): Parsed<number | undefined> {
  const v = b["amount"];
  if (v === undefined) return { ok: true, value: undefined };
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > CAPS.amountMax) return bad("amount must be a number from 0 to 1000000000000");
  return { ok: true, value: v };
}

/** `closedate`: an ISO 8601 date-time. */
export function optDateTime(b: Record<string, unknown>, key: string): Parsed<string | undefined> {
  const v = b[key];
  if (v === undefined) return { ok: true, value: undefined };
  if (typeof v !== "string" || !ISO_RE.test(v) || Number.isNaN(Date.parse(v))) return bad(`${key} must be an ISO 8601 date and time`);
  return { ok: true, value: v };
}

export function emailId(raw: unknown): Parsed<number> {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1) return bad("email_id must be a positive whole number");
  return { ok: true, value: raw };
}

/** `contact_properties` or `custom_properties`: at most 20 entries, keys of letters, digits and underscore, string values of 1 to 500 characters. */
export function propertyMap(raw: unknown, key: string): Parsed<Record<string, string> | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };
  if (!isObj(raw)) return bad(`${key} must be an object of string values`);
  const keys = Object.keys(raw);
  if (keys.length > CAPS.propertyKeys) return bad(`${key} holds at most ${CAPS.propertyKeys} entries`);
  const entries: Array<[string, string]> = [];
  for (const k of keys) {
    const v = raw[k];
    if (k === "__proto__" || !PROP_KEY_RE.test(k)) return bad(`a ${key} name must be 1 to 64 characters of letters, digits or underscore`);
    if (typeof v !== "string" || v === "" || [...v].length > CAPS.propertyValue) return bad(`each ${key} value must be a string of 1 to ${CAPS.propertyValue} characters`);
    entries.push([k, v]);
  }
  return { ok: true, value: Object.fromEntries(entries) };
}

export function enc(segment: string): string {
  return encodeURIComponent(segment);
}

export type RouteError = { status: number; code: string; message: string; context?: Record<string, unknown> };

/** What a call came to: the parsed 2xx answer, or the error to give back. `statusClass` is for the audit event. */
export type CallResult =
  | { ok: true; status: number; json: Record<string, unknown>; statusClass: string }
  | { ok: false; error: RouteError; statusClass: string };

const classOf = (status: number): string => `${Math.floor(status / 100)}xx`;

/** Whether a thrown send error is core saying the role has no credential bound to this install. */
export function isNotBound(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  return (e as { code?: unknown }).code === "K9O_CREDENTIAL_ROLE_UNBOUND";
}

export async function callHubspot(
  fetch: EgressFetch,
  method: "POST" | "PATCH",
  path: string,
  body?: Record<string, unknown>,
): Promise<CallResult> {
  let res: Response;
  try {
    res = await fetch(`${HUBSPOT_API}${path}`, {
      method,
      headers: { accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (e) {
    if (isNotBound(e)) {
      return { ok: false, statusClass: "unsent", error: { status: 409, code: "K9O_STATE_CONFLICT", message: "No HubSpot credential is bound to this install. Nothing was sent.", context: { reason: "credential_not_bound" } } };
    }
    // Never echo what was thrown: it could hold a body or an address.
    return { ok: false, statusClass: "unsent", error: { status: 502, code: "K9O_UPSTREAM_UNAVAILABLE", message: "HubSpot could not be reached." } };
  }

  const status = res.status;
  const cls = classOf(status);
  const fail = (e: RouteError): CallResult => ({ ok: false, statusClass: cls, error: e });
  const coded = (code: keyof typeof HUBSPOT_ERROR_HTTP_STATUS, message: string): CallResult =>
    fail({ status: HUBSPOT_ERROR_HTTP_STATUS[code], code, message });

  if (status === 429 || status === 503) return coded(HUBSPOT_ERROR_CODE.API_RATE_LIMITED, "HubSpot's rate limit was reached.");
  if (status === 404) return coded(HUBSPOT_ERROR_CODE.ENTITY_NOT_FOUND, "The record was not found.");
  if (status === 400) return fail({ status: 400, code: "K9O_VALIDATION_ERROR", message: "HubSpot refused the request." });
  if (status < 200 || status > 299) {
    return fail({ status: 502, code: "K9O_UPSTREAM_UNAVAILABLE", message: "HubSpot answered with an error.", context: { status } });
  }
  if (status === 204) return { ok: true, status, json: {}, statusClass: "2xx" };
  try {
    const parsed: unknown = await res.json();
    if (isObj(parsed)) return { ok: true, status, json: parsed, statusClass: "2xx" };
  } catch {
    // fall through
  }
  return { ok: false, statusClass: "2xx", error: { status: 502, code: "K9O_UPSTREAM_UNAVAILABLE", message: "HubSpot's answer could not be read.", context: { status } } };
}

// ---- the allowlists: what each answer carries back -------------------------------------------------------------------------

const digits = (v: unknown): string | null => (typeof v === "string" && ID_RE.test(v) ? v : typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? String(v) : null);
const time = (v: unknown): string | null => (typeof v === "string" && ISO_RE.test(v) ? v : null);
const stage = (v: unknown): string | null => (typeof v === "string" && /^[A-Za-z0-9_ .:-]{1,100}$/.test(v) ? v : null);
const statusId = (v: unknown): string | null => (typeof v === "string" && /^[A-Za-z0-9-]{1,100}$/.test(v) ? v : null);

export const allow = {
  contact: (j: Record<string, unknown>) => ({ id: digits(j["id"]), created_at: time(j["createdAt"]) }),
  deal: (j: Record<string, unknown>) => ({ id: digits(j["id"]), updated_at: time(j["updatedAt"]), dealstage: stage(isObj(j["properties"]) ? j["properties"]["dealstage"] : undefined) }),
  email: (j: Record<string, unknown>) => ({ status_id: statusId(j["statusId"]) }),
};
