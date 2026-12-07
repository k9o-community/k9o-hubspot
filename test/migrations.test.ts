import { describe, expect, test } from "bun:test";
import { manifest } from "../manifest.ts";
import { migrationColumns, migrationUniqueKeys } from "./migration-columns.ts";

describe("migration drift guard", () => {
  const cols = migrationColumns();
  const keys = migrationUniqueKeys();

  test("hubspot_rate_counters has the columns the counter writes, and minute_bucket is its conflict target", () => {
    expect([...cols.get("hubspot_rate_counters")!].sort()).toEqual(["count", "minute_bucket"]);
    expect(keys.get("hubspot_rate_counters")).toEqual([["minute_bucket"]]);
  });

  test("the token-expiry column is gone from hubspot_sync_state, and no token or cipher column exists in any table", () => {
    expect(cols.get("hubspot_sync_state")!.has("access_token_expires_at")).toBe(false);
    for (const [t, set] of cols) for (const c of set) expect([t, c, /token|cipher|_ct$/i.test(c)]).toEqual([t, c, false]);
  });

  test("the status route's selected hubspot_sync_state columns still exist", () => {
    for (const c of ["portal_id", "hub_domain", "last_event_id", "last_event_received", "installed_at"]) expect(cols.get("hubspot_sync_state")!.has(c)).toBe(true);
  });

  test("the tables of the schema are the tables the migrations leave", () => {
    expect([...cols.keys()].sort()).toEqual([...(manifest.schema?.tables ?? [])].sort());
  });
});
