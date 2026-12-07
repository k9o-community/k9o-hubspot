import { describe, expect, test } from "bun:test";
import { createExtensionClient } from "@k9o/extension-runtime";
import { manifest } from "../manifest.ts";
import { SYNC_STATUS_PATH, makeBffHandlers, registerBff, type BffTables } from "../src/bff.ts";

const CTX = { client: { pluginToken: "tok_CANARY_plugin", baseUrl: "http://x", projectId: "p", projectSlug: "p" } } as never;
const NOW = Date.parse("2026-11-05T12:00:00Z");
const CANARY = "CANARY_SECRET";
const CANARY_ERR = "CANARY_VENDOR_ERROR_TEXT";

/** Equality filter plus `select`, like the real client. */
function stub(data: Record<string, Array<Record<string, unknown>>>, honourSelect = true) {
  const tables: BffTables = {
    async query(name, filter, opts) {
      let rows = (data[name] ?? []).filter((r) => Object.entries(filter ?? {}).every(([k, v]) => r[k] === v));
      if (honourSelect && opts?.select) rows = rows.map((r) => Object.fromEntries(opts.select!.map((k) => [k, r[k]])));
      return { rows, cursor: null };
    },
  };
  return tables;
}

const seed = () => ({
  hubspot_sync_state: [
    {
      portal_id: 111, hub_domain: "acme.example", access_token_expires_at: 1790000000,
      access_token: CANARY, refresh_token: CANARY, client_secret: CANARY,
      last_error: `${CANARY_ERR} vendor said: contact jane@customer.test`, error_message: CANARY_ERR, last_sync_error: CANARY_ERR,
      last_event_id: 900, last_event_received: "2026-11-05T11:50:00Z", installed_at: "2026-10-01T00:00:00Z",
    },
    { portal_id: 222, hub_domain: "other.example", last_event_id: 5, last_event_received: "2026-11-05T11:59:00Z", installed_at: "2026-10-02T00:00:00Z" },
  ],
  hubspot_contacts: [
    { portal_id: 111, object_id: 1, email: `${CANARY}@x.test`, phone: CANARY },
    { portal_id: 111, object_id: 2, email: "b@x.test" },
    { portal_id: 222, object_id: 9 },
  ],
  hubspot_companies: [{ portal_id: 111, object_id: 1, name: CANARY, domain: "co.test" }],
  hubspot_deals: [
    { portal_id: 111, object_id: 1, deal_name: CANARY, is_closed: false },
    { portal_id: 111, object_id: 2, deal_name: "d2", is_closed: true },
    { portal_id: 111, object_id: 3, deal_name: "d3", is_closed: false },
    { portal_id: 222, object_id: 4, is_closed: false },
  ],
  hubspot_tickets: [{ portal_id: 111, object_id: 1, subject: CANARY }],
  hubspot_events: [
    { portal_id: 111, event_id: 3, subscription_type: "deal.propertyChange", property_value: CANARY, payload: { secret: CANARY }, received_at: "2026-11-05T11:50:00Z" },
    { portal_id: 111, event_id: 2, subscription_type: "deal.propertyChange", property_value: CANARY, payload: { secret: CANARY }, received_at: "2026-11-04T10:00:00Z" },
    { portal_id: 111, event_id: 1, subscription_type: "contact.creation", payload: { secret: CANARY }, received_at: "2026-10-30T10:00:00Z" },
    { portal_id: 222, event_id: 9, subscription_type: "contact.creation", received_at: "2026-11-05T11:59:00Z" },
  ],
});

function setup(tables: BffTables = stub(seed())) {
  const h = makeBffHandlers({ tablesFor: () => tables, now: () => NOW });
  const req = (over: Record<string, unknown>) =>
    ({ path: SYNC_STATUS_PATH, params: {}, method: "GET", query: {}, headers: {}, body: null, ...over }) as never;
  return { h, req };
}

const sec = (iso: string) => Math.floor(Date.parse(iso) / 1000);

