"use client";

import {
  BookOpen,
  Coins,
  Gift,
  GraduationCap,
  QrCode,
  RotateCcw,
  ShoppingBag,
  Sparkles,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  formatRewardMoney,
  formatRewardPercentage,
} from "@/lib/reward-formatting";
import type { getUserPointsOverview } from "@/lib/points";
import { POINTS_ACTIVITY_PAGE_SIZE } from "@/lib/points-activity-page-size";
import { useState } from "react";
import { Button } from "@/components/ui/button";

function formatDate(value: Date) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(value);
}

type OverviewTransaction = NonNullable<
  Awaited<ReturnType<typeof getUserPointsOverview>>
>["transactions"][number];

/** Human-readable label + icon for a ledger row, keyed by sourceType then reason. */
function describeTransaction(transaction: OverviewTransaction): {
  label: string;
  Icon: LucideIcon;
} {
  const key = transaction.sourceType ?? transaction.reason;
  switch (key) {
    case "QR_SCAN":
      return { label: "QR scan reward", Icon: QrCode };
    case "LESSON_COMPLETION":
      return { label: "Lesson completed", Icon: GraduationCap };
    case "COURSE_COMPLETION":
      return { label: "Course completed", Icon: BookOpen };
    case "VIDEO_WATCH":
      return { label: "Video watched", Icon: Sparkles };
    case "BONUS":
      return { label: "Bonus points", Icon: Gift };
    case "REFERRAL":
      return { label: "Referral reward", Icon: Gift };
    case "COMMERCE_REWARD_REDEMPTION":
      return { label: "Reward redeemed", Icon: ShoppingBag };
    case "COMMERCE_REWARD_REFUND":
      return { label: "Reward refunded", Icon: RotateCcw };
    default:
      return { label: "Points activity", Icon: Coins };
  }
}

const REDEMPTION_STATUS_LABELS: Record<string, string> = {
  PENDING: "Pending",
  POINTS_DEBITED: "Processing",
  ISSUED: "Active",
  USED: "Used",
  EXPIRED: "Expired",
  FAILED: "Failed",
  REFUNDED: "Refunded",
  CANCELLED: "Cancelled",
};

function formatRewardDiscount(reward: NonNullable<OverviewTransaction["reward"]>) {
  if (reward.discountType === "PERCENTAGE") {
    const text = formatRewardPercentage(reward.discountPercentageBasisPoints);
    return text ? `${text} off` : null;
  }
  const text = formatRewardMoney(reward.discountAmountCents, reward.currencyCode);
  return text ? `${text} off` : null;
}

type DetailLine = { text: string; emphasis?: boolean };

/**
 * Ordered, hierarchical secondary lines for an activity card. Only fields the
 * server already resolved deterministically are ever present — nothing here
 * infers or guesses a missing campaign/QR association.
 */
function getActivityDetailLines(transaction: OverviewTransaction): DetailLine[] {
  const lines: DetailLine[] = [];
  const key = transaction.sourceType ?? transaction.reason;

  if (transaction.lesson) {
    lines.push({ text: transaction.lesson.title, emphasis: true });
    lines.push({ text: `Course: ${transaction.lesson.course.title}` });
    lines.push({ text: `Experience: ${transaction.lesson.experience.title}` });
  } else if (transaction.course) {
    lines.push({ text: transaction.course.title, emphasis: true });
    lines.push({ text: `Experience: ${transaction.course.experience.title}` });
  } else if (transaction.reward) {
    if (transaction.reward.offer) {
      lines.push({ text: transaction.reward.offer.title, emphasis: true });
    }
    if (transaction.reward.brand) {
      lines.push({ text: transaction.reward.brand.name });
    }
    const discountText = formatRewardDiscount(transaction.reward);
    if (discountText) {
      lines.push({ text: discountText });
    }
    const statusText = REDEMPTION_STATUS_LABELS[transaction.reward.status];
    if (statusText) {
      lines.push({ text: `Status: ${statusText}` });
    }
  } else if (key === "QR_SCAN" && transaction.campaign) {
    lines.push({
      text: transaction.campaign.brand
        ? `${transaction.campaign.name} by ${transaction.campaign.brand.name}`
        : transaction.campaign.name,
      emphasis: true,
    });
  }

  // Campaign context for lesson/course/reward events — QR_SCAN already
  // folds its campaign into the line above.
  if (transaction.campaign && key !== "QR_SCAN") {
    lines.push({ text: `Campaign: ${transaction.campaign.name}` });
  }

  // QR identifiers are only ever populated for QR_SCAN rows (a real,
  // deterministic qrCodeId foreign key) — never inferred for lesson/course
  // completions or redemptions.
  if (transaction.qrCodeData && key === "QR_SCAN") {
    lines.push({ text: `QR: ${transaction.qrCodeData}` });
  }

  return lines;
}

