import {
  CommerceInstallationStatus,
  CommerceProvider,
  type Prisma,
} from "@prisma/client";
import prisma from "@/lib/prisma";
import {
  commerce7RoleCanLink,
  normalizeCommerce7Tenant,
  verifyCommerce7AccountToken,
} from "@/lib/commerce/providers/commerce7";
import { createLinkIntent } from "@/lib/commerce/provider-installation";
import {
  describeConnectionStatus,
  type StatusConnectionState,
} from "@/lib/commerce/connection-status-view";
import {
  EmbeddedFrame,
  Facts,
  NewTabAction,
  Note,
  Panel,
  PanelLayout,
  SuccessDot,
  Tenant,
  type PanelTone,
} from "./embed-panel";

/** Existing authenticated Store workspace. Authorization is enforced there; nothing from this page is forwarded. */
const STORE_WORKSPACE_HREF = "/dashboard/brand/commerce";

function Shell({
  children,
  tone = "neutral",
  live,
}: {
  children: React.ReactNode;
  tone?: PanelTone;
  live?: "alert" | "status";
}) {
  return (
    <EmbeddedFrame>
      <Panel tone={tone} live={live}>
        {children}
      </Panel>
    </EmbeddedFrame>
  );
}

/**
 * /commerce7/connect — the Commerce7 Admin App Extension page.
 *
 * Commerce7 renders this inside an admin iframe and supplies `tenantId` and
 * `account` (an account JWT) as query parameters.
 *
 * AUTHORIZATION MODEL: the account token is NEVER decoded locally to decide
 * anything. It is forwarded to Commerce7's `GET /v1/account/user`, whose
 * response is the sole authority on who the caller is and what role they hold.
 * A locally-parsed JWT proves nothing about validity, tenant binding, or role.
 *
 * The token is never logged and never persisted.
 *
 * This page performs NO SQRATCH authentication. Asking for SQRATCH credentials
 * inside a third-party iframe would be a phishing-shaped pattern; instead the
 * Connect button opens a TOP-LEVEL SQRATCH page carrying a one-time token.
 */
export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function readParam(
  params: Record<string, string | string[] | undefined>,
  key: string,
): string | null {
  const value = params[key];
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return null;
}

export default async function Commerce7ConnectPage({
  searchParams,
}: {
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const tenantId = normalizeCommerce7Tenant(readParam(params, "tenantId"));
  const accountToken = readParam(params, "account");

  if (!tenantId || !accountToken) {
    return (
      <Shell tone="error" live="alert">
        <PanelLayout title="Missing Commerce7 context" />
        <Note>
          Open this page from the SQRATCH app inside your Commerce7 admin.
        </Note>
      </Shell>
    );
  }

  // Authoritative identity check against Commerce7 itself.
  const verification = await verifyCommerce7AccountToken({
    tenant: tenantId,
    accountToken,
  });

  if (!verification.ok) {
    return (
      <Shell tone="error" live="alert">
        <PanelLayout title="Could not verify your Commerce7 account" />
        <Note>
          {verification.reason === "UNAUTHORIZED"
            ? "Your Commerce7 session has expired or is not permitted. Reload this page from your Commerce7 admin and try again."
            : "Commerce7 could not be reached right now. Please try again shortly."}
        </Note>
      </Shell>
    );
  }

  const installation = await prisma.commerceProviderInstallation.findUnique({
    where: {
      provider_externalAccountId: {
        provider: CommerceProvider.COMMERCE7,
        externalAccountId: tenantId,
      },
    },
    select: { id: true, status: true },
  });

  if (
    !installation ||
    installation.status !== CommerceInstallationStatus.INSTALLED
  ) {
    return (
      <Shell tone="error" live="alert">
        <PanelLayout title="SQRATCH is not installed on this tenant" />
        <Note>
          Install the SQRATCH app on <Tenant>{tenantId}</Tenant> from the
          Commerce7 App Store, then reopen this page.
        </Note>
      </Shell>
    );
  }

  // Already linked -> read-only status, no new intent is minted.
  const connection = await prisma.commerceConnection.findUnique({
    where: {
      provider_externalAccountId: {
        provider: CommerceProvider.COMMERCE7,
        externalAccountId: tenantId,
      },
    },
    select: { status: true, brand: { select: { name: true } } },
  });

  if (connection) {
    // The stored status is shown in plain words through the same helper every
    // Brand page uses; the raw enum is never rendered. Only a healthy
    // connection is presented as "Connected".
    const view = describeConnectionStatus({
      load: "ok",
      provider: "COMMERCE7",
      status: connection.status as StatusConnectionState,
    });
    const healthy = connection.status === "CONNECTED";

    const tone: PanelTone = healthy
      ? "success"
      : connection.status === "ERROR"
        ? "error"
        : "warning";

    return (
      <Shell tone={tone} live="status">
        <PanelLayout
          indicator={healthy ? <SuccessDot /> : undefined}
          title={healthy ? "Connected to SQRATCH" : view.headline}
          action={
            <NewTabAction href={STORE_WORKSPACE_HREF}>
              Open SQRATCH
            </NewTabAction>
          }
        >
          <Facts
            items={[
              { label: "SQRATCH brand", value: connection.brand.name },
              {
                label: "Commerce7 tenant",
                value: <span className="break-all">{tenantId}</span>,
              },
              { label: "Status", value: view.label },
            ]}
          />
          {healthy ? null : (
            <Note>
              {view.detail ? `${view.detail} ` : ""}
              Open SQRATCH to review this connection in your Store workspace.
            </Note>
          )}
        </PanelLayout>
      </Shell>
    );
  }

  // Unlinked -> require a privileged Commerce7 role before minting an intent.
  if (!commerce7RoleCanLink(verification.user.role)) {
    return (
      <Shell tone="error" live="alert">
        <PanelLayout title="Additional Commerce7 permission required" />
        <Note>
          Connecting <Tenant>{tenantId}</Tenant> to a SQRATCH brand must be done
          by a Commerce7 Admin Owner. Please ask an Admin Owner to complete the
          connection.
        </Note>
      </Shell>
    );
  }

  const intent = await prisma.$transaction((tx) =>
    createLinkIntent(tx as Prisma.TransactionClient, {
      installationId: installation.id,
    }),
  );

  // Application-relative on purpose: this page is already served from the
  // correct SQRATCH origin, so the destination must never be derived from a
  // caller-suppliable value (Host, X-Forwarded-Host, Referer, Origin). A
  // relative href always resolves against the page's own origin regardless of
  // what any request header claims.
  const linkUrl = `/commerce7/link?t=${encodeURIComponent(intent.rawToken)}`;

  return (
    <Shell>
      <PanelLayout
        title="Connect to SQRATCH"
        subtitle={
          <>
            Commerce7 tenant: <Tenant>{tenantId}</Tenant>
          </>
        }
        action={<NewTabAction href={linkUrl}>Connect to SQRATCH</NewTabAction>}
      >
        <Note>
          SQRATCH opens in a new tab where you sign in and choose a brand to
          connect. This link expires in 10 minutes.
        </Note>
      </PanelLayout>
    </Shell>
  );
}
