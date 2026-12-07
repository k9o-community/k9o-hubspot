/**
 * Console iframe tests: route registration, route choice, selection and freshness helpers, the page's render paths, and
 * the Console host bridge. Bun test has no DOM; pages are rendered to static markup.
 */

import { describe, expect, test } from "bun:test";
import { createElement } from "react";
// @ts-expect-error react-dom/server ships no types here (only used by this test)
import { renderToStaticMarkup } from "react-dom/server";
import { manifest } from "../manifest.ts";
import {
  CONSOLE_ROUTES_MAP,
  SyncStateDashboard,
  _fmtEpoch,
  _freshness,
  ConnectionView,
  _needsSelection,
  _stateForError,
  resolveRoute,
} from "../src/console.tsx";
import { ApiError, applyTheme, createHost } from "../src/ui/host.ts";

describe("CONSOLE_ROUTES_MAP", () => {
  test("serves only the portal state page; the Console owns install", () => {
    expect(Object.keys(CONSOLE_ROUTES_MAP)).toEqual(["/extensions-admin/hubspot/portals/:hub_id/state"]);
    expect(CONSOLE_ROUTES_MAP["/extensions-admin/hubspot/portals/:hub_id/state"]).toBe(SyncStateDashboard);
  });
  test("the manifest declares exactly those routes and the iframe", () => {
    const c = manifest.surfaces?.console as unknown as { routes?: string[]; iframe_path?: string; bundle?: string };
    expect(c.routes).toEqual(Object.keys(CONSOLE_ROUTES_MAP));
    expect(c.iframe_path).toBe("iframe/console/index.html");
  });
});

describe("resolveRoute: view from the host's route string", () => {
  test("the state page carries its portal id", () => {
    expect(resolveRoute("portals/48213907/state")).toEqual({ view: "state", params: { hub_id: "48213907" } });
    expect(resolveRoute("portals/p%2F2/state")).toEqual({ view: "state", params: { hub_id: "p/2" } });
  });
  test("leading and trailing slashes are ignored", () => {
    expect(resolveRoute("/portals/1/state/").params).toEqual({ hub_id: "1" });
    expect(resolveRoute("//portals/1/state//").params).toEqual({ hub_id: "1" });
  });
  test("absent, empty or unknown routes show the page without a portal", () => {
    for (const r of [undefined, "", "/", "install", "portals/1", "portals//state", "portals/a/b/state", "portals/%E0%A4%A/state", "deals/pipeline", "workflows"]) {
      expect(resolveRoute(r)).toEqual({ view: "state", params: {} });
    }
  });
});

describe("helpers", () => {
  test("_fmtEpoch shows a dash for a missing time", () => {
    expect(_fmtEpoch(undefined)).toBe("—");
    expect(_fmtEpoch(0)).toBe("—");
  });
  test("_needsSelection is true for undefined, empty and blank ids, false for a real id", () => {
    expect(_needsSelection(undefined)).toBe(true);
    expect(_needsSelection("")).toBe(true);
    expect(_needsSelection("  ")).toBe(true);
    expect(_needsSelection("48213907")).toBe(false);
  });
  test("_freshness bands", () => {
    expect(_freshness(undefined).variant).toBe("default");
    expect(_freshness(0).variant).toBe("success");
    expect(_freshness(15 * 60 - 1).variant).toBe("success");
    expect(_freshness(15 * 60).variant).toBe("warning");
    expect(_freshness(24 * 3600 - 1).variant).toBe("warning");
    expect(_freshness(24 * 3600).variant).toBe("danger");
  });
});

