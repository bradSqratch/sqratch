"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useBrandFetch } from "@/components/brand/brand-fetch";
import { BrandPageShell } from "@/components/brand/page-shell";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { PageCard } from "@/components/experience/experience-shell";
import { Button } from "@/components/ui/button";
import { ConfirmDestructive } from "@/components/confirm-destructive";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { SearchableOptionSelect, type PickedOption } from "@/components/brand/searchable-option-select";
import { useLatestRequest } from "@/hooks/use-latest-request";
import { useUrlFilters } from "@/hooks/use-url-filters";
import { pickFocusAfterRemoval, shouldShowCreatedBanner } from "@/lib/qr-batch-view";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type Batch = {
  id: string;
  name: string;
  createdAt: string;
  quantity: number;
  canDelete: boolean;
  archivedAt?: string | null;
  redemptionStoppedAt?: string | null;
  campaign: {
    id: string;
    name: string;
    slug: string;
  } | null;
};

type QRCodeRow = {
  id: string;
  code: string;
  status: "NEW" | "REDEEMED" | "INVALID";
  imageUrl: string | null;
  usedAt: string | null;
  redemptionStoppedAt?: string | null;
  createdAt: string;
  usedBy: string | null;
  usedByEmail: string | null;
  batch: {
    id: string;
    name: string;
  } | null;
  campaign: {
    id: string;
    name: string;
    slug: string;
  };
};

type Pagination = { page: number; pageSize: number; total: number; totalPages: number };

type QRBatchPageData = {
  batches: Batch[];
  qrCodes: QRCodeRow[];
  pagination: Pagination;
  batchPagination: Pagination;
};

type StatusFilter = "all" | "NEW" | "REDEEMED";

type ArchivedView = "exclude" | "only" | "include";

const ARCHIVED_VIEW_LABELS: Record<ArchivedView, string> = {
  exclude: "Active batches",
  only: "Archived batches",
  include: "All batches",
};

type EditQRForm = {
  id: string;
  code: string;
  status: "NEW" | "REDEEMED" | "INVALID";
  imageUrl: string | null;
  usedAt: string | null;
  usedBy: string | null;
  usedByEmail: string | null;
  campaignId: string;
  campaignName: string;
};

function Pager({ label, pagination, onPage, disabled }: { label: string; pagination: Pagination; onPage: (page: number) => void; disabled?: boolean }) {
  const { page, pageSize, total, totalPages } = pagination;
  const first = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  return (
    <nav aria-label={`${label} pages`} className="flex flex-wrap items-center justify-between gap-3 pt-4 text-sm text-copy-65">
      <span aria-live="polite">
        {total === 0 ? "No results" : `Showing ${first}–${last} of ${total}`}
      </span>
      <span className="flex items-center gap-2">
        <Button type="button" variant="outline" disabled={disabled || page <= 1} onClick={() => onPage(page - 1)} className="h-8 rounded-xl border-edge/20 bg-glass-10 px-4 text-ink hover:bg-glass-20">
          Previous
        </Button>
        <span>Page {page} of {Math.max(1, totalPages)}</span>
        <Button type="button" variant="outline" disabled={disabled || page >= totalPages} onClick={() => onPage(page + 1)} className="h-8 rounded-xl border-edge/20 bg-glass-10 px-4 text-ink hover:bg-glass-20">
          Next
        </Button>
      </span>
    </nav>
  );
}

