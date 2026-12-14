"use client";

import { useBrandFetch, useBrandRawFetch } from "@/components/brand/brand-fetch";

import { useEffect, useRef, useState } from "react";
import { ImageIcon } from "lucide-react";
import { toast } from "sonner";
import { BrandPageShell } from "@/components/brand/page-shell";
import {
  deleteUploadedAsset,
  isDefiniteSaveRejection,
  fetchJson,
  getErrorMessage,
} from "@/components/experience/client-utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { snapshotOf, useUnsavedChanges } from "@/hooks/use-unsaved-changes";

type BrandProfile = {
  id?: string;
  name: string;
  slug: string;
  description: string;
  websiteUrl: string;
  logoUrl: string;
  coverImageUrl: string;
};

function slugifyValue(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export default function BrandProfilePage() {
  const brandFetch = useBrandFetch();
  const brandRawFetch = useBrandRawFetch();
  const [form, setForm] = useState<BrandProfile>({
    name: "",
    slug: "",
    description: "",
    websiteUrl: "",
    logoUrl: "",
    coverImageUrl: "",
  });
  // The values last loaded or saved; anything else is an unsaved edit.
  const [baseline, setBaseline] = useState(() => snapshotOf(form));
  const [exists, setExists] = useState(false);
  const [slugTouched, setSlugTouched] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const coverInputRef = useRef<HTMLInputElement | null>(null);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [coverPreview, setCoverPreview] = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      setLoading(true);
      setError(null);

      try {
        const data = await fetchJson<{
          id: string;
          name: string;
          slug: string;
          description: string | null;
          websiteUrl: string | null;
          logoUrl: string | null;
          coverImageUrl: string | null;
        } | null>("/api/brand/profile");

        if (data) {
          setExists(true);
          setSlugTouched(true);
          const loaded: BrandProfile = {
            id: data.id,
            name: data.name,
            slug: data.slug,
            description: data.description || "",
            websiteUrl: data.websiteUrl || "",
            logoUrl: data.logoUrl || "",
            coverImageUrl: data.coverImageUrl || "",
          };
          setForm(loaded);
          setBaseline(snapshotOf(loaded));
        }
      } catch (loadError) {
        setError(getErrorMessage(loadError, "Failed to load brand profile."));
      } finally {
        setLoading(false);
      }
    }

    void load();
  }, []);

  useEffect(() => {
    return () => {
      if (logoPreview) {
        URL.revokeObjectURL(logoPreview);
      }
      if (coverPreview) {
        URL.revokeObjectURL(coverPreview);
      }
    };
  }, [coverPreview, logoPreview]);

  useUnsavedChanges(
    !loading && (snapshotOf(form) !== baseline || logoFile !== null || coverFile !== null),
  );

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);

    let uploadedLogoUrl: string | null = null;
    let uploadedCoverUrl: string | null = null;

    try {
      let logoUrl = form.logoUrl;
      let coverImageUrl = form.coverImageUrl;

      if (logoFile) {
        logoUrl = await uploadBrandAsset(logoFile, "logo");
        uploadedLogoUrl = logoUrl;
      }

      if (coverFile) {
        coverImageUrl = await uploadBrandAsset(coverFile, "cover");
        uploadedCoverUrl = coverImageUrl;
      }

      await brandFetch("/api/brand/profile", {
        method: exists ? "PATCH" : "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          ...form,
          logoUrl,
          coverImageUrl,
        }),
      });
      setForm((current) => ({
        ...current,
        logoUrl,
        coverImageUrl,
      }));
      setBaseline(snapshotOf({ ...form, logoUrl, coverImageUrl }));
      setLogoFile(null);
      setCoverFile(null);
      if (logoPreview) {
        URL.revokeObjectURL(logoPreview);
        setLogoPreview(null);
      }
      if (coverPreview) {
        URL.revokeObjectURL(coverPreview);
        setCoverPreview(null);
      }
      toast.success(exists ? "Brand settings saved." : "Brand profile created.");
      setExists(true);
    } catch (submitError) {
      if (isDefiniteSaveRejection(submitError)) {
        await Promise.allSettled([
          uploadedLogoUrl ? deleteUploadedAsset(uploadedLogoUrl, { fetcher: brandRawFetch }) : Promise.resolve(false),
          uploadedCoverUrl ? deleteUploadedAsset(uploadedCoverUrl, { fetcher: brandRawFetch }) : Promise.resolve(false),
        ]);
      } else {
        setForm((current) => ({ ...current,
          logoUrl: uploadedLogoUrl || current.logoUrl,
          coverImageUrl: uploadedCoverUrl || current.coverImageUrl }));
        if (uploadedLogoUrl) setLogoFile(null);
        if (uploadedCoverUrl) setCoverFile(null);
      }
      setError(getErrorMessage(submitError, "Failed to save brand profile."));
    } finally {
      setSaving(false);
    }
  }

  async function uploadBrandAsset(
    file: File,
    assetType: "logo" | "cover",
  ) {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("assetType", assetType);

    const result = await brandFetch<{ fileUrl: string }>(
      "/api/uploads/brand-asset",
      {
        method: "POST",
        body: formData,
      },
    );

    return result.fileUrl;
  }

  return (
    <BrandPageShell
      title="Brand settings"
      description="Manage the brand identity used on campaign pages, QR flows, and commerce connections."
    >
      {loading ? (
        <section className="rounded-2xl border border-edge/15 bg-glass-6 p-5 backdrop-blur-xl">
          <p className="text-sm text-copy-65">Loading brand profile...</p>
        </section>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-5">
          <section className="rounded-2xl border border-edge/15 bg-glass-6 p-5 backdrop-blur-xl">
            <h2 className="text-lg font-semibold text-ink">Brand details</h2>
            <p className="mt-1 text-sm text-copy-55">
              Core identity shown on campaign pages and QR experiences.
            </p>

            <div className="mt-4 grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="brand-name" className="text-xs font-medium text-copy-70">
                  Brand name
                </Label>
                <Input
                  id="brand-name"
                  value={form.name}
                  placeholder="Your brand name"
                  onChange={(event) => {
                    const name = event.target.value;
                    setForm((current) => ({
                      ...current,
                      name,
                      slug: slugTouched ? current.slug : slugifyValue(name),
                    }));
                  }}
                  className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="brand-slug" className="text-xs font-medium text-copy-70">
                  Slug
                </Label>
                <Input
                  id="brand-slug"
                  value={form.slug}
                  placeholder="your-brand-slug"
                  onChange={(event) => {
                    setSlugTouched(true);
                    setForm((current) => ({
                      ...current,
                      slug: slugifyValue(event.target.value),
                    }));
                  }}
                  className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink"
                />
              </div>

              <div className="space-y-1.5 sm:col-span-2 lg:col-span-1">
                <Label htmlFor="brand-website" className="text-xs font-medium text-copy-70">
                  Website
                </Label>
                <Input
                  id="brand-website"
                  value={form.websiteUrl}
                  placeholder="https://example.com"
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      websiteUrl: event.target.value,
                    }))
                  }
                  className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink"
                />
              </div>
            </div>

            <div className="mt-4 space-y-1.5">
              <Label htmlFor="brand-description" className="text-xs font-medium text-copy-70">
                Description
              </Label>
              <Textarea
                id="brand-description"
                value={form.description}
                placeholder="Tell customers about your brand..."
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    description: event.target.value,
                  }))
                }
                className="min-h-28 rounded-lg border-edge/15 bg-inset/20 text-ink"
              />
            </div>
          </section>

          <section className="rounded-2xl border border-edge/15 bg-glass-6 p-5 backdrop-blur-xl">
            <h2 className="text-lg font-semibold text-ink">Brand imagery</h2>
            <p className="mt-1 text-sm text-copy-55">
              Logo and cover banner displayed across your brand storefront and campaigns.
            </p>

            <div className="mt-4 grid items-stretch gap-5 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.4fr)]">
              <div className="flex flex-col space-y-1.5">
                <Label htmlFor="brand-logo-url" className="text-xs font-medium text-copy-70">
                  Logo
                </Label>
                <div className="flex flex-1 flex-col overflow-hidden rounded-xl border border-edge/10 bg-inset/20">
                  <div className="flex h-40 items-center justify-center bg-inset/30">
                    {logoPreview || form.logoUrl ? (
                      <>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={logoPreview || form.logoUrl}
                          alt={`${form.name || "Brand"} logo`}
                          className="h-20 w-20 rounded-full border border-edge/15 object-cover"
                        />
                      </>
                    ) : (
                      <div className="flex flex-col items-center gap-1.5 text-copy-45">
                        <ImageIcon className="h-5 w-5" aria-hidden="true" />
                        <span className="text-xs">No logo</span>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-1 flex-col justify-between gap-3 border-t border-edge/10 p-4">
                    <input
                      ref={logoInputRef}
                      type="file"
                      accept=".png,.jpg,.jpeg,.webp"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (!file) return;
                        setLogoFile(file);
                        if (logoPreview) {
                          URL.revokeObjectURL(logoPreview);
                        }
                        setLogoPreview(URL.createObjectURL(file));
                        event.target.value = "";
                      }}
                      disabled={saving}
                      className="hidden"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => logoInputRef.current?.click()}
                        disabled={saving}
                        className="h-9 rounded-full border-edge/20 bg-transparent px-4 text-ink hover:bg-glass-10"
                      >
                        {logoFile ? "Change logo" : "Upload logo"}
                      </Button>
                      {logoFile ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={saving}
                          onClick={() => {
                            if (logoPreview) {
                              URL.revokeObjectURL(logoPreview);
                              setLogoPreview(null);
                            }
                            setLogoFile(null);
                          }}
                          className="h-9 rounded-full text-copy-65 hover:text-ink"
                        >
                          Cancel
                        </Button>
                      ) : null}
                      <p className="text-xs text-copy-45">
                        PNG, JPG, JPEG, WEBP up to 5 MB.
                      </p>
                    </div>
                    <Input
                      id="brand-logo-url"
                      value={form.logoUrl}
                      placeholder="Or paste logo image URL..."
                      aria-label="Logo URL"
                      onChange={(event) => {
                        if (logoPreview) {
                          URL.revokeObjectURL(logoPreview);
                          setLogoPreview(null);
                        }
                        setLogoFile(null);
                        setForm((current) => ({
                          ...current,
                          logoUrl: event.target.value,
                        }));
                      }}
                      className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink"
                    />
                  </div>
                </div>
              </div>

              <div className="flex flex-col space-y-1.5">
                <Label htmlFor="brand-cover-url" className="text-xs font-medium text-copy-70">
                  Cover image
                </Label>
                <div className="flex flex-1 flex-col overflow-hidden rounded-xl border border-edge/10 bg-inset/20">
                  <div className="flex h-40 items-center justify-center bg-inset/30">
                    {coverPreview || form.coverImageUrl ? (
                      <>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={coverPreview || form.coverImageUrl}
                          alt={`${form.name || "Brand"} cover`}
                          className="h-full w-full object-cover"
                        />
                      </>
                    ) : (
                      <div className="flex flex-col items-center gap-1.5 text-copy-45">
                        <ImageIcon className="h-5 w-5" aria-hidden="true" />
                        <span className="text-xs">No cover image</span>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-1 flex-col justify-between gap-3 border-t border-edge/10 p-4">
                    <input
                      ref={coverInputRef}
                      type="file"
                      accept=".png,.jpg,.jpeg,.webp"
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (!file) return;
                        setCoverFile(file);
                        if (coverPreview) {
                          URL.revokeObjectURL(coverPreview);
                        }
                        setCoverPreview(URL.createObjectURL(file));
                        event.target.value = "";
                      }}
                      disabled={saving}
                      className="hidden"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => coverInputRef.current?.click()}
                        disabled={saving}
                        className="h-9 rounded-full border-edge/20 bg-transparent px-4 text-ink hover:bg-glass-10"
                      >
                        {coverFile ? "Change cover" : "Upload cover"}
                      </Button>
                      {coverFile ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={saving}
                          onClick={() => {
                            if (coverPreview) {
                              URL.revokeObjectURL(coverPreview);
                              setCoverPreview(null);
                            }
                            setCoverFile(null);
                          }}
                          className="h-9 rounded-full text-copy-65 hover:text-ink"
                        >
                          Cancel
                        </Button>
                      ) : null}
                      <p className="text-xs text-copy-45">
                        PNG, JPG, JPEG, WEBP up to 5 MB.
                      </p>
                    </div>
                    <Input
                      id="brand-cover-url"
                      value={form.coverImageUrl}
                      placeholder="Or paste cover image URL..."
                      aria-label="Cover image URL"
                      onChange={(event) => {
                        if (coverPreview) {
                          URL.revokeObjectURL(coverPreview);
                          setCoverPreview(null);
                        }
                        setCoverFile(null);
                        setForm((current) => ({
                          ...current,
                          coverImageUrl: event.target.value,
                        }));
                      }}
                      className="h-9 rounded-lg border-edge/15 bg-inset/20 text-ink"
                    />
                  </div>
                </div>
              </div>
            </div>

            {error ? (
              <p role="alert" className="mt-4 text-sm text-red-700 dark:text-red-300">
                {error}
              </p>
            ) : null}

            <div className="mt-5 flex items-center justify-end border-t border-edge/10 pt-4">
              <Button
                type="submit"
                disabled={saving || !form.name.trim() || !form.slug.trim()}
                className="h-9 rounded-full border border-edge bg-primary px-5 text-primary-foreground"
              >
                {saving ? "Saving..." : exists ? "Save profile" : "Create profile"}
              </Button>
            </div>
          </section>
        </form>
      )}
    </BrandPageShell>
  );
}