describe("404 from /sync/status", () => {
  test("a 404 ApiError becomes the empty state; other errors stay errors", () => {
    expect(_stateForError(new ApiError("not_found", "No HubSpot portal with that id is connected.", 404))).toEqual({ status: "empty" });
    expect(_stateForError(new ApiError("X", "down", 503))).toEqual({ status: "error", message: "down" });
    expect(_stateForError(new ApiError("X", "bad", 400)).status).toBe("error");
    expect(_stateForError(new Error("boom"))).toEqual({ status: "error", message: "boom" });
  });
  test("the empty state shows 'No sync recorded yet', no error notice, and a working Refresh", () => {
    let refreshed = 0;
    const html = renderToStaticMarkup(createElement(ConnectionView as never, { hubId: "1", dash: { status: "empty" }, onRefresh: () => { refreshed++; } } as never));
    expect(html).toContain("No sync recorded yet");
    expect(html).toContain("This portal has not synced yet.");
    expect(html).toContain("Refresh");
    expect(html).not.toContain("disabled");
    expect(html).not.toContain("Couldn&#x27;t load");
    expect(html).not.toContain('role="alert"');
    expect(refreshed).toBe(0);
  });
  test("a real error still shows the error notice", () => {
    const html = renderToStaticMarkup(createElement(ConnectionView as never, { hubId: "1", dash: { status: "error", message: "down" }, onRefresh: () => {} } as never));
    expect(html).toContain('role="alert"');
    expect(html).toContain("down");
  });
});

describe("SyncStateDashboard", () => {
  test("an empty id renders the empty state and issues no api() call", () => {
    const calls: unknown[][] = [];
    const host = { api: async (...a: unknown[]) => { calls.push(a); return { data: {} }; }, toast: () => {} };
    const html = renderToStaticMarkup(createElement(SyncStateDashboard as never, { host, params: {} } as never));
    expect(html).toContain("Connection and sync");
    expect(html).toContain("No portal selected");
    expect(calls).toHaveLength(0);
  });
  test("with an id it renders the header and no install or write controls", () => {
    const host = { api: async () => ({ data: {} }), toast: () => {} };
    const html = renderToStaticMarkup(createElement(SyncStateDashboard as never, { host, params: { hub_id: "48213907" } } as never));
    expect(html).not.toContain("No portal selected");
    expect(html).toContain("48213907");
    for (const word of ["Install", "Connect HubSpot", "Backfill", "Rotate"]) expect(html).not.toContain(word);
  });
  test("page copy never uses the word product", () => {
    const host = { api: async () => ({ data: {} }), toast: () => {} };
    for (const params of [{}, { hub_id: "1" }]) {
      const html = renderToStaticMarkup(createElement(SyncStateDashboard as never, { host, params } as never));
      expect(html.toLowerCase()).not.toContain("product");
    }
  });
});

type Listener = (e: { source: unknown; origin: string; data: unknown }) => void;
function fakeWindow() {
  const listeners: Listener[] = [];
  const sent: { msg: any; origin: string }[] = [];
  const parent = { postMessage: (msg: unknown, origin: string) => sent.push({ msg, origin }) };
  const win = {
    parent,
    document: { documentElement: { classList: { add() {}, remove() {} }, style: { setProperty() {} } } },
    addEventListener: (_: string, l: Listener) => listeners.push(l),
    removeEventListener: () => {},
  };
  const deliver = (origin: string, data: unknown, source: unknown = parent) => listeners.forEach((l) => l({ source, origin, data }));
  return { win: win as unknown as Window, sent, deliver };
}