function useDebounced<T>(value: T, delayMs = 300) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function formatDateTime(value: string | null) {
  if (!value) {
    return "—";
  }

  return new Date(value).toLocaleString(undefined, {
    month: "numeric",
    day: "numeric",
    year: "2-digit",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default function BrandQRBatchesPage() {
  const brandFetch = useBrandFetch();
  const beginRequest = useLatestRequest();
  const [data, setData] = useState<QRBatchPageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // Filters live in the URL so they survive refresh and navigation. The pasted
  // code search is deliberately NOT here: an unused QR code is a redemption secret.
  const [urlFilters, setUrlFilters] = useUrlFilters({
    campaignId: "", campaignName: "", batchId: "", batchName: "",
    status: "all", archived: "exclude", batchQ: "", page: "1", batchPage: "1", created: "",
  });
  const [rowConfirm, setRowConfirm] = useState<{ id: string; kind: "stop" | "delete" } | null>(null);
  // Keyboard focus: each row's More button, the batch whose delete was confirmed, and where focus
  // goes once that row is gone.
  const moreButtons = useRef(new Map<string, HTMLButtonElement | null>());
  const confirmedRowAction = useRef<string | null>(null);
  const pendingFocus = useRef<{ removedId: string; nextId: string | null } | null>(null);
  const batchesHeading = useRef<HTMLParagraphElement | null>(null);
  // After a confirmed delete the row is gone once the list reloads: move focus to a surviving row
  // (or the list heading) instead of letting it fall to the page body.
  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending || !data) return;
    if (data.batches.some((row) => row.id === pending.removedId)) return;
    pendingFocus.current = null;
    const target = pending.nextId ? moreButtons.current.get(pending.nextId) : null;
    (target ?? batchesHeading.current)?.focus();
  }, [data]);
  const campaignFilter: PickedOption | null = urlFilters.campaignId ? { id: urlFilters.campaignId, name: urlFilters.campaignName || "Campaign" } : null;
  const batchFilter: PickedOption | null = urlFilters.batchId ? { id: urlFilters.batchId, name: urlFilters.batchName || "Batch" } : null;
  const statusFilter: StatusFilter = urlFilters.status === "NEW" || urlFilters.status === "REDEEMED" ? urlFilters.status : "all";
  const archivedView: ArchivedView = urlFilters.archived === "only" || urlFilters.archived === "include" ? urlFilters.archived : "exclude";
  const page = Math.max(1, Math.floor(Number(urlFilters.page)) || 1);
  const batchPage = Math.max(1, Math.floor(Number(urlFilters.batchPage)) || 1);
  const [codeSearch, setCodeSearch] = useState("");
  const [batchSearch, setBatchSearch] = useState(urlFilters.batchQ);
  const [editForm, setEditForm] = useState<EditQRForm | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [deletingBatchId, setDeletingBatchId] = useState<string | null>(null);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [archivingBatchId, setArchivingBatchId] = useState<string | null>(null);
  const debouncedCodeSearch = useDebounced(codeSearch.trim());
  const debouncedBatchSearch = useDebounced(batchSearch.trim());
  useEffect(() => {
    if (debouncedBatchSearch !== urlFilters.batchQ) setUrlFilters({ batchQ: debouncedBatchSearch, batchPage: "1" });
    // Only the debounced text drives this write.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedBatchSearch]);

  // Every filter is applied by the server; the page only holds the current
  // result. Changing any filter returns to page 1 of that result.
  const listUrl = (() => {
    const params = new URLSearchParams({ archived: archivedView, page: String(page), batchPage: String(batchPage) });
    if (campaignFilter) params.set("campaignId", campaignFilter.id);
    if (batchFilter) params.set("batchId", batchFilter.id);
    if (statusFilter !== "all") params.set("status", statusFilter);
    if (debouncedCodeSearch) params.set("q", debouncedCodeSearch);
    if (debouncedBatchSearch) params.set("batchQ", debouncedBatchSearch);
    return `/api/brand/qr-batches?${params.toString()}`;
  })();

  const load = useCallback(
    async (url: string, mode: "initial" | "refresh") => {
      // A response is applied only while its request is still the latest, so a
      // slow earlier filter can never overwrite a newer one.
      const request = beginRequest();
      if (mode === "initial") setLoading(true);
      setRefreshing(true);
      setError(null);
      try {
        const response = await fetchJson<QRBatchPageData>(url, { signal: request.signal });
        if (request.isCurrent()) setData(response);
      } catch (loadError) {
        if (request.isCurrent()) {
          if (mode === "refresh") setActionError(getErrorMessage(loadError, "Failed to refresh QR batches."));
          else setError(getErrorMessage(loadError, "Failed to load QR batches."));
        }
      } finally {
        if (request.isCurrent()) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [beginRequest],
  );

  useEffect(() => {
    void load(listUrl, data ? "refresh" : "initial");
    // `data` is read only to choose the loading style, not to trigger a load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listUrl, load]);

  async function reloadData() {
    await load(listUrl, "refresh");
  }

  async function handleSaveQrCode() {
    if (!editForm) {
      return;
    }

    setSavingId(editForm.id);
    setActionError(null);

    try {
      await brandFetch(`/api/brand/qr-codes/${editForm.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          campaignId: editForm.campaignId,
        }),
      });
      setEditForm(null);
      await reloadData();
    } catch (saveError) {
      await reloadData();
      setActionError(getErrorMessage(saveError, "Failed to update QR code."));
    } finally {
      setSavingId(null);
    }
  }

  async function handleDeleteQrCode(qrCodeId: string) {
    setSavingId(qrCodeId);
    setActionError(null);

    try {
      await brandFetch(`/api/brand/qr-codes/${qrCodeId}`, {
        method: "DELETE",
      });
      if (editForm?.id === qrCodeId) {
        setEditForm(null);
      }
      await reloadData();
    } catch (deleteError) {
      await reloadData();
      setActionError(getErrorMessage(deleteError, "Failed to delete QR code."));
    } finally {
      setSavingId(null);
    }
  }

  async function handleSetArchived(batchId: string, archive: boolean) {
    setArchivingBatchId(batchId);
    setActionError(null);

    try {
      await brandFetch(`/api/brand/qr-batches/${batchId}/${archive ? "archive" : "unarchive"}`, {
        method: "POST",
      });
      if (batchFilter?.id === batchId && archivedView !== "include") {
        setUrlFilters({ batchId: "", batchName: "", created: "" });
      }
      await reloadData();
    } catch (archiveError) {
      await reloadData();
      setActionError(
        getErrorMessage(archiveError, archive ? "Failed to archive batch." : "Failed to restore batch."),
      );
    } finally {
      setArchivingBatchId(null);
    }
  }

  async function handleSetRedemptionStopped(url: string, stop: boolean, id: string) {
    setStoppingId(id);
    setActionError(null);
    try {
      await brandFetch(url, { method: "POST" });
      // Stopping (or later resuming) must not bring back "Ready to print" for this batch.
      if (urlFilters.created && batchFilter?.id === id) setUrlFilters({ created: "" });
      await reloadData();
    } catch (stopError) {
      await reloadData();
      setActionError(getErrorMessage(stopError, stop ? "Failed to stop redemptions." : "Failed to resume redemptions."));
    } finally {
      setStoppingId(null);
    }
  }

  async function handleDeleteBatch(batchId: string) {
    setDeletingBatchId(batchId);
    setActionError(null);

    try {
      await brandFetch(`/api/brand/qr-batches/${batchId}`, {
        method: "DELETE",
      });

      if (batchFilter?.id === batchId) {
        setUrlFilters({ batchId: "", batchName: "", created: "" });
      }
      await reloadData();
    } catch (deleteError) {
      // The row survives a failed delete: focus goes back to its own menu button.
      const failedFocus = pendingFocus.current;
      pendingFocus.current = null;
      await reloadData();
      if (failedFocus) window.setTimeout(() => moreButtons.current.get(failedFocus.removedId)?.focus(), 0);
      setActionError(getErrorMessage(deleteError, "Failed to delete batch."));
    } finally {
      setDeletingBatchId(null);
    }
  }

  return (
    <BrandPageShell
      title="QR Batches"
      description="Track generated batches and review the QR codes created for each campaign."
      actions={
        <Button
          asChild
          className="rounded-full border border-edge bg-primary text-primary-foreground"
        >
          <Link
            href={
              urlFilters.campaignId
                ? `/dashboard/brand/qr-batches/new?campaignId=${encodeURIComponent(urlFilters.campaignId)}`
                : "/dashboard/brand/qr-batches/new"
            }
          >
            Create new batch
          </Link>
        </Button>
      }
    >
      {loading ? (
        <PageCard>
          <p className="text-sm text-copy-65">Loading QR batches...</p>
        </PageCard>
      ) : error ? (
        <PageCard>
          <p role="alert" className="text-sm text-red-700 dark:text-red-300">
            {error}{" "}
            <button type="button" className="underline" onClick={() => void load(listUrl, "initial")}>
              Retry
            </button>
          </p>
        </PageCard>
      ) : !data ? (
        <PageCard>
          <p className="text-sm text-copy-65">No QR data found.</p>
        </PageCard>
      ) : (
        <div className="space-y-6">
          {batchFilter &&
          shouldShowCreatedBanner({ created: urlFilters.created, batchId: batchFilter.id, batches: data.batches }) ? (
            <PageCard>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p role="status" className="font-medium">Batch created. Ready to print.</p>
                  <p className="mt-1 text-sm text-copy-65">
                    Export the CSV of &ldquo;{batchFilter.name}&rdquo; and send it to your printer.
                  </p>
                </div>
                <Button
                  type="button"
                  className="rounded-full border border-edge bg-primary text-primary-foreground"
                  onClick={() => {
                    window.location.href = `/api/brand/qr-batches/${batchFilter.id}/export`;
                  }}
                >
                  Export CSV
                </Button>
              </div>
            </PageCard>
          ) : null}
          {actionError && !editForm && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{actionError}</p>}
          <PageCard>
            <div className="mb-4 space-y-3">
              <p ref={batchesHeading} tabIndex={-1} className="text-sm text-copy-60 outline-none">
                Archiving only hides a batch from this list. Its printed QR links, scans, rewards and exports keep working.
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex flex-col gap-1.5 text-sm text-copy-70 sm:flex-row sm:items-center sm:gap-2.5">
                  <span className="shrink-0">Show</span>
                  <div className="relative w-full sm:w-auto">
                    <select
                      value={archivedView}
                      onChange={(event) => {
                        setUrlFilters({ archived: event.target.value, batchId: "", batchName: "", created: "", page: "1", batchPage: "1" });
                      }}
                      className="block h-9 w-full min-w-[180px] appearance-none rounded-lg border border-edge/15 bg-inset/20 pl-3 pr-9 text-sm text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    >
                      {(Object.keys(ARCHIVED_VIEW_LABELS) as ArchivedView[]).map((view) => (
                        <option key={view} value={view}>
                          {ARCHIVED_VIEW_LABELS[view]}
                        </option>
                      ))}
                    </select>
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-copy-55"
                    >
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </div>
                </label>
                <label className="flex flex-col gap-1.5 text-sm text-copy-70 sm:flex-row sm:items-center sm:gap-2.5">
                  <span className="shrink-0">Find batch</span>
                  <Input
                    type="search"
                    value={batchSearch}
                    onChange={(event) => {
                      setBatchSearch(event.target.value);
                      setUrlFilters({ batchPage: "1" });
                    }}
                    placeholder="Batch name"
                    className="h-9 w-full rounded-lg border-edge/15 bg-inset/20 text-ink sm:w-[240px]"
                  />
                </label>
              </div>
            </div>
            <div className="overflow-x-auto" aria-busy={refreshing}>
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead className="text-copy-55">
                  <tr>
                    <th className="pb-3">Batch</th>
                    <th className="pb-3">Campaign</th>
                    <th className="pb-3">Created</th>
                    <th className="pb-3">Qty</th>
                    <th className="pb-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-edge/10">
                  {data.batches.map((batch) => {
                    const isSelected = batchFilter?.id === batch.id;
                    return (
                    <tr
                      key={batch.id}
                      aria-current={isSelected ? "true" : undefined}
                      className={`cursor-pointer transition hover:bg-glass-5 ${isSelected ? "bg-glass-5" : ""}`}
                      onClick={() => {
                        setUrlFilters({ batchId: batch.id, batchName: batch.name, page: "1", created: "" });
                      }}
                    >
                      <td className="py-3">
                        {batch.name}
                        {batch.archivedAt ? (
                          <span className="ml-2 rounded-full border border-edge/20 px-2 py-0.5 text-xs text-copy-65">
                            Archived
                          </span>
                        ) : null}
                        {batch.redemptionStoppedAt ? (
                          <span className="ml-2 rounded-full border border-amber-500/40 px-2 py-0.5 text-xs text-amber-700 dark:text-amber-300">
                            Redemptions stopped
                          </span>
                        ) : null}
                      </td>
                      <td className="py-3">{batch.campaign?.name || "Unknown"}</td>
                      <td className="py-3">{formatDateTime(batch.createdAt)}</td>
                      <td className="py-3">{batch.quantity}</td>
                      <td className="py-3">
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            className="h-8 rounded-xl border border-edge bg-primary px-4 text-primary-foreground"
                            onClick={(event) => {
                              event.stopPropagation();
                              window.location.href = `/api/brand/qr-batches/${batch.id}/export`;
                            }}
                          >
                            Export CSV
                          </Button>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                type="button"
                                variant="outline"
                                ref={(element) => {
                                  moreButtons.current.set(batch.id, element);
                                }}
                                aria-label={`More actions for ${batch.name}`}
                                className="h-8 rounded-xl border-edge/20 bg-glass-10 px-4 text-ink hover:bg-glass-20"
                                onClick={(event) => event.stopPropagation()}
                              >
                                More
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-72" onClick={(event) => event.stopPropagation()}>
                              <DropdownMenuItem
                                disabled={archivingBatchId === batch.id}
                                onSelect={() => void handleSetArchived(batch.id, !batch.archivedAt)}
                              >
                                <span>
                                  <span className="block">
                                    {archivingBatchId === batch.id ? "Saving..." : batch.archivedAt ? "Unarchive" : "Archive"}
                                  </span>
                                  <span className="block text-xs text-copy-65">
                                    {batch.archivedAt
                                      ? "Shows this batch in the list again."
                                      : "Hides the batch from the list. Printed codes keep working."}
                                  </span>
                                </span>
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              {batch.redemptionStoppedAt ? (
                                <DropdownMenuItem
                                  disabled={stoppingId === batch.id}
                                  onSelect={() =>
                                    void handleSetRedemptionStopped(`/api/brand/qr-batches/${batch.id}/resume-redemptions`, false, batch.id)
                                  }
                                >
                                  <span>
                                    <span className="block">{stoppingId === batch.id ? "Saving..." : "Resume redemptions"}</span>
                                    <span className="block text-xs text-copy-65">Unused codes can unlock the campaign again.</span>
                                  </span>
                                </DropdownMenuItem>
                              ) : (
                                <DropdownMenuItem
                                  disabled={stoppingId === batch.id}
                                  onSelect={() => setRowConfirm({ id: batch.id, kind: "stop" })}
                                >
                                  <span>
                                    <span className="block">Stop redemptions</span>
                                    <span className="block text-xs text-copy-65">Blocks new redemptions of unused codes.</span>
                                  </span>
                                </DropdownMenuItem>
                              )}
                              <DropdownMenuItem
                                disabled={!batch.canDelete || deletingBatchId === batch.id}
                                aria-describedby={!batch.canDelete ? `batch-delete-reason-${batch.id}` : undefined}
                                onSelect={() => setRowConfirm({ id: batch.id, kind: "delete" })}
                                className="text-red-700 dark:text-red-300"
                              >
                                {deletingBatchId === batch.id ? "Deleting..." : "Delete batch"}
                              </DropdownMenuItem>
                              {!batch.canDelete ? (
                                <p className="px-2 pb-2 text-xs text-copy-65">
                                  Codes in this batch have already been used or distributed, so the batch cannot be deleted. Archive this batch to hide it from the list; its printed links keep working.
                                </p>
                              ) : null}
                            </DropdownMenuContent>
                          </DropdownMenu>
                          {/* The dialogs render in a portal but React still bubbles their clicks (including the
                              overlay) to this row, which would select it. */}
                          <span onClick={(event) => event.stopPropagation()}>
                          <ConfirmDestructive
                            open={rowConfirm?.id === batch.id && rowConfirm.kind === "stop"}
                            onOpenChange={(next) => setRowConfirm(next ? { id: batch.id, kind: "stop" } : null)}
                            title={`Stop new redemptions for “${batch.name}”?`}
                            description="Unused codes in this batch will stop unlocking campaigns and awarding points. People who already unlocked keep their access and points, and printed links keep working. You can resume at any time."
                            confirmLabel="Stop redemptions"
                            returnFocus={() => moreButtons.current.get(batch.id)?.focus()}
                            onConfirm={() => handleSetRedemptionStopped(`/api/brand/qr-batches/${batch.id}/stop-redemptions`, true, batch.id)}
                          />
                          <ConfirmDestructive
                            open={rowConfirm?.id === batch.id && rowConfirm.kind === "delete"}
                            onOpenChange={(next) => setRowConfirm(next ? { id: batch.id, kind: "delete" } : null)}
                            title={`Delete batch “${batch.name}”?`}
                            description="This permanently deletes the batch and every QR code in it. It is only possible because none of the codes were used or distributed; this cannot be undone."
                            confirmLabel="Delete batch"
                            returnFocus={() => {
                              // Cancel returns to this row's More button. A confirmed delete removes the
                              // row, so focus moves to a surviving neighbour once the list reloads.
                              if (confirmedRowAction.current === batch.id) {
                                confirmedRowAction.current = null;
                                return;
                              }
                              moreButtons.current.get(batch.id)?.focus();
                            }}
                            onConfirm={() => {
                              confirmedRowAction.current = batch.id;
                              pendingFocus.current = {
                                removedId: batch.id,
                                nextId: pickFocusAfterRemoval(
                                  data.batches.map((row) => row.id),
                                  batch.id,
                                ),
                              };
                              return handleDeleteBatch(batch.id);
                            }}
                          />
                          </span>
                        </div>
                        {!batch.canDelete && <p id={`batch-delete-reason-${batch.id}`} className="mt-1 text-xs text-copy-65">Delete unavailable: codes already used</p>}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>

              {data.batches.length === 0 && (
                <p className="pt-4 text-sm text-copy-60">
                  {archivedView === "only"
                    ? "No archived batches match."
                    : "No batches match the selected filters."}
                </p>
              )}
              <Pager label="Batches" pagination={data.batchPagination} onPage={(next) => setUrlFilters({ batchPage: String(next) })} disabled={refreshing} />
            </div>
          </PageCard>

          <PageCard>
            <div className="flex flex-col gap-4 border-b border-edge/10 pb-5 lg:flex-row lg:items-center lg:justify-between">
              <div className="space-y-1">
                <h2 className="text-2xl font-semibold">QR Code List</h2>
                <p className="text-sm text-copy-60">
                  Search QR codes by code and filter by campaign, batch or status to review their current
                  redemption status.
                </p>
              </div>

              <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
                <label className="flex items-center gap-3 text-sm text-copy-70">
                  <span>Find code</span>
                  <Input
                    type="search"
                    value={codeSearch}
                    onChange={(event) => {
                      setCodeSearch(event.target.value);
                      setUrlFilters({ page: "1" });
                    }}
                    placeholder="Code or scan link"
                    className="h-10 w-[220px] rounded-xl border-edge/10 bg-inset/20 text-ink"
                  />
                </label>

                <SearchableOptionSelect
                  label="Campaign"
                  type="campaigns"
                  value={campaignFilter}
                  allLabel="All campaigns"
                  onChange={(option) => {
                    setUrlFilters({ campaignId: option?.id ?? "", campaignName: option?.name ?? "", batchId: "", batchName: "", created: "", page: "1", batchPage: "1" });
                  }}
                />

                <SearchableOptionSelect
                  label="Batch"
                  type="batches"
                  value={batchFilter}
                  allLabel="All batches"
                  params={{ archived: archivedView, campaignId: campaignFilter?.id }}
                  onChange={(option) => {
                    setUrlFilters({ batchId: option?.id ?? "", batchName: option?.name ?? "", created: "", page: "1" });
                  }}
                />

                <label className="flex items-center gap-3 text-sm text-copy-70">
                  <span>Status</span>
                  <select
                    value={statusFilter}
                    onChange={(event) => {
                      setUrlFilters({ status: event.target.value, page: "1" });
                    }}
                    className="h-10 min-w-[140px] rounded-xl border border-edge/10 bg-inset/20 px-3 text-sm text-ink"
                  >
                    <option value="all">All statuses</option>
                    <option value="NEW">New</option>
                    <option value="REDEEMED">Redeemed</option>
                  </select>
                </label>
              </div>
            </div>

            <div className="mt-6 overflow-x-auto" aria-busy={refreshing}>
              <table className="w-full min-w-[980px] text-left text-sm">
                <thead className="text-copy-55">
                  <tr>
                    <th className="pb-3">Code</th>
                    <th className="pb-3">Batch</th>
                    <th className="pb-3">Campaign</th>
                    <th className="pb-3">Status</th>
                    <th className="pb-3">Used By</th>
                    <th className="pb-3">Used At</th>
                    <th className="pb-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-edge/10">
                  {data.qrCodes.map((qrCode) => (
                    <tr key={qrCode.id}>
                      <td className="py-3 font-medium text-copy-90">
                        {qrCode.code}
                      </td>
                      <td className="py-3">{qrCode.batch?.name || "—"}</td>
                      <td className="py-3">{qrCode.campaign.name}</td>
                      <td className="py-3">
                        {qrCode.status}
                        {qrCode.redemptionStoppedAt && qrCode.status === "NEW" ? (
                          <span className="ml-2 rounded-full border border-amber-500/40 px-2 py-0.5 text-xs text-amber-700 dark:text-amber-300">
                            Stopped
                          </span>
                        ) : null}
                      </td>
                      <td className="py-3">{qrCode.usedBy || "—"}</td>
                      <td className="py-3">{formatDateTime(qrCode.usedAt)}</td>
                      <td className="py-3">
                        <div className="flex gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            className="h-8 rounded-xl border-[#35507D] bg-transparent px-5 text-ink hover:bg-white/[0.06] hover:text-ink"
                            onClick={() =>
                              setEditForm({
                                id: qrCode.id,
                                code: qrCode.code,
                                status: qrCode.status,
                                imageUrl: qrCode.imageUrl,
                                usedAt: qrCode.usedAt,
                                usedBy: qrCode.usedBy,
                                usedByEmail: qrCode.usedByEmail,
                                campaignId: qrCode.campaign.id,
                                campaignName: qrCode.campaign.name,
                              })
                            }
                          >
                            Edit
                          </Button>
                          {qrCode.status === "NEW" ? (
                            <Button
                              type="button"
                              variant="outline"
                              disabled={stoppingId === qrCode.id}
                              className="h-8 rounded-xl border-edge/20 bg-transparent px-4 text-ink hover:bg-white/[0.06] hover:text-ink"
                              onClick={() =>
                                void handleSetRedemptionStopped(
                                  `/api/brand/qr-codes/${qrCode.id}/${qrCode.redemptionStoppedAt ? "resume" : "stop"}-redemption`,
                                  !qrCode.redemptionStoppedAt,
                                  qrCode.id,
                                )
                              }
                            >
                              {stoppingId === qrCode.id ? "Saving..." : qrCode.redemptionStoppedAt ? "Resume" : "Stop"}
                            </Button>
                          ) : null}
                          <ConfirmDestructive
                            title={`Delete code ${qrCode.code}?`}
                            description="This permanently deletes this QR code. It is only possible when the code has no history (never scanned, redeemed or distributed); this cannot be undone."
                            confirmLabel="Delete code"
                            onConfirm={() => handleDeleteQrCode(qrCode.id)}
                            trigger={
                              <Button
                                type="button"
                                variant="destructive"
                                disabled={savingId === qrCode.id}
                                className="h-8 rounded-xl bg-[#C85A63] px-5 text-white hover:bg-[#b94b54]"
                              >
                                {savingId === qrCode.id ? "Deleting..." : "Delete"}
                              </Button>
                            }
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {data.qrCodes.length === 0 && (
                <p className="pt-4 text-sm text-copy-60">
                  No QR codes match the selected filters.
                </p>
              )}
              <Pager label="QR codes" pagination={data.pagination} onPage={(next) => setUrlFilters({ page: String(next) })} disabled={refreshing} />
            </div>
          </PageCard>
        </div>
      )}

      <Dialog
        open={Boolean(editForm)}
        onOpenChange={(open) => !open && setEditForm(null)}
      >
        <DialogContent className="border-edge/10 bg-card dark:bg-[#050814] text-ink sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle className="text-3xl font-semibold">
              Edit QR Code
            </DialogTitle>
            <DialogDescription className="text-copy-60">
              Update the QR code details.
            </DialogDescription>
          </DialogHeader>

          {actionError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{actionError}</p>}
          {editForm && (
            <div className="space-y-4">
              <div className="flex justify-center">
                {editForm.imageUrl ? (
                  <div className="rounded-xl bg-white p-3 shadow-[0_10px_30px_rgba(255,255,255,0.08)]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={editForm.imageUrl}
                      alt={editForm.code}
                      className="h-40 w-40 rounded-md bg-white object-contain"
                    />
                  </div>
                ) : (
                  <div className="flex h-40 w-40 items-center justify-center rounded-md border border-edge/10 bg-white text-sm text-black/55">
                    No image
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <label htmlFor="qr-edit-code" className="text-sm text-copy-80">QR Code</label>
                <Input
                  id="qr-edit-code"
                  value={editForm.code}
                  readOnly
                  className="border-edge/10 bg-inset/20 text-ink"
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <label htmlFor="qr-edit-status" className="text-sm text-copy-80">Status</label>
                  <Input id="qr-edit-status" value={editForm.status} readOnly className="border-edge/10 bg-inset/20 text-ink" />
                </div>

                <div className="space-y-2">
                  <label htmlFor="qr-edit-used-by" className="text-sm text-copy-80">Used By</label>
                  <Input
                    id="qr-edit-used-by"
                    value={editForm.usedBy || "Not applicable"}
                    readOnly
                    className="border-edge/10 bg-inset/20 text-ink"
                  />
                </div>

                <div className="space-y-2 sm:col-span-2">
                  <label htmlFor="qr-edit-used-at" className="text-sm text-copy-80">Used At</label>
                  <Input
                    id="qr-edit-used-at"
                    value={editForm.usedAt ? formatDateTime(editForm.usedAt) : "—"}
                    readOnly
                    className="border-edge/10 bg-inset/20 text-ink"
                  />
                </div>
              </div>

              <div className="space-y-2">
                <SearchableOptionSelect
                  label="Campaign"
                  type="campaigns"
                  includeAll={false}
                  allLabel={editForm.campaignName}
                  value={{ id: editForm.campaignId, name: editForm.campaignName }}
                  onChange={(option) =>
                    setEditForm((current) =>
                      current && option
                        ? { ...current, campaignId: option.id, campaignName: option.name }
                        : current,
                    )
                  }
                />
              </div>
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              disabled={!editForm || savingId === editForm.id}
              className="w-full rounded-xl border border-edge bg-primary text-primary-foreground"
              onClick={() => void handleSaveQrCode()}
            >
              {editForm && savingId === editForm.id
                ? "Saving..."
                : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </BrandPageShell>
  );
}
