export type AdminCampaignSaved = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  isActive: boolean;
  brand: { id: string } | null;
};

export type AdminCampaignDraft = {
  name: string;
  slug: string;
  description: string;
  brandId: string;
  isActive: boolean;
};

/** The editable form values that correspond to a saved campaign. */
export function toCampaignDraft(campaign: AdminCampaignSaved): AdminCampaignDraft {
  return {
    name: campaign.name,
    slug: campaign.slug,
    description: campaign.description || "",
    brandId: campaign.brand?.id || "",
    isActive: campaign.isActive,
  };
}

export function areCampaignDraftsEqual(a: AdminCampaignDraft, b: AdminCampaignDraft) {
  return (
    a.name === b.name &&
    a.slug === b.slug &&
    a.description === b.description &&
    a.brandId === b.brandId &&
    a.isActive === b.isActive
  );
}

/** True when the draft differs from the saved campaign (a missing draft is clean). */
export function isCampaignDraftDirty(
  saved: AdminCampaignSaved,
  draft: AdminCampaignDraft | undefined,
) {
  return !!draft && !areCampaignDraftsEqual(toCampaignDraft(saved), draft);
}

/**
 * Drafts after a reload. A draft is reset only when its saved campaign changed
 * (or the campaign is new); edits on rows whose saved value is unchanged survive,
 * so saving one row never discards another row's unsaved edits.
 */
export function reconcileCampaignDrafts(
  previous: AdminCampaignSaved[] | null,
  drafts: Record<string, AdminCampaignDraft>,
  next: AdminCampaignSaved[],
): Record<string, AdminCampaignDraft> {
  const previousById = new Map((previous ?? []).map((campaign) => [campaign.id, campaign]));
  const result: Record<string, AdminCampaignDraft> = {};
  for (const campaign of next) {
    const fresh = toCampaignDraft(campaign);
    const before = previousById.get(campaign.id);
    const existing = drafts[campaign.id];
    result[campaign.id] =
      existing && before && areCampaignDraftsEqual(toCampaignDraft(before), fresh)
        ? existing
        : fresh;
  }
  return result;
}
