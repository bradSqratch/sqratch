import {
  BookOpen,
  Coins,
  GraduationCap,
  QrCode,
} from "lucide-react";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/app/api/auth/[...nextauth]/options";
import { Card, CardContent } from "@/components/ui/card";
import { RewardsToClaim } from "@/components/rewards/rewards-to-claim";
import { getUserPointsOverview } from "@/lib/points";
import { PointsActivity } from "./PointsActivity";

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
          <RewardsToClaim userKey={session.user.id} />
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

            <PointsActivity initialTransactions={transactions} initialNextCursor={overview.nextCursor} totalCount={overview.totals.transactionCount} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
