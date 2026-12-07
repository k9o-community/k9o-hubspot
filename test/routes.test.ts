/**
 * k9o-hubspot: the outbound routes, through the real `k9o.bff` namespace (what the invoke server dispatches a `bff` frame into).
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createExtensionClient, type BffRequest, type DispatchContext } from "@k9o/extension-runtime";
import { manifest } from "../manifest.ts";
import { registerBff } from "../src/bff.ts";
import { credentialsFetch } from "../src/credentials.ts";
import { outboundCallPayload } from "../src/audit-events.ts";
import { ROUTES, registerRoutes, type AuditEvent, type RouteDeps } from "../src/routes.ts";
import { parseSettings, type InstallSettings } from "../src/settings.ts";

const NOW = Date.parse("2026-11-25T12:00:30.000Z");
const BUCKET = Math.floor(NOW / 60_000);
const ctx: DispatchContext = { kind: "bff", client: {} };
const ADMIN = { sub: "usr_1", roles: ["PROJECT_ADMIN"], org_id: "o", project_id: "p", request_id: "r" };
const ON: InstallSettings = { outboundApiRateLimitPerMinute: 100, emailSendOutboundEnabled: true };
const OFF: InstallSettings = { outboundApiRateLimitPerMinute: 100, emailSendOutboundEnabled: false };

type Sent = { url: string; init: { method: string; headers?: Record<string, string>; body?: string } };
const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

class KErr extends Error {
  constructor(readonly code: string, readonly context: Record<string, unknown> = {}) {
    super(code);
  }
}

function fakeTables(opts: { failQuery?: boolean; failUpsert?: boolean } = {}) {
  const store = new Map<number, number>();
  const log: string[] = [];
  return {
    store,
    log,
    tables: {
      async query(_t: string, f?: Record<string, unknown>) {
        log.push("query");
        if (opts.failQuery) throw new Error("db down");
        const b = Number(f?.["minute_bucket"]);
        return { rows: store.has(b) ? [{ minute_bucket: b, count: store.get(b) }] : [] };
      },
      async upsert(_t: string, row: Record<string, unknown>) {
        log.push("upsert");
        if (opts.failUpsert) throw new Error("db down");
        store.set(Number(row["minute_bucket"]), Number(row["count"]));
        return { rowCount: 1 };
      },
      async delete(_t: string, f: Record<string, unknown>) {
        log.push("delete");
        store.delete(Number(f["minute_bucket"]));
        return {};
      },
    },
  };
}

function mount(
  answers: Array<Response | Error> = [json(200, {})],
  o: { settings?: InstallSettings | undefined; tables?: ReturnType<typeof fakeTables>; audit?: (e: AuditEvent) => Promise<void> } = {},
) {
  const sent: Sent[] = [];
  let i = 0;
  const fetch = async (url: string, init: Sent["init"]): Promise<Response> => {
    sent.push({ url, init });
    const a = answers[Math.min(i++, answers.length - 1)]!;
    if (a instanceof Error) throw a;
    return a.clone();
  };
  const t = o.tables ?? fakeTables();
  const audits: AuditEvent[] = [];
  const settings = "settings" in o ? o.settings : ON;
  const deps: RouteDeps = { fetch, tables: t.tables, settings: { read: async () => settings }, nowMs: () => NOW, audit: o.audit ?? (async (e) => void audits.push(e)) };
  const bff = createExtensionClient({ context: { pluginToken: "t", baseUrl: "http://127.0.0.1:0", projectId: "p", projectSlug: "p" } }).bff;
  registerRoutes(bff, ROUTES, () => deps);
  return { bff, sent, deps, t, audits };
}
type M = ReturnType<typeof mount>;

async function call(m: M, method: string, path: string, body: unknown = null, opts: { params?: Record<string, string>; operator?: BffRequest["operator"] | null } = {}) {
  const operator = opts.operator === undefined ? ADMIN : opts.operator;
  const req: BffRequest = { path, params: opts.params ?? {}, method, query: {}, headers: {}, body, ...(operator !== null ? { operator } : {}) };
  return m.bff.dispatch(req, ctx);
}
const errCode = (r: { body?: unknown }): string => (r.body as { error: { code: string } }).error.code;

const CONTACT = { id: "101", createdAt: "2026-11-25T10:00:00.000Z", properties: { email: "SECRET@x.example" } };
const DEAL = { id: "202", updatedAt: "2026-11-25T10:00:00.000Z", properties: { dealstage: "closedwon", dealname: "SECRET DEAL" } };

type Case = { name: string; path: string; params?: Record<string, string>; body: Record<string, unknown>; hs: Response; url: string; hsMethod: string; hsBody?: unknown; status: number; answer: unknown };
const CASES: Case[] = [
  {
    name: "contacts.create", path: "/contacts", body: { email: "a@b.example", firstname: "Ada", lastname: "L", company: "Acme", phone: "+44 (0) 20-1234" },
    hs: json(201, CONTACT), url: "https://api.hubapi.com/crm/v3/objects/contacts", hsMethod: "POST",
    hsBody: { properties: { email: "a@b.example", firstname: "Ada", lastname: "L", company: "Acme", phone: "+44 (0) 20-1234" } }, status: 201,
    answer: { id: "101", created_at: "2026-11-25T10:00:00.000Z" },
  },
  {
    name: "deals.update", path: "/deals/:deal_id/update", params: { deal_id: "202" }, body: { dealstage: "closedwon", amount: 1500.5, closedate: "2026-12-01T00:00:00Z" },
    hs: json(200, DEAL), url: "https://api.hubapi.com/crm/v3/objects/deals/202", hsMethod: "PATCH",
    hsBody: { properties: { dealstage: "closedwon", amount: 1500.5, closedate: "2026-12-01T00:00:00Z" } }, status: 200,
    answer: { id: "202", updated_at: "2026-11-25T10:00:00.000Z", dealstage: "closedwon" },
  },
  {
    name: "email.send", path: "/email/send", body: { email_id: 77, to: "a@b.example", contact_properties: { first: "Ada" }, custom_properties: { code: "X1" } },
    hs: json(200, { statusId: "abc-123", requestedAt: "2026-11-25T10:00:00Z", status: "PENDING" }), url: "https://api.hubapi.com/marketing/transactional/2026-09/single-email/send", hsMethod: "POST",
    hsBody: { emailId: 77, message: { to: "a@b.example", cc: [], bcc: [], replyTo: [] }, contactProperties: { first: "Ada" }, customProperties: { code: "X1" } }, status: 200,
    answer: { status_id: "abc-123" },
  },
];
const run = (m: M, c: Case, over: Record<string, unknown> = {}) => call(m, "POST", c.path, { ...c.body, ...over }, { params: c.params ?? {} });

describe("the declared routes, openapi and the route table are one list", () => {
  const eps = (manifest.external_endpoints ?? []) as unknown as Array<{ method: string; path: string; auth: string; min_role?: string }>;
  const table = ROUTES.map((r) => `${r.method} ${r.path}`).sort();

  test("the manifest's endpoints are the status route plus exactly the ROUTES table", () => {
    expect(eps.map((e) => `${e.method} ${e.path}`).sort()).toEqual(["GET /sync/status", ...table].sort());
    expect(table).toEqual(["POST /contacts", "POST /deals/:deal_id/update", "POST /email/send"].sort());
  });

  test("openapi.yaml documents the same operations", () => {
    const text = readFileSync(new URL("../openapi.yaml", import.meta.url), "utf8");
    const ops: string[] = [];
    let path = "";
    for (const line of text.split("\n")) {
      const p = /^ {2}(\/[^:]*):\s*$/.exec(line);
      if (p) path = p[1]!.replace(/\{(\w+)\}/g, ":$1");
      const m = /^ {4}(get|post|put|patch|delete):\s*$/.exec(line);
      if (m && path !== "") ops.push(`${m[1]!.toUpperCase()} ${path}`);
    }
    expect(ops.sort()).toEqual([...table, "GET /sync/status"].sort());
  });

  test("openapi servers use {orgSlug}.{apiHost} with placeholder defaults and no real host", () => {
    const text = readFileSync(new URL("../openapi.yaml", import.meta.url), "utf8");
    expect(text).toContain('url: "https://{orgSlug}.{apiHost}/@{projectSlug}/extensions/hubspot/v1"');
    expect(text).toContain('default: "my-org"');
    expect(text).toContain('default: "api-host"');
    expect(text).toContain('default: "my-project"');
    expect(text).not.toMatch(/k9o\.io|kilimanjaro\.(io|com)|api\.k9o/);
  });

  test("the outbound routes are operator-jwt and PROJECT_ADMIN, on no webhook path", () => {
    for (const r of ROUTES) {
      const e = eps.find((x) => x.method === r.method && x.path === r.path);
      expect([r.path, e?.auth, e?.min_role]).toEqual([r.path, "operator-jwt", "PROJECT_ADMIN"]);
      expect(r.path.startsWith("/webhooks")).toBe(false);
    }
    expect(eps.find((e) => e.path === "/sync/status")?.min_role).toBe("PROJECT_VIEWER");
  });

  test("no verify route and no sender route is declared", () => {
    expect(eps.some((e) => /verify|sender/.test(e.path))).toBe(false);
  });

  test("the bff registers exactly the declared paths", () => {
    const bff = createExtensionClient({ context: { pluginToken: "t", baseUrl: "http://127.0.0.1:0", projectId: "p", projectSlug: "p" } }).bff;
    registerBff(bff, "hubspot");
    registerRoutes(bff, ROUTES, () => mount().deps);
    expect([...bff.registeredPaths()].sort()).toEqual([...new Set(eps.map((e) => e.path))].sort());
  });

  test("the function registers the status route and the outbound routes with the production wiring, and no webhook path", () => {
    const main = readFileSync(new URL("../function/main.ts", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(main).toContain("registerBff(");
    expect(main).toMatch(/registerRoutes\(\s*registry\.bff,\s*ROUTES,\s*makeDepsFor\(/);
    expect(main).not.toMatch(/webhookIngress\.handle/);
  });

  test("the version is 1.8.2 in the manifest, package.json and openapi", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(manifest.version).toBe("1.8.2");
    expect(pkg.version).toBe("1.8.2");
    expect(readFileSync(new URL("../openapi.yaml", import.meta.url), "utf8")).toContain('version: "1.8.2"');
  });
});

describe("every route needs an operator with an admin role", () => {
  test("no operator is 401, an operator without the role is 403; nothing is sent or counted", async () => {
    for (const c of CASES) {
      const m = mount();
      const anon = await call(m, "POST", c.path, c.body, { params: c.params ?? {}, operator: null });
      expect([c.name, anon.status, errCode(anon)]).toEqual([c.name, 401, "OPERATOR_REQUIRED"]);
      for (const roles of [[], ["PROJECT_VIEWER"], ["PROJECT_MEMBER", "PROJECT_EDITOR"]]) {
        const low = await call(m, "POST", c.path, c.body, { params: c.params ?? {}, operator: { ...ADMIN, roles } });
        expect([c.name, low.status, errCode(low)]).toEqual([c.name, 403, "FORBIDDEN"]);
      }
      expect(m.sent.length).toBe(0);
      expect(m.t.log.length).toBe(0);
    }
  });

  test("PROJECT_ADMIN, ORG_ADMIN and ORG_OWNER pass the check", async () => {
    for (const roles of [["PROJECT_ADMIN"], ["ORG_ADMIN"], ["ORG_OWNER"]]) {
      const m = mount([json(201, CONTACT)]);
      expect((await call(m, "POST", "/contacts", { email: "a@b.example" }, { operator: { ...ADMIN, roles } })).status).toBe(201);
    }
  });

  test("a method a path does not serve is 405", async () => {
    expect((await call(mount(), "GET", "/contacts")).status).toBe(405);
  });

  test("a body over 1 MiB is 413 before anything is sent", async () => {
    const m = mount();
    const r = await call(m, "POST", "/contacts", { email: "a@b.example", company: "x".repeat(1024 * 1024 + 1) });
    expect([r.status, errCode(r)]).toEqual([413, "REQUEST_TOO_LARGE"]);
    expect(m.sent.length).toBe(0);
  });
});

describe("one HubSpot call per route: exact method, path and body; answered from the allowlist", () => {
  for (const c of CASES) {
    test(c.name, async () => {
      const m = mount([c.hs]);
      const r = await run(m, c);
      expect(r.status).toBe(c.status);
      expect(r.body).toEqual(c.answer);
      expect(m.sent.length).toBe(1);
      expect(m.sent[0]?.url).toBe(c.url);
      expect(m.sent[0]?.init.method).toBe(c.hsMethod);
      expect(Object.keys(m.sent[0]?.init.headers ?? {}).map((k) => k.toLowerCase())).not.toContain("authorization");
      if (c.hsBody !== undefined) expect(JSON.parse(m.sent[0]?.init.body ?? "null")).toEqual(c.hsBody);
      else expect(m.sent[0]?.init.body).toBeUndefined();
      expect(JSON.stringify(r.body)).not.toMatch(/SECRET|requestedAt|PENDING|dealname/);
      expect(m.audits).toEqual([{ route: c.name, statusClass: "2xx" }]);
    });
  }

  test("a HubSpot field in an unexpected form comes back as null, never as HubSpot's value", async () => {
    const r = await call(mount([json(201, { id: "<script>", createdAt: "yesterday" })]), "POST", "/contacts", { email: "a@b.example" });
    expect(r.body).toEqual({ id: null, created_at: null });
    const d = await call(mount([json(200, { id: 5, updatedAt: "x", properties: { dealstage: "<b>" } })]), "POST", "/deals/:deal_id/update", { dealstage: "s" }, { params: { deal_id: "5" } });
    expect(d.body).toEqual({ id: "5", updated_at: null, dealstage: null });
  });

  test("body fields outside the list are ignored and never sent: from, cc, bcc, host, url, properties, settings", async () => {
    const extra = {
      from: "boss@x.example", cc: ["c@x.example"], bcc: ["d@x.example"], host: "evil.example", url: "https://evil.example/x", hubspotOwnerId: "1",
      properties: { lifecyclestage: "customer" }, owner: "1", email_send_outbound_enabled: true, outbound_api_rate_limit_per_minute: -1,
      message: { from: "x@y.example", cc: ["e@x.example"] },
    };
    for (const c of CASES) {
      const m = mount([c.hs]);
      const r = await run(m, c, extra);
      expect([c.name, r.status]).toEqual([c.name, c.status]);
      expect(m.sent.length).toBe(1);
      expect(m.sent[0]!.url).toBe(c.url);
      expect(m.sent[0]!.url.includes("evil")).toBe(false);
      expect(JSON.parse(m.sent[0]!.init.body ?? "null")).toEqual(c.hsBody ?? null);
      const sentBody = m.sent[0]!.init.body ?? "";
      for (const w of ["boss@x", "c@x.example", "d@x.example", "evil", "lifecyclestage", "email_send_outbound", "\"from\""]) expect([c.name, w, sentBody.includes(w)]).toEqual([c.name, w, false]);
    }
  });
});

describe("request checks", () => {
  const bad = async (path: string, body: unknown, params: Record<string, string> = {}, answer: Response = json(201, CONTACT)) => {
    const m = mount([answer]);
    const r = await call(m, "POST", path, body, { params });
    return { r, m };
  };
  const refused = (x: { r: { status?: number }; m: M }) => expect([x.r.status, x.m.sent.length, x.m.t.log.length]).toEqual([400, 0, 0]);

  test("contacts: email pattern and caps; no other property key is accepted", async () => {
    for (const email of ["", "a", "a@", "@b.example", "Ada <a@b.example>", "a@b.example, c@d.example", "a b@c.example", `${"x".repeat(65)}@b.example`, `a@${"x".repeat(256)}`, 5, null, ["a@b.example"]]) {
      refused(await bad("/contacts", { email }));
    }
    for (const extra of [{ firstname: "" }, { firstname: "x".repeat(101) }, { lastname: 4 }, { company: "x".repeat(256) }, { phone: "call me" }, { phone: "1".repeat(41) }]) {
      refused(await bad("/contacts", { email: "a@b.example", ...extra }));
    }
    refused(await bad("/contacts", null));
    expect((await bad("/contacts", { email: "a@b.example", firstname: "x".repeat(100), company: "y".repeat(255), phone: "1".repeat(40) })).r.status).toBe(201);
  });

  test("deals: id pattern, at least one field, amount 0 to 1e12, ISO close date", async () => {
    for (const dealId of ["", "0", "01", "-1", "1.5", "abc", "1".repeat(19), ".", "..", ".5", "../x", "1/2", "%2e%2e"]) {
      refused(await bad("/deals/:deal_id/update", { dealstage: "s" }, { deal_id: dealId }, json(200, DEAL)));
    }
    for (const body of [{}, { dealstage: "" }, { dealstage: "x".repeat(101) }, { amount: -1 }, { amount: 1e12 + 1 }, { amount: "5" }, { amount: Infinity }, { amount: null }, { closedate: "tomorrow" }, { closedate: "2026-13-45T00:00:00Z" }, { closedate: "2026-12-01" }, { closedate: 5 }, null]) {
      refused(await bad("/deals/:deal_id/update", body, { deal_id: "5" }, json(200, DEAL)));
    }
    for (const body of [{ amount: 0 }, { amount: 1e12 }, { closedate: "2026-12-01T10:00:00+01:00" }, { dealstage: "x".repeat(100) }]) {
      expect([JSON.stringify(body), (await bad("/deals/:deal_id/update", body, { deal_id: "5" }, json(200, DEAL))).r.status]).toEqual([JSON.stringify(body), 200]);
    }
  });

  test("email: email_id a positive integer, ONE address, property maps capped at 20 keys with safe names and 1 to 500 character strings", async () => {
    const ok = { email_id: 1, to: "a@b.example" };
    const keys = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, "v"]));
    for (const body of [
      {}, { ...ok, email_id: 0 }, { ...ok, email_id: 1.5 }, { ...ok, email_id: "7" }, { ...ok, email_id: -2 }, { email_id: 1 },
      { ...ok, to: ["a@b.example"] }, { ...ok, to: "a@b.example,c@d.example" }, { ...ok, to: "Ada <a@b.example>" },
      { ...ok, contact_properties: keys(21) }, { ...ok, custom_properties: keys(21) }, { ...ok, contact_properties: { "a b": "v" } }, { ...ok, contact_properties: { "": "v" } },
      { ...ok, contact_properties: { a: "" } }, { ...ok, custom_properties: { a: "x".repeat(501) } }, { ...ok, custom_properties: { a: 1 } }, { ...ok, custom_properties: { a: { b: "c" } } },
      { ...ok, contact_properties: ["x"] }, { ...ok, contact_properties: "x" }, { ...ok, contact_properties: { [`k${"x".repeat(64)}`]: "v" } },
    ]) refused(await bad("/email/send", body, {}, json(200, { statusId: "a" })));
    refused(await bad("/email/send", { ...ok, contact_properties: JSON.parse('{"__proto__":"x"}') }, {}, json(200, { statusId: "a" })));
    for (const body of [ok, { ...ok, contact_properties: keys(20), custom_properties: { a: "x".repeat(500) } }]) {
      expect((await bad("/email/send", body, {}, json(200, { statusId: "a" }))).r.status).toBe(200);
    }
  });

  test("a body that carries a host or a url changes nothing: the call goes to the fixed host and path", async () => {
    for (const c of CASES) {
      const m = mount([c.hs]);
      await run(m, c, { host: "evil.example", url: "https://evil.example", baseUrl: "https://evil.example", apiHost: "evil.example" });
      expect([c.name, m.sent[0]!.url]).toEqual([c.name, c.url]);
    }
  });
});

describe("the send route is off by default and cannot be turned on by a request", () => {
  const SENDS = CASES.filter((c) => c.name === "email.send");

  test("OFF refuses 403 K9O_FEATURE_DISABLED with zero fetches, zero counter operations and no audit event", async () => {
    for (const c of SENDS) {
      const m = mount([c.hs], { settings: OFF });
      const r = await run(m, c);
      expect([c.name, r.status, errCode(r)]).toEqual([c.name, 403, "K9O_FEATURE_DISABLED"]);
      expect(m.sent.length).toBe(0);
      expect(m.t.log.length).toBe(0);
      expect(m.audits.length).toBe(0);
    }
  });

  test("the setting turns the send on", async () => {
    const ok = mount([json(200, { statusId: "a" })], { settings: { ...OFF, emailSendOutboundEnabled: true } });
    expect((await run(ok, CASES[2]!)).status).toBe(200);
  });

  test("a setting that cannot be read refuses the same way, and so does a read that throws", async () => {
    for (const c of SENDS) {
      const m = mount([c.hs], { settings: undefined });
      const r = await run(m, c);
      expect([c.name, r.status, errCode(r)]).toEqual([c.name, 403, "K9O_FEATURE_DISABLED"]);
      expect(m.sent.length).toBe(0);
      const t = mount([c.hs]);
      t.deps.settings = { read: async () => { throw new Error("boom"); } };
      const bff = createExtensionClient({ context: { pluginToken: "t", baseUrl: "http://127.0.0.1:0", projectId: "p", projectSlug: "p" } }).bff;
      registerRoutes(bff, ROUTES, () => t.deps);
      const r2 = await bff.dispatch({ path: c.path, params: c.params ?? {}, method: "POST", query: {}, headers: {}, body: c.body, operator: ADMIN }, ctx);
      expect([c.name, r2.status, errCode(r2)]).toEqual([c.name, 403, "K9O_FEATURE_DISABLED"]);
      expect(t.sent.length).toBe(0);
    }
  });

  test("a request body can never turn a flag on or lift the ceiling", async () => {
    for (const c of SENDS) {
      const m = mount([c.hs], { settings: OFF });
      for (const extra of [{ email_send_outbound_enabled: true }, { emailSendOutboundEnabled: true }, { settings: { email_send_outbound_enabled: true } }]) {
        const r = await run(m, c, extra);
        expect([c.name, r.status, errCode(r)]).toEqual([c.name, 403, "K9O_FEATURE_DISABLED"]);
      }
      expect(m.sent.length).toBe(0);
    }
    const capped = mount([json(201, CONTACT)], { settings: { ...ON, outboundApiRateLimitPerMinute: 1 } });
    capped.t.store.set(BUCKET, 1);
    const r = await call(capped, "POST", "/contacts", { email: "a@b.example", outbound_api_rate_limit_per_minute: -1 });
    expect([r.status, errCode(r)]).toEqual([429, "K9O_RATE_LIMITED"]);
    expect(capped.sent.length).toBe(0);
  });

  test("the contacts and deals routes are not gated by the send settings", async () => {
    const m = mount([json(201, CONTACT)], { settings: OFF });
    expect((await call(m, "POST", "/contacts", { email: "a@b.example" })).status).toBe(201);
  });
});

describe("HubSpot answers and the error table", () => {
  const contact = { email: "a@b.example" };
  const SECRET = { message: "SECRET detail a@b.example" };

  test("429 and 503 are 503 HUBSPOT_API_RATE_LIMITED, with no Retry-After passed on", async () => {
    for (const status of [429, 503]) {
      const r = await call(mount([json(status, SECRET, { "retry-after": "9" })]), "POST", "/contacts", contact);
      expect([status, r.status, errCode(r)]).toEqual([status, 503, "HUBSPOT_API_RATE_LIMITED"]);
      expect(JSON.stringify(r)).not.toMatch(/SECRET|retry-after|Retry-After/);
    }
  });

  test("404 is 404 HUBSPOT_ENTITY_NOT_FOUND", async () => {
    const r = await call(mount([json(404, SECRET)]), "POST", "/deals/:deal_id/update", { dealstage: "s" }, { params: { deal_id: "5" } });
    expect([r.status, errCode(r)]).toEqual([404, "HUBSPOT_ENTITY_NOT_FOUND"]);
    expect(JSON.stringify(r.body)).not.toContain("SECRET");
  });

  test("a 403 is 502 with the status only: never HUBSPOT_PORTAL_SUSPENDED", async () => {
    for (const c of CASES) {
      const r = await run(mount([json(403, SECRET)]), c);
      expect([c.name, r.status, errCode(r)]).toEqual([c.name, 502, "K9O_UPSTREAM_UNAVAILABLE"]);
      expect((r.body as { error: { context: unknown } }).error.context).toEqual({ status: 403 });
      expect(JSON.stringify(r.body)).not.toMatch(/SECRET|SUSPENDED/);
    }
  });

  test("a 400 is 400 K9O_VALIDATION_ERROR with fixed text", async () => {
    const r = await call(mount([json(400, SECRET)]), "POST", "/contacts", contact);
    expect([r.status, errCode(r)]).toEqual([400, "K9O_VALIDATION_ERROR"]);
    expect(JSON.stringify(r.body)).not.toContain("SECRET");
  });

  test("401, 410, 5xx and other failures on the other routes are 502 with the status only, one attempt", async () => {
    for (const status of [401, 409, 410, 422, 500, 502, 504]) {
      const m = mount([json(status, SECRET)]);
      const r = await call(m, "POST", "/contacts", contact);
      expect([status, r.status, errCode(r)]).toEqual([status, 502, "K9O_UPSTREAM_UNAVAILABLE"]);
      expect(JSON.stringify(r.body)).not.toContain("SECRET");
      expect(m.sent.length).toBe(1);
    }
    const thrown = mount([new Error("socket SECRET")]);
    const r = await call(thrown, "POST", "/contacts", contact);
    expect([r.status, errCode(r)]).toEqual([502, "K9O_UPSTREAM_UNAVAILABLE"]);
    expect(JSON.stringify(r.body)).not.toContain("SECRET");
    expect(thrown.sent.length).toBe(1);
  });

  test("the send route: any 4xx but 400, 404 and 429, and 5xx, are 502", async () => {
    const wf = CASES[2]!;
    for (const status of [401, 402, 403, 405, 409, 410, 422, 500, 502]) {
      const r = await run(mount([json(status, SECRET)]), wf);
      expect([status, r.status, errCode(r)]).toEqual([status, 502, "K9O_UPSTREAM_UNAVAILABLE"]);
    }
    expect(errCode(await run(mount([json(404, SECRET)]), wf))).toBe("HUBSPOT_ENTITY_NOT_FOUND");
    expect(errCode(await run(mount([json(429, SECRET)]), wf))).toBe("HUBSPOT_API_RATE_LIMITED");
  });

  test("a 2xx answer that is not JSON is 502", async () => {
    expect((await call(mount([new Response("not json", { status: 200 })]), "POST", "/contacts", contact)).status).toBe(502);
  });

  test("any other core refusal, including an undeclared role, is an upstream failure, not the unbound answer", async () => {
    for (const code of ["K9O_CREDENTIAL_ROLE_UNDECLARED", "K9O_STATE_CONFLICT"]) {
      const r = await call(mount([new KErr(code, { reason: "credential_not_bound" })]), "POST", "/contacts", contact);
      expect([code, r.status, errCode(r)]).toEqual([code, 502, "K9O_UPSTREAM_UNAVAILABLE"]);
    }
  });

  test("an unbound role (core's K9O_CREDENTIAL_ROLE_UNBOUND) is 409 K9O_STATE_CONFLICT credential_not_bound, one attempt, no retry", async () => {
    for (const c of CASES) {
      const m = mount([new KErr("K9O_CREDENTIAL_ROLE_UNBOUND", { role: "hubspot-api" })]);
      const r = await run(m, c);
      expect([c.name, r.status, errCode(r)]).toEqual([c.name, 409, "K9O_STATE_CONFLICT"]);
      expect((r.body as { error: { context: unknown } }).error.context).toEqual({ reason: "credential_not_bound" });
      expect(m.sent.length).toBe(1);
      expect(m.audits[0]?.statusClass).toBe("unsent");
    }
  });

  test("through credentialsFetch: the role is hubspot-api, no credential header is added, and core's refusal reaches the route", async () => {
    const seen: Array<{ role: string; req: { method: string; url: string; headers?: Record<string, string> } }> = [];
    const m = mount();
    m.deps.fetch = credentialsFetch({
      send: async (role, req) => {
        seen.push({ role, req });
        throw new KErr("K9O_CREDENTIAL_ROLE_UNBOUND", { role: "hubspot-api" });
      },
    });
    const bff = createExtensionClient({ context: { pluginToken: "t", baseUrl: "http://127.0.0.1:0", projectId: "p", projectSlug: "p" } }).bff;
    registerRoutes(bff, ROUTES, () => m.deps);
    const r = await bff.dispatch({ path: "/contacts", params: {}, method: "POST", query: {}, headers: {}, body: contact, operator: ADMIN }, ctx);
    expect(r.status).toBe(409);
    expect(seen.length).toBe(1);
    expect(seen[0]?.role).toBe("hubspot-api");
    expect(Object.keys(seen[0]!.req.headers ?? {}).map((k) => k.toLowerCase())).not.toContain("authorization");
  });
});

describe("settings are read per call and fail closed", () => {
  test("settings that cannot be read refuse the non-send routes 503 settings_unavailable, with no call and no count", async () => {
    for (const c of CASES.filter((x) => x.name === "contacts.create" || x.name === "deals.update")) {
      const m = mount([c.hs], { settings: undefined });
      const r = await run(m, c);
      expect([c.name, r.status, errCode(r)]).toEqual([c.name, 503, "settings_unavailable"]);
      expect(m.sent.length).toBe(0);
      expect(m.t.log.length).toBe(0);
    }
  });

  test("parseSettings: a missing, mistyped or out-of-bounds value is unreadable, never a default", () => {
    const good = { outbound_api_rate_limit_per_minute: 100, email_send_outbound_enabled: false };
    expect(parseSettings(good)).toEqual({ outboundApiRateLimitPerMinute: 100, emailSendOutboundEnabled: false });
    expect(parseSettings({ ...good, outbound_api_rate_limit_per_minute: -1 })?.outboundApiRateLimitPerMinute).toBe(-1);
    for (const patch of [
      { outbound_api_rate_limit_per_minute: 0 }, { outbound_api_rate_limit_per_minute: -2 }, { outbound_api_rate_limit_per_minute: 1.5 }, { outbound_api_rate_limit_per_minute: "100" },
      { outbound_api_rate_limit_per_minute: 100001 }, { outbound_api_rate_limit_per_minute: undefined },
      { email_send_outbound_enabled: "true" }, { email_send_outbound_enabled: undefined },
    ]) expect([JSON.stringify(patch), parseSettings({ ...good, ...patch })]).toEqual([JSON.stringify(patch), undefined]);
  });
});

describe("the per-minute counter", () => {
  const contact = { email: "a@b.example" };

  test("each call is counted, and the ceiling refuses the next one with no HubSpot call", async () => {
    const t = fakeTables();
    const m = mount([json(201, CONTACT)], { settings: { ...ON, outboundApiRateLimitPerMinute: 2 }, tables: t });
    expect((await call(m, "POST", "/contacts", contact)).status).toBe(201);
    expect((await call(m, "POST", "/contacts", contact)).status).toBe(201);
    expect(t.store.get(BUCKET)).toBe(2);
    const over = await call(m, "POST", "/contacts", contact);
    expect([over.status, errCode(over)]).toEqual([429, "K9O_RATE_LIMITED"]);
    expect(m.sent.length).toBe(2);
    expect(t.store.get(BUCKET)).toBe(2);
  });

  test("all three routes share the one ceiling", async () => {
    const t = fakeTables();
    t.store.set(BUCKET, 100);
    for (const c of CASES) {
      const m = mount([c.hs], { tables: t });
      const r = await run(m, c);
      expect([c.name, r.status, errCode(r)]).toEqual([c.name, 429, "K9O_RATE_LIMITED"]);
      expect(m.sent.length).toBe(0);
    }
  });

  test("a new minute starts a new count", async () => {
    const t = fakeTables();
    t.store.set(BUCKET - 1, 100);
    const m = mount([json(201, CONTACT)], { tables: t });
    expect((await call(m, "POST", "/contacts", contact)).status).toBe(201);
    expect(t.store.get(BUCKET)).toBe(1);
    expect(t.store.has(BUCKET - 1)).toBe(false);
  });

  test("-1 means no ceiling and the counter is not touched", async () => {
    const t = fakeTables();
    const m = mount([json(201, CONTACT)], { settings: { ...ON, outboundApiRateLimitPerMinute: -1 }, tables: t });
    expect((await call(m, "POST", "/contacts", contact)).status).toBe(201);
    expect(t.log).toEqual([]);
  });

  test("a counter that cannot be read or written refuses the call (fail closed): 503, no HubSpot call", async () => {
    for (const fail of [{ failQuery: true }, { failUpsert: true }]) {
      const m = mount([json(201, CONTACT)], { tables: fakeTables(fail) });
      const r = await call(m, "POST", "/contacts", contact);
      expect([r.status, errCode(r)]).toEqual([503, "rate_counter_unavailable"]);
      expect(m.sent.length).toBe(0);
    }
  });

  test("a garbled stored count refuses the call", async () => {
    const t = fakeTables();
    (t.tables as { query: unknown }).query = async () => ({ rows: [{ minute_bucket: BUCKET, count: "lots" }] });
    const m = mount([json(201, CONTACT)], { tables: t });
    expect((await call(m, "POST", "/contacts", contact)).status).toBe(503);
    expect(m.sent.length).toBe(0);
  });

  test("a refused request (400) does not use up the budget", async () => {
    const t = fakeTables();
    const m = mount([json(201, CONTACT)], { tables: t });
    await call(m, "POST", "/contacts", {});
    expect(t.log).toEqual([]);
  });
});

describe("the outbound audit event and the logs never carry a path, an address or a body", () => {
  test("it carries the route and status class only", async () => {
    const m = mount([json(200, { statusId: "s1" })]);
    await call(m, "POST", "/email/send", { email_id: 9, to: "private.person@b.example" });
    expect(m.audits).toEqual([{ route: "email.send", statusClass: "2xx" }]);
    expect(JSON.stringify(m.audits)).not.toMatch(/private|b\.example|single-email/);
    expect(Object.keys(outboundCallPayload({ route: "x", statusClass: "2xx", ...{ path: "/p", email: "e@x.example", workflowId: "1" } } as AuditEvent)).sort()).toEqual(["route", "status_class"]);
  });

  test("the status class follows HubSpot's answer, and `unsent` when core wrote no request", async () => {
    const m = mount([json(404, {})]);
    await call(m, "POST", "/contacts", { email: "a@b.example" });
    expect(m.audits[0]?.statusClass).toBe("4xx");
  });

  test("an audit emit that rejects or throws never fails the call", async () => {
    for (const audit of [async () => { throw new Error("no route"); }, () => { throw new Error("sync"); }]) {
      const m = mount([json(201, CONTACT)], { audit: audit as never });
      expect((await call(m, "POST", "/contacts", { email: "a@b.example" })).status).toBe(201);
    }
  });

  test("no source file logs: no console call anywhere in src/ or function/ outside the Console page and dev server", () => {
    for (const f of ["../src/routes.ts", "../src/outbound.ts", "../src/audit-events.ts", "../src/credentials.ts", "../src/settings.ts", "../function/main.ts", "../function/wiring.ts", "../function/config-reader.ts"]) {
      expect([f, /console\.(log|info|warn|error|debug)/.test(readFileSync(new URL(f, import.meta.url), "utf8"))]).toEqual([f, false]);
    }
  });

  test("an error answer never carries the request path or the address", async () => {
    const r = await call(mount([json(404, {})]), "POST", "/email/send", { email_id: 9, to: "private.person@b.example" });
    expect(JSON.stringify(r.body)).not.toMatch(/private|b\.example|single-email/);
  });
});

describe("a path parameter that is absent", () => {
  test("deals.update is refused with 400 and sends nothing", async () => {
    const wrong: Array<Record<string, string>> = [{}, { dealId: "5" }];
    for (const params of wrong) {
      const m = mount();
      const r = await call(m, "POST", "/deals/:deal_id/update", { dealstage: "s" }, { params });
      expect([r.status, m.sent.length, m.t.log.length]).toEqual([400, 0, 0]);
    }
  });
});
