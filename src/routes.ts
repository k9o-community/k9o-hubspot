/**
 * k9o-hubspot: the outbound routes. Each makes one HubSpot call through the platform's egress (`credentials.send` on the
 * `hubspot-api` role) and answers a closed set of fields. All are `operator-jwt` and `PROJECT_ADMIN`; the manifest declares
 * them and test/routes.test.ts pins the declared list, openapi.yaml and this table to one another.
 *
 *   POST /contacts    POST /deals/:deal_id/update    POST /email/send
 *
 * What a request can and cannot do:
 *   - the vendor path is built here from encoded segments and ids that match ^[1-9][0-9]{0,17}$ (so "." and ".." and a leading
 *     dot cannot be a segment); a request never names a host or a url;
 *   - the HubSpot body is built only from the fields each route lists; every other body field is ignored, including `from`,
 *     `cc`, `bcc`, `host`, `url` and a field named like an install setting: a setting comes only from the install's own settings;
 *   - the email send is off until its install setting is turned on; while off, or when the setting
 *     cannot be read, the call is refused before anything is sent or counted;
 *   - the per-minute ceiling is counted in `hubspot_rate_counters`; a counter that cannot be read or written refuses the call.
 *
 * The audit event after each call carries the route name and status class only; never a body, an address or a path.
 */
import type { BffNamespace, BffRequest, BffResponse, DispatchContext } from "@k9o/extension-runtime";
import type { EgressFetch } from "./credentials.ts";
import {
  CAPS, address, allow, callHubspot, emailId, enc, id, isObj, optAmount, optDateTime, optPhone, optText, propertyMap,
  type Parsed, type RouteError,
} from "./outbound.ts";
import type { SettingsReader } from "./settings.ts";

export type RateTables = {
  query(table: string, filter?: Record<string, unknown>, opts?: { limit?: number }): Promise<{ rows: Array<Record<string, unknown>> }>;
  upsert(table: string, row: Record<string, unknown>, opts?: { conflictTarget?: string[] }): Promise<{ rowCount: number }>;
  delete?(table: string, filter: Record<string, unknown>): Promise<unknown>;
};

/** The route name and the status class. Nothing else is ever put in an audit event. */
export type AuditEvent = { route: string; statusClass: string };

export type RouteDeps = {
  fetch: EgressFetch;
  tables: RateTables;
  settings: SettingsReader;
  nowMs?: () => number;
  /** Best effort: a rejection is swallowed. */
  audit?: (event: AuditEvent) => Promise<void>;
};
export type DepsFor = (ctx: DispatchContext) => RouteDeps | Promise<RouteDeps>;

export type Route = {
  method: "GET" | "POST";
  /** The declared path template, exactly as in the manifest. */
  path: string;
  run: (req: BffRequest, deps: RouteDeps) => Promise<BffResponse>;
};

/** The verified roles that may use these routes. The manifest says PROJECT_ADMIN and the host enforces it; the handler checks again and fails closed. */
export const ADMIN_ROLES: ReadonlySet<string> = new Set(["PROJECT_ADMIN", "ORG_ADMIN", "ORG_OWNER"]);
/** An operator's POST to the BFF carries at most 1 MiB. */
export const OPERATOR_BFF_MAX_BYTES = 1024 * 1024;

export const RATE_TABLE = "hubspot_rate_counters";

function failure(e: RouteError): BffResponse {
  return { status: e.status, body: { error: { code: e.code, message: e.message, ...(e.context !== undefined ? { context: e.context } : {}) } } };
}
const refuse = (status: number, code: string, message: string, context?: Record<string, unknown>): BffResponse => failure({ status, code, message, ...(context !== undefined ? { context } : {}) });

type Call = { method: "POST" | "PATCH"; path: string; body?: Record<string, unknown> };
type Plan = { call: Call; answer: (json: Record<string, unknown>) => unknown; okStatus: number };
type Gate = { setting: "email_send_outbound_enabled"; label: string };
type Spec = { name: string; gate?: Gate; plan: (req: BffRequest) => Parsed<Plan> };

