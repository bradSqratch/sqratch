import assert from "node:assert/strict";
import test from "node:test";

import { rateLimit, getRequestIp, store } from "../src/lib/rate-limit";

// Helper to build a minimal mock request with headers.
function mockRequest(headers: Record<string, string | undefined>) {
  return {
    headers: {
      get(name: string): string | null {
        return headers[name] ?? null;
      },
    },
  };
}

test("rateLimit — passes within limit", () => {
  const key = `test-pass-${Date.now()}-${Math.random()}`;
  const r1 = rateLimit(key, 5, 60_000);
  const r2 = rateLimit(key, 5, 60_000);
  const r3 = rateLimit(key, 5, 60_000);
  assert.equal(r1.success, true);
  assert.equal(r2.success, true);
  assert.equal(r3.success, true);
});

test("rateLimit — rejects after limit exhausted", () => {
  const key = `test-reject-${Date.now()}-${Math.random()}`;
  for (let i = 0; i < 5; i++) {
    rateLimit(key, 5, 60_000);
  }
  const r6 = rateLimit(key, 5, 60_000);
  assert.equal(r6.success, false);
  assert.equal(r6.remaining, 0);
});

test("rateLimit — resets after window expiry (via store manipulation)", () => {
  const key = `test-reset-${Date.now()}-${Math.random()}`;
  // Exhaust the limit.
  for (let i = 0; i < 5; i++) {
    rateLimit(key, 5, 60_000);
  }
  assert.equal(rateLimit(key, 5, 60_000).success, false);

  // Simulate window expiry by backdating resetAt.
  store.set(key, { count: 5, resetAt: Date.now() - 1 });

  const after = rateLimit(key, 5, 60_000);
  assert.equal(after.success, true);
  assert.equal(after.remaining, 4);
});

test("rateLimit — remaining count decrements correctly", () => {
  const key = `test-remaining-${Date.now()}-${Math.random()}`;
  const r1 = rateLimit(key, 5, 60_000);
  const r2 = rateLimit(key, 5, 60_000);
  const r3 = rateLimit(key, 5, 60_000);
  assert.equal(r1.remaining, 4);
  assert.equal(r2.remaining, 3);
  assert.equal(r3.remaining, 2);
});

test("rateLimit — different keys are independent", () => {
  const keyA = `test-keyA-${Date.now()}-${Math.random()}`;
  const keyB = `test-keyB-${Date.now()}-${Math.random()}`;

  // Exhaust keyA.
  for (let i = 0; i < 5; i++) {
    rateLimit(keyA, 5, 60_000);
  }
  assert.equal(rateLimit(keyA, 5, 60_000).success, false);

  // keyB should still succeed.
  assert.equal(rateLimit(keyB, 5, 60_000).success, true);
});

test("getRequestIp — uses the last x-forwarded-for hop, so a client-prepended address cannot spoof the key", () => {
  const saved = process.env.VERCEL;
  try {
    delete process.env.VERCEL;
    const req = mockRequest({ "x-forwarded-for": "1.2.3.4, 5.6.7.8, 9.10.11.12" });
    assert.equal(getRequestIp(req), "9.10.11.12");
    const spoofed = mockRequest({ "x-forwarded-for": "8.8.8.8, 9.10.11.12" });
    assert.equal(getRequestIp(spoofed), "9.10.11.12");
  } finally {
    if (saved === undefined) delete process.env.VERCEL; else process.env.VERCEL = saved;
  }
});

test("getRequestIp — ignores client-rotatable x-real-ip off Vercel", () => {
  const saved = process.env.VERCEL;
  try {
    delete process.env.VERCEL;
    assert.equal(getRequestIp(mockRequest({ "x-real-ip": "10.0.0.1" })), "unknown");
  } finally {
    if (saved === undefined) delete process.env.VERCEL; else process.env.VERCEL = saved;
  }
});

test("getRequestIp — on Vercel prefers the platform-set x-vercel-forwarded-for", () => {
  const saved = process.env.VERCEL;
  try {
    process.env.VERCEL = "1";
    const req = mockRequest({ "x-vercel-forwarded-for": "203.0.113.7", "x-forwarded-for": "6.6.6.6, 203.0.113.9" });
    assert.equal(getRequestIp(req), "203.0.113.7");
  } finally {
    if (saved === undefined) delete process.env.VERCEL; else process.env.VERCEL = saved;
  }
});

test("getRequestIp — returns 'unknown' when no IP headers present", () => {
  const req = mockRequest({});
  assert.equal(getRequestIp(req), "unknown");
});