describe("sync status", () => {
  test("found: page shape, counts scoped to the portal", async () => {
    const { h, req } = setup();
    const r = await h.status(req({ query: { hubId: "111" } }), CTX);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      hub_id: 111,
      hub_domain: "acme.example",
      installed_at: sec("2026-10-01T00:00:00Z"),
      last_event_at: sec("2026-11-05T11:50:00Z"),
      last_event_id: 900,
      lag_seconds: 600,
      contact_count: 2,
      company_count: 1,
      deal_count: 3,
      open_deal_count: 2,
      ticket_count: 1,
      per_event_type: [
        { subscription_type: "deal.propertyChange", events_received: 2, last_event_at: sec("2026-11-05T11:50:00Z") },
        { subscription_type: "contact.creation", events_received: 1, last_event_at: sec("2026-10-30T10:00:00Z") },
      ],
    });
  });

  test("allowlist: a canary in token, secret, record and payload columns never appears in the response", async () => {
    const { h, req } = setup();
    const r = await h.status(req({ query: { hubId: "111" } }), CTX);
    const json = JSON.stringify(r.body);
    expect(json).not.toContain("CANARY");
    expect(json).not.toMatch(/access_token|refresh_token|client_secret|tok_|payload|email|phone/);
  });

  test("free-text error fields stored on the row never appear in the response, even when the gateway returns whole rows", async () => {
    for (const honour of [true, false]) {
      const { h, req } = setup(stub(seed(), honour));
      const json = JSON.stringify((await h.status(req({ query: { hubId: "111" } }), CTX)).body);
      expect(json).not.toContain("CANARY_VENDOR_ERROR_TEXT");
      expect(json).not.toContain("jane@customer.test");
      expect(json).not.toMatch(/error/i);
    }
  });

  test("allowlist holds even when the gateway ignores `select` and returns whole rows", async () => {
    const { h, req } = setup(stub(seed(), false));
    const r = await h.status(req({ query: { hubId: "111" } }), CTX);
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.body)).not.toContain("CANARY");
    expect(Object.keys(r.body as object).sort()).toEqual([
      "company_count", "contact_count", "deal_count", "hub_domain", "hub_id", "installed_at", "lag_seconds",
      "last_event_at", "last_event_id", "open_deal_count", "per_event_type", "ticket_count",
    ]);
  });

  test("the handler selects only allowlisted sync-state columns", async () => {
    const seen: string[][] = [];
    const inner = stub(seed());
    const spy: BffTables = { async query(n, f, o) { if (n === "hubspot_sync_state") seen.push(o?.select ?? ["*"]); return inner.query(n, f, o); } };
    const { h, req } = setup(spy);
    await h.status(req({ query: { hubId: "111" } }), CTX);
    expect(seen).toEqual([["portal_id", "hub_domain", "last_event_id", "last_event_received", "installed_at"]]);
  });

  test("a portal with no events yet omits the time fields", async () => {
    const data = seed();
    data.hubspot_sync_state = [{ portal_id: 333, hub_domain: "", last_event_id: null, last_event_received: null, installed_at: "2026-11-01T00:00:00Z" } as never];
    const { h, req } = setup(stub(data));
    const r = await h.status(req({ query: { hubId: "333" } }), CTX);
    const b = r.body as Record<string, unknown>;
    expect(r.status).toBe(200);
    expect("last_event_at" in b).toBe(false);
    expect("lag_seconds" in b).toBe(false);
    expect("last_event_id" in b).toBe(false);
    expect(b["per_event_type"]).toEqual([]);
    expect(b["contact_count"]).toBe(0);
  });

  test("unknown portal is 404", async () => {
    const { h, req } = setup();
    expect((await h.status(req({ query: { hubId: "999" } }), CTX)).status).toBe(404);
  });

  test("missing, blank or malformed id is 400 and makes no query", async () => {
    let queries = 0;
    const inner = stub(seed());
    const spy: BffTables = { async query(n, f, o) { queries++; return inner.query(n, f, o); } };
    const { h, req } = setup(spy);
    for (const q of [{}, { hubId: "  " }, { hubId: "abc" }, { hubId: "0" }, { hubId: "12 OR 1=1" }, { hubId: "-5" }, { hubId: "1".repeat(20) }]) {
      expect((await h.status(req({ query: q }), CTX)).status).toBe(400);
    }
    expect(queries).toBe(0);
  });

  test("a gateway that ignores the filter does not leak another portal's rows", async () => {
    const data = seed();
    const tables: BffTables = { async query(name) { return { rows: data[name as keyof typeof data] ?? [], cursor: null }; } };
    const { h, req } = setup(tables);
    const r = await h.status(req({ query: { hubId: "111" } }), CTX);
    const b = r.body as Record<string, unknown>;
    expect(b["contact_count"]).toBe(2);
    expect(b["open_deal_count"]).toBe(2);
    expect((b["per_event_type"] as unknown[]).length).toBe(2);
  });

  test("a portal id returned as a string (BIGINT) still matches", async () => {
    const data = seed();
    const rows = data.hubspot_sync_state.map((r) => ({ ...r, portal_id: String(r.portal_id) }));
    const tables: BffTables = { async query(name) { return { rows: name === "hubspot_sync_state" ? rows : [], cursor: null }; } };
    const { h, req } = setup(tables);
    expect((await h.status(req({ query: { hubId: "111" } }), CTX)).status).toBe(200);
  });
});

describe("registration", () => {
  test("registerBff registers the status route and only that; the outbound routes are registered by registerRoutes", () => {
    const bff = createExtensionClient({ context: { pluginToken: "t", baseUrl: "http://127.0.0.1:0", projectId: "p", projectSlug: "p" } }).bff;
    registerBff(bff, "hubspot");
    const declared = manifest.external_endpoints ?? [];
    expect([...bff.registeredPaths()]).toEqual([SYNC_STATUS_PATH]);
    expect(declared.map((e) => e.path)).toContain(SYNC_STATUS_PATH);
    for (const e of declared) expect(e.auth).toBe("operator-jwt");
  });
});
