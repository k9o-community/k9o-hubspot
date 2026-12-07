/**
 * hubspot: Console UI, served as an iframe from the extension's static bundle (`iframe/console/index.html`).
 *
 * One page, "Connection and sync", read-only. The view is chosen from the `route` the Console sends in its host context
 * (the tail after /extensions/<slug>/):
 *   portals/:hub_id/state       -> SyncStateDashboard (Architect + Scout)
 * Connecting, reconnecting and disconnecting HubSpot (the OAuth flow) belong to the Console, not to this page, so there
 * is no install wizard here.
 *
 * The look is the Console's (src/ui: tokens, Button, Pill, Panel, Stat, EmptyState). Calls to this extension's API go
 * through the Console (`host.api`), which makes them as the operator; the iframe holds no token.
 */

import { useCallback, useEffect, useState, type FC } from "react";
import { ApiError, type Host } from "./ui/host.ts";
import { Button, EmptyState, Loading, Notice, PageHeader, Panel, Pill, Stat, type PillVariant } from "./ui/kit.tsx";

export type ConsoleRouteProps = {
  host: Host;
  params: Record<string, string>;
};

type ConsoleRouteMap = Record<string, FC<ConsoleRouteProps>>;

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

type PerEventTypeState = { subscription_type: string; events_received: number; last_event_at?: number };

/** The `GET /sync/status` response (times are unix seconds). */
type SyncStatusData = {
  hub_id: number;
  hub_domain: string;
  installed_at?: number;
  last_event_at?: number;
  last_event_id?: number;
  lag_seconds?: number;
  contact_count: number;
  company_count: number;
  deal_count: number;
  open_deal_count: number;
  ticket_count: number;
  per_event_type: PerEventTypeState[];
};

type DashState =
  | { status: "loading" }
  | { status: "loaded"; data: SyncStatusData }
  | { status: "empty" }
  | { status: "error"; message: string };

/** A 404 means no sync has been recorded for the portal yet: an empty state, not an error. Anything else is an error. */
export function _stateForError(e: unknown): DashState {
  if (e instanceof ApiError && e.status === 404) return { status: "empty" };
  return { status: "error", message: errorText(e) };
}

export function _fmtEpoch(ts?: number): string {
  if (!ts) return "—";
  return new Date(ts * 1000).toLocaleString();
}

/** True when no portal id is selected: the page must make no API call and show the empty state. */
export function _needsSelection(id: string | undefined): boolean {
  return !id || id.trim() === "";
}

/** How far behind the newest event is, as a pill: fresh under 15 minutes, a warning under 24 hours, then an error. */
export function _freshness(lag_seconds: number | undefined): { variant: PillVariant; label: string } {
  if (lag_seconds === undefined) return { variant: "default", label: "No events yet" };
  if (lag_seconds < 15 * 60) return { variant: "success", label: "Receiving events" };
  if (lag_seconds < 24 * 3600) return { variant: "warning", label: "Quiet for a while" };
  return { variant: "danger", label: "No recent events" };
}

const num = (n: number): string => n.toLocaleString();

