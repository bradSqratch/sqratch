/**
 * Advisory campaign readiness. PURE: no I/O, no clock. The route gathers facts
 * with brand-scoped queries; this function only classifies them.
 *
 * Advisory means advisory: nothing here (or anywhere that consumes it) may
 * block saving, activating or publishing a campaign. A content-only campaign
 * (published experience, no commerce connection) has no blocker and is ready.
 */
import { campaignWorkspaceLinks } from "@/lib/campaign-workspace";

export type CampaignReadinessLevel =
  | "BLOCKER"
  | "WARNING"
  | "OPTIONAL"
  | "PROVIDER_LIMITATION";

export type CampaignReadinessItemId =
  | "NO_PUBLISHED_EXPERIENCE"
  | "DRAFT_EXPERIENCE_ATTACHED"
  | "NO_QR_CODES"
  | "QR_NOT_EXPORTED"
  | "NO_CURATED_PRODUCTS"
  | "NO_REWARD_OFFER"
  | "ORDER_ATTRIBUTION_UNAVAILABLE";

export type CampaignReadinessItem = {
  id: CampaignReadinessItemId;
  level: CampaignReadinessLevel;
  message: string;
  href: string;
  linkLabel: string;
};

export type CampaignReadinessConnection = {
  provider: string;
  status: string;
  grantedScopes: readonly string[];
};

export type CampaignReadinessInput = {
  campaign: { id: string; name: string };
  /** Experiences attached to this campaign (CampaignExperience rows). */
  experiences: ReadonlyArray<{ isActive: boolean }>;
  qrCodeCount: number;
  /** Batches of this campaign that were ever exported (csvExportedAt set). */
  exportedBatchCount: number;
  /** Active CampaignCommerceProduct rows. */
  curatedProductCount: number;
  /** Active (live) reward offers of the campaign's Brand; offers are Brand-level. */
  activeRewardOfferCount: number;
  /** The Brand's preferred commerce connection, or null for content-only. */
  connection: CampaignReadinessConnection | null;
};

export type CampaignReadiness = {
  /** True when there is no BLOCKER. Warnings and optional items never unready a campaign. */
  ready: boolean;
  items: CampaignReadinessItem[];
};

const LEVEL_ORDER: Record<CampaignReadinessLevel, number> = {
  BLOCKER: 0,
  WARNING: 1,
  PROVIDER_LIMITATION: 2,
  OPTIONAL: 3,
};

/** Connection states where nobody has a live commerce link to attribute orders against. */
const INACTIVE_CONNECTION_STATUSES = new Set(["DISCONNECTED", "UNINSTALLED"]);

function providerOrderAttributionLimitation(
  connection: CampaignReadinessConnection,
): string | null {
  if (INACTIVE_CONNECTION_STATUSES.has(connection.status)) return null;
  if (connection.status !== "CONNECTED") {
    return "The commerce connection needs attention (reconnect it), so orders cannot be attributed to this campaign until it is healthy again.";
  }
  // Shopify only ingests orders with the read_orders scope. Commerce7 order
  // attribution does not depend on a granted scope.
  if (connection.provider === "SHOPIFY" && !connection.grantedScopes.includes("read_orders")) {
    return "The Shopify connection does not have the read_orders permission, so orders cannot be attributed to this campaign. Reconnect Shopify to grant it.";
  }
  return null;
}

/**
 * The one thing worth doing next: the first blocker, else the first warning. Optional suggestions
 * and provider limitations are never promoted, so a ready campaign has no "next step".
 */
export function nextReadinessStep(readiness: CampaignReadiness): CampaignReadinessItem | null {
  return (
    readiness.items.find((item) => item.level === "BLOCKER") ??
    readiness.items.find((item) => item.level === "WARNING") ??
    null
  );
}

export function evaluateCampaignReadiness(input: CampaignReadinessInput): CampaignReadiness {
  const links = campaignWorkspaceLinks(input.campaign.id, input.campaign.name);
  const items: CampaignReadinessItem[] = [];

  const publishedCount = input.experiences.filter((experience) => experience.isActive).length;
  const draftCount = input.experiences.length - publishedCount;

  if (publishedCount === 0) {
    items.push({
      id: "NO_PUBLISHED_EXPERIENCE",
      level: "BLOCKER",
      message: "No published experience is attached, so visitors have nothing to open from this campaign.",
      href: links.experiences,
      linkLabel: "Attach an experience",
    });
  }
  if (draftCount > 0) {
    items.push({
      id: "DRAFT_EXPERIENCE_ATTACHED",
      level: "WARNING",
      message: `${draftCount} attached experience${draftCount === 1 ? " is a draft" : "s are drafts"} and will not be visible until published.`,
      href: links.experiences,
      linkLabel: "Review experiences",
    });
  }

  if (input.qrCodeCount === 0) {
    items.push({
      id: "NO_QR_CODES",
      level: "WARNING",
      message: "No QR codes exist for this campaign yet.",
      href: links.newQrBatch,
      linkLabel: "Create a QR batch",
    });
  } else if (input.exportedBatchCount === 0) {
    items.push({
      id: "QR_NOT_EXPORTED",
      level: "WARNING",
      message: "QR codes exist but no batch has been exported for printing yet.",
      href: links.qr,
      linkLabel: "Export a batch",
    });
  }

  if (input.curatedProductCount === 0) {
    items.push({
      id: "NO_CURATED_PRODUCTS",
      level: "OPTIONAL",
      message: "No products are curated for this campaign. Optional: only needed to feature products.",
      href: links.products,
      linkLabel: "Curate products",
    });
  }
  if (input.activeRewardOfferCount === 0) {
    items.push({
      id: "NO_REWARD_OFFER",
      level: "OPTIONAL",
      message: "No active reward offer exists for this brand. Optional: only needed to reward points.",
      href: links.rewards,
      linkLabel: "Brand rewards",
    });
  }

  if (input.connection) {
    const limitation = providerOrderAttributionLimitation(input.connection);
    if (limitation) {
      items.push({
        id: "ORDER_ATTRIBUTION_UNAVAILABLE",
        level: "PROVIDER_LIMITATION",
        message: limitation,
        href: links.commerce,
        linkLabel: "Open commerce connection",
      });
    }
  }

  items.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
  return { ready: !items.some((item) => item.level === "BLOCKER"), items };
}
