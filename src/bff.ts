/**
 * k9o-hubspot: BFF handler for the Console iframe, `GET /sync/status`.
 *
 * It calls HubSpot nowhere. It reads this extension's own tables through the project tables client, and builds the
 * response field by field from an allowlist: the only `hubspot_sync_state` columns read are the portal id, the portal
 * domain, the last event id and time, and the install time. The event payload and property
 * values, and every contact, company, deal or ticket field are never selected, so none of them can leave here. Query
 * strings and bodies are never logged.
 *
 * The outbound routes (src/routes.ts) are separate: this handler never calls HubSpot.
 */
import type { BffHandler, BffNamespace } from "@k9o/extension-runtime";
import { createExtensionClient } from "@k9o/extension-runtime";

export const SYNC_STATUS_PATH = "/sync/status";

/** Rows read per page and pages read per count. Counts are exact up to PAGE_SIZE * MAX_PAGES rows per table. */
const PAGE_SIZE = 1000;
const MAX_PAGES = 10;

/** A HubSpot portal id is a positive integer; anything else is refused before a query is built. */
const PORTAL_ID = /^[1-9][0-9]{0,14}$/;

/** The slice of `k9o.tables` this handler reads (structural; the real client also returns a page cursor). */
export type BffTables = {
  query(
    tableName: string,
    filter?: Record<string, unknown>,
    opts?: {
      select?: string[];
      order?: Array<{ field: string; dir: "asc" | "desc" }>;
      limit?: number;
      cursor?: string;
    },
  ): Promise<{ rows: Array<Record<string, unknown>>; cursor?: string | null }>;
};

export type PerEventTypeView = { subscription_type: string; events_received: number; last_event_at?: number };

/** Times are unix seconds. Absent fields are omitted, not null. */
export type SyncStatusView = {
  hub_id: number;
  hub_domain: string;
  installed_at?: number;
  last_event_at?: number;
  last_event_id?: number;
  lag_seconds?: number;
  contact_count: number;
  company_count: number;
  deal_count: number;
  open_deal_count: number;
  ticket_count: number;
  per_event_type: PerEventTypeView[];
};

function reply(status: number, code: string, message: string) {
  return { status, body: { code, message } };
}

function firstQuery(v: string | string[] | undefined): string {
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" ? s.trim() : "";
}

function toMs(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const t = Date.parse(v);
    if (Number.isFinite(t)) return t;
  }
  return undefined;
}

function toInt(v: unknown): number | undefined {
  if (v === null || v === undefined || v === "") return undefined;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** Reads rows of one portal page by page, keeping only the selected columns, up to the page cap. */
async function scan(
  tables: BffTables,
  table: string,
  hubId: number,
  select: string[],
  extraFilter: Record<string, unknown> = {},
  order?: Array<{ field: string; dir: "asc" | "desc" }>,
): Promise<Array<Record<string, unknown>>> {
  const out: Array<Record<string, unknown>> = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await tables.query(table, { portal_id: hubId, ...extraFilter }, {
      select,
      limit: PAGE_SIZE,
      ...(order !== undefined ? { order } : {}),
      ...(cursor !== undefined ? { cursor } : {}),
    });
    // A gateway that ignores the filter must not count another portal's rows.
    for (const r of res.rows) if (toInt(r["portal_id"]) === hubId) out.push(r);
    if (res.cursor === undefined || res.cursor === null || res.cursor === "" || res.rows.length === 0) break;
    cursor = res.cursor;
  }
  return out;
}