describe("createHost — Console bridge", () => {
  test("acks the context, pins the Console origin and sends nothing to '*'", async () => {
    const { win, sent, deliver } = fakeWindow();
    const host = createHost(win);
    deliver("https://console.example", { type: "k9o:host:context", payload: { projectSlug: "p" } });
    await host.whenReady();
    expect(sent[0]).toEqual({ msg: { type: "k9o:ext:ack" }, origin: "https://console.example" });
    host.toast("success", "Done.");
    expect(sent[1]?.origin).toBe("https://console.example");
    expect(sent.every((s) => s.origin !== "*")).toBe(true);
  });

  test("an api call resolves with the host's answer and rejects with its error", async () => {
    const { win, sent, deliver } = fakeWindow();
    const host = createHost(win);
    deliver("https://console.example", { type: "k9o:host:context", payload: {} });
    const ok = host.api("GET", "/sync/status");
    const id = (sent.at(-1)!.msg.payload as { requestId: string }).requestId;
    deliver("https://console.example", { type: "k9o:host:api-response", payload: { requestId: id, ok: true, status: 200, data: { a: 1 } } });
    expect(await ok).toEqual({ status: 200, data: { a: 1 } });

    const bad = host.api("GET", "/sync/status?hubId=48213907");
    const id2 = (sent.at(-1)!.msg.payload as { requestId: string }).requestId;
    deliver("https://console.example", { type: "k9o:host:api-response", payload: { requestId: id2, ok: false, status: 503, error: { code: "X", message: "down" } } });
    await expect(bad).rejects.toMatchObject({ code: "X", status: 503, message: "down" });
  });

  test("a reply from another origin or another window is ignored", async () => {
    const { win, sent, deliver } = fakeWindow();
    const host = createHost(win);
    deliver("https://console.example", { type: "k9o:host:context", payload: {} });
    const p = host.api("GET", "/x");
    const id = (sent.at(-1)!.msg.payload as { requestId: string }).requestId;
    const reply = { type: "k9o:host:api-response", payload: { requestId: id, ok: true, status: 200, data: {} } };
    deliver("https://evil.example", reply);
    deliver("https://console.example", reply, {});
    let settled = false;
    void p.then(() => (settled = true), () => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    host.dispose();
    await expect(p).rejects.toBeInstanceOf(ApiError);
  });

  test("refuses to call before the Console has answered", async () => {
    const { win } = fakeWindow();
    await expect(createHost(win).api("GET", "/x")).rejects.toMatchObject({ code: "API_NO_HOST" });
  });
});

test("applyTheme writes only custom properties", () => {
  const set: Record<string, string> = {};
  const cls = new Set<string>();
  const root = { style: { setProperty: (k: string, v: string) => (set[k] = v) }, classList: { add: (c: string) => cls.add(c), remove: (c: string) => cls.delete(c) } } as unknown as HTMLElement;
  applyTheme(root, { tokens: { "--color-text-primary": "#fff", color: "red" }, theme: "dark" });
  expect(set).toEqual({ "--color-text-primary": "#fff" });
  expect(cls.has("dark")).toBe(true);
});

describe("createHost — route from the context", () => {
  const ctx = (route?: unknown) => ({ type: "k9o:host:context", payload: route === undefined ? {} : { route } });

  test("a context without a route gives an empty route", async () => {
    const { win, deliver } = fakeWindow();
    const host = createHost(win);
    expect(host.route()).toBe("");
    deliver("https://console.example", ctx());
    expect((await host.whenReady()).route).toBe("");
    expect(host.route()).toBe("");
  });

  test("reads the route and notifies when a later context changes it", async () => {
    const { win, deliver } = fakeWindow();
    const host = createHost(win);
    const seen: string[] = [];
    host.onRoute((r) => seen.push(r));
    deliver("https://console.example", ctx("portals/48213907/state"));
    await host.whenReady();
    expect(host.route()).toBe("portals/48213907/state");
    deliver("https://console.example", ctx("portals/48213907/state"));
    deliver("https://console.example", ctx("portals/99/state"));
    deliver("https://console.example", ctx());
    expect(seen).toEqual(["portals/48213907/state", "portals/99/state", ""]);
  });

  test("a non-string route is ignored and unsubscribe stops notifications", () => {
    const { win, deliver } = fakeWindow();
    const host = createHost(win);
    const seen: string[] = [];
    const off = host.onRoute((r) => seen.push(r));
    deliver("https://console.example", ctx(42));
    expect(host.route()).toBe("");
    off();
    deliver("https://console.example", ctx("portals/1/state"));
    expect(seen).toEqual([]);
  });

  test("a context from another window does not change the route", () => {
    const { win, deliver } = fakeWindow();
    const host = createHost(win);
    deliver("https://console.example", ctx("portals/1/state"), {});
    expect(host.route()).toBe("");
  });
});

