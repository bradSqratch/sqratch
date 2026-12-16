"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AdminPageShell } from "@/components/admin/page-shell";
import { PageCard } from "@/components/experience/experience-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  CLAIM_STATUS_LABEL,
  claimDecisionSummary,
  formatClaimDate,
  formatPoints,
  type ClaimStatus,
} from "@/lib/checkpoint-copy";

type LegacyClaim = {
  id: string;
  status: ClaimStatus;
  lessonTitle: string;
  experienceTitle: string;
  learnerName: string;
  currentRewardPoints: number;
  completedAt: string | null;
  createdAt: string;
  decidedAt: string | null;
};

type ClaimRow = Omit<LegacyClaim, "lessonTitle" | "experienceTitle" | "learnerName"> & {
  learnerDisplayName: string;
  lesson: { title: string };
  experience: { title: string };
};

// The API answers { data: rows, nextCursor }.
type ClaimsResponse = {
  data?: ClaimRow[];
  nextCursor?: string | null;
  error?: string;
};

const toClaim = (row: ClaimRow): LegacyClaim => ({
  id: row.id,
  status: row.status,
  lessonTitle: row.lesson.title,
  experienceTitle: row.experience.title,
  learnerName: row.learnerDisplayName,
  currentRewardPoints: row.currentRewardPoints,
  completedAt: row.completedAt,
  createdAt: row.createdAt,
  decidedAt: row.decidedAt,
});

type DecisionTarget = { claim: LegacyClaim; decision: "GRANT" | "DECLINE" };

const selectClass = "block h-9 w-full appearance-none rounded-lg border border-edge/15 bg-inset/20 pl-3 pr-9 text-sm text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:w-56";
const STATUSES: ClaimStatus[] = ["PENDING_REVIEW", "GRANTED", "DECLINED", "SUPERSEDED"];

