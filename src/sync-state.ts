/**
 * k9o-hubspot — per-portal sync_state cursor helpers.
 *
 * Reads the `hubspot_sync_state` table (1 row per `hub_id`).
 * Stack-SDK exposes `hubspot.sync.state({ hubId })`; the row
 * carries the per-portal observability surface for "Per-portal sync
 * state observability".
 */

import type { ExtensionClient } from "@k9o/extension-runtime";

export type SyncStateRow = {
  portalId: number;
  hubDomain: string;
  lastEventId: number | null;
  lastEventReceivedMs: number | null;
  installedAtMs: number;
};

export type SyncStateRead = {
  hubId: number;
  hubDomain: string;
  /** Most recent HubSpot eventId materialised. */
  lastEventId: number | null;
  /** Receipt timestamp of the most recent event (unix ms). */
  lastEventReceivedMs: number | null;
  /** Seconds since the most recent event (lag indicator). */
  lagSeconds: number | null;
  installedAtMs: number;
};

/**
 * advanceCursor — bump `last_event_id` + `last_event_received` if the incoming
 * event eventId is newer than the persisted cursor. Idempotent — repeated calls
 * with the same eventId no-op.
 *
 * The dedupe composite is widened to include `subscriptionType`
 * so derived events (`deal.stage_changed`) coexist with raw rows.
 */
export function shouldAdvanceCursor(
  current: { lastEventId: number | null },
  incoming: { eventId: number },
): boolean {
  if (current.lastEventId === null) return true;
  return incoming.eventId > current.lastEventId;
}

/**
 * toSyncStateRead — convert a persisted row to the customer-facing read shape
 * with `lagSeconds` derived from `lastEventReceivedMs`.
 */
export function toSyncStateRead(row: SyncStateRow, nowMs: number = Date.now()): SyncStateRead {
  const lagSeconds = row.lastEventReceivedMs !== null
    ? Math.max(0, Math.floor((nowMs - row.lastEventReceivedMs) / 1000))
    : null;
  return {
    hubId: row.portalId,
    hubDomain: row.hubDomain,
    lastEventId: row.lastEventId,
    lastEventReceivedMs: row.lastEventReceivedMs,
    lagSeconds,
    installedAtMs: row.installedAtMs,
  };
}

/**
 * readSyncState — fetch the per-portal sync_state row via the platform
 * documents.read substrate. Returns `null` if no row is present yet
 * (pre-install or post-uninstall).
 */
export async function readSyncState(
  hubId: number,
  k9o: ExtensionClient,
): Promise<SyncStateRead | null> {
  const result = await k9o.documents
    .read("hubspot_sync_state", { eq: { portal_id: hubId }, limit: 1 })
    .catch(() => null);
  const rows = result?.data;
  if (!Array.isArray(rows) || rows.length === 0) return null;

  const data = rows[0] as Record<string, unknown>;
  const row: SyncStateRow = {
    portalId: Number(data["portal_id"] ?? hubId),
    hubDomain: String(data["hub_domain"] ?? ""),
    lastEventId: data["last_event_id"] !== null && data["last_event_id"] !== undefined
      ? Number(data["last_event_id"])
      : null,
    lastEventReceivedMs: data["last_event_received"] !== null && data["last_event_received"] !== undefined
      ? new Date(String(data["last_event_received"])).getTime()
      : null,
    installedAtMs: data["installed_at"] !== undefined
      ? new Date(String(data["installed_at"])).getTime()
      : Date.now(),
  };

  return toSyncStateRead(row);
}
