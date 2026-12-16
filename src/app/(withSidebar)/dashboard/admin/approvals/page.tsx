"use client";

import { useEffect, useState } from "react";
import { AdminPageShell } from "@/components/admin/page-shell";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { PageCard } from "@/components/experience/experience-shell";
import { AuditHistory } from "@/components/admin/audit-history";
import { DecisionDialog, type DecisionTarget } from "@/components/admin/decision-dialog";
import { parseApplicationReason } from "@/lib/approval-application";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type ApprovalUser = {
  id: string;
  name: string | null;
  email: string;
  role: "USER" | "CREATOR" | "BRAND_ADMIN" | "ADMIN";
  isEmailVerified: boolean;
  createdAt: string;
};

type CreatorRequest = {
  id: string;
  status: "PENDING";
  reason: string | null;
  createdAt: string;
  updatedAt: string;
  user: ApprovalUser;
};

type BrandRequest = {
  id: string;
  status: "PENDING";
  reason: string | null;
  proposedBrandName: string | null;
  proposedStoreUrl: string | null;
  createdAt: string;
  updatedAt: string;
  user: ApprovalUser;
};

type ApprovalHistoryItem = {
  id: string;
  requestType: "CREATOR" | "BRAND";
  status: "APPROVED" | "REJECTED";
  reason: string | null;
  internalNote: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  proposedBrandName: string | null;
  reviewedBy: {
    id: string;
    name: string | null;
    email: string;
  } | null;
  user: ApprovalUser;
};

type ApprovalsResponse = {
  creatorRequests: CreatorRequest[];
  brandRequests: BrandRequest[];
  approvalHistory: ApprovalHistoryItem[];
};

function formatDateTime(value: string) {
  return new Date(value).toLocaleString();
}

function getDecisionClasses(status: ApprovalHistoryItem["status"]) {
  return status === "APPROVED"
    ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-700 dark:text-emerald-200"
    : "border-rose-400/25 bg-rose-400/10 text-rose-700 dark:text-rose-200";
}

/** Pending applications: the signup answers, shown as labelled plain text. */
function ApplicationDetails({ reason }: { reason: string | null }) {
  const parsed = parseApplicationReason(reason, "PENDING");
  return (
    <div className="min-w-0 rounded-2xl border border-edge/15 bg-inset/20 px-4 py-3">
      <p className="text-[11px] uppercase tracking-[0.2em] text-copy-60">Application</p>
      {parsed.kind === "fields" ? (
        <dl className="mt-2 space-y-2">
          {parsed.fields.map((field) => (
            <div key={field.key} className="min-w-0">
              <dt className="text-xs text-copy-60">{field.label}</dt>
              <dd className="min-w-0 break-words whitespace-pre-wrap text-sm leading-6 text-copy-80">
                {field.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="mt-2 min-w-0 break-words whitespace-pre-wrap text-sm leading-6 text-copy-65">
          {parsed.kind === "text" ? parsed.text : "No application details provided."}
        </p>
      )}
    </div>
  );
}

async function submitDecision(url: string, action: "approve" | "reject", text: { reason: string; internalNote: string }) {
  const response = await fetch(url, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, reason: text.reason, internalNote: text.internalNote }) });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 409 && body?.code === "REQUEST_ALREADY_DECIDED") throw new Error("REQUEST_ALREADY_DECIDED");
    throw new Error(body?.error || "Request failed.");
  }
}

