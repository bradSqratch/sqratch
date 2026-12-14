"use client";

import { useBrandFetch } from "@/components/brand/brand-fetch";

import Link from "next/link";
import { CAMPAIGN_SAVED_EVENT } from "@/lib/campaign-workspace";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { BrandPageShell } from "@/components/brand/page-shell";
import { PageCard } from "@/components/experience/experience-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { snapshotOf, useUnsavedChanges } from "@/hooks/use-unsaved-changes";

type CampaignForm = {
  name: string;
  slug: string;
  description: string;
  isActive: boolean;
};

const EMPTY_FORM: CampaignForm = { name: "", slug: "", description: "", isActive: true };

function slugifyValue(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function BrandCampaignForm({
  mode,
  campaignId,
}: {
  mode: "create" | "edit";
  campaignId?: string;
}) {
  const brandFetch = useBrandFetch();
  const router = useRouter();
  const [form, setForm] = useState<CampaignForm>(EMPTY_FORM);
  // Last loaded or saved values; the form is dirty when it differs from them.
  const [baseline, setBaseline] = useState(() => snapshotOf(EMPTY_FORM));
  const [slugTouched, setSlugTouched] = useState(false);
  const [loading, setLoading] = useState(mode === "edit");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // "Changes saved." is only true until the form is edited again.
  useEffect(() => {
    if (notice && snapshotOf(form) !== baseline) setNotice(null);
  }, [form, baseline, notice]);

  useEffect(() => {
    if (mode !== "edit" || !campaignId) {
      return;
    }

    async function load() {
      setLoading(true);
      setError(null);

      try {
        const data = await fetchJson<{
          id: string;
          name: string;
          slug: string;
          description: string | null;
          isActive: boolean;
        }>(`/api/brand/campaigns/${campaignId}`);

        const loaded = {
          name: data.name,
          slug: data.slug,
          description: data.description || "",
          isActive: data.isActive,
        };
        setForm(loaded);
        setBaseline(snapshotOf(loaded));
        setSlugTouched(data.slug !== slugifyValue(data.name));
      } catch (loadError) {
        setError(getErrorMessage(loadError, "Failed to load campaign."));
      } finally {
        setLoading(false);
      }
    }

    void load();
  }, [campaignId, mode]);

  useUnsavedChanges(!loading && snapshotOf(form) !== baseline);

  const submitLabel = useMemo(
    () =>
      saving
        ? mode === "create"
          ? "Creating..."
          : "Saving..."
        : mode === "create"
          ? "Create Campaign"
          : "Save Changes",
    [mode, saving],
  );

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);

    try {
      const url =
        mode === "create"
          ? "/api/brand/campaigns"
          : `/api/brand/campaigns/${campaignId}`;
      const method = mode === "create" ? "POST" : "PATCH";

      const saved = await brandFetch<{ id: string }>(url, {
        method,
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(form),
      });

      setBaseline(snapshotOf(form));
      if (mode === "create") {
        // Open the new campaign directly: its workspace tabs and readiness strip offer the next task.
        router.push(
          saved?.id
            ? `/dashboard/brand/campaigns/${saved.id}/edit`
            : "/dashboard/brand/campaigns",
        );
      } else {
        setNotice("Changes saved.");
        window.dispatchEvent(new Event(CAMPAIGN_SAVED_EVENT));
      }
    } catch (submitError) {
      setError(getErrorMessage(submitError, "Failed to save campaign."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <BrandPageShell
      title={mode === "create" ? "Create Campaign" : "Edit Campaign"}
      description="Set the campaign identity used by public links, brand reporting, and QR batches."
      actions={
        mode === "create" ? (
          <Button
            asChild
            variant="outline"
            className="rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10"
          >
            <Link href="/dashboard/brand/campaigns">Back to campaigns</Link>
          </Button>
        ) : undefined
      }
    >
      <PageCard>
        {loading ? (
          <p className="text-sm text-copy-65">Loading campaign...</p>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="grid gap-5 lg:grid-cols-2">
              <div className="space-y-2">
                <label className="text-sm text-copy-70">Name</label>
                <Input
                  value={form.name}
                  onChange={(event) => {
                    const name = event.target.value;
                    setForm((current) => ({
                      ...current,
                      name,
                      slug: slugTouched ? current.slug : slugifyValue(name),
                    }));
                  }}
                  className="border-edge/10 bg-inset/20 text-ink"
                />
              </div>
              <div className="space-y-2">
                <label className="text-sm text-copy-70">Slug</label>
                <Input
                  value={form.slug}
                  onChange={(event) => {
                    setSlugTouched(true);
                    setForm((current) => ({
                      ...current,
                      slug: slugifyValue(event.target.value),
                    }));
                  }}
                  className="border-edge/10 bg-inset/20 text-ink"
                />
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm text-copy-70">Description</label>
              <Textarea
                value={form.description}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    description: event.target.value,
                  }))
                }
                className="min-h-[150px] border-edge/10 bg-inset/20 text-ink"
              />
            </div>

            <label className="flex items-center gap-3 text-sm text-copy-70">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    isActive: event.target.checked,
                  }))
                }
              />
              Campaign is active
            </label>

            {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
            {notice && (
              <p role="status" className="text-sm text-emerald-700 dark:text-emerald-300">
                {notice}
              </p>
            )}

            <Button
              type="submit"
              disabled={
                saving ||
                !form.name.trim() ||
                !form.slug.trim()
              }
              className="rounded-full border border-edge bg-primary text-primary-foreground"
            >
              {saving ? (
                <span className="flex items-center gap-2">
                  <span className="h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                  {submitLabel}
                </span>
              ) : (
                submitLabel
              )}
            </Button>
          </form>
        )}
      </PageCard>
    </BrandPageShell>
  );
}
