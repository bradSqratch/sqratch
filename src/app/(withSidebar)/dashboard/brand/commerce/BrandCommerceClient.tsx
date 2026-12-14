"use client";

import { useBrandFetch, useBrandRawFetch } from "@/components/brand/brand-fetch";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { BrandPageShell } from "@/components/brand/page-shell";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { ConfirmDestructive } from "@/components/confirm-destructive";
import { PageCard } from "@/components/experience/experience-shell";
import { Button } from "@/components/ui/button";
import { ORDER_ATTRIBUTION_SUPPORTED } from "@/lib/commerce/conversion-analytics-client";
import {
  nextDiagnosticsRefreshKey,
  parseCommerce7Diagnostics,
  type Commerce7Diagnostics,
  type DiagnosticsRefreshEvent,
} from "./commerce-response-validation";

type CommerceConnectionSummary = {
  connectionId: string;
  provider: "SHOPIFY" | "COMMERCE7";
  status: "PENDING" | "CONNECTED" | "REQUIRES_RECONNECT" | "DISCONNECTED" | "UNINSTALLED" | "ERROR";
  displayName: string;
  externalAccountId: string;
  isConnected: boolean;
  lastProductSyncAt: string | null;
  /** Latest finished, successful catalog sync (from sync-run history). */
  lastCompletedSyncAt?: string | null;
  /** Latest sync run of any outcome. */
  lastSyncAttempt?: SyncAttempt | null;
  storefrontUrl: string | null;
  currencyCode: string | null;
  productRoute: string | null;
} | null;

type SyncAttempt = {
  status: "RUNNING" | "SUCCEEDED" | "PARTIAL" | "FAILED";
  /** A RUNNING attempt old enough that it can no longer be in progress. */
  stale?: boolean;
  startedAt: string;
  finishedAt: string | null;
};

type ConnectionsResponse = {
  connections: NonNullable<CommerceConnectionSummary>[];
  complete: boolean;
};

const ATTEMPT_LABELS: Record<SyncAttempt["status"], string> = {
  RUNNING: "In progress",
  SUCCEEDED: "Succeeded",
  PARTIAL: "Partly completed (not counted as a completed sync)",
  FAILED: "Failed",
};

function describeAttempt(attempt: SyncAttempt | null | undefined): string {
  if (!attempt) return "No sync has been attempted";
  const label = attempt.stale ? "Did not finish (no result was recorded)" : ATTEMPT_LABELS[attempt.status];
  return `${label} · ${formatDateTime(attempt.finishedAt ?? attempt.startedAt)}`;
}

const STATE_STYLES: Record<string, { label: string; className: string; hint: string | null }> = {
  CONNECTED: { label: "Connected", className: "border-emerald-400/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-200", hint: null },
  REQUIRES_RECONNECT: { label: "Reconnect required", className: "border-amber-400/30 bg-amber-500/10 text-amber-700 dark:text-amber-200", hint: "SQRATCH can no longer reach this store. Reconnect it to resume syncing and rewards." },
  ERROR: { label: "Error", className: "border-red-400/30 bg-red-500/10 text-red-700 dark:text-red-200", hint: "This connection is in an error state. Reconnect it or contact support if the problem continues." },
  DISCONNECTED: { label: "Disconnected", className: "border-edge/20 bg-glass-10 text-copy-70", hint: "Disconnected. Its products and history are kept." },
  UNINSTALLED: { label: "Uninstalled", className: "border-edge/20 bg-glass-10 text-copy-70", hint: "The app was uninstalled from the store. Its products and history are kept." },
  PENDING: { label: "Pending", className: "border-edge/20 bg-glass-10 text-copy-70", hint: "Setup has not finished." },
};

/**
 * Lets the connections list tell the Store page whether it is showing the
 * connection facts (provider, status, last sync, account), so the page does not
 * repeat them in separate tiles.
 */
const ConnectionsListShownContext = createContext<(shown: boolean) => void>(() => {});

