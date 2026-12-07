/**
 * k9o-hubspot: the derived-event step of webhook ingestion.
 *
 * Per event: derive the deal stage-change event and emit it to the audit ledger. Nothing here calls HubSpot, and nothing
 * is written to a collection (the manifest holds no `documents` grant). No route serves this code: the manifest declares no
 * `webhookIngress`, so it is not reachable until one is declared.
 */

import type { ExtensionClient } from "@k9o/extension-runtime";
import { type NormalisedEvent, deriveDealStageChanged } from "./webhook.ts";
import { HUBSPOT_AUDIT_EVENT } from "./audit-events.ts";

export type IngestEventOutcome = {
  eventId: number;
  objectType: NormalisedEvent["objectType"];
  derivedEmitted: boolean;
};

/** Derive and emit the audit event of one NormalisedEvent; persists nothing. `derivedDealStageEmissionEnabled` defaults to true. */
export async function ingestEvent(
  event: NormalisedEvent,
  k9o: ExtensionClient,
  flags: { derivedDealStageEmissionEnabled?: boolean } = {},
): Promise<IngestEventOutcome> {
  const derived = (flags.derivedDealStageEmissionEnabled ?? true) ? deriveDealStageChanged(event) : null;
  let derivedEmitted = false;
  if (derived) {
    await k9o.audit
      .emit(HUBSPOT_AUDIT_EVENT.DEAL_STAGE_CHANGED, {
        hub_id: derived.portalId,
        deal_id: derived.objectId,
        stage: derived.propertyValue,
        occurred_at_ms: derived.occurredAtMs,
      })
      .catch(() => {});
    derivedEmitted = true;
  }
  return { eventId: event.eventId, objectType: event.objectType, derivedEmitted };
}

/** Fan out `ingestEvent` across a verified webhook batch. */
export async function ingestBatch(
  events: ReadonlyArray<NormalisedEvent>,
  k9o: ExtensionClient,
  flags: { derivedDealStageEmissionEnabled?: boolean } = {},
): Promise<IngestEventOutcome[]> {
  return Promise.all(events.map((evt) => ingestEvent(evt, k9o, flags)));
}
