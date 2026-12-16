"use client";

import { useEffect, useRef, useState } from "react";
import { AdminPageShell } from "@/components/admin/page-shell";
import { ConfirmDestructive } from "@/components/confirm-destructive";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { PageCard } from "@/components/experience/experience-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { buildBrandOptions, isBrandSelectionValid } from "@/lib/admin-brand-options";
import {
  isCampaignDraftDirty,
  reconcileCampaignDrafts,
  toCampaignDraft,
  type AdminCampaignDraft,
} from "@/lib/admin-campaign-drafts";

type BrandOption = {
  id: string;
  name: string;
  slug: string;
};

type CampaignListItem = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  brand: BrandOption | null;
  counts: {
    qrBatches: number;
    experiences: number;
    unlocks: number;
  };
};

type CampaignsResponse = {
  campaigns: CampaignListItem[];
  brands: BrandOption[];
};

type CampaignDraft = AdminCampaignDraft;

function slugifyValue(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export default function AdminCampaignsPage() {
  const [data, setData] = useState<CampaignsResponse | null>(null);
  const [drafts, setDrafts] = useState<Record<string, CampaignDraft>>({});
  const [createForm, setCreateForm] = useState<CampaignDraft>({
    name: "",
    slug: "",
    description: "",
    brandId: "",
    isActive: true,
  });
  const [createSlugTouched, setCreateSlugTouched] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [editingIds, setEditingIds] = useState<string[]>([]);
  const [confirmCloseId, setConfirmCloseId] = useState<string | null>(null);
  const savedRef = useRef<CampaignListItem[] | null>(null);

  const dirtyIds = (data?.campaigns ?? [])
    .filter((campaign) => isCampaignDraftDirty(campaign, drafts[campaign.id]))
    .map((campaign) => campaign.id);
  const createDirty =
    !!createForm.name || !!createForm.slug || !!createForm.description || !!createForm.brandId;
  // One aggregate flag per form group: any dirty row or the create form guards reload/navigation.
  useUnsavedChanges(dirtyIds.length > 0);
  useUnsavedChanges(createDirty);

  useEffect(() => {
    void loadCampaigns();
  }, []);

  async function loadCampaigns() {
    setLoading(true);
    setError(null);

    try {
      const result = await fetchJson<CampaignsResponse>("/api/admin/campaigns");
      const previous = savedRef.current;
      savedRef.current = result.campaigns;
      setData(result);
      // Only reset drafts whose saved value changed; other rows keep their unsaved edits.
      setDrafts((current) => reconcileCampaignDrafts(previous, current, result.campaigns));
      setEditingIds((current) =>
        current.filter((id) => result.campaigns.some((campaign) => campaign.id === id)),
      );
      setCreateForm((current) => ({
        ...current,
        brandId: result.brands.some((brand) => brand.id === current.brandId)
          ? current.brandId
          : "",
      }));
    } catch (loadError) {
      setError(getErrorMessage(loadError, "Failed to load campaigns."));
    } finally {
      setLoading(false);
    }
  }

  async function createCampaign(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreating(true);
    setError(null);

    try {
      await fetchJson("/api/admin/campaigns", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(createForm),
      });
      setCreateForm({
        name: "",
        slug: "",
        description: "",
        brandId: "",
        isActive: true,
      });
      setCreateSlugTouched(false);
      await loadCampaigns();
    } catch (createError) {
      setError(getErrorMessage(createError, "Failed to create campaign."));
    } finally {
      setCreating(false);
    }
  }

  async function saveCampaign(campaignId: string) {
    const draft = drafts[campaignId];
    if (!draft) {
      return;
    }

    setSavingId(campaignId);
    setError(null);

    try {
      await fetchJson(`/api/admin/campaigns/${campaignId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(draft),
      });
      setEditingIds((current) => current.filter((id) => id !== campaignId));
      focusEditButton(campaignId);
      await loadCampaigns();
    } catch (saveError) {
      setError(getErrorMessage(saveError, "Failed to update campaign."));
    } finally {
      setSavingId(null);
    }
  }

  function openEditor(campaignId: string) {
    setEditingIds((current) =>
      current.includes(campaignId) ? current : [...current, campaignId],
    );
  }

  function closeEditor(campaignId: string, discard: boolean) {
    const saved = data?.campaigns.find((campaign) => campaign.id === campaignId);
    if (discard && saved) {
      setDrafts((current) => ({ ...current, [campaignId]: toCampaignDraft(saved) }));
    }
    setEditingIds((current) => current.filter((id) => id !== campaignId));
    focusEditButton(campaignId);
  }

  function requestCloseEditor(campaignId: string) {
    const saved = data?.campaigns.find((campaign) => campaign.id === campaignId);
    if (saved && isCampaignDraftDirty(saved, drafts[campaignId])) {
      setConfirmCloseId(campaignId);
      return;
    }
    closeEditor(campaignId, false);
  }

  function focusEditButton(campaignId: string) {
    setTimeout(() => document.getElementById(`admin-campaign-edit-${campaignId}`)?.focus(), 0);
  }

  const confirmCloseName = data?.campaigns.find((campaign) => campaign.id === confirmCloseId)?.name;

  return (
    <AdminPageShell
      title="Campaigns"
      description="Create campaigns on behalf of any brand and inspect QR, unlock, and experience counts. Campaign ownership is permanent after creation."
    >
      {error && (
        <PageCard>
          <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
        </PageCard>
      )}

      <PageCard>
        <form onSubmit={createCampaign} className="space-y-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-xl font-semibold">Create Campaign</h2>
            <span className="rounded-full border border-edge/10 px-3 py-1 text-xs text-copy-55">
              Admin-managed
            </span>
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <div className="space-y-2">
              <label htmlFor="admin-campaign-brand" className="text-sm text-copy-70">Brand</label>
              <select
                id="admin-campaign-brand"
                value={createForm.brandId}
                onChange={(event) =>
                  setCreateForm((current) => ({
                    ...current,
                    brandId: event.target.value,
                  }))
                }
                className="h-10 w-full rounded-md border border-edge/10 bg-inset/20 px-3 text-sm text-ink outline-none"
              >
                {buildBrandOptions(data?.brands ?? []).map((option) => (
                  <option
                    key={option.value || "placeholder"}
                    value={option.value}
                    disabled={option.disabled}
                    className="bg-popover text-popover-foreground"
                  >
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <label htmlFor="admin-create-campaign-name" className="text-sm text-copy-70">Name</label>
              <Input
                id="admin-create-campaign-name"
                value={createForm.name}
                onChange={(event) => {
                  const name = event.target.value;
                  setCreateForm((current) => ({
                    ...current,
                    name,
                    slug: createSlugTouched
                      ? current.slug
                      : slugifyValue(name),
                  }));
                }}
                className="border-edge/10 bg-inset/20 text-ink"
              />
            </div>
            <div className="space-y-2">
              <label htmlFor="admin-create-campaign-slug" className="text-sm text-copy-70">Slug</label>
              <Input
                id="admin-create-campaign-slug"
                value={createForm.slug}
                onChange={(event) => {
                  setCreateSlugTouched(true);
                  setCreateForm((current) => ({
                    ...current,
                    slug: slugifyValue(event.target.value),
                  }));
                }}
                className="border-edge/10 bg-inset/20 text-ink"
              />
            </div>
          </div>

          <div className="space-y-2">
            <label htmlFor="admin-create-campaign-description" className="text-sm text-copy-70">Description</label>
            <Textarea
              id="admin-create-campaign-description"
              value={createForm.description}
              onChange={(event) =>
                setCreateForm((current) => ({
                  ...current,
                  description: event.target.value,
                }))
              }
              className="min-h-[120px] border-edge/10 bg-inset/20 text-ink"
            />
          </div>

          <label className="flex items-center gap-3 text-sm text-copy-70">
            <input
              type="checkbox"
              checked={createForm.isActive}
              onChange={(event) =>
                setCreateForm((current) => ({
                  ...current,
                  isActive: event.target.checked,
                }))
              }
              className="h-4 w-4"
            />
            Campaign is active
          </label>

          <Button
            type="submit"
            disabled={
              creating ||
              !createForm.name.trim() ||
              !createForm.slug.trim() ||
              !isBrandSelectionValid(createForm.brandId, data?.brands ?? [])
            }
            className="rounded-full border border-edge bg-primary text-primary-foreground"
          >
            {creating ? "Creating..." : "Create campaign"}
          </Button>
        </form>
      </PageCard>

      {loading && !data ? (
        <PageCard>
          <p className="text-sm text-copy-65">Loading campaigns...</p>
        </PageCard>
      ) : !data || data.campaigns.length === 0 ? (
        <PageCard>
          <p className="text-sm text-copy-65">No campaigns found.</p>
        </PageCard>
      ) : (
        <div className="space-y-3">
          {data.campaigns.map((campaign) => {
            const draft = drafts[campaign.id];
            if (!draft) {
              return null;
            }

            const editing = editingIds.includes(campaign.id);
            const dirty = isCampaignDraftDirty(campaign, draft);
            const editorId = `admin-campaign-editor-${campaign.id}`;
            const fieldId = (field: string) => `admin-campaign-${campaign.id}-${field}`;
            const updateDraft = (patch: Partial<CampaignDraft>) =>
              setDrafts((current) => ({
                ...current,
                [campaign.id]: { ...(current[campaign.id] ?? draft), ...patch },
              }));

            return (
              <PageCard key={campaign.id}>
                <div className="space-y-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="break-words text-lg font-semibold">
                          {campaign.name}
                        </h2>
                        <span className="rounded-full border border-edge/15 px-2.5 py-0.5 text-xs text-copy-70">
                          {campaign.isActive ? "Active" : "Inactive"}
                        </span>
                        {dirty && (
                          <span className="rounded-full border border-amber-500/40 px-2.5 py-0.5 text-xs text-amber-700 dark:text-amber-300">
                            Unsaved changes
                          </span>
                        )}
                      </div>
                      <p className="break-words text-sm text-copy-65">/{campaign.slug}</p>
                      <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-copy-70">
                        <div className="flex items-center gap-1.5">
                          <dt>Owning brand</dt>
                          <dd className="font-medium text-ink">
                            {campaign.brand?.name ?? "Unavailable"}
                            <span className="ml-2 text-xs font-normal text-copy-65">Permanent</span>
                          </dd>
                        </div>
                      </dl>
                      <p className="text-sm tabular-nums text-copy-70">
                        {campaign.counts.qrBatches} QR batches · {campaign.counts.experiences}{" "}
                        experiences · {campaign.counts.unlocks} unlocks
                      </p>
                    </div>

                    <Button
                      id={`admin-campaign-edit-${campaign.id}`}
                      type="button"
                      variant="outline"
                      aria-expanded={editing}
                      aria-controls={editorId}
                      onClick={() =>
                        editing ? requestCloseEditor(campaign.id) : openEditor(campaign.id)
                      }
                      className="h-9 rounded-lg border-edge/15"
                    >
                      {editing ? "Close" : "Edit"}
                    </Button>
                  </div>

                  {editing && (
                    <div id={editorId} className="space-y-4 border-t border-edge/10 pt-4">
                      <div className="grid gap-4 lg:grid-cols-2">
                        <div className="space-y-2">
                          <label htmlFor={fieldId("name")} className="text-sm text-copy-70">Name</label>
                          <Input
                            id={fieldId("name")}
                            autoFocus
                            value={draft.name}
                            onChange={(event) => updateDraft({ name: event.target.value })}
                            className="border-edge/10 bg-inset/20 text-ink"
                          />
                        </div>
                        <div className="space-y-2">
                          <label htmlFor={fieldId("slug")} className="text-sm text-copy-70">Slug</label>
                          <Input
                            id={fieldId("slug")}
                            value={draft.slug}
                            onChange={(event) =>
                              updateDraft({ slug: slugifyValue(event.target.value) })
                            }
                            className="border-edge/10 bg-inset/20 text-ink"
                          />
                        </div>
                      </div>

                      <div className="space-y-2">
                        <label htmlFor={fieldId("description")} className="text-sm text-copy-70">Description</label>
                        <Textarea
                          id={fieldId("description")}
                          value={draft.description}
                          onChange={(event) => updateDraft({ description: event.target.value })}
                          className="min-h-[120px] border-edge/10 bg-inset/20 text-ink"
                        />
                      </div>

                      <div className="flex flex-wrap items-center gap-4">
                        <label className="flex items-center gap-3 text-sm text-copy-70">
                          <input
                            type="checkbox"
                            checked={draft.isActive}
                            onChange={(event) => updateDraft({ isActive: event.target.checked })}
                            className="h-4 w-4"
                          />
                          Campaign is active
                        </label>

                        <Button
                          type="button"
                          disabled={savingId === campaign.id || !dirty}
                          onClick={() => void saveCampaign(campaign.id)}
                          className="rounded-full border border-edge bg-primary text-primary-foreground"
                        >
                          {savingId === campaign.id ? "Saving..." : "Save changes"}
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              </PageCard>
            );
          })}
        </div>
      )}

      <ConfirmDestructive
        open={confirmCloseId !== null}
        onOpenChange={(next) => {
          if (!next) setConfirmCloseId(null);
        }}
        title="Discard unsaved changes?"
        description={`You have unsaved edits to ${confirmCloseName ?? "this campaign"}. Closing the editor discards them. Choose Cancel to keep editing.`}
        confirmLabel="Discard changes"
        onConfirm={() => {
          if (confirmCloseId) closeEditor(confirmCloseId, true);
          setConfirmCloseId(null);
        }}
      />
    </AdminPageShell>
  );
}
