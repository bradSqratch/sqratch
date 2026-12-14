"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

export type DecisionTarget = { kind: "creator" | "brand"; requestId: string; action: "approve" | "reject"; applicantLabel: string };

/** Approval decision form: `reason` goes to the applicant, `internalNote` stays with admins. */
export function DecisionDialog({
  target,
  busy,
  onCancel,
  onSubmit,
}: {
  target: DecisionTarget | null;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (target: DecisionTarget, text: { reason: string; internalNote: string }) => void;
}) {
  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => { if (!open && !busy) onCancel(); }}>
      <DialogContent className="border-edge/15 bg-card text-ink sm:max-w-lg">
        {/* Keyed by request+action so each decision starts with empty fields. */}
        {target && <DecisionForm key={`${target.kind}:${target.requestId}:${target.action}`} target={target} busy={busy} onCancel={onCancel} onSubmit={onSubmit} />}
      </DialogContent>
    </Dialog>
  );
}

function DecisionForm({ target, busy, onCancel, onSubmit }: { target: DecisionTarget; busy: boolean; onCancel: () => void; onSubmit: (target: DecisionTarget, text: { reason: string; internalNote: string }) => void }) {
  const [reason, setReason] = useState("");
  const [internalNote, setInternalNote] = useState("");
  const rejecting = target.action === "reject";
  const missingReason = rejecting && !reason.trim();

  return (
    <>
      <DialogHeader>
        <DialogTitle>{rejecting ? "Reject" : "Approve"} {target.kind} application</DialogTitle>
        <DialogDescription className="text-copy-60">{target.applicantLabel}</DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="decision-reason">Reason {rejecting ? "(required)" : "(optional)"}</Label>
          <p id="decision-reason-hint" className="text-xs text-copy-60">Shown to the applicant.</p>
          <Textarea id="decision-reason" aria-describedby="decision-reason-hint" value={reason} maxLength={1000} onChange={(event) => setReason(event.target.value)} placeholder={rejecting ? "Explain why the application was not accepted." : "Optional message for the applicant."} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="decision-note">Internal note (optional)</Label>
          <Textarea id="decision-note" aria-describedby="decision-note-hint" value={internalNote} maxLength={2000} onChange={(event) => setInternalNote(event.target.value)} placeholder="Only administrators can see this." />
          <p id="decision-note-hint" className="text-xs text-copy-60">Internal only. Never shown to the applicant or included in emails.</p>
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" className="border-edge/15 bg-transparent text-ink hover:bg-glass-10" disabled={busy} onClick={onCancel}>Cancel</Button>
        <Button type="button" disabled={busy || missingReason} onClick={() => onSubmit(target, { reason: reason.trim(), internalNote: internalNote.trim() })}>
          {busy ? "Saving..." : rejecting ? "Reject" : "Approve"}
        </Button>
      </DialogFooter>
    </>
  );
}
