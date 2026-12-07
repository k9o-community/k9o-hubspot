import { describe, expect, test } from "bun:test";
import type { ExtensionClient } from "@k9o/extension-runtime";
import { extractContactRow, normaliseWebhookBatch, type NormalisedEvent } from "../src/webhook.ts";
import { ingestEvent } from "../src/ingest.ts";
import { shouldAdvanceCursor, toSyncStateRead } from "../src/sync-state.ts";

// Every path that stores an email address stores it trimmed and lower-cased, so an erasure that looks it up finds it.
const RAW = "  Alice.Doe@ACME.Example  ";
const NORM = "alice.doe@acme.example";

function emailChange(value: string): Record<string, unknown> {
  return {
    subscriptionType: "contact.propertyChange", eventId: 5, subscriptionId: 9, portalId: 7, occurredAt: 1,
    objectId: 1001, propertyName: "email", propertyValue: value, changeSource: "CRM", changeFlag: "UPDATED", attemptNumber: 0,
  };
}

describe("email normalisation in the kept webhook code", () => {
  test("the normaliser stores the event's property_value normalised for an email change", () => {
    expect(normaliseWebhookBatch([emailChange(RAW)])[0]!.propertyValue).toBe(NORM);
  });
  test("a property that is not the email keeps its value as sent", () => {
    expect(normaliseWebhookBatch([{ ...emailChange("  Acme Corp  "), propertyName: "company" }])[0]!.propertyValue).toBe("  Acme Corp  ");
  });
  test("the contact row's email is normalised even from an event built by hand", () => {
    const ev = { ...normaliseWebhookBatch([emailChange("x")])[0]!, propertyValue: RAW } as NormalisedEvent;
    expect(extractContactRow(ev)!.email).toBe(NORM);
  });
});

describe("ingest: derives and emits, writes nothing, calls HubSpot nowhere", () => {
  test("a deal stage change emits one audit event and no document is written", async () => {
    const emitted: string[] = [];
    const writes: unknown[] = [];
    const client = {
      documents: { write: async (...a: unknown[]) => void writes.push(a) },
      audit: { emit: async (t: string) => void emitted.push(t) },
    } as unknown as ExtensionClient;
    const [ev] = normaliseWebhookBatch([{ ...emailChange("x"), subscriptionType: "deal.propertyChange", propertyName: "dealstage", propertyValue: "closedwon" }]);
    const out = await ingestEvent(ev!, client);
    expect(out.derivedEmitted).toBe(true);
    expect(emitted).toEqual(["extension.hubspot.deal.stage_changed"]);
    expect(writes).toEqual([]);
    expect(Object.keys(out).sort()).toEqual(["derivedEmitted", "eventId", "objectType"]);
  });
});

describe("sync state helpers carry no token field", () => {
  test("the cursor advances on a newer event id only", () => {
    expect(shouldAdvanceCursor({ lastEventId: null }, { eventId: 1 })).toBe(true);
    expect(shouldAdvanceCursor({ lastEventId: 5 }, { eventId: 5 })).toBe(false);
    expect(shouldAdvanceCursor({ lastEventId: 5 }, { eventId: 6 })).toBe(true);
  });
  test("the read shape has the lag and no token expiry", () => {
    const r = toSyncStateRead({ portalId: 1, hubDomain: "d", lastEventId: 2, lastEventReceivedMs: 1000, installedAtMs: 0 }, 6000);
    expect(r.lagSeconds).toBe(5);
    expect(Object.keys(r).some((k) => /token/i.test(k))).toBe(false);
  });
});