const SyncStateDashboard: FC<ConsoleRouteProps> = ({ host, params }) => {
  const hubId = params["hub_id"] ?? "";
  const [dash, setDash] = useState<DashState>({ status: "loading" });

  const load = useCallback(async () => {
    if (_needsSelection(hubId)) return;
    setDash({ status: "loading" });
    try {
      const r = await host.api<SyncStatusData>("GET", `/sync/status?hubId=${encodeURIComponent(hubId)}`);
      setDash({ status: "loaded", data: r.data });
    } catch (e) {
      setDash(_stateForError(e));
    }
  }, [host, hubId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (_needsSelection(hubId)) {
    return (
      <main className="k9o-page">
        <PageHeader title="Connection and sync" />
        <EmptyState title="No portal selected" description="Open one from the Console to see its connection and sync state." />
      </main>
    );
  }

  return <ConnectionView hubId={hubId} dash={dash} onRefresh={load} />;
};

/** The page body for one portal, given the load state. Presentational: no calls. */
export const ConnectionView: FC<{ hubId: string; dash: DashState; onRefresh: () => void }> = ({ hubId, dash, onRefresh }) => {
  const d = dash.status === "loaded" ? dash.data : null;
  const fresh = _freshness(d?.lag_seconds);

  return (
    <main className="k9o-page">
      <PageHeader
        title="Connection and sync"
        sub={<>Portal <code>{hubId}</code></>}
        actions={<Button variant="secondary" loading={dash.status === "loading"} onClick={onRefresh}>Refresh</Button>}
      />

      {dash.status === "error" && (
        <Notice variant="danger" title="Couldn't load the connection state">{dash.message}</Notice>
      )}
      {dash.status === "empty" && (
        <EmptyState title="No sync recorded yet" description="This portal has not synced yet." />
      )}
      {dash.status === "loading" && <Loading>Loading connection state…</Loading>}

      {d && (
        <>
          <div className="k9o-row">
            <Pill variant="primary">Connected</Pill>
            <Pill variant={fresh.variant}>{fresh.label}</Pill>
          </div>

          <div className="k9o-stats">
            <Stat label="Contacts" value={num(d.contact_count)} />
            <Stat label="Companies" value={num(d.company_count)} />
            <Stat label="Deals" value={num(d.deal_count)} />
            <Stat label="Open deals" value={num(d.open_deal_count)} />
            <Stat label="Tickets" value={num(d.ticket_count)} />
          </div>

          <div className="k9o-stats">
            <Stat text label="Portal" value={<code>{d.hub_domain || String(d.hub_id)}</code>} />
            <Stat text label="Connected since" value={_fmtEpoch(d.installed_at)} />
            <Stat text label="Last event received" value={_fmtEpoch(d.last_event_at)} />
          </div>

          <Panel title="Events by type" description="Events received from HubSpot since the connection was made." flush>
            {d.per_event_type.length === 0 ? (
              <EmptyState title="No events yet" description="Events appear here once HubSpot starts sending them." />
            ) : (
              <table className="k9o-table">
                <thead>
                  <tr>
                    <th scope="col">Event type</th>
                    <th scope="col" className="k9o-num">Events</th>
                    <th scope="col">Last event</th>
                  </tr>
                </thead>
                <tbody>
                  {d.per_event_type.map((r) => (
                    <tr key={r.subscription_type}>
                      <td className="k9o-primary"><code>{r.subscription_type}</code></td>
                      <td className="k9o-num">{num(r.events_received)}</td>
                      <td className="k9o-meta">{_fmtEpoch(r.last_event_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
        </>
      )}
    </main>
  );
};

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const CONSOLE_ROUTES_MAP: ConsoleRouteMap = {
  "/extensions-admin/hubspot/portals/:hub_id/state": SyncStateDashboard,
};

export type ResolvedRoute = { view: "state"; params: Record<string, string> };

const STATE_ROUTE = /^portals\/([^/]+)\/state$/;

/**
 * Picks the view from the host's route string (leading and trailing slashes ignored). The only page this iframe serves
 * is the connection and sync state; an empty or unknown route shows it too (with no portal id), because the Console owns
 * the install flow.
 */
export function resolveRoute(route: string | undefined): ResolvedRoute {
  const clean = (route ?? "").replace(/^\/+|\/+$/g, "");
  const m = STATE_ROUTE.exec(clean);
  if (m) {
    try {
      return { view: "state", params: { hub_id: decodeURIComponent(m[1] ?? "") } };
    } catch {
      /* malformed escape: fall through to the default */
    }
  }
  return { view: "state", params: {} };
}

export { SyncStateDashboard };
export type { SyncStatusData, PerEventTypeState };