export default function AdminLegacyClaimsPage() {
  const [items, setItems] = useState<LegacyClaim[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<ClaimStatus>("PENDING_REVIEW");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [target, setTarget] = useState<DecisionTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const load = useCallback(async (cursor: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const query = new URLSearchParams({ status });
      if (cursor) query.set("cursor", cursor);
      const response = await fetch(`/api/admin/legacy-reward-claims?${query}`, { credentials: "include" });
      const body = (await response.json().catch(() => null)) as ClaimsResponse | null;
      if (!response.ok || !body?.data) throw new Error(body?.error || "Failed to load claims.");
      const rows = body.data.map(toClaim);
      setItems((current) => (cursor ? [...current, ...rows] : rows));
      setNextCursor(body.nextCursor ?? null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Failed to load claims.");
    } finally {
      setLoading(false);
    }
  }, [status]);

  useEffect(() => {
    void load(null);
  }, [load]);

  function closeDialog() {
    if (busy) return;
    setTarget(null);
    setDialogError(null);
  }

  async function submit(decision: DecisionTarget, reason: string) {
    setBusy(true);
    setDialogError(null);
    try {
      const response = await fetch(`/api/admin/legacy-reward-claims/${encodeURIComponent(decision.claim.id)}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: decision.decision, ...(reason ? { reason } : {}) }),
      });
      const body = (await response.json().catch(() => null)) as
        | { data?: { status: ClaimStatus }; error?: string }
        | null;
      if (!response.ok || !body?.data) {
        // Includes the server's 409 text (no reward, inactive content, already decided).
        setDialogError(body?.error || "The decision could not be saved.");
        return;
      }
      toast.success(
        body.data.status === "GRANTED"
          ? "Reward granted"
          : body.data.status === "DECLINED"
            ? "Claim declined"
            : `Claim is now ${CLAIM_STATUS_LABEL[body.data.status].toLowerCase()}`,
      );
      setTarget(null);
      await load(null);
    } catch {
      setDialogError("The decision could not be saved. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminPageShell
      title="Legacy reward claims"
      description="Learners who marked a lesson complete but were never paid before its creator switched it to checkpoint rewards. Nothing is paid until you grant a claim."
    >
      <label className="flex min-w-0 flex-col gap-1 text-xs text-copy-60">
        Status
        <div className="relative">
          <select
            className={selectClass}
            value={status}
            onChange={(event) => setStatus(event.target.value as ClaimStatus)}
          >
            {STATUSES.map((value) => (
              <option key={value} value={value} className="bg-popover text-popover-foreground">
                {CLAIM_STATUS_LABEL[value]}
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

      {error ? (
        <PageCard>
          <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
        </PageCard>
      ) : null}

      <PageCard>
        {!loading && items.length === 0 && !error ? (
          <p className="text-sm text-copy-65">No claims with this status.</p>
        ) : (
          <ul className="space-y-3">
            {items.map((claim) => (
              <li key={claim.id} className="rounded-2xl border border-edge/10 bg-inset/20 p-4 text-sm">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1 break-words">
                    <p className="font-medium">{claim.lessonTitle}</p>
                    <p className="text-copy-60">{claim.experienceTitle}</p>
                    <p className="text-copy-70">Learner: {claim.learnerName}</p>
                    {claim.status === "PENDING_REVIEW" ? (
                      <p className="text-copy-70">Current reward: {formatPoints(claim.currentRewardPoints)}</p>
                    ) : null}
                    <p className="text-xs text-copy-50 break-words">
                      Completed: {formatClaimDate(claim.completedAt)} | Queued: {formatClaimDate(claim.createdAt)}
                      {claim.decidedAt ? ` | Decided: ${formatClaimDate(claim.decidedAt)}` : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
                    <span className="rounded-full border border-edge/20 px-3 py-1 text-xs">
                      {CLAIM_STATUS_LABEL[claim.status]}
                    </span>
                    {claim.status === "PENDING_REVIEW" ? (
                      <div className="flex gap-2">
                        <Button type="button" size="sm" onClick={() => setTarget({ claim, decision: "GRANT" })}>
                          Grant
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setTarget({ claim, decision: "DECLINE" })}
                          className="border-edge/20 bg-transparent text-ink hover:bg-glass-10"
                        >
                          Decline
                        </Button>
                      </div>
                    ) : null}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {loading ? <p className="mt-3 text-sm text-copy-65">Loading...</p> : null}
        {nextCursor && !loading ? (
          <Button type="button" variant="outline" className="mt-4" onClick={() => void load(nextCursor)}>
            Load more
          </Button>
        ) : null}
      </PageCard>

      <Dialog open={Boolean(target)} onOpenChange={(open) => { if (!open) closeDialog(); }}>
        <DialogContent className="border-edge/10 bg-card dark:bg-[#0B183D] text-ink sm:max-w-lg">
          {target ? (
            <ClaimDecisionForm
              key={`${target.claim.id}:${target.decision}`}
              target={target}
              busy={busy}
              error={dialogError}
              onCancel={closeDialog}
              onSubmit={submit}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </AdminPageShell>
  );
}

function ClaimDecisionForm({
  target,
  busy,
  error,
  onCancel,
  onSubmit,
}: {
  target: DecisionTarget;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (target: DecisionTarget, reason: string) => void;
}) {
  const [reason, setReason] = useState("");
  const declining = target.decision === "DECLINE";
  const missingReason = declining && !reason.trim();

  return (
    <>
      <DialogHeader>
        <DialogTitle>{declining ? "Decline claim" : "Grant reward"}</DialogTitle>
        <DialogDescription className="break-words text-copy-60">
          {claimDecisionSummary({
            decision: target.decision,
            learnerName: target.claim.learnerName,
            lessonTitle: target.claim.lessonTitle,
            points: target.claim.currentRewardPoints,
          })}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-2">
        <Label htmlFor="claim-reason">Reason {declining ? "(required)" : "(optional)"}</Label>
        <Textarea
          id="claim-reason"
          value={reason}
          maxLength={1000}
          onChange={(event) => setReason(event.target.value)}
          placeholder={declining ? "Why is this claim being declined?" : "Optional note for the audit log."}
        />
      </div>
      {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
      <DialogFooter>
        <Button type="button" variant="outline" className="border-edge/10 bg-transparent text-ink hover:bg-glass-10" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="button" disabled={busy || missingReason} onClick={() => onSubmit(target, reason.trim())}>
          {busy ? "Saving..." : declining ? "Decline claim" : `Grant ${formatPoints(target.claim.currentRewardPoints)}`}
        </Button>
      </DialogFooter>
    </>
  );
}
