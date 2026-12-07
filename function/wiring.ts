/**
 * k9o-hubspot: the production dependencies of the outbound routes (src/routes.ts).
 *
 * Calls to HubSpot go through `k9o.credentials.send` on the `hubspot-api` role: core adds the credential. The install's settings
 * are read per request from the install's own config route with the dispatch's plugin token (function/config-reader.ts); when
 * they cannot be read the route refuses. A request body never supplies one.
 */
import type { DispatchContext, ExtensionClient } from "@k9o/extension-runtime";
import { emitOutboundCall } from "../src/audit-events.ts";
import { credentialsFetch, type CredentialsClient } from "../src/credentials.ts";
import type { DepsFor, RateTables } from "../src/routes.ts";
import type { SettingsReader } from "../src/settings.ts";
import { configSettingsReader, type FetchFn } from "./config-reader.ts";

export type SettingsFor = (ctx: DispatchContext) => SettingsReader;

export const defaultSettingsFor = (extensionSlug: string, fetchFn?: FetchFn): SettingsFor => (ctx) =>
  configSettingsReader(
    {
      baseUrl: ctx.client.baseUrl ?? "",
      projectSlug: ctx.client.projectSlug ?? "",
      extensionSlug: ctx.client.extensionSlug ?? extensionSlug,
      pluginToken: ctx.client.pluginToken ?? "",
    },
    fetchFn,
  );

export function makeDepsFor(clientFor: (ctx: DispatchContext) => ExtensionClient, settingsFor: SettingsFor = defaultSettingsFor("hubspot")): DepsFor {
  return (ctx) => {
    const client = clientFor(ctx);
    return {
      fetch: credentialsFetch((client as unknown as { credentials: CredentialsClient }).credentials),
      tables: client.tables as unknown as RateTables,
      settings: settingsFor(ctx),
      audit: (e) => emitOutboundCall(client.audit, e),
    };
  };
}