export function PointsActivity({ initialTransactions, initialNextCursor, totalCount }: {
  initialTransactions: OverviewTransaction[];
  initialNextCursor: string | null;
  /** Transactions at page load. Pages stay correct if more arrive; only this label is approximate. */
  totalCount?: number;
}) {
  const [page, setPage] = useState({ transactions: initialTransactions, nextCursor: initialNextCursor });
  const [history, setHistory] = useState<Array<string | null>>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryCursor, setRetryCursor] = useState<string | null>(null);
  const [retryHistory, setRetryHistory] = useState<Array<string | null>>([]);

  async function navigate(next: string | null, nextHistory: Array<string | null>) {
    if (loading) return;
    setLoading(true);
    setError(null);
    setRetryCursor(next);
    setRetryHistory(nextHistory);
    try {
      const query = next ? `?cursor=${encodeURIComponent(next)}` : "";
      const response = await fetch(`/api/points/activity${query}`, { cache: "no-store" });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || "Could not load points activity.");
      setPage(json.data);
      setCursor(next);
      setHistory(nextHistory);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not load points activity.");
    } finally {
      setLoading(false);
    }
  }

  const transactions = page.transactions;
  return (
    <div aria-busy={loading}>
            <div className="mt-6 space-y-3">
              {transactions.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-edge/10 bg-inset/20 px-5 py-8 text-sm text-copy-55">
                  No points activity yet. Scan an eligible QR code and log in to
                  start earning SQRATCH points.
                </div>
              ) : (
                transactions.map((transaction) => {
                  const { label, Icon } = describeTransaction(transaction);
                  const isPositive = transaction.points >= 0;
                  const detailLines = getActivityDetailLines(transaction);
                  return (
                    <div
                      key={transaction.id}
                      className="flex flex-col gap-4 rounded-2xl border border-edge/10 bg-inset/20 px-5 py-4 md:flex-row md:items-center md:justify-between"
                    >
                      <div className="flex min-w-0 items-start gap-4">
                        <div className="shrink-0 rounded-2xl border border-edge/10 bg-glass-8 p-3">
                          <Icon className="h-5 w-5 text-copy-80" aria-hidden="true" />
                        </div>

                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-ink">
                            {label}
                          </p>
                          {detailLines.length > 0 ? (
                            <div className="mt-1 space-y-0.5">
                              {detailLines.map((line, index) => (
                                <p
                                  key={index}
                                  className={
                                    line.emphasis
                                      ? "break-words text-sm text-copy-65"
                                      : "break-words text-xs text-copy-45"
                                  }
                                >
                                  {line.text}
                                </p>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center justify-between gap-4 md:flex-col md:items-end">
                        <p
                          className={`text-xl font-semibold ${
                            isPositive ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 dark:text-red-300"
                          }`}
                        >
                          {isPositive ? "+" : "−"}
                          {Math.abs(transaction.points)}
                        </p>
                        <p className="text-xs text-copy-45">
                          {formatDate(new Date(transaction.createdAt))}
                        </p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
      {error && <div role="alert" className="mt-4 text-sm text-red-700 dark:text-red-300">
        {error} <button type="button" className="underline" onClick={() => void navigate(retryCursor, retryHistory)}>Retry</button>
      </div>}
      {(history.length > 0 || page.nextCursor) && (
        <nav aria-label="Points activity pages" className="mt-5 flex flex-wrap items-center gap-3">
          <Button variant="outline" disabled={loading || history.length === 0} onClick={() => void navigate(history.at(-1) ?? null, history.slice(0, -1))}>Previous</Button>
          <span className="text-sm text-copy-65" aria-live="polite">
            {transactions.length > 0
              ? `Showing ${history.length * POINTS_ACTIVITY_PAGE_SIZE + 1}–${history.length * POINTS_ACTIVITY_PAGE_SIZE + transactions.length}${
                  totalCount !== undefined && totalCount >= history.length * POINTS_ACTIVITY_PAGE_SIZE + transactions.length
                    ? ` of ${totalCount}`
                    : ""
                }`
              : `Page ${history.length + 1}`}
          </span>
          <Button variant="outline" disabled={loading || !page.nextCursor} onClick={() => void navigate(page.nextCursor, [...history, cursor])}>Next</Button>
          {loading && <span role="status" className="text-sm text-copy-65">Loading activity…</span>}
        </nav>
      )}
    </div>
  );
}
