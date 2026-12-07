"use client";

import { useCallback, useEffect, useState } from "react";
import { AdminPageShell } from "@/components/admin/page-shell";
import { AuditEventRow, auditActionLabel, auditTargetLabel, type AuditPage } from "@/components/admin/audit-history";
import { PageCard } from "@/components/experience/experience-shell";
import { Button } from "@/components/ui/button";
import { ADMIN_AUDIT_ACTIONS, ADMIN_AUDIT_TARGET_TYPES } from "@/lib/admin-audit";

const selectClass = "h-9 rounded-md border border-edge/20 bg-transparent px-3 text-sm text-ink";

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
      <div className="flex flex-wrap gap-3">
        <label className="flex flex-col gap-1 text-xs text-copy-60">
          Target
          <select className={selectClass} value={targetType} onChange={(event) => setTargetType(event.target.value)}>
            <option value="">All targets</option>
            {ADMIN_AUDIT_TARGET_TYPES.map((type) => <option key={type} value={type} className="bg-popover text-popover-foreground">{auditTargetLabel(type)}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-copy-60">
          Action
          <select className={selectClass} value={action} onChange={(event) => setAction(event.target.value)}>
            <option value="">All actions</option>
            {ADMIN_AUDIT_ACTIONS.map((value) => <option key={value} value={value} className="bg-popover text-popover-foreground">{auditActionLabel(value)}</option>)}
          </select>
        </label>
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
          <ul className="space-y-2">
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