function ConnectionsOverview({
  reloadKey,
  renderCommerce7Controls,
}: {
  /** Bumped by the parent after a change that alters a listed connection's fields. */
  reloadKey: number;
  /** Management controls rendered under each Commerce7 connection (each one is scoped by its own connectionId). */
  renderCommerce7Controls(connection: NonNullable<CommerceConnectionSummary>): ReactNode;
}) {
  const [data, setData] = useState<ConnectionsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await fetchJson<ConnectionsResponse>("/api/brand/commerce/connections"));
    } catch (loadError) {
      setError(getErrorMessage(loadError, "Failed to load connections."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const reportListShown = useContext(ConnectionsListShownContext);
  const listShown = !error && !!data && data.connections.length > 0;
  useEffect(() => {
    reportListShown(listShown);
    return () => reportListShown(false);
  }, [listShown, reportListShown]);

  if (loading && !data) return <p className="text-sm text-copy-65">Loading connections...</p>;
  if (error) {
    return (
      <div role="alert" className="text-sm text-red-700 dark:text-red-300">
        {error}{" "}
        <button type="button" className="underline" onClick={() => void load()}>
          Retry
        </button>
      </div>
    );
  }
  if (!data || data.connections.length === 0) return null;

  return (
    <section aria-label="All store connections" className="space-y-3">
      <h2 className="text-lg font-semibold">Store connections</h2>
      {!data.complete ? (
        <p role="status" className="text-sm text-amber-700 dark:text-amber-200">
          Some providers could not be checked just now, so this list may be incomplete.{" "}
          <button type="button" className="underline" onClick={() => void load()}>
            Check again
          </button>
        </p>
      ) : null}
      <ul className={data.connections.length === 1 ? "grid gap-3" : "grid gap-3 lg:grid-cols-2"}>
        {data.connections.map((item) => {
          const state = STATE_STYLES[item.status] ?? STATE_STYLES.PENDING;
          return (
            <li key={item.connectionId} className="rounded-2xl border border-edge/10 bg-inset/20 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold">
                  {providerLabel(item.provider)} <span className="font-normal text-copy-65">· {item.displayName}</span>
                </p>
                <span className={`rounded-full border px-3 py-1 text-xs ${state.className}`}>{state.label}</span>
              </div>
              <p className="mt-1 text-xs text-copy-55">{item.externalAccountId}</p>
              {state.hint ? <p className="mt-2 text-sm text-copy-70">{state.hint}</p> : null}
              <dl className="mt-3 space-y-1 text-sm">
                <div className="flex justify-between gap-3">
                  <dt className="text-copy-55">Last completed sync</dt>
                  <dd className="text-copy-80">{formatDateTime(item.lastCompletedSyncAt ?? null)}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-copy-55">Last attempt</dt>
                  <dd className={`text-right ${item.lastSyncAttempt?.status === "FAILED" ? "text-red-700 dark:text-red-300" : "text-copy-80"}`}>
                    {describeAttempt(item.lastSyncAttempt)}
                  </dd>
                </div>
              </dl>
              {(item.status === "REQUIRES_RECONNECT" || item.status === "ERROR") && item.provider !== "SHOPIFY" ? (
                <p className="mt-3 text-sm">
                  Open the SQRATCH app in your Commerce7 admin to reconnect this store.
                </p>
              ) : null}
              {item.provider === "COMMERCE7" ? (
                <div className="mt-4 space-y-4 border-t border-edge/10 pt-4">{renderCommerce7Controls(item)}</div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

type BrandCommerceStatusResponse = {
  id: string;
  name: string;
  connection: CommerceConnectionSummary;
} | null;

const PROVIDER_LABELS: Record<string, string> = {
  SHOPIFY: "Shopify",
  COMMERCE7: "Commerce7",
};

function providerLabel(provider: string): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

function statusLabel(status: string): string {
  switch (status) {
    case "CONNECTED":
      return "Connected";
    case "DISCONNECTED":
      return "Disconnected";
    case "REQUIRES_RECONNECT":
      return "Needs reconnect";
    case "UNINSTALLED":
      return "Uninstalled";
    case "PENDING":
      return "Pending";
    case "ERROR":
      return "Error";
    default:
      return "Not connected";
  }
}

function formatDateTime(value: string | null): string {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Never";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

type Commerce7SettingsSyncResponse = {
  storefrontUrl: string;
  currencyCode: string;
  productRoute: string;
  requiresProductSync: boolean;
};

/**
 * PHASE 20 (settings sync round, Parts 5/6) — read-only Commerce7 store
 * settings, sourced ONLY from Commerce7's own Setting API
 * (`POST /api/brand/commerce/connections/[connectionId]/settings/sync`,
 * see `@/lib/commerce/providers/commerce7-settings-sync`). REPLACES the
 * prior manually-authored storefront form: a Brand Admin can no longer type
 * a Website URL/Currency/Product Route directly — Commerce7 is now the sole
 * source of truth for these three fields, matching what the merchant
 * actually has configured on their own Commerce7 account.
 *
 * Disabled (sync button) whenever the connection is not CONNECTED, since the
 * sync path requires it regardless.
 */
function Commerce7StoreSettingsCard({
  connection,
  onSynced,
}: {
  connection: NonNullable<CommerceConnectionSummary>;
  onSynced(next: Commerce7SettingsSyncResponse): void;
}) {
  const brandFetch = useBrandFetch();
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const disabled = connection.status !== "CONNECTED";
  const hasSettings = Boolean(connection.storefrontUrl && connection.currencyCode && connection.productRoute);

  async function handleSync() {
    setSyncing(true);
    setError(null);
    setMessage(null);
    try {
      const result = await brandFetch<Commerce7SettingsSyncResponse>(
        `/api/brand/commerce/connections/${connection.connectionId}/settings/sync`,
        { method: "POST" },
      );
      setMessage(
        result.requiresProductSync
          ? "Store settings changed. Sync products to refresh prices and product links."
          : "Commerce7 settings synchronized.",
      );
      onSynced(result);
    } catch (syncError) {
      // The route already returns a sanitized message — never the raw
      // Commerce7 Setting response/body.
      setError(getErrorMessage(syncError, "Could not synchronize settings from Commerce7."));
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="rounded-2xl border border-edge/10 bg-inset/20 p-4 space-y-4">
      <div>
        <p className="text-sm font-semibold text-copy-85">Commerce7 store settings</p>
        <p className="mt-1 text-xs leading-5 text-copy-50">
          Read directly from your Commerce7 account&apos;s own settings — SQRATCH never guesses or
          lets these be typed manually.
        </p>
      </div>

      {hasSettings ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="block space-y-1 sm:col-span-2">
            <span className="text-xs text-copy-55">Website URL</span>
            <p className="text-sm text-copy-85">{connection.storefrontUrl}</p>
            <span className="block text-[11px] leading-4 text-copy-40">Synced from Commerce7</span>
          </div>
          <div className="block space-y-1">
            <span className="text-xs text-copy-55">Currency</span>
            <p className="text-sm text-copy-85">{connection.currencyCode}</p>
            <span className="block text-[11px] leading-4 text-copy-40">Synced from Commerce7</span>
          </div>
          <div className="block space-y-1">
            <span className="text-xs text-copy-55">Product Page Route</span>
            <p className="text-sm text-copy-85">{connection.productRoute}</p>
            <span className="block text-[11px] leading-4 text-copy-40">Synced from Commerce7</span>
          </div>
        </div>
      ) : (
        <p className="text-sm text-copy-55">Not synchronized yet.</p>
      )}

      {disabled ? (
        <p className="text-xs text-amber-700 dark:text-amber-300/80">Reconnect this Commerce7 account before syncing settings.</p>
      ) : null}
      {error ? <p className="text-xs text-red-700 dark:text-red-300">{error}</p> : null}
      {message ? <p className="text-xs text-emerald-700 dark:text-emerald-300/90">{message}</p> : null}

      <Button
        onClick={() => void handleSync()}
        disabled={disabled || syncing}
        variant="outline"
        aria-label={`Sync settings from Commerce7: ${connection.displayName}`}
        className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
      >
        {syncing ? "Syncing..." : "Sync settings from Commerce7"}
      </Button>
    </div>
  );
}

function ChecklistRow({ ok, label, detail }: { ok: boolean | null; label: string; detail?: string }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5">
      <div>
        <p className="text-sm text-copy-80">{label}</p>
        {detail ? <p className="mt-0.5 text-xs text-copy-45">{detail}</p> : null}
      </div>
      <span
        className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs ${
          ok === null
            ? "border-edge/15 bg-glass-5 text-copy-50"
            : ok
              ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-700 dark:text-emerald-200/90"
              : "border-amber-400/25 bg-amber-400/10 text-amber-700 dark:text-amber-200/90"
        }`}
      >
        {ok === null ? "—" : ok ? "✓" : "Not yet"}
      </span>
    </div>
  );
}

/**
 * PHASE 19 — PART 15: a Commerce7 setup/readiness checklist, backed by the
 * sanitized diagnostics endpoint (`GET
 * /api/brand/commerce/connections/[connectionId]/diagnostics`). Never
 * claims Commerce7's own webhook subscription is verified — SQRATCH cannot
 * observe that fact, so that line is always static, unconditional guidance
 * to check Commerce7 directly, never a computed checkmark.
 *
 * PHASE 21 (live QA hotfix, Issue 1): `refreshKey` is bumped by the parent
 * after a successful settings sync/disconnect/reconnect (see
 * `nextDiagnosticsRefreshKey` in `./commerce-response-validation.ts`) — none
 * of which change `connectionId`, so it alone was never enough to trigger a
 * re-fetch. No full page or route reload of any kind: this effect re-fetches
 * ONLY the diagnostics endpoint, and only when `connectionId` or
 * `refreshKey` actually changes.
 */
function Commerce7ReadinessChecklist({
  connectionId,
  refreshKey,
}: {
  connectionId: string;
  refreshKey: number;
}) {
  const [diagnostics, setDiagnostics] = useState<Commerce7Diagnostics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        // `fetchJson` already unwraps this route's `{ data }` envelope
        // (no `meta`) — the resolved value IS the diagnostics object.
        const data = await fetchJson<unknown>(
          `/api/brand/commerce/connections/${connectionId}/diagnostics`,
        );
        if (!cancelled) {
          const parsed = parseCommerce7Diagnostics(data);
          if (!parsed) {
            setError("Readiness diagnostics came back in an unexpected format.");
            return;
          }
          setDiagnostics(parsed);
        }
      } catch (loadError) {
        if (!cancelled) setError(getErrorMessage(loadError, "Failed to load readiness checklist."));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connectionId, refreshKey]);

  return (
    <div className="rounded-2xl border border-edge/10 bg-inset/20 p-4 space-y-3">
      <p className="text-sm font-semibold text-copy-85">Commerce7 readiness</p>
      {loading ? (
        <p className="text-sm text-copy-65">Loading...</p>
      ) : error ? (
        <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
      ) : diagnostics ? (
        <div className="divide-y divide-edge/5">
          <ChecklistRow ok={diagnostics.connected} label="Connection" />
          <ChecklistRow ok={diagnostics.storefrontUrlConfigured} label="Website URL configured" />
          <ChecklistRow ok={diagnostics.productRouteConfigured} label="Product route configured" />
          <ChecklistRow ok={diagnostics.currencyConfigured} label="Currency configured" />
          <ChecklistRow
            ok={diagnostics.productsSynced}
            label="Products synced"
            detail={`Last sync: ${formatDateTime(diagnostics.lastProductSyncAt)}`}
          />
          <ChecklistRow
            ok={diagnostics.orderReceiverConfigured}
            label="SQRATCH order webhook receiver"
            detail="Reflects only SQRATCH's own receiver readiness."
          />
          <ChecklistRow
            ok={null}
            label="Commerce7 webhook subscription"
            detail="Not observable from SQRATCH — verify directly in your Commerce7 admin."
          />
          <ChecklistRow
            ok={diagnostics.latestOrderIngestedAt !== null}
            label="Orders ingested"
            detail={`Last order: ${formatDateTime(diagnostics.latestOrderIngestedAt)}`}
          />
        </div>
      ) : null}
    </div>
  );
}

type IngestionHealth = {
  sampleSize: number;
  lagSampleSize: number;
  medianLagMs: number | null;
  maxLagMs: number | null;
  attributedOrders: number;
};

function formatLag(ms: number | null): string {
  if (ms === null) return "Not available";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`;
}

/**
 * P40: how quickly recent orders reached SQRATCH, and how many carry attribution
 * evidence. Read-only and fail soft: a failed load shows a short note and never
 * blocks the rest of the Store page.
 */
// Remount per connection (the parent passes `key`) so a different connection reloads the figures.
function OrderIngestionHealthCard({ provider }: { provider: string }) {
  const [health, setHealth] = useState<IngestionHealth | null>(null);
  const [failed, setFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const attributionSupported = ORDER_ATTRIBUTION_SUPPORTED[provider] !== false;

  const loadHealth = useCallback(async (isCancelled: () => boolean) => {
    setHealth(null);
    setFailed(false);
    try {
      const data = await fetchJson<{ health: IngestionHealth | null }>("/api/brand/commerce/ingestion-health");
      if (!isCancelled()) setHealth(data?.health ?? null);
    } catch {
      if (!isCancelled()) setFailed(true);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadHealth(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, [loadHealth, reloadKey]);

  return (
    <div className="rounded-2xl border border-edge/10 bg-inset/20 p-4 space-y-3">
      <p className="text-sm font-semibold text-copy-85">Recent orders</p>
      {failed ? (
        <p role="alert" className="text-sm text-copy-55">
          Order health is unavailable right now.{" "}
          <button type="button" className="underline" onClick={() => setReloadKey((n) => n + 1)}>
            Retry
          </button>
        </p>
      ) : !health ? (
        <p className="text-sm text-copy-65">Loading...</p>
      ) : health.sampleSize === 0 ? (
        <p className="text-sm text-copy-55">No orders have been received yet.</p>
      ) : (
        <dl className="space-y-1 text-sm">
          <div className="flex justify-between gap-3">
            <dt className="text-copy-55">Time to reach SQRATCH (median)</dt>
            <dd className="text-copy-80">{formatLag(health.medianLagMs)}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-copy-55">Time to reach SQRATCH (longest)</dt>
            <dd className="text-copy-80">{formatLag(health.maxLagMs)}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-copy-55">With attribution evidence</dt>
            <dd className="text-copy-80">
              {attributionSupported
                ? `${health.attributedOrders} of ${health.sampleSize} recent orders`
                : "Not available for Commerce7 yet"}
            </dd>
          </div>
        </dl>
      )}
      <p className="text-[11px] leading-4 text-copy-40">Based on up to the 200 most recent orders.</p>
    </div>
  );
}

type Commerce7DisconnectResponse = { status: "DISCONNECTED" | "ALREADY_DISCONNECTED"; connectionId: string };

/**
 * PHASE 20 HOTFIX (Parts 5/6/8) — the Brand-admin-controlled Commerce7
 * disconnect/reconnect surface. Shown only for a COMMERCE7 connection;
 * Shopify's connect/disconnect lifecycle stays entirely on
 * `/dashboard/brand/shopify` and never routes through here.
 */
function Commerce7ConnectionLifecycleControl({
  connection,
  onChanged,
}: {
  connection: NonNullable<CommerceConnectionSummary>;
  onChanged(action: "DISCONNECTED" | "RECONNECTED"): void;
}) {
  const brandFetch = useBrandFetch();
  const brandRawFetch = useBrandRawFetch();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appNotInstalled, setAppNotInstalled] = useState(false);

  async function handleDisconnect() {
    setBusy(true);
    setError(null);
    try {
      await brandFetch<Commerce7DisconnectResponse>(
        `/api/brand/commerce/connections/${connection.connectionId}/disconnect`,
        { method: "POST" },
      );
      onChanged("DISCONNECTED");
    } catch (disconnectError) {
      setError(getErrorMessage(disconnectError, "Failed to disconnect Commerce7."));
    } finally {
      setBusy(false);
    }
  }

  async function handleReconnect() {
    setBusy(true);
    setError(null);
    setAppNotInstalled(false);
    try {
      // Raw fetch (not the unwrapping `fetchJson`) — the 409 APP_NOT_INSTALLED
      // response carries a `code` this handler needs to branch on directly,
      // which `fetchJson`'s throw-on-error path does not preserve.
      const response = await brandRawFetch(
        `/api/brand/commerce/connections/${connection.connectionId}/reconnect`,
        { method: "POST", credentials: "include" },
      );
      const json = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status === 409 && json?.code === "APP_NOT_INSTALLED") {
          setAppNotInstalled(true);
          return;
        }
        throw new Error(json?.error || "Failed to reconnect Commerce7.");
      }
      onChanged("RECONNECTED");
    } catch (reconnectError) {
      setError(getErrorMessage(reconnectError, "Failed to reconnect Commerce7."));
    } finally {
      setBusy(false);
    }
  }

  if (connection.status === "CONNECTED") {
    return (
      <div className="space-y-2">
        <ConfirmDestructive
          title="Disconnect this Commerce7 store?"
          description="Historical products, orders, and analytics are preserved. New syncs, public product links, and order ingestion stop until you reconnect."
          confirmLabel="Disconnect Commerce7"
          onConfirm={handleDisconnect}
          trigger={
            <Button
              disabled={busy}
              variant="outline"
              aria-label={`Disconnect Commerce7: ${connection.displayName}`}
              className="rounded-full border-red-400/30 bg-transparent text-red-700 dark:text-red-200 hover:bg-red-400/10"
            >
              {busy ? "Disconnecting..." : "Disconnect Commerce7"}
            </Button>
          }
        />
        {error ? <p className="text-xs text-red-700 dark:text-red-300">{error}</p> : null}
        <p className="text-[11px] leading-4 text-copy-40">
          To connect a different Commerce7 store, disconnect this store first, then open/install
          SQRATCH from the other Commerce7 account and link it to this Brand.
        </p>
      </div>
    );
  }

  if (connection.status === "DISCONNECTED") {
    return (
      <div className="space-y-2">
        <Button
          onClick={() => void handleReconnect()}
          disabled={busy}
          aria-label={`Reconnect ${connection.displayName}`}
          className="rounded-full border border-edge bg-primary text-primary-foreground hover:bg-primary/90"
        >
          {busy ? "Reconnecting..." : "Reconnect"}
        </Button>
        {appNotInstalled ? (
          <p className="text-xs text-amber-700 dark:text-amber-300/80">
            SQRATCH is no longer installed in this Commerce7 account. Reinstall it from Commerce7
            Apps &amp; Extensions.
          </p>
        ) : error ? (
          <p className="text-xs text-red-700 dark:text-red-300">{error}</p>
        ) : null}
        <p className="text-[11px] leading-4 text-copy-40">
          You can also connect a different Commerce7 store by opening SQRATCH from that Commerce7
          account.
        </p>
      </div>
    );
  }

  return null;
}

/**
 * PHASE 16C2 — provider-neutral "Store" landing page. Reads
 * `/api/brand/commerce/status` (whichever provider the brand actually uses)
 * rather than assuming Shopify. This is deliberately a thin STATUS surface,
 * not a second connect flow: Shopify connection/OAuth management stays on
 * `/dashboard/brand/shopify` (linked below when relevant), and Commerce7
 * connection happens through the Commerce7 Admin Extension, not a SQRATCH
 * page.
 */
export function BrandCommerceClient() {
  const [status, setStatus] = useState<BrandCommerceStatusResponse>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // PHASE 21 (live QA hotfix, Issue 1): bumped via `nextDiagnosticsRefreshKey`
  // after a successful settings sync/disconnect/reconnect — see
  // `Commerce7ReadinessChecklist`'s own doc comment for why `connectionId`
  // alone was never enough to trigger a diagnostics re-fetch.
  const [diagnosticsRefreshKey, setDiagnosticsRefreshKey] = useState(0);
  // Bumped after a settings sync so the connection list re-reads the synced store settings.
  const [connectionsReloadKey, setConnectionsReloadKey] = useState(0);
  // True once the connections list below is showing the connection facts.
  const [connectionsListShown, setConnectionsListShown] = useState(false);

  const bumpDiagnosticsRefresh = useCallback((event: DiagnosticsRefreshEvent) => {
    setDiagnosticsRefreshKey((key) => nextDiagnosticsRefreshKey(key, event));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchJson<BrandCommerceStatusResponse>(
        "/api/brand/commerce/status",
      );
      setStatus(data);
    } catch (loadError) {
      setError(getErrorMessage(loadError, "Failed to load commerce status."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // PHASE 21: disconnect/reconnect must refresh BOTH the connection status
  // (so the page's own status/settings cards reflect the new state) AND the
  // readiness diagnostics (same connectionId, but status/settings changed
  // underneath it) — no page reload, two targeted re-fetches instead.
  const handleConnectionChanged = useCallback(
    (action: "DISCONNECTED" | "RECONNECTED") => {
      void load();
      bumpDiagnosticsRefresh({
        type: action === "DISCONNECTED" ? "CONNECTION_DISCONNECTED" : "CONNECTION_RECONNECTED",
      });
    },
    [load, bumpDiagnosticsRefresh],
  );

  const connection = status?.connection ?? null;

  // Each authorized Commerce7 connection gets its own settings, readiness and
  // reconnect/disconnect controls, keyed by its own connectionId. Every route
  // behind these controls scopes by the caller's brand plus that connectionId.
  const renderCommerce7Controls = (item: NonNullable<CommerceConnectionSummary>) => (
    <>
      <Commerce7StoreSettingsCard
        connection={item}
        onSynced={() => {
          setConnectionsReloadKey((key) => key + 1);
          bumpDiagnosticsRefresh({ type: "SETTINGS_SYNC_SUCCEEDED" });
        }}
      />
      <Commerce7ReadinessChecklist connectionId={item.connectionId} refreshKey={diagnosticsRefreshKey} />
      <Commerce7ConnectionLifecycleControl connection={item} onChanged={handleConnectionChanged} />
    </>
  );

  return (
    <BrandPageShell
      title="Store"
      description="The commerce store connected to this brand — whichever provider it uses."
    >
      <PageCard>
        {loading ? (
          <p className="text-sm text-copy-65">Loading store status...</p>
        ) : error ? (
          <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
        ) : (
          <div className="space-y-5">
            <ConnectionsListShownContext.Provider value={setConnectionsListShown}>
              <ConnectionsOverview reloadKey={connectionsReloadKey} renderCommerce7Controls={renderCommerce7Controls} />
            </ConnectionsListShownContext.Provider>
            {connectionsListShown ? null : (
              <>
                <div className="grid gap-4 lg:grid-cols-3">
                  <div className="rounded-2xl border border-edge/10 bg-inset/20 p-4">
                    <p className="text-sm text-copy-55">Provider</p>
                    <p className="mt-2 text-lg font-semibold">
                      {connection ? providerLabel(connection.provider) : "Not connected"}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-edge/10 bg-inset/20 p-4">
                    <p className="text-sm text-copy-55">Status</p>
                    <p className="mt-2 text-lg font-semibold">
                      {connection ? statusLabel(connection.status) : "Not connected"}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-edge/10 bg-inset/20 p-4">
                    <p className="text-sm text-copy-55">Last completed catalog sync</p>
                    <p className="mt-2 text-sm text-copy-80">
                      {formatDateTime(connection?.lastCompletedSyncAt ?? null)}
                    </p>
                    {connection ? (
                      <p className="mt-1 text-xs text-copy-55">Last attempt: {describeAttempt(connection.lastSyncAttempt)}</p>
                    ) : null}
                  </div>
                </div>

                <div className="rounded-2xl border border-edge/10 bg-inset/20 p-4">
                  <p className="text-sm text-copy-55">Connected account</p>
                  <p className="mt-2 text-sm text-copy-80">
                    {connection
                      ? `${connection.displayName} (${connection.externalAccountId})`
                      : "No store connected yet."}
                  </p>
                </div>
              </>
            )}

            {connection ? <OrderIngestionHealthCard key={connection.connectionId} provider={connection.provider} /> : null}

            {!connection ? (
              <p className="text-xs leading-5 text-copy-50">
                Connect Shopify from the{" "}
                <a href="/dashboard/brand/shopify" className="underline hover:text-copy-80">
                  Shopify page
                </a>
                , or install the SQRATCH app from your Commerce7 admin and link
                it to this brand.
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-edge/10 pt-5">
              <div className="flex flex-wrap items-center gap-3">
                <Button asChild className="rounded-full border border-edge bg-primary text-primary-foreground hover:bg-primary/90">
                  <a href="/dashboard/brand/products">View products</a>
                </Button>
                {connection ? (
                  <Button
                    asChild
                    variant="outline"
                    className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
                  >
                    <Link href="/dashboard/brand/commerce/orders">Order operations</Link>
                  </Button>
                ) : null}
              </div>

              {connection?.provider === "SHOPIFY" ? (
                <Button
                  asChild
                  variant="outline"
                  className={
                    connection.status === "REQUIRES_RECONNECT" || connection.status === "ERROR"
                      ? "rounded-full border-amber-400/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-200"
                      : "rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
                  }
                >
                  <a href="/dashboard/brand/shopify" aria-label={`Manage Shopify connection: ${connection.displayName}`}>
                    Manage Shopify connection
                  </a>
                </Button>
              ) : null}
            </div>
          </div>
        )}
      </PageCard>
    </BrandPageShell>
  );
}
