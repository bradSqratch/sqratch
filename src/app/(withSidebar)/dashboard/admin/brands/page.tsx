"use client";

import { useEffect, useState } from "react";
import { AdminPageShell } from "@/components/admin/page-shell";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { PageCard } from "@/components/experience/experience-shell";
import { filterBrands } from "@/lib/admin-brand-search";

type BrandListItem = {
  id: string;
  name: string;
  slug: string;
  bio: string | null;
  websiteUrl: string | null;
  logoUrl: string | null;
  isActive: boolean;
  shopifyShopDomain: string | null;
  connectionsComplete?: boolean;
  connections?: Array<{
    id: string;
    provider: "SHOPIFY" | "COMMERCE7";
    status:
      | "PENDING"
      | "CONNECTED"
      | "REQUIRES_RECONNECT"
      | "DISCONNECTED"
      | "UNINSTALLED"
      | "ERROR";
    isPrimary: boolean;
    externalAccountLabel: string;
    externalAccountId: string;
  }>;
  createdAt: string;
  members: Array<{
    id: string;
    role: "ADMIN" | "MANAGER" | "VIEWER";
    user: {
      id: string;
      name: string | null;
      email: string;
      role: "USER" | "CREATOR" | "BRAND_ADMIN" | "ADMIN";
      isActive: boolean;
    };
  }>;
  campaigns: Array<{
    id: string;
    name: string;
    slug: string;
    isActive: boolean;
  }>;
};

export default function AdminBrandsPage() {
  const [brands, setBrands] = useState<BrandListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const visibleBrands = filterBrands(brands, query);

  useEffect(() => {
    async function load() {
      setLoading(true);
      setError(null);

      try {
        const data = await fetchJson<BrandListItem[]>("/api/admin/brands");
        setBrands(data);
      } catch (loadError) {
        setError(getErrorMessage(loadError, "Failed to load brands."));
      } finally {
        setLoading(false);
      }
    }

    void load();
  }, []);

  return (
    <AdminPageShell
      title="Brands"
      description="Audit every brand account, its members, and the campaigns attached to it without switching roles."
    >
      {loading ? (
        <PageCard>
          <p className="text-sm text-copy-65">Loading brands...</p>
        </PageCard>
      ) : error ? (
        <PageCard>
          <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
        </PageCard>
      ) : brands.length === 0 ? (
        <PageCard>
          <p className="text-sm text-copy-65">No brands found.</p>
        </PageCard>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <label
              htmlFor="admin-brand-search"
              className="flex w-full flex-col gap-1 text-xs text-copy-60 sm:max-w-sm"
            >
              Search brands
              <input
                id="admin-brand-search"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Name, slug or store"
                autoComplete="off"
                className="h-9 w-full rounded-lg border border-edge/15 bg-inset/20 px-3 text-sm font-normal text-ink outline-none placeholder:text-copy-45 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              />
            </label>
            <p role="status" className="text-xs text-copy-60 tabular-nums">
              {`Showing ${visibleBrands.length} of ${brands.length} ${brands.length === 1 ? "brand" : "brands"}`}
            </p>
          </div>

          {visibleBrands.length === 0 ? (
            <PageCard>
              <p className="text-sm text-copy-65">{`No brands match "${query.trim()}".`}</p>
            </PageCard>
          ) : null}

          {visibleBrands.map((brand) => (
            <PageCard key={brand.id}>
              <div className="flex flex-col gap-6 xl:flex-row xl:items-start xl:justify-between">
                <div className="min-w-0 space-y-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <h2 className="min-w-0 break-words text-2xl font-semibold">{brand.name}</h2>
                    <span className="rounded-full border border-edge/10 px-3 py-1 text-xs text-copy-65">
                      {brand.isActive ? "Active" : "Inactive"}
                    </span>
                    {(brand.connections ?? []).map((connection) => (
                      <span
                        key={connection.id}
                        className={
                          connection.status === "CONNECTED"
                            ? "rounded-full border border-emerald-400/20 bg-emerald-500/10 px-3 py-1 text-xs text-emerald-700 dark:text-emerald-200"
                            : "rounded-full border border-edge/10 px-3 py-1 text-xs text-copy-65"
                        }
                      >
                        {connection.provider === "COMMERCE7"
                          ? "Commerce7"
                          : "Shopify"}{" "}
                        {connection.status.toLowerCase().replace(/_/g, " ")}
                      </span>
                    ))}
                  </div>
                  <p className="min-w-0 break-words text-sm text-copy-55">/{brand.slug}</p>
                  {brand.bio && (
                    <p className="max-w-3xl text-sm leading-6 text-copy-70">
                      {brand.bio}
                    </p>
                  )}
                  <div className="min-w-0 space-y-1 text-sm text-copy-55">
                    {brand.websiteUrl && (
                      <p className="min-w-0 break-words">Website: {brand.websiteUrl}</p>
                    )}
                    {(brand.connections ?? []).map((connection) => (
                      <p key={connection.id} className="min-w-0 break-words">
                        {connection.provider === "COMMERCE7" ? "Commerce7" : "Shopify"}:{" "}
                        {connection.externalAccountLabel}
                      </p>
                    ))}
                    {brand.connectionsComplete === false && (
                      <p className="text-amber-700 dark:text-amber-200">
                        Connection status could not be loaded.
                      </p>
                    )}
                    <p>
                      Created {new Date(brand.createdAt).toLocaleDateString()}
                    </p>
                  </div>
                </div>

                <div className="grid gap-5 xl:min-w-[420px] xl:grid-cols-2">
                  <div className="rounded-3xl border border-edge/10 bg-inset/20 p-5">
                    <p className="text-xs uppercase tracking-[0.24em] text-copy-45">
                      Members
                    </p>
                    <div className="mt-4 space-y-3">
                      {brand.members.length === 0 ? (
                        <p className="text-sm text-copy-55">No members.</p>
                      ) : (
                        brand.members.map((member) => (
                          <div
                            key={member.id}
                            className="rounded-2xl border border-edge/10 px-4 py-3"
                          >
                            <p className="break-words text-sm font-medium">
                              {member.user.name || member.user.email}
                            </p>
                            <p className="mt-1 break-all text-xs text-copy-55">
                              {member.user.email}
                            </p>
                            <p className="mt-2 text-xs text-copy-55">
                              {member.role} • {member.user.role} •{" "}
                              {member.user.isActive ? "Active" : "Disabled"}
                            </p>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  <div className="rounded-3xl border border-edge/10 bg-inset/20 p-5">
                    <p className="text-xs uppercase tracking-[0.24em] text-copy-45">
                      Campaigns
                    </p>
                    <div className="mt-4 space-y-3">
                      {brand.campaigns.length === 0 ? (
                        <p className="text-sm text-copy-55">No campaigns.</p>
                      ) : (
                        brand.campaigns.map((campaign) => (
                          <div
                            key={campaign.id}
                            className="rounded-2xl border border-edge/10 px-4 py-3"
                          >
                            <p className="break-words text-sm font-medium">
                              {campaign.name}
                            </p>
                            <p className="mt-1 break-words text-xs text-copy-55">
                              /{campaign.slug}
                            </p>
                            <p className="mt-2 text-xs text-copy-55">
                              {campaign.isActive ? "Active" : "Inactive"}
                            </p>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </PageCard>
          ))}
        </div>
      )}
    </AdminPageShell>
  );
}
