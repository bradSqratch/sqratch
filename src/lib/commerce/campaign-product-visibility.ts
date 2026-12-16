import type { CampaignProductRow } from "@/app/(withSidebar)/dashboard/brand/commerce/commerce-response-validation";

/**
 * Pure presentation rules for a campaign product row. Kept free of React so the
 * copy and the assignment-button gating can be tested directly.
 */

export type CampaignAssignmentAction = {
  label: "Deactivate" | "Reactivate" | "Assign";
  disabled: boolean;
  reason: string | null;
};

type VisibilityRow = Pick<
  CampaignProductRow,
  "isVisibleInShop" | "isCampaignEligible" | "isAvailable" | "hasPublicStorefrontUrl" | "assignment"
>;

export function explainCampaignProductVisibility(row: VisibilityRow): string {
  if (!row.hasPublicStorefrontUrl) {
    return "Not currently public on the merchant storefront; it will not render publicly until provider publication is confirmed.";
  }
  if (!row.isAvailable) {
    return "Product is unavailable in the catalog and will not render publicly.";
  }
  const assignmentActive = row.assignment?.isActive === true;
  if (assignmentActive && !row.isCampaignEligible) {
    return "Assigned, hidden until approved for campaigns.";
  }
  if (assignmentActive && !row.isVisibleInShop) {
    return "Visible through this campaign assignment only while the store is connected.";
  }
  if (row.assignment && !assignmentActive && row.isVisibleInShop) {
    return "Campaign assignment inactive. This product can still appear through the Brand storefront.";
  }
  if (assignmentActive && row.isVisibleInShop) {
    return "Active in this campaign and visible in the Brand storefront while the store is connected.";
  }
  if (!row.assignment && row.isVisibleInShop) {
    return "Not assigned to this campaign. Visible through the Brand storefront while the store is connected.";
  }
  return "Not assigned to this campaign and hidden from Brand storefront.";
}

/** Why a product cannot be assigned or reactivated, or null when it can. */
function assignmentBlockReason(row: VisibilityRow): string | null {
  if (!row.isCampaignEligible) {
    return "Not campaign-eligible, so it cannot be assigned to a campaign.";
  }
  if (!row.isAvailable) {
    return "Unavailable in the catalog, so it cannot be assigned to a campaign.";
  }
  return null;
}

export function campaignAssignmentAction(row: VisibilityRow): CampaignAssignmentAction {
  if (row.assignment?.isActive) {
    return { label: "Deactivate", disabled: false, reason: null };
  }
  const reason = assignmentBlockReason(row);
  return {
    label: row.assignment ? "Reactivate" : "Assign",
    disabled: reason !== null,
    reason,
  };
}
