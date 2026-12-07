/**
 * The manifest against the signer's own validator. The validator lives in the framework repository; point
 * K9O_MANIFEST_VALIDATOR at its `validate.ts` (the module that exports `validateManifest`) to run this. Without it the test is skipped.
 */
import { describe, expect, test } from "bun:test";
import { manifest } from "../manifest.ts";

const path = process.env["K9O_MANIFEST_VALIDATOR"];
const GUARDING = ["outbound_api_rate_limit_per_minute", "email_send_outbound_enabled"] as const;

describe("manifest validates", () => {
  (path === undefined || path === "" ? test.skip : test)("validateManifest accepts the manifest, and the emitted settings keep `protected`", async () => {
    const v = (await import(path as string)) as { validateManifest: (m: unknown) => { ok: boolean; error?: unknown; value?: { requires?: unknown; install_config?: unknown; description?: unknown; listing?: { description?: string } } } };
    const r = v.validateManifest(manifest);
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(r.value?.requires).toBeDefined();
    const emitted = (r.value?.install_config ?? []) as Array<{ key: string; protected?: boolean; default?: unknown }>;
    expect(emitted.map((c) => c.key).sort()).toEqual([...GUARDING].sort());
    for (const k of GUARDING) expect([k, emitted.find((c) => c.key === k)?.protected]).toEqual([k, true]);
  });

  test("the guarding settings are protected in the manifest, so a change needs a fresh step-up", () => {
    for (const k of GUARDING) expect([k, (manifest.install_config ?? []).find((c) => c.key === k)?.protected]).toEqual([k, true]);
    expect((manifest.install_config ?? []).map((c) => c.key).sort()).toEqual([...GUARDING].sort());
  });

  test("the send route is off by default; the ceiling is 100 a minute with -1 as the off value", () => {
    const by = Object.fromEntries((manifest.install_config ?? []).map((c) => [c.key, c]));
    expect(by["email_send_outbound_enabled"]?.default).toBe(false);
    expect(by["outbound_api_rate_limit_per_minute"]).toMatchObject({ default: 100, min: 1, max: 100000, sentinels: [-1] });
  });

  test("no sender setting, no event-type setting, no feature_flags", () => {
    const keys = (manifest.install_config ?? []).map((c) => c.key);
    expect(keys).not.toContain("email_sender");
    expect(keys).not.toContain("enabled_event_types");
    expect((manifest as { feature_flags?: unknown }).feature_flags).toBeUndefined();
    expect((manifest as { webhookIngress?: unknown }).webhookIngress).toBeUndefined();
    const text = JSON.stringify(manifest);
    for (const k of ["email_from", "verify", "max_portals_per_project", "property_change_subset_filter_enabled", "derived_deal_stage_changed_emission_enabled", "backfill_max_records_per_object", "mc_outbound", "custody_mode_mandatory", "transparency_anchor_emit_enabled"]) {
      expect([k, text.includes(k)]).toEqual([k, false]);
    }
  });

  test("the install settings avoid the words the validator reserves for destinations and credentials", () => {
    const re = /\b(urls?|uris?|hosts?|hostnames?|domains?|endpoints?|origins?|secrets?|tokens?|passwords?|credentials?|bearer)\b/i;
    for (const c of manifest.install_config ?? []) expect([c.key, re.test(`${c.key} ${c.label} ${c.description}`.replace(/_/g, " "))]).toEqual([c.key, false]);
  });

  test("the credential: role, shape, issuer, host and the four scopes", () => {
    expect(manifest.requires).toEqual([
      {
        role: "hubspot-api", shape: "oauth2_authorization_code", credential_source: "install", issuer: "hubspot", destination_hosts: ["api.hubapi.com"],
        oauth: { provider: "hubspot", scopes: ["oauth", "crm.objects.contacts.write", "crm.objects.deals.write", "transactional-email"] },
      },
    ]);
    expect(manifest.permissions.some((p) => p.domain === "egress" && p.action === "authenticated_send" && JSON.stringify(p.qualifier) === JSON.stringify(["hubspot-api"]))).toBe(true);
  });

  test("the listing description is at most 2048 characters, and its template backticks are escaped (it is a string at run time)", () => {
    const d = (manifest.listing as { description?: string }).description ?? "";
    expect(d.length).toBeGreaterThan(0);
    expect(d.length).toBeLessThanOrEqual(2048);
    expect(d).toContain("`hubspot-api`");
  });
});
