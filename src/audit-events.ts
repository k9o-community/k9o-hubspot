/**
 * k9o-hubspot: the audit event for an outbound call, content-free and best effort.
 *
 * One event after each call attempt: the route name and the status class (`2xx`, `4xx`, `5xx`, or `unsent` when core wrote
 * no request). Never a body, an address, a path, a property or any HubSpot answer. A failed or refused emit never
 * fails the call (the route swallows it).
 */
import type { ExtensionClient } from "@k9o/extension-runtime";
import type { AuditEvent } from "./routes.ts";

type AuditNamespace = ExtensionClient["audit"];

export const OUTBOUND_CALL_EVENT = "extension.hubspot.outbound_call";

/** The closed payload: exactly these keys, nothing else is copied from the event. */
export function outboundCallPayload(e: AuditEvent): Record<string, unknown> {
  return { route: e.route, status_class: e.statusClass };
}

export function emitOutboundCall(audit: AuditNamespace, e: AuditEvent): Promise<void> {
  return audit.emit(OUTBOUND_CALL_EVENT, outboundCallPayload(e));
}

/** The derived deal stage-change event of src/ingest.ts, which no route serves. */
export const HUBSPOT_AUDIT_EVENT = {
  DEAL_STAGE_CHANGED: "extension.hubspot.deal.stage_changed",
} as const;
