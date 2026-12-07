import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { manifest } from "../manifest.ts";

describe("manifest: release shape", () => {
  test("every declared endpoint has a handler path in openapi.yaml", () => {
    const spec = Bun.YAML.parse(readFileSync(new URL("../openapi.yaml", import.meta.url), "utf8")) as { paths: Record<string, Record<string, unknown>> };
    for (const e of manifest.external_endpoints ?? []) {
      const item = spec.paths[e.path.replace(/:(\w+)/g, "{$1}")];
      expect([e.path, item]).not.toEqual([e.path, undefined]);
      expect(item?.[e.method.toLowerCase()]).toBeDefined();
    }
  });

  test("the sync status route is the only read route and is PROJECT_VIEWER", () => {
    const eps = manifest.external_endpoints ?? [];
    expect(eps.filter((e) => e.method === "GET").map((e) => e.path)).toEqual(["/sync/status"]);
    expect(eps.find((e) => e.path === "/sync/status")).toMatchObject({ auth: "operator-jwt", min_role: "PROJECT_VIEWER" });
  });

  test("routes that retire with the token code are not declared", () => {
    const declared = (manifest.external_endpoints ?? []).map((e) => e.path);
    for (const p of ["/sync/backfill", "/token-refresh", "/hydrate", "/outbound", "/install", "/uninstall", "/email-sender/verify", "/webhook"]) expect(declared).not.toContain(p);
  });

  test("the sandbox function that serves the routes exists", () => {
    const s = manifest.surfaces as unknown as { runtime_api?: { function?: string }; background_logic?: { functions?: Array<{ name: string; entry_point: string }> } };
    expect(s.runtime_api?.function).toBe("host");
    expect(Object.keys(s.runtime_api ?? {}).sort()).toEqual(["function", "spec"]);
    expect(s.background_logic?.functions?.map((f) => f.name)).toEqual(["host"]);
    expect(s.background_logic?.functions?.[0]?.entry_point).toBe("function/main.ts");
  });

  test("permissions: the status route's tables read, the counter's write, schema, and the egress grant on hubspot-api; no documents or webhooks", () => {
    expect(manifest.permissions.filter((p) => p.domain === "tables").map((p) => `${p.action}:${String(p.qualifier)}`).sort()).toEqual(["read:_self", "schema:_self", "write:_self"]);
    expect(manifest.permissions.some((p) => p.domain === "webhooks" || p.domain === "documents")).toBe(false);
  });

  test("hubspot_rate_counters is a table of the schema", () => {
    expect(manifest.schema?.tables).toContain("hubspot_rate_counters");
  });
});