function defined(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

function firstFailure(...ps: Array<Parsed<unknown>>): { ok: true } | Extract<Parsed<never>, { ok: false }> {
  for (const p of ps) if (!p.ok) return p;
  return { ok: true };
}

/** One more call in this minute, or the refusal. A counter that cannot be read or written refuses (fail closed). */
async function countCall(deps: RouteDeps, limit: number): Promise<BffResponse | undefined> {
  if (limit === -1) return undefined;
  const bucket = Math.floor((deps.nowMs ?? Date.now)() / 60_000);
  try {
    const { rows } = await deps.tables.query(RATE_TABLE, { minute_bucket: bucket }, { limit: 1 });
    const row = rows.find((r) => Number(r["minute_bucket"]) === bucket);
    const used = row === undefined ? 0 : Number(row["count"]);
    if (!Number.isInteger(used) || used < 0) return refuse(503, "rate_counter_unavailable", "The call counter could not be read. Nothing was sent.");
    if (used >= limit) return refuse(429, "K9O_RATE_LIMITED", "This install's per-minute limit for HubSpot calls is reached. Nothing was sent.");
    await deps.tables.upsert(RATE_TABLE, { minute_bucket: bucket, count: used + 1 }, { conflictTarget: ["minute_bucket"] });
  } catch {
    return refuse(503, "rate_counter_unavailable", "The call counter could not be read or written. Nothing was sent.");
  }
  // Housekeeping only: the minute before this one is no longer needed. A failure here changes nothing.
  try {
    await deps.tables.delete?.(RATE_TABLE, { minute_bucket: bucket - 1 });
  } catch {
    // ignored
  }
  return undefined;
}

async function runOutbound(spec: Spec, req: BffRequest, deps: RouteDeps): Promise<BffResponse> {
  const settings = await deps.settings.read().catch(() => undefined);
  if (spec.gate !== undefined) {
    const on = settings === undefined ? false : settings.emailSendOutboundEnabled;
    if (!on) return refuse(403, "K9O_FEATURE_DISABLED", `${spec.gate.label} is turned off for this install. Nothing was sent.`, { setting: spec.gate.setting });
  }
  if (settings === undefined) return refuse(503, "settings_unavailable", "The install settings could not be read. Nothing was sent.");

  const planned = spec.plan(req);
  if (!planned.ok) return refuse(400, planned.code, planned.message);
  const plan = planned.value;

  const limited = await countCall(deps, settings.outboundApiRateLimitPerMinute);
  if (limited !== undefined) return limited;

  const result = await callHubspot(deps.fetch, plan.call.method, plan.call.path, plan.call.body);
  try {
    await deps.audit?.({ route: spec.name, statusClass: result.statusClass });
  } catch {
    // Best effort: the audit's failure never fails the call.
  }
  if (!result.ok) return failure(result.error);
  return { status: plan.okStatus, body: plan.answer(result.json) };
}

const BAD_BODY = (): Parsed<never> => ({ ok: false, code: "INVALID_REQUEST_BODY", message: "a JSON object body is required" });

const SPECS: ReadonlyArray<{ method: "POST"; path: string; spec: Spec }> = [
  {
    method: "POST",
    path: "/contacts",
    spec: {
      name: "contacts.create",
      plan: (req) => {
        const b = req.body;
        if (!isObj(b)) return BAD_BODY();
        const email = address(b["email"], "email");
        const firstname = optText(b, "firstname", CAPS.name);
        const lastname = optText(b, "lastname", CAPS.name);
        const company = optText(b, "company", CAPS.company);
        const phone = optPhone(b);
        const badField = firstFailure(email, firstname, lastname, company, phone);
        if (!badField.ok) return badField;
        return {
          ok: true,
          value: {
            okStatus: 201,
            answer: (j) => allow.contact(j),
            call: {
              method: "POST",
              path: "/crm/v3/objects/contacts",
              body: {
                properties: defined({
                  email: (email as { value: string }).value,
                  firstname: (firstname as { value?: string }).value,
                  lastname: (lastname as { value?: string }).value,
                  company: (company as { value?: string }).value,
                  phone: (phone as { value?: string }).value,
                }),
              },
            },
          },
        };
      },
    },
  },
  {
    method: "POST",
    path: "/deals/:deal_id/update",
    spec: {
      name: "deals.update",
      plan: (req) => {
        const dealId = id(req.params["deal_id"], "the deal id");
        if (!dealId.ok) return dealId;
        const b = req.body;
        if (!isObj(b)) return BAD_BODY();
        const dealstage = optText(b, "dealstage", CAPS.dealstage);
        const amount = optAmount(b);
        const closedate = optDateTime(b, "closedate");
        const badField = firstFailure(dealstage, amount, closedate);
        if (!badField.ok) return badField;
        const properties = defined({
          dealstage: (dealstage as { value?: string }).value,
          amount: (amount as { value?: number }).value,
          closedate: (closedate as { value?: string }).value,
        });
        if (Object.keys(properties).length === 0) return { ok: false, code: "INVALID_REQUEST_BODY", message: "send at least one of dealstage, amount and closedate" };
        return {
          ok: true,
          value: { okStatus: 200, answer: (j) => allow.deal(j), call: { method: "PATCH", path: `/crm/v3/objects/deals/${enc(dealId.value)}`, body: { properties } } },
        };
      },
    },
  },
  {
    method: "POST",
    path: "/email/send",
    spec: {
      name: "email.send",
      gate: { setting: "email_send_outbound_enabled", label: "Email sending" },
      plan: (req) => {
        const b = req.body;
        if (!isObj(b)) return BAD_BODY();
        const eid = emailId(b["email_id"]);
        const to = address(b["to"], "to");
        const contactProperties = propertyMap(b["contact_properties"], "contact_properties");
        const customProperties = propertyMap(b["custom_properties"], "custom_properties");
        const badField = firstFailure(eid, to, contactProperties, customProperties);
        if (!badField.ok) return badField;
        return {
          ok: true,
          value: {
            okStatus: 200,
            answer: (j) => allow.email(j),
            call: {
              method: "POST",
              path: "/marketing/transactional/2026-09/single-email/send",
              // The From address is the template's: the body never carries `from`, and `cc`, `bcc` and `replyTo` are always empty lists.
              // HubSpot lists both property maps as required, so an omitted one goes out empty.
              body: {
                emailId: (eid as { value: number }).value,
                message: { to: (to as { value: string }).value, cc: [], bcc: [], replyTo: [] },
                contactProperties: (contactProperties as { value?: Record<string, string> }).value ?? {},
                customProperties: (customProperties as { value?: Record<string, string> }).value ?? {},
              },
            },
          },
        };
      },
    },
  },
];

export const ROUTES: readonly Route[] = SPECS.map(({ method, path, spec }) => ({ method, path, run: (req, deps) => runOutbound(spec, req, deps) }));

/**
 * One handler per path (`k9o.bff` keys by path only). Every route first needs a verified operator with an admin role: the host
 * enforces the manifest's `min_role`, and this checks the verified roles again and fails closed.
 */
export function registerRoutes(bff: BffNamespace, routes: readonly Route[], depsFor: DepsFor): void {
  const byPath = new Map<string, Map<string, Route>>();
  for (const r of routes) {
    const m = byPath.get(r.path) ?? new Map<string, Route>();
    m.set(r.method, r);
    byPath.set(r.path, m);
  }
  for (const [path, methods] of byPath) {
    bff.handle(path, async (req, ctx): Promise<BffResponse> => {
      const route = methods.get(req.method.toUpperCase());
      if (route === undefined) return refuse(405, "METHOD_NOT_ALLOWED", `${req.method} is not served on ${path}`);
      if (req.operator === undefined) return refuse(401, "OPERATOR_REQUIRED", "this route needs a signed-in operator");
      if (!req.operator.roles.some((r) => ADMIN_ROLES.has(r))) return refuse(403, "FORBIDDEN", "this route needs the project role PROJECT_ADMIN");
      if (route.method === "POST" && req.body !== null && req.body !== undefined && Buffer.byteLength(JSON.stringify(req.body), "utf8") > OPERATOR_BFF_MAX_BYTES) {
        return refuse(413, "REQUEST_TOO_LARGE", "the request body is over the 1 MiB limit for a request to this route");
      }
      try {
        return await route.run(req, await depsFor(ctx));
      } catch {
        // Never echo what was thrown: it could hold a body or an address.
        return refuse(500, "INTERNAL_ERROR", "the request could not be completed");
      }
    });
  }
}
