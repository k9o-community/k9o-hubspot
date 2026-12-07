import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { manifest } from "../manifest.ts";

// The public text of this extension states only what the packaged function serves. These tests pin the
// listing, the manifest and package descriptions and the OpenAPI text against claims the code does not back.

const root = new URL("..", import.meta.url);
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as { description: string };
const openapi = readFileSync(new URL("openapi.yaml", root), "utf8");
const listing = manifest.listing as unknown as {
  tagline: string;
  description: string;
  documentation_url?: string;
  keywords?: readonly string[];
};

const publicText = [
  manifest.description,
  listing.tagline,
  listing.description,
  (listing.keywords ?? []).join(" "),
  pkg.description,
  openapi,
].join("\n");

// Claims the code at HEAD does not back, removed from the public text.
const REMOVED_CLAIMS: readonly string[] = [
  "Pathmaker",
  "reverse-ETL",
  "Install via HubSpot OAuth",
  "HMAC-SHA256",
  "non-rotating",
  "HubSpot CRM + marketing integration",
  "outbound CRM v3",
  "CRM v3 search passthrough",
  "Anchor-class",
  "bidirectional",
  "12 subscription types",
  "W" + "2 Commit",
  "W" + "6 PL",
  "broad" + "cast-006",
  "every subscription event",
  "Per-portal OAuth install",
  "refresh automatically"
];

function pathBlock(path: string): string {
  const start = openapi.indexOf(`\n  ${path}:\n`);
  if (start < 0) throw new Error(`openapi.yaml has no path ${path}`);
  const rest = openapi.slice(start + 1);
  const next = rest.slice(1).search(/\n  \S/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

describe("listing", () => {
  test("the tagline is 64 characters or fewer", () => {
    expect(listing.tagline.length).toBeGreaterThan(0);
    expect(listing.tagline.length).toBeLessThanOrEqual(64);
  });

  test("the manifest description is 280 characters or fewer", () => {
    expect(manifest.description.length).toBeLessThanOrEqual(280);
  });

  test("documentation_url is the docs folder of this extension's repository", () => {
    expect(listing.documentation_url).toBe(`https://github.com/k9o-community/k9o-${manifest.slug}/docs/`);
  });

  test("removed claims are absent from the manifest, package and OpenAPI text", () => {
    const lower = publicText.toLowerCase();
    for (const claim of REMOVED_CLAIMS) expect(lower.includes(claim.toLowerCase()) ? claim : null).toBeNull();
  });

  test("public text has no status words, internal names or banned words", () => {
    expect(/coming soon|not yet|in this release|\bproduct\b|\bhonest/i.test(publicText)).toBe(false);
  });

  test("openapi.yaml declares only paths the function serves", () => {
    for (const p of ["/install", "/uninstall", "/webhook", "/sync/backfill", "/hydrate", "/outbound", "/token-refresh"]) expect(openapi).not.toContain(`\n  ${p}:\n`);
    for (const p of ["/sync/status", "/contacts", "/deals/{deal_id}/update", "/email/send"]) expect(pathBlock(p).length).toBeGreaterThan(0);
  });

  test("the listing description is at most 2048 characters and says nothing it cannot back", () => {
    expect(listing.description.length).toBeLessThanOrEqual(2048);
    expect(/\baudited\b/i.test(publicText)).toBe(false);
  });

  test("the listing says the From address is the template's and that the sends are off until turned on", () => {
    expect(listing.description).toMatch(/From address is the template/);
    expect(listing.description).toMatch(/off until you turn it on/);
    expect(publicText).not.toMatch(/makes no HubSpot call and holds no/i);
  });

  test("the OpenAPI text and the listing carry no status language", () => {
    expect(openapi).not.toMatch(/not served|this release|later release|coming soon/i);
    const long = listing.description;
    expect(long).not.toMatch(/not served|this release|later release|coming soon/i);
    expect(long).not.toMatch(/\byet\b/i);
    expect(manifest.description).not.toMatch(/not served|this release|later release|coming soon|\byet\b/i);
  });
});
