"use client";

import { useBrandFetch } from "@/components/brand/brand-fetch";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { BrandPageShell } from "@/components/brand/page-shell";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { PageCard } from "@/components/experience/experience-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type CampaignOption = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  isActive: boolean;
  qrBatchesCount: number;
  experiencesCount: number;
};

export default function BrandNewQRBatchPage() {
  const brandFetch = useBrandFetch();
  const router = useRouter();
  const [campaigns, setCampaigns] = useState<CampaignOption[]>([]);
  const [campaignId, setCampaignId] = useState("");
  const [quantity, setQuantity] = useState(100);
  const [batchName, setBatchName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    async function loadCampaigns() {
      try {
        const data = await fetchJson<CampaignOption[]>("/api/brand/campaigns");
        setCampaigns(data);
        // Optional preselection (campaign workspace link); only ever picks one of
        // the caller's own campaigns, and the server re-validates on submit.
        const requested = new URLSearchParams(window.location.search).get("campaignId");
        const preselected = data.find((campaign) => campaign.id === requested) ?? data[0];
        if (preselected) {
          setCampaignId(preselected.id);
        }
      } catch (loadError) {
        setError(getErrorMessage(loadError, "Failed to load campaigns."));
      }
    }

    void loadCampaigns();
  }, []);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);

    try {
      const created = await brandFetch<{
        batch: {
          id: string;
          name: string;
          quantity: number;
        };
      }>("/api/brand/qr-batches", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          campaignId,
          quantity,
          batchName,
        }),
      });

      // Land on the new batch with Export first, scoped to its campaign.
      const campaign = campaigns.find((option) => option.id === campaignId);
      const params = new URLSearchParams({ campaignId, campaignName: campaign?.name ?? "" });
      if (created?.batch?.id) {
        params.set("batchId", created.batch.id);
        params.set("batchName", created.batch.name ?? batchName);
        params.set("created", "1");
      }
      router.push(`/dashboard/brand/qr-batches?${params.toString()}`);
    } catch (submitError) {
      setError(getErrorMessage(submitError, "Failed to generate QR batch."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <BrandPageShell
      title="Create QR Batch"
      description="Generate a new QR batch for a campaign, store QR images in cloud storage, and register every code in the database."
    >
      <PageCard>
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="space-y-2">
            <label className="text-sm text-copy-70">Campaign</label>
            <select
              value={campaignId}
              onChange={(event) => setCampaignId(event.target.value)}
              className="flex h-10 w-full rounded-md border border-edge/10 bg-inset/20 px-3 text-sm text-ink"
            >
              {campaigns.map((campaign) => (
                <option key={campaign.id} value={campaign.id}>
                  {campaign.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid gap-5 lg:grid-cols-2">
            <div className="space-y-2">
              <label className="text-sm text-copy-70">Quantity</label>
              <Input
                type="number"
                min={1}
                max={5000}
                value={quantity}
                onChange={(event) => setQuantity(Number(event.target.value || 0))}
                className="border-edge/10 bg-inset/20 text-ink"
              />
            </div>
            <div className="space-y-2">
              <label className="text-sm text-copy-70">Batch name</label>
              <Input
                value={batchName}
                onChange={(event) => setBatchName(event.target.value)}
                className="border-edge/10 bg-inset/20 text-ink"
              />
            </div>
          </div>

          {error && <p className="text-sm text-red-700 dark:text-red-300">{error}</p>}

          <Button
            type="submit"
            disabled={saving || !campaignId || quantity <= 0}
            className="rounded-full border border-edge bg-primary text-primary-foreground"
          >
            {saving ? "Generating..." : "Generate batch"}
          </Button>
        </form>
      </PageCard>
    </BrandPageShell>
  );
}
