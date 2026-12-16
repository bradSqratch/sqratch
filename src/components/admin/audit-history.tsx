"use client";

import { useState } from "react";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { Button } from "@/components/ui/button";
import type { AdminAuditAction, AdminAuditTargetType } from "@/lib/admin-audit";

export type AuditEventView = {
  id: string;
  actor: { id: string; name: string | null };
  action: string;
  targetType: string;
  targetId: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string | null;
  createdAt: string;
};

export type AuditPage = { data: AuditEventView[]; nextCursor: string | null };

const ACTION_LABELS: Record<AdminAuditAction, string> = {
  APPROVAL_BRAND_APPROVED: "Brand application approved",
  APPROVAL_BRAND_REJECTED: "Brand application rejected",
  APPROVAL_CREATOR_APPROVED: "Creator application approved",
  APPROVAL_CREATOR_REJECTED: "Creator application rejected",
  USER_CREATED: "User created",
  USER_ROLE_CHANGED: "Role changed",
  USER_ACTIVATED: "Account activated",
  USER_DEACTIVATED: "Account deactivated",
  USER_EMAIL_TRANSFERRED: "Login email transferred",
  USER_DELETED: "User deleted",
  "legacy_reward_claim.grant": "Legacy reward claim granted",
  "legacy_reward_claim.decline": "Legacy reward claim declined",
  "legacy_reward_claim.supersede": "Legacy reward claim closed (already paid)",
};

const TARGET_LABELS: Record<AdminAuditTargetType, string> = {
  USER: "User",
  BRAND_REQUEST: "Brand application",
  CREATOR_REQUEST: "Creator application",
  LegacyRewardClaim: "Legacy reward claim",
};

export function auditActionLabel(action: string) {
  return ACTION_LABELS[action as AdminAuditAction] ?? action;
}

export function auditTargetLabel(targetType: string) {
  return TARGET_LABELS[targetType as AdminAuditTargetType] ?? targetType;
}

const STATE_FIELDS: Array<[string, string]> = [["status", "status"], ["role", "role"], ["isActive", "active"], ["points", "points"]];

export function describeAuditState(state: Record<string, unknown> | null) {
  if (!state) return "none";
  const parts = STATE_FIELDS.filter(([key]) => state[key] !== undefined).map(([key, label]) => `${label} ${String(state[key])}`);
  return parts.length ? parts.join(", ") : "none";
}

/** Copies an ID to the clipboard and reports the outcome inline. */
function CopyIdButton({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={`Copy ${label}`}
        className="h-6 rounded-full border-edge/15 bg-transparent px-2.5 text-[11px] text-ink hover:bg-glass-10"
        onClick={() => void copy()}
      >
        Copy
      </Button>
      {status === "copied" ? <span role="status" className="text-[11px] text-emerald-700 dark:text-emerald-200">Copied</span> : null}
      {status === "failed" ? <span role="status" className="text-[11px] text-amber-700 dark:text-amber-200">Couldn&apos;t copy</span> : null}
    </span>
  );
}

export function AuditEventRow({ event, showTarget = false }: { event: AuditEventView; showTarget?: boolean }) {
  return (
    <li className="min-w-0 space-y-1 rounded-xl border border-edge/15 bg-inset/20 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 break-words font-medium text-ink">{auditActionLabel(event.action)}</span>
        <span className="text-xs text-copy-60">{new Date(event.createdAt).toLocaleString()}</span>
      </div>
      <p className="min-w-0 break-words text-xs text-copy-60">By {event.actor.name || "Unnamed or deleted user"}</p>
      <p className="min-w-0 break-words text-xs text-copy-60">
        {describeAuditState(event.before)} {"->"} {describeAuditState(event.after)}
      </p>
      {event.reason ? <p className="min-w-0 break-words whitespace-pre-wrap text-xs text-copy-65">Reason: {event.reason}</p> : null}
      <details className="pt-1 text-xs text-copy-60">
        <summary className="cursor-pointer rounded-sm text-copy-65 hover:text-ink focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none">
          Audit details
        </summary>
        <div className="mt-2 space-y-2">
          <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
            <span className="shrink-0">Actor ID</span>
            <code className="min-w-0 break-all font-mono text-[11px] text-copy-75">{event.actor.id}</code>
            <CopyIdButton value={event.actor.id} label="actor ID" />
          </div>
          {showTarget ? (
            <div className="flex min-w-0 flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
              <span className="shrink-0">{auditTargetLabel(event.targetType)} ID</span>
              <code className="min-w-0 break-all font-mono text-[11px] text-copy-75">{event.targetId}</code>
              <CopyIdButton value={event.targetId} label="target ID" />
            </div>
          ) : null}
        </div>
      </details>
    </li>
  );
}

/** Compact read-only history for one target. Loads on first open. */
export function AuditHistory({ targetType, targetId }: { targetType: "USER" | "BRAND_REQUEST" | "CREATOR_REQUEST"; targetId: string }) {
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<AuditEventView[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (!next || events) return;
    setLoading(true);
    setError(null);
    try {
      const page = await fetchJson<AuditEventView[]>(`/api/admin/audit?targetType=${targetType}&targetId=${encodeURIComponent(targetId)}&limit=20`);
      setEvents(page);
    } catch (loadError) {
      setError(getErrorMessage(loadError, "Failed to load history."));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-2">
      <Button type="button" variant="outline" size="sm" className="h-7 rounded-full border-edge/20 bg-transparent px-3 text-xs text-ink" aria-expanded={open} onClick={() => void toggle()}>
        {open ? "Hide history" : "Show history"}
      </Button>
      {open && (
        <div className="space-y-2">
          {loading && <p className="text-xs text-copy-60">Loading history...</p>}
          {error && <p className="text-xs text-red-700 dark:text-red-300">{error}</p>}
          {events && events.length === 0 && <p className="text-xs text-copy-60">No recorded history. Changes made before audit logging are not listed.</p>}
          {events && events.length > 0 && (
            <ul className="space-y-2">
              {events.map((event) => <AuditEventRow key={event.id} event={event} />)}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