export default function AdminApprovalsPage() {
  const [data, setData] = useState<ApprovalsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [processingKey, setProcessingKey] = useState<string | null>(null);
  const [decision, setDecision] = useState<DecisionTarget | null>(null);

  useEffect(() => {
    void loadApprovals();
  }, []);

  async function loadApprovals() {
    setLoading(true);
    setError(null);

    try {
      const result = await fetchJson<ApprovalsResponse>("/api/admin/approvals");
      setData(result);
    } catch (loadError) {
      setError(getErrorMessage(loadError, "Failed to load approvals."));
    } finally {
      setLoading(false);
    }
  }

  async function handleDecision(
    target: DecisionTarget,
    text: { reason: string; internalNote: string },
  ) {
    const key = `${target.kind}:${target.requestId}:${target.action}`;
    setProcessingKey(key);
    setError(null);

    try {
      await submitDecision(`/api/admin/approvals/${target.kind}/${target.requestId}`, target.action, text);
      setDecision(null);
      await loadApprovals();
    } catch (requestError) {
      if (requestError instanceof Error && requestError.message === "REQUEST_ALREADY_DECIDED") {
        setDecision(null);
        await loadApprovals();
        setError("This request has already been decided.");
        return;
      }
      setDecision(null);
      setError(
        getErrorMessage(requestError, `Failed to process ${target.kind} request.`),
      );
    } finally {
      setProcessingKey(null);
    }
  }

  const creatorCount = data?.creatorRequests.length || 0;
  const brandCount = data?.brandRequests.length || 0;
  const approvalHistory = data?.approvalHistory || [];

  return (
    <AdminPageShell
      title="Approvals"
      description="Review pending creator and brand applications, approve the account role change, and bootstrap the required profile records from one queue."
    >
      {error && (
        <PageCard>
          <p className="text-sm text-red-700 dark:text-red-300">{error}</p>
        </PageCard>
      )}

      {loading ? (
        <PageCard>
          <p className="text-sm text-copy-65">Loading approvals...</p>
        </PageCard>
      ) : (
        <div className="space-y-6">
          <Tabs defaultValue="creator" className="space-y-5">
            <TabsList
              variant="line"
              className="h-auto w-full rounded-full border border-edge/10 bg-glass-6 p-1 sm:w-fit"
            >
              <TabsTrigger
                value="creator"
                className="min-w-0 whitespace-normal rounded-full px-3 py-1.5 text-center leading-tight sm:px-5 data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
              >
                Creator Applications ({creatorCount})
              </TabsTrigger>
              <TabsTrigger
                value="brand"
                className="min-w-0 whitespace-normal rounded-full px-3 py-1.5 text-center leading-tight sm:px-5 data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
              >
                Brand Applications ({brandCount})
              </TabsTrigger>
            </TabsList>

            <TabsContent value="creator" className="space-y-5">
              {creatorCount === 0 ? (
                <PageCard>
                  <p className="text-sm text-copy-65">
                    No pending creator applications.
                  </p>
                </PageCard>
              ) : (
                data?.creatorRequests.map((request) => (
                  <PageCard key={request.id}>
                    <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
                      <div className="min-w-0 space-y-3">
                        <div className="flex flex-wrap items-center gap-3">
                          <h2 className="break-words text-2xl font-semibold">
                            {request.user.name || request.user.email}
                          </h2>
                          <span className="rounded-full border border-edge/15 px-3 py-1 text-xs text-copy-65">
                            {request.user.role}
                          </span>
                          <span className="rounded-full border border-edge/15 px-3 py-1 text-xs text-copy-65">
                            {request.user.isEmailVerified
                              ? "Email verified"
                              : "Email pending"}
                          </span>
                        </div>
                        <p className="text-sm text-copy-60">
                          {request.user.email}
                        </p>
                        <p className="text-sm text-copy-60">
                          Applied {formatDateTime(request.createdAt)}
                        </p>
                        <ApplicationDetails reason={request.reason} />
                      </div>

                      <div className="flex flex-col gap-3 sm:flex-row">
                        <Button
                          type="button"
                          disabled={
                            processingKey !== null
                          }
                          onClick={() =>
                            setDecision({ kind: "creator", requestId: request.id, action: "approve", applicantLabel: request.user.name || request.user.email })
                          }
                          className="w-full justify-center rounded-full border border-edge bg-primary text-primary-foreground sm:w-36"
                        >
                          Approve
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={
                            processingKey !== null
                          }
                          onClick={() =>
                            setDecision({ kind: "creator", requestId: request.id, action: "reject", applicantLabel: request.user.name || request.user.email })
                          }
                          className="w-full justify-center rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10 sm:w-36"
                        >
                          Reject
                        </Button>
                      </div>
                    </div>
                  </PageCard>
                ))
              )}
            </TabsContent>

            <TabsContent value="brand" className="space-y-5">
              {brandCount === 0 ? (
                <PageCard>
                  <p className="text-sm text-copy-65">
                    No pending brand applications.
                  </p>
                </PageCard>
              ) : (
                data?.brandRequests.map((request) => (
                  <PageCard key={request.id}>
                    <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
                      <div className="min-w-0 space-y-3">
                        <div className="flex flex-wrap items-center gap-3">
                          <h2 className="break-words text-2xl font-semibold">
                            {request.proposedBrandName ||
                              request.user.name ||
                              request.user.email}
                          </h2>
                          <span className="rounded-full border border-edge/15 px-3 py-1 text-xs text-copy-65">
                            {request.user.isEmailVerified
                              ? "Email verified"
                              : "Email pending"}
                          </span>
                        </div>
                        <p className="text-sm text-copy-60">
                          {request.user.email}
                        </p>
                        {request.proposedStoreUrl && (
                          <p className="min-w-0 break-all text-sm text-copy-60">
                            Store URL: {request.proposedStoreUrl}
                          </p>
                        )}
                        <p className="text-sm text-copy-60">
                          Applied {formatDateTime(request.createdAt)}
                        </p>
                        <ApplicationDetails reason={request.reason} />
                      </div>

                      <div className="flex flex-col gap-3 sm:flex-row">
                        <Button
                          type="button"
                          disabled={
                            processingKey !== null
                          }
                          onClick={() =>
                            setDecision({ kind: "brand", requestId: request.id, action: "approve", applicantLabel: request.proposedBrandName || request.user.name || request.user.email })
                          }
                          className="w-full justify-center rounded-full border border-edge bg-primary text-primary-foreground sm:w-36"
                        >
                          Approve
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={
                            processingKey !== null
                          }
                          onClick={() =>
                            setDecision({ kind: "brand", requestId: request.id, action: "reject", applicantLabel: request.proposedBrandName || request.user.name || request.user.email })
                          }
                          className="w-full justify-center rounded-full border-edge/20 bg-transparent text-ink hover:bg-glass-10 sm:w-36"
                        >
                          Reject
                        </Button>
                      </div>
                    </div>
                  </PageCard>
                ))
              )}
            </TabsContent>
          </Tabs>

          <PageCard className="overflow-hidden p-0">
            <div className="flex items-center justify-between border-b border-edge/10 px-6 py-5">
              <div className="space-y-1">
                <h2 className="text-2xl font-semibold">Past Approvals</h2>
                <p className="text-sm text-copy-60">
                  Processed creator and brand requests, ordered by latest
                  decision.
                </p>
              </div>
              <span className="rounded-full border border-edge/10 px-3 py-1 text-xs text-copy-60">
                {approvalHistory.length} total
              </span>
            </div>

            {approvalHistory.length === 0 ? (
              <div className="px-6 py-8">
                <p className="text-sm text-copy-65">
                  No approvals have been processed yet.
                </p>
              </div>
            ) : (
              <Table className="min-w-[880px] text-ink">
                <TableHeader className="[&_tr]:border-edge/10">
                  <TableRow className="border-edge/10 hover:bg-transparent">
                    <TableHead className="px-6 py-4 text-xs uppercase tracking-[0.18em] text-copy-60">
                      Name
                    </TableHead>
                    <TableHead className="py-4 text-xs uppercase tracking-[0.18em] text-copy-60">
                      Email
                    </TableHead>
                    <TableHead className="py-4 text-xs uppercase tracking-[0.18em] text-copy-60">
                      Type
                    </TableHead>
                    <TableHead className="py-4 text-xs uppercase tracking-[0.18em] text-copy-60">
                      Status
                    </TableHead>
                    <TableHead className="py-4 text-xs uppercase tracking-[0.18em] text-copy-60">
                      Role
                    </TableHead>
                    <TableHead className="py-4 text-xs uppercase tracking-[0.18em] text-copy-60">
                      Reviewed At
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody className="[&_tr:last-child]:border-b-0">
                  {approvalHistory.map((item) => (
                    <TableRow
                      key={`${item.requestType}:${item.id}`}
                      className="border-edge/10 text-copy-88 hover:bg-glass-5"
                    >
                      <TableCell className="min-w-0 px-6 py-4 font-medium text-ink">
                        <div className="flex min-w-0 flex-col gap-1">
                          <span className="min-w-0 break-words">
                            {item.proposedBrandName ||
                              item.user.name ||
                              item.user.email}
                          </span>
                          <span className="text-xs text-copy-60">
                            Applied {formatDateTime(item.createdAt)}
                          </span>
                          <span className="min-w-0 break-words whitespace-pre-wrap text-xs text-copy-60">
                            Shown to applicant: {item.reason?.trim() || "No reason recorded."}
                          </span>
                          <span className="min-w-0 break-words whitespace-pre-wrap text-xs text-copy-60">
                            Internal only: {item.internalNote?.trim() || "None."}
                          </span>
                          <AuditHistory targetType={item.requestType === "CREATOR" ? "CREATOR_REQUEST" : "BRAND_REQUEST"} targetId={item.id} />
                        </div>
                      </TableCell>
                      <TableCell className="py-4 text-copy-72">
                        {item.user.email}
                      </TableCell>
                      <TableCell className="py-4 text-copy-72">
                        {item.requestType === "CREATOR"
                          ? "Creator"
                          : "Brand"}
                      </TableCell>
                      <TableCell className="py-4">
                        <span
                          className={`inline-flex rounded-full border px-3 py-1 text-xs font-medium ${getDecisionClasses(item.status)}`}
                        >
                          {item.status}
                        </span>
                      </TableCell>
                      <TableCell className="py-4 text-copy-72">
                        {item.user.role}
                      </TableCell>
                      <TableCell className="py-4 text-copy-72">
                        <div className="flex flex-col gap-1">
                          <span>{item.reviewedAt ? formatDateTime(item.reviewedAt) : "Date not recorded"}</span>
                          {item.reviewedBy && (
                            <span className="text-xs text-copy-60">
                              by{" "}
                              {item.reviewedBy.name || item.reviewedBy.email}
                            </span>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </PageCard>
        </div>
      )}
      <DecisionDialog
        target={decision}
        busy={processingKey !== null}
        onCancel={() => setDecision(null)}
        onSubmit={(target, text) => void handleDecision(target, text)}
      />
    </AdminPageShell>
  );
}
