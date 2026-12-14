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
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import { Card, CardContent } from "@/components/ui/card";
import { Commerce7RewardsClient } from "@/components/rewards/commerce7-rewards-client";
import { ShopifyRewardsClient } from "@/components/rewards/shopify-rewards-client";
import {
  formatRewardMoney,
  formatRewardPercentage,
} from "@/lib/reward-formatting";
import { getUserPointsOverview } from "@/lib/points";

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

export default async function DashboardPointsPage() {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    redirect("/login");
  }

  const overview = await getUserPointsOverview(session.user.id);

  if (!overview) {
    redirect("/dashboard");
  }

  const { totals, transactions } = overview;

  return (
    <div className="min-h-screen p-6 text-ink sm:p-8">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        <div>
          <p className="text-sm uppercase tracking-[0.24em] text-copy-45">SQRATCH</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight">Points</h1>
        </div>

        <Card className="rounded-2xl border border-edge/15 bg-glass-6 py-0 backdrop-blur-xl shadow-[0_8px_28px_rgba(72,57,34,0.06)] dark:shadow-[0_24px_70px_rgba(0,0,0,0.35)]">
          <CardContent className="p-6">
            <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] md:items-center">
              <div className="flex items-center gap-4">
                <div className="flex size-12 shrink-0 items-center justify-center rounded-2xl border border-amber-400/25 bg-amber-500/10 text-amber-600 dark:text-amber-300">
                  <Coins className="size-6" aria-hidden="true" />
                </div>
                <div>
                  <p className="text-6xl font-semibold leading-none tracking-tight tabular-nums text-ink">
                    {totals.spendablePoints}
                  </p>
                  <p className="mt-2 text-sm text-copy-65">
                    {totals.spendablePoints === 1 ? "point" : "points"} available to spend on rewards
                  </p>
                </div>
              </div>

              <div className="border-t border-edge/10 pt-5 md:border-t-0 md:border-l md:pt-0 md:pl-6">
                <p className="text-xs font-semibold uppercase tracking-wider text-copy-55">
                  How to earn points
                </p>
                <ul className="mt-3 space-y-2.5 text-sm text-copy-70">
                  <li className="flex items-center gap-2.5">
                    <QrCode className="size-4 shrink-0 text-amber-600/80 dark:text-amber-300/80" aria-hidden="true" />
                    <span>Scan a SQRATCH QR code while logged in</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <GraduationCap className="size-4 shrink-0 text-amber-600/80 dark:text-amber-300/80" aria-hidden="true" />
                    <span>Complete lessons or courses that offer points</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <BookOpen className="size-4 shrink-0 text-amber-600/80 dark:text-amber-300/80" aria-hidden="true" />
                    <span>The points show before you start</span>
                  </li>
                </ul>
                <p className="mt-3 text-xs text-copy-55">
                  Lessons you finish before logging in on this browser count once you log in, as
                  long as they were eligible for points.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <section aria-labelledby="rewards-to-claim" className="space-y-4">
          <h2 id="rewards-to-claim" className="text-xl font-semibold">
            Rewards you can claim
          </h2>
          <ShopifyRewardsClient />
          <Commerce7RewardsClient key={session.user.id} showErrors showPoints={false} />
        </section>

        <Card className="rounded-2xl border border-edge/15 bg-glass-6 py-0 backdrop-blur-xl shadow-[0_8px_28px_rgba(72,57,34,0.06)] dark:shadow-[0_24px_70px_rgba(0,0,0,0.35)]">
          <CardContent className="p-6">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h2 className="text-xl font-semibold">Points activity</h2>
                <p className="mt-1 text-sm text-copy-55 tabular-nums">
                  Earned {totals.lifetimeEarnedPoints} &middot; Spent {totals.lifetimeSpentPoints} &middot; Returned{" "}
                  {totals.lifetimeRefundedPoints}
                </p>
                <p className="mt-1 text-xs text-copy-45">
                  Spending points doesn&apos;t reduce your lifetime earnings.
                </p>
              </div>
            </div>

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
                          {formatDate(transaction.createdAt)}
                        </p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