/** Builds the view the Console page reads (`SyncStatusData`), from the portal's own rows only. */
export async function buildSyncStatus(tables: BffTables, hubId: number, nowMs: number): Promise<SyncStatusView | null> {
  const { rows } = await tables.query(
    "hubspot_sync_state",
    { portal_id: hubId },
    { select: ["portal_id", "hub_domain", "last_event_id", "last_event_received", "installed_at"], limit: 2 },
  );
  const state = rows.find((r) => toInt(r["portal_id"]) === hubId);
  if (state === undefined) return null;

  const [contacts, companies, deals, openDeals, tickets, events] = await Promise.all([
    scan(tables, "hubspot_contacts", hubId, ["portal_id"]),
    scan(tables, "hubspot_companies", hubId, ["portal_id"]),
    scan(tables, "hubspot_deals", hubId, ["portal_id"]),
    scan(tables, "hubspot_deals", hubId, ["portal_id", "is_closed"], { is_closed: false }),
    scan(tables, "hubspot_tickets", hubId, ["portal_id"]),
    scan(tables, "hubspot_events", hubId, ["portal_id", "subscription_type", "received_at"], {}, [{ field: "received_at", dir: "desc" }]),
  ]);

  const byType = new Map<string, { n: number; last?: number }>();
  for (const e of events) {
    const type = typeof e["subscription_type"] === "string" ? e["subscription_type"] : "";
    if (type === "") continue;
    const at = toMs(e["received_at"]);
    const cur = byType.get(type) ?? { n: 0 };
    cur.n += 1;
    if (at !== undefined && (cur.last === undefined || at > cur.last)) cur.last = at;
    byType.set(type, cur);
  }
  const per_event_type: PerEventTypeView[] = [...byType.entries()]
    .sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0]))
    .map(([subscription_type, v]) => ({
      subscription_type,
      events_received: v.n,
      ...(v.last !== undefined ? { last_event_at: Math.floor(v.last / 1000) } : {}),
    }));

  const lastMs = toMs(state["last_event_received"]);
  const installedMs = toMs(state["installed_at"]);
  const last_event_id = toInt(state["last_event_id"]);

  return {
    hub_id: hubId,
    hub_domain: typeof state["hub_domain"] === "string" ? state["hub_domain"] : "",
    ...(installedMs !== undefined ? { installed_at: Math.floor(installedMs / 1000) } : {}),
    ...(lastMs !== undefined ? { last_event_at: Math.floor(lastMs / 1000) } : {}),
    ...(last_event_id !== undefined ? { last_event_id } : {}),
    ...(lastMs !== undefined ? { lag_seconds: Math.max(0, Math.floor((nowMs - lastMs) / 1000)) } : {}),
    contact_count: contacts.length,
    company_count: companies.length,
    deal_count: deals.length,
    open_deal_count: openDeals.filter((r) => r["is_closed"] === false).length,
    ticket_count: tickets.length,
    per_event_type,
  };
}

export type BffDeps = {
  /** Builds the tables client for one dispatch from its `ctx.client`. */
  tablesFor: (ctx: Parameters<BffHandler>[1]) => BffTables;
  now?: () => number;
};

export function makeBffHandlers(deps: BffDeps): { status: BffHandler } {
  const status: BffHandler = async (req, ctx) => {
    const raw = firstQuery(req.query["hubId"]);
    if (raw === "") return reply(400, "invalid_request", "hubId is required.");
    if (!PORTAL_ID.test(raw)) return reply(400, "invalid_request", "hubId must be a HubSpot portal id (digits only).");
    const view = await buildSyncStatus(deps.tablesFor(ctx), Number(raw), (deps.now ?? Date.now)());
    if (view === null) return reply(404, "not_found", "No HubSpot portal with that id is connected.");
    return { status: 200, body: view };
  };
  return { status };
}

/** Registers the Console BFF handlers. The paths are exactly the manifest's declared external endpoints. */
export function registerBff(bff: BffNamespace, extensionSlug: string): void {
  const { status } = makeBffHandlers({
    tablesFor: (ctx) =>
      createExtensionClient({
        context: { ...ctx.client, extensionSlug: ctx.client.extensionSlug ?? extensionSlug },
      }).tables as unknown as BffTables,
  });
  bff.handle(SYNC_STATUS_PATH, status);
}
