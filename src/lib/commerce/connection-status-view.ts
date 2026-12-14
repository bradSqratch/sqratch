/**
 * The single decision every Brand page uses to describe a commerce connection.
 *
 * Pure and client-safe: no Prisma runtime import, no I/O. Pages load their own
 * data and pass it in; this module only decides the words, tone and next action,
 * so Store, Products, Orders, Rewards and the Overview can never disagree.
 *
 * Rules that must hold:
 *  - "Reconnect" is offered ONLY when the stored status requires it
 *    (REQUIRES_RECONNECT or ERROR). Nothing else may imply it.
 *  - A stale catalog alone is never a reconnect reason.
 *  - A status that could not be loaded reads "Status unavailable" with Retry.
 */

export type StatusProvider = "SHOPIFY" | "COMMERCE7";

export type StatusConnectionState =
  | "PENDING"
  | "CONNECTED"
  | "REQUIRES_RECONNECT"
  | "DISCONNECTED"
  | "UNINSTALLED"
  | "ERROR";

export type ConnectionStatusTone = "ok" | "warning" | "danger" | "neutral";

export type ConnectionStatusAction =
  | { kind: "reconnect"; href: string; label: string }
  | { kind: "retry"; label: string }
  | { kind: "sync"; href: string; label: string }
  | { kind: "connect"; href: string; label: string }
  | null;

export type ConnectionStatusView = {
  kind:
    | "loading"
    | "unavailable"
    | "not_connected"
    | "pending"
    | "reconnect"
    | "error"
    | "disconnected"
    | "uninstalled"
    | "connected"
    | "connected_attention";
  tone: ConnectionStatusTone;
  /** Short pill text. */
  label: string;
  /** One full sentence a page can show on its own. */
  headline: string;
  /** Optional second sentence with the supporting fact. */
  detail: string | null;
  action: ConnectionStatusAction;
};

export type ConnectionStatusInput = {
  load: "loading" | "error" | "ok";
  provider: StatusProvider | null;
  status: StatusConnectionState | null;
  /** ISO string or Date of the last COMPLETED catalog sync, or null when there is none. */
  lastCompletedSyncAt?: string | Date | null;
  /** `unavailable` means the history read itself failed, which is not the same as "never synced". */
  syncHistory?: "available" | "unavailable";
  lastAttempt?: { status: string; stale?: boolean } | null;
  now?: Date;
};

export const PROVIDER_LABELS: Record<StatusProvider, string> = {
  SHOPIFY: "Shopify",
  COMMERCE7: "Commerce7",
};

export const RECONNECT_HREF: Record<StatusProvider, string> = {
  SHOPIFY: "/dashboard/brand/shopify",
  COMMERCE7: "/dashboard/brand/commerce",
};

const STORE_HREF = "/dashboard/brand/commerce";
const PRODUCTS_HREF = "/dashboard/brand/products";

/** "Oct 8", or "Oct 8, 2025" when the year differs from `now`. Always UTC so it matches the stored instant. */
export function formatShortDate(value: string | Date, now: Date = new Date()): string | null {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const sameYear = date.getUTCFullYear() === now.getUTCFullYear();
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: "UTC",
  });
}

function providerName(provider: StatusProvider | null): string {
  return provider ? PROVIDER_LABELS[provider] : "Your store";
}

