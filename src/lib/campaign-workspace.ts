/**
 * Pure link builders for the brand campaign workspace (tabs + readiness fixes).
 * Every target is an EXISTING page; nothing here introduces a route. Global
 * pages that already honor a `campaignId` URL filter (qr-batches, analytics)
 * receive it; the rewards page is Brand-level and has no campaign filter.
 */
const BASE = "/dashboard/brand";

export type CampaignWorkspaceTabKey =
  | "overview"
  | "experiences"
  | "products"
  | "rewards"
  | "qr"
  | "analytics";

export type CampaignWorkspaceTab = {
  key: CampaignWorkspaceTabKey;
  label: string;
  href: string;
  /** Pathname prefix that marks this tab active while inside the workspace. */
  activePrefix: string;
};

function withQuery(path: string, query: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value) params.set(key, value);
  }
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}

export function campaignWorkspaceLinks(campaignId: string, campaignName?: string | null) {
  const id = encodeURIComponent(campaignId);
  return {
    overview: `${BASE}/campaigns/${id}/edit`,
    experiences: `${BASE}/campaigns/${id}/experiences`,
    products: `${BASE}/campaigns/${id}/products`,
    rewards: `${BASE}/rewards`,
    qr: withQuery(`${BASE}/qr-batches`, { campaignId, campaignName: campaignName || undefined }),
    newQrBatch: withQuery(`${BASE}/qr-batches/new`, { campaignId }),
    analytics: withQuery(`${BASE}/analytics`, { campaignId }),
    commerce: `${BASE}/commerce`,
  };
}

/** Fired on `window` after the campaign edit form saves, so the header and readiness strip re-read. */
export const CAMPAIGN_SAVED_EVENT = "sqratch:campaign-saved";

export function campaignWorkspaceTabs(
  campaignId: string,
  campaignName?: string | null,
): CampaignWorkspaceTab[] {
  const links = campaignWorkspaceLinks(campaignId, campaignName);
  const id = encodeURIComponent(campaignId);
  return [
    { key: "overview", label: "Overview", href: links.overview, activePrefix: `${BASE}/campaigns/${id}/edit` },
    { key: "experiences", label: "Experiences", href: links.experiences, activePrefix: `${BASE}/campaigns/${id}/experiences` },
    { key: "products", label: "Products", href: links.products, activePrefix: `${BASE}/campaigns/${id}/products` },
    { key: "rewards", label: "Brand rewards", href: links.rewards, activePrefix: `${BASE}/rewards` },
    { key: "qr", label: "QR codes", href: links.qr, activePrefix: `${BASE}/qr-batches` },
    { key: "analytics", label: "Analytics", href: links.analytics, activePrefix: `${BASE}/analytics` },
  ];
}

export function isCampaignWorkspaceTabActive(tab: CampaignWorkspaceTab, pathname: string): boolean {
  return pathname === tab.activePrefix || pathname.startsWith(`${tab.activePrefix}/`);
}
