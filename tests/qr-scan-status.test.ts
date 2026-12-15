import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { NextRequest } from "next/server";
import { lookupOwnScanStatus, type ScanStatusDb } from "@/lib/qr-scan-status";
import { scanStatusImpl } from "@/app/api/public/scan/status/route";

type Unlock = { id: string; qrCodeId: string; userId: string | null; anonKey: string | null };
const SESSION = "a".repeat(48);
const OTHER_SESSION = "b".repeat(48);

function fakeDb(unlocks: Unlock[], codes: Record<string, { id: string; slug: string }>) {
  const calls: string[] = [];
  const db: ScanStatusDb = {
    qRCode: {
      findUnique: async ({ where }) => {
        calls.push("qr.find");
        const row = codes[where.qrCodeData];
        return row ? { id: row.id, campaign: { slug: row.slug } } : null;
      },
    },
    campaignUnlock: {
      findFirst: async ({ where }) => {
        calls.push("unlock.find");
        const owners = where.OR as Array<{ userId?: string; anonKey?: string }>;
        const hit = unlocks.find(
          (u) =>
            u.qrCodeId === where.qrCodeId &&
            owners.some((o) => (o.userId ? u.userId === o.userId : u.anonKey === o.anonKey && u.userId === null)),
        );
        return hit ? { id: hit.id } : null;
      },
    },
  };
  return { db, calls };
}

const codes = { good: { id: "qr1", slug: "spring" }, other: { id: "qr2", slug: "autumn" } };

describe("own scan status lookup (read-only)", () => {
  test("a member whose own scan created the unlock is confirmed", async () => {
    const { db } = fakeDb([{ id: "u1", qrCodeId: "qr1", userId: "member", anonKey: null }], codes);
    assert.deepEqual(await lookupOwnScanStatus(db, { qrCodeData: "good", userId: "member", sessionId: null }), { confirmed: true, campaignSlug: "spring" });
  });

  test("a guest whose own browser session scanned the code is confirmed", async () => {
    const { db } = fakeDb([{ id: "u1", qrCodeId: "qr1", userId: null, anonKey: SESSION }], codes);
    assert.equal((await lookupOwnScanStatus(db, { qrCodeData: "good", userId: null, sessionId: SESSION })).confirmed, true);
  });

  test("every other situation answers identically, so validity, ownership and redemption cannot be probed", async () => {
    const unlocks: Unlock[] = [
      { id: "u1", qrCodeId: "qr1", userId: "someone-else", anonKey: null },
      { id: "u2", qrCodeId: "qr1", userId: null, anonKey: OTHER_SESSION },
      { id: "u3", qrCodeId: "qr2", userId: "member", anonKey: null }, // member unlocked a different code
    ];
    const { db } = fakeDb(unlocks, codes);
    const answers = await Promise.all([
      lookupOwnScanStatus(db, { qrCodeData: "good", userId: "member", sessionId: SESSION }), // code redeemed by others
      lookupOwnScanStatus(db, { qrCodeData: "does-not-exist", userId: "member", sessionId: SESSION }),
      lookupOwnScanStatus(db, { qrCodeData: "", userId: "member", sessionId: SESSION }),
      lookupOwnScanStatus(db, { qrCodeData: "x".repeat(500), userId: "member", sessionId: SESSION }),
      lookupOwnScanStatus(db, { qrCodeData: "good", userId: null, sessionId: null }),
    ]);
    for (const answer of answers) assert.deepEqual(answer, { confirmed: false });
  });

  test("an unlock the viewer holds through a different code in the same campaign does not confirm this code", async () => {
    const { db } = fakeDb([{ id: "u1", qrCodeId: "qr2", userId: "member", anonKey: null }], codes);
    assert.equal((await lookupOwnScanStatus(db, { qrCodeData: "good", userId: "member", sessionId: null })).confirmed, false);
  });

  test("it only ever reads", async () => {
    const { db, calls } = fakeDb([], codes);
    await lookupOwnScanStatus(db, { qrCodeData: "good", userId: "member", sessionId: SESSION });
    assert.ok(calls.every((c) => c.endsWith(".find")), calls.join(","));
    const route = readFileSync("src/app/api/public/scan/status/route.ts", "utf8");
    assert.doesNotMatch(route, /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(/);
    assert.doesNotMatch(route, /ensureViewerSession|attachSessionCookie|createAnalyticsEvent/);
    assert.doesNotMatch(route, /export async function (POST|PUT|PATCH|DELETE)/);
  });
});

describe("scan status route", () => {
  test("an unauthenticated caller with no session gets the uniform not-confirmed answer and no cookie", async () => {
    const response = await scanStatusImpl(
      new NextRequest("http://localhost/api/public/scan/status?qrCodeData=anything"),
      { resolveSession: async () => null } as never,
    );
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, { confirmed: false });
    assert.equal(response.headers.get("set-cookie"), null);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  });
});

describe("scan page recovery", () => {
  const page = readFileSync("src/app/q/[qrCodeData]/page.tsx", "utf8");
  test("the mutating scan is requested exactly once; recovery only calls the read-only status endpoint", () => {
    assert.equal((page.match(/\/api\/public\/scan"/g) ?? []).length, 1);
    assert.equal((page.match(/\/api\/public\/scan\/status\?/g) ?? []).length, 1);
    assert.match(page, /Check again/);
  });
});
