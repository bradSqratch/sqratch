"use client";

import { useCallback, useEffect, useState } from "react";
import { AdminPageShell } from "@/components/admin/page-shell";
import { AuditEventRow, auditActionLabel, auditTargetLabel, type AuditPage } from "@/components/admin/audit-history";
import { PageCard } from "@/components/experience/experience-shell";
import { Button } from "@/components/ui/button";
import { ADMIN_AUDIT_ACTIONS, ADMIN_AUDIT_TARGET_TYPES } from "@/lib/admin-audit";

const selectClass = "block h-9 w-full appearance-none rounded-lg border border-edge/15 bg-inset/20 pl-3 pr-9 text-sm text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:w-56";

function ChevronIcon() {
  return (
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
  );
}

export default function AdminAuditPage() {
  const [events, setEvents] = useState<AuditPage["data"]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [targetType, setTargetType] = useState("");
  const [action, setAction] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (cursor: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const query = new URLSearchParams({ limit: "25" });
      if (targetType) query.set("targetType", targetType);
      if (action) query.set("action", action);
      if (cursor) query.set("cursor", cursor);
      const response = await fetch(`/api/admin/audit?${query}`, { credentials: "include" });
      const body = (await response.json().catch(() => null)) as (AuditPage & { error?: string }) | null;
      if (!response.ok || !body) throw new Error(body?.error || "Failed to load audit events.");
      setEvents((current) => (cursor ? [...current, ...body.data] : body.data));
      setNextCursor(body.nextCursor);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Failed to load audit events.");
    } finally {
      setLoading(false);
    }
  }, [targetType, action]);

  useEffect(() => {
    void load(null);
  }, [load]);

  return (
    <AdminPageShell
      title="Audit log"
      description="Read-only record of approval decisions, account access changes and reward claim decisions, newest first. Records made before audit logging began are not listed."
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-0 flex-col gap-1 text-xs text-copy-60">
          Target
          <div className="relative">
            <select className={selectClass} value={targetType} onChange={(event) => setTargetType(event.target.value)}>
              <option value="">All targets</option>
              {ADMIN_AUDIT_TARGET_TYPES.map((type) => <option key={type} value={type} className="bg-popover text-popover-foreground">{auditTargetLabel(type)}</option>)}
            </select>
            <ChevronIcon />
          </div>
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-xs text-copy-60">
          Action
          <div className="relative">
            <select className={selectClass} value={action} onChange={(event) => setAction(event.target.value)}>
              <option value="">All actions</option>
              {ADMIN_AUDIT_ACTIONS.map((value) => <option key={value} value={value} className="bg-popover text-popover-foreground">{auditActionLabel(value)}</option>)}
            </select>
            <ChevronIcon />
          </div>
        </label>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-9 border-edge/15 bg-transparent text-ink hover:bg-glass-10"
          disabled={!targetType && !action}
          onClick={() => {
            setTargetType("");
            setAction("");
          }}
        >
          Clear filters
        </Button>
      </div>

      {error && (
        <PageCard>
          <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
        </PageCard>
      )}

      <PageCard>
        {!loading && events.length === 0 && !error ? (
          <p className="text-sm text-copy-65">No audit events match.</p>
        ) : (
          <ul className="min-w-0 space-y-2 break-words">
            {events.map((event) => <AuditEventRow key={event.id} event={event} showTarget />)}
          </ul>
        )}
        {loading && <p className="mt-3 text-sm text-copy-65">Loading...</p>}
        {nextCursor && !loading && (
          <Button type="button" variant="outline" className="mt-4" onClick={() => void load(nextCursor)}>
            Load more
          </Button>
        )}
      </PageCard>
    </AdminPageShell>
  );
}
