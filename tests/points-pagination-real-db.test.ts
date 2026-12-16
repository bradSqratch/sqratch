import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";
import { realDbTest } from "./helpers/real-db";

const { skipReason } = realDbTest("POINT_ACCOUNT_CONCURRENCY");

test("activity pages handle boundaries, equal timestamps, new rows and foreign cursors", { skip: skipReason }, async () => {
  const { default: prisma } = await import("../src/lib/prisma");
  const { getUserPointsActivity, InvalidPointsCursorError } = await import("../src/lib/points");
  const key = randomUUID();
  const user = await prisma.user.create({ data: { email: `${key}@example.test` } });
  const other = await prisma.user.create({ data: { email: `${key}-other@example.test` } });
  const time = new Date("2026-01-01T00:00:00Z");
  try {
    for (const size of [0, 1, 24, 25, 26, 50, 51, 101]) {
      await prisma.pointTransaction.deleteMany({ where: { userId: user.id } });
      await prisma.pointTransaction.createMany({
        data: Array.from({ length: size }, (_, index) => ({
          id: `${key}-${String(index).padStart(3, "0")}`,
          userId: user.id,
          points: 1,
          reason: "BONUS" as const,
          createdAt: time,
        })),
      });
      const found: string[] = [];
      let cursor: string | null = null;
      do {
        const page = await getUserPointsActivity(user.id, cursor);
        assert.ok(page.transactions.length <= 25);
        found.push(...page.transactions.map((row) => row.id));
        cursor = page.nextCursor;
      } while (cursor);
      assert.equal(found.length, size);
      assert.equal(new Set(found).size, size);
      assert.deepEqual(found, [...found].sort().reverse());
    }

    const first = await getUserPointsActivity(user.id);
    assert.ok(first.nextCursor);
    await prisma.pointTransaction.create({ data: {
      userId: user.id, points: 1, reason: "BONUS", createdAt: new Date("2026-02-01T00:00:00Z"),
    } });
    const second = await getUserPointsActivity(user.id, first.nextCursor);
    assert.equal(second.transactions.length, 25);
    assert.ok(second.transactions.every((row) => !first.transactions.some((prior) => prior.id === row.id)));
    await assert.rejects(() => getUserPointsActivity(other.id, first.nextCursor), InvalidPointsCursorError);
    await assert.rejects(() => getUserPointsActivity(user.id, "invalid/cursor"), InvalidPointsCursorError);
  } finally {
    await prisma.pointTransaction.deleteMany({ where: { userId: { in: [user.id, other.id] } } });
    await prisma.user.deleteMany({ where: { id: { in: [user.id, other.id] } } });
    await prisma.$disconnect();
  }
});
