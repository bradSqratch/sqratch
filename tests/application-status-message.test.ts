import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  applicationStatusLabel,
  placeholderApplicationSummary,
  summarizeApplications,
} from "../src/lib/application-status-message";

const s = (status: "PENDING" | "APPROVED" | "REJECTED") => ({ status });

test("a pending application reads as under review with a wait action", () => {
  const summary = summarizeApplications(s("PENDING"), null);
  assert.equal(summary.state, "pending");
  assert.equal(summary.action, "wait");
  assert.match(summary.heading, /under review/i);
  assert.doesNotMatch(summary.heading + summary.body, /not approved|rejected/i);
});

test("a rejected application reads as not approved and points to support, not waiting", () => {
  const summary = summarizeApplications(null, s("REJECTED"));
  assert.equal(summary.state, "rejected");
  assert.equal(summary.action, "contact-support");
  assert.match(summary.heading, /not approved/i);
  assert.doesNotMatch(summary.heading + summary.body, /wait for|notified via email once/i);
});

test("mixed outcomes: pending wins, then approved, then rejected", () => {
  assert.equal(summarizeApplications(s("REJECTED"), s("PENDING")).state, "pending");
  assert.equal(summarizeApplications(s("APPROVED"), s("PENDING")).state, "pending");
  assert.equal(summarizeApplications(s("REJECTED"), s("APPROVED")).state, "approved");
  assert.equal(summarizeApplications(s("REJECTED"), s("REJECTED")).state, "rejected");
  assert.equal(summarizeApplications(s("APPROVED"), null).action, "continue");
});

test("no application on file and placeholders use neutral copy", () => {
  assert.equal(summarizeApplications(null, undefined).state, "none");
  for (const phase of ["loading", "unavailable"] as const) {
    const summary = placeholderApplicationSummary(phase);
    assert.doesNotMatch(summary.heading + summary.body, /pending|rejected|not approved|under review/i);
  }
});

test("status badges use plain labels", () => {
  assert.equal(applicationStatusLabel("PENDING"), "Under review");
  assert.equal(applicationStatusLabel("APPROVED"), "Approved");
  assert.equal(applicationStatusLabel("REJECTED"), "Not approved");
});

test("the approval-pending page renders the summary instead of hardcoded pending copy", () => {
  const page = readFileSync("src/app/approval-pending/page.tsx", "utf8");
  assert.match(page, /summarizeApplications\(/);
  assert.doesNotMatch(page, /Wait for your approval from the admin/);
});

test("unauthenticated login errors never use the applicant-facing status copy", () => {
  const login = readFileSync("src/lib/auth/credential-login.ts", "utf8");
  assert.doesNotMatch(login, /application-status-message|rejected|not approved/i);
  // The status endpoint is session-gated; the login page and NextAuth options never call it.
  for (const file of ["src/app/(auth)/login/page.tsx", "src/app/api/auth/[...nextauth]/options.ts"]) {
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(source, /application-status|creatorRequest|brandRequest/, file);
  }
  const gating = readFileSync("src/app/(withSidebar)/layout.tsx", "utf8");
  assert.match(gating, /hasPendingApproval\(session\.user\.id\)/);
});