export function describeConnectionStatus(input: ConnectionStatusInput): ConnectionStatusView {
  const now = input.now ?? new Date();
  const name = providerName(input.provider);

  if (input.load === "loading") {
    return {
      kind: "loading",
      tone: "neutral",
      label: "Checking",
      headline: "Checking the store connection…",
      detail: null,
      action: null,
    };
  }

  if (input.load === "error") {
    return {
      kind: "unavailable",
      tone: "neutral",
      label: "Status unavailable",
      headline: "Status unavailable",
      detail: "We couldn't check the store connection just now.",
      action: { kind: "retry", label: "Retry" },
    };
  }

  const status = input.status;

  if (!status) {
    return {
      kind: "not_connected",
      tone: "neutral",
      label: "Not connected",
      headline: input.provider ? `${name} isn't connected` : "No store connected yet",
      detail: null,
      action: input.provider
        ? { kind: "connect", href: RECONNECT_HREF[input.provider], label: `Connect ${name}` }
        : { kind: "connect", href: STORE_HREF, label: "Connect a store" },
    };
  }

  const href = input.provider ? RECONNECT_HREF[input.provider] : STORE_HREF;

  switch (status) {
    case "REQUIRES_RECONNECT":
      return {
        kind: "reconnect",
        tone: "warning",
        label: "Needs reconnect",
        headline: `Reconnect ${name} to resume updates`,
        detail: "Your products and orders stay readable in the meantime.",
        action: { kind: "reconnect", href, label: `Reconnect ${name}` },
      };
    case "ERROR":
      return {
        kind: "error",
        tone: "danger",
        label: "Error",
        headline: `Reconnect ${name} to resume updates`,
        detail: "This connection is in an error state. Contact support if it continues.",
        action: { kind: "reconnect", href, label: `Reconnect ${name}` },
      };
    case "UNINSTALLED":
      return {
        kind: "uninstalled",
        tone: "neutral",
        label: "Uninstalled",
        headline: `The SQRATCH app was uninstalled from ${name}`,
        detail: "Products and history are kept.",
        action: { kind: "connect", href, label: `Reconnect ${name}` },
      };
    case "DISCONNECTED":
      return {
        kind: "disconnected",
        tone: "neutral",
        label: "Disconnected",
        headline: `${name} is disconnected`,
        detail: "Products and history are kept.",
        action: { kind: "connect", href, label: `Reconnect ${name}` },
      };
    case "PENDING":
      return {
        kind: "pending",
        tone: "neutral",
        label: "Pending",
        headline: `${name} setup hasn't finished`,
        detail: null,
        action: { kind: "connect", href, label: "Finish setup" },
      };
    default:
      break;
  }

  // CONNECTED from here on. Nothing below may ask for a reconnect.
  const lastSync = input.lastCompletedSyncAt ? formatShortDate(input.lastCompletedSyncAt, now) : null;
  const attempt = input.lastAttempt ?? null;
  const attemptDidNotFinish =
    attempt !== null && (attempt.stale === true || attempt.status === "FAILED" || attempt.status === "PARTIAL");

  if (attempt && attempt.status === "RUNNING" && attempt.stale !== true) {
    return {
      kind: "connected",
      tone: "ok",
      label: "Connected",
      headline: `${name} connected`,
      detail: lastSync
        ? `A product update is in progress. Products last updated ${lastSync}.`
        : "A product update is in progress.",
      action: null,
    };
  }

  if (attemptDidNotFinish) {
    return {
      kind: "connected_attention",
      tone: "warning",
      label: "Connected",
      headline: `${name} connected`,
      detail: lastSync
        ? `The last product update didn't finish. Products last updated ${lastSync}.`
        : "The last product update didn't finish.",
      action: { kind: "sync", href: PRODUCTS_HREF, label: "Update products" },
    };
  }

  if (input.syncHistory === "unavailable") {
    return {
      kind: "connected",
      tone: "ok",
      label: "Connected",
      headline: `${name} connected`,
      detail: "Update history is unavailable right now.",
      action: null,
    };
  }

  if (!lastSync) {
    return {
      kind: "connected",
      tone: "ok",
      label: "Connected",
      headline: `${name} connected`,
      detail: "Products haven't been synced yet.",
      action: { kind: "sync", href: PRODUCTS_HREF, label: "Sync products" },
    };
  }

  return {
    kind: "connected",
    tone: "ok",
    label: "Connected",
    headline: `${name} connected`,
    detail: `Products last updated ${lastSync}.`,
    action: null,
  };
}

export type OperationFailureInput = {
  provider: StatusProvider | null;
  httpStatus: number | null;
  code?: string | null;
  storedStatus?: StatusConnectionState | null;
};

export type OperationFailureView = {
  message: string;
  retry: boolean;
  reconnect: { href: string; label: string } | null;
};

/**
 * Words for a single failed action (loading products, saving an offer).
 * A one-off failure is "try again" unless the stored status says the connection
 * truly needs reconnecting.
 */
export function describeProviderOperationFailure(input: OperationFailureInput): OperationFailureView {
  const name = providerName(input.provider);
  const needsReconnect = input.storedStatus === "REQUIRES_RECONNECT" || input.storedStatus === "ERROR";

  if (needsReconnect) {
    return {
      message: `Reconnect ${name} to resume updates.`,
      retry: false,
      reconnect: {
        href: input.provider ? RECONNECT_HREF[input.provider] : STORE_HREF,
        label: `Reconnect ${name}`,
      },
    };
  }

  const transient =
    input.code === "TEMPORARILY_UNAVAILABLE" ||
    input.httpStatus === null ||
    input.httpStatus >= 500 ||
    input.httpStatus === 429;

  return {
    message: transient
      ? `${name} is temporarily unavailable. Try again.`
      : `We couldn't load this from ${name}. Try again.`,
    retry: true,
    reconnect: null,
  };
}

/**
 * A failed provider request is judged against the connection's CURRENT state, not whatever was
 * loaded with the page: `refresh` re-reads the shared status first. A temporary failure offers
 * Retry; Reconnect appears only when the refreshed status says the connection needs it. If the
 * refresh itself fails the status is unknown, so the answer stays "try again" and never
 * "reconnect".
 */
export async function describeProviderFailureAfterRefresh(input: {
  provider: StatusProvider | null;
  httpStatus: number | null;
  code?: string | null;
  refresh: () => Promise<StatusConnectionState | null>;
}): Promise<OperationFailureView> {
  let refreshed: StatusConnectionState | null = null;
  try {
    refreshed = await input.refresh();
  } catch {
    refreshed = null;
  }
  return describeProviderOperationFailure({
    provider: input.provider,
    httpStatus: input.httpStatus,
    code: input.code,
    storedStatus: refreshed,
  });
}
