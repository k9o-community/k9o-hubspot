/**
 * The extension holds no credential: nothing under src/ or function/ may call the platform's key service (`kibo.`), keep a
 * token cipher or an OAuth exchange, or carry an `Authorization` header. The platform adds the HubSpot credential to each
 * request (`credentials.send`). The one exception is function/config-reader.ts, which carries the platform's own per-dispatch
 * token to the platform's config route: exactly one `Authorization` header, on the config read, and nothing else.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";

function sources(dir: URL): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const u = new URL(e.name + (e.isDirectory() ? "/" : ""), dir);
    if (e.isDirectory()) out.push(...sources(u));
    else if (/\.(tsx?|json)$/.test(e.name)) out.push(u.pathname);
  }
  return out;
}

const srcFiles = sources(new URL("../src/", import.meta.url));
const fnFiles = sources(new URL("../function/", import.meta.url));
const all = [...srcFiles, ...fnFiles];

describe("no token code in src/ or function/", () => {
  test("the sweep reads files", () => {
    expect(srcFiles.length).toBeGreaterThan(5);
    expect(fnFiles.length).toBeGreaterThan(2);
  });

  test("no file contains `kibo.`", () => {
    for (const f of all) expect([f, /kibo\./i.test(readFileSync(f, "utf8"))]).toEqual([f, false]);
  });

  test("src/ carries no Authorization header at all", () => {
    for (const f of srcFiles) expect([f, /authorization/i.test(readFileSync(f, "utf8"))]).toEqual([f, false]);
  });

  test("function/ carries exactly one Authorization header: the config read's, to the platform's config url", () => {
    for (const f of fnFiles) {
      const n = (readFileSync(f, "utf8").match(/authorization\s*:/gi) ?? []).length;
      expect([f, n]).toEqual([f, f.endsWith("/function/config-reader.ts") ? 1 : 0]);
    }
    const reader = readFileSync(new URL("../function/config-reader.ts", import.meta.url), "utf8");
    expect(reader).toContain("/extensions/${encodeURIComponent(client.extensionSlug)}/config`");
    expect((reader.match(/fetchFn\(/g) ?? []).length).toBe(1);
  });

  test("no file keeps a token cipher, an access token, a refresh or an OAuth exchange", () => {
    for (const f of all) {
      const text = readFileSync(f, "utf8");
      for (const w of ["TokenCipher", "getToken", "accessToken", "access_token", "refreshToken", "refresh_token", "refreshTokens", "token-refresh", "exchangeCode", "revokeRefresh", "decrypt(", "encrypt("]) {
        expect([f, w, text.includes(w)]).toEqual([f, w, false]);
      }
    }
  });

  test("the retired modules are gone", () => {
    for (const n of ["main.ts", "oauth.ts", "oauth-redirect.ts", "token-refresh.ts", "crm.ts", "property-hydration.ts", "backfill.ts", "mc-gate.ts"]) {
      expect([n, existsSync(new URL(`../src/${n}`, import.meta.url))]).toEqual([n, false]);
    }
  });

  test("no migration adds a token or cipher column", () => {
    const dir = new URL("../migrations/", import.meta.url);
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".up.sql"))) {
      const sql = readFileSync(new URL(f, dir), "utf8").replace(/--[^\n]*/g, "");
      if (f.startsWith("20260516000002_init")) continue; // the original table carried the expiry column, dropped by 20261126100500
      expect([f, /access_ct|refresh_ct|cipher|token/i.test(sql.replace(/DROP COLUMN IF EXISTS access_token_expires_at/g, ""))]).toEqual([f, false]);
    }
  });

  test("the sweep catches what it names", () => {
    expect(/kibo\./i.test("await k9o.kibo.decrypt(x)")).toBe(true);
    expect(/authorization/i.test("{ Authorization: `Bearer ${t}` }")).toBe(true);
  });
});
