import "./env-setup";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import crypto from "node:crypto";
import ts from "typescript";
import { NextRequest, NextResponse } from "next/server";

type Handler = (request: NextRequest) => Promise<Response>;

function load(options: { user: { id: string; email: string; isEmailVerified: boolean } | null; sent: string[] }) {
  const exports: Record<string, Handler> = {};
  const counters = new Map<string, number>();
  const db = {
    user: { findUnique: async () => options.user },
    $transaction: async (fn: (tx: object) => Promise<unknown>) =>
      fn({ emailVerificationToken: { findFirst: async () => null } }),
  };
  const modules: Record<string, unknown> = {
    crypto,
    "next/server": { NextRequest, NextResponse },
    "@/lib/prisma": { __esModule: true, default: db },
    "@/lib/rate-limit": { getRequestIp: (request: NextRequest) => request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() ?? "unknown" },
    "@/lib/rate-limit-shared": {
      sharedRateLimit: async (key: string, limit: number) => {
        const count = (counters.get(key) ?? 0) + 1;
        counters.set(key, count);
        return { success: count <= limit, remaining: Math.max(0, limit - count), resetAt: Date.now() + 1000 };
      },
    },
    "@/lib/auth/email-verification": { issueEmailVerificationChallenge: async () => ({ code: "123456" }) },
    "@/lib/auth/auth-response": { withAuthNoStore: (response: Response) => response },
    "@/helpers/mailer": { sendVerificationEmail: async (email: string) => { options.sent.push(email); } },
  };
  const source = ts.transpileModule(readFileSync("src/app/api/auth/send-email-verification/route.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  runInNewContext(source, {
    exports,
    require: (id: string) => {
      if (!(id in modules)) throw new Error(`Unexpected dependency ${id}`);
      return modules[id];
    },
    console: { warn() {}, error() {}, log() {} },
    Date,
    Promise,
  });
  return exports.POST;
}

function request(email: string, ip: string) {
  return new NextRequest("https://example.test/api/auth/send-email-verification", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify({ email }),
  });
}

test("one address is mail-bombed at most three times, however many IPs ask", async () => {
  const sent: string[] = [];
  const POST = load({ user: { id: "u1", email: "victim@example.test", isEmailVerified: false }, sent });
  const bodies: unknown[] = [];
  for (let i = 0; i < 10; i += 1) {
    const response = await POST(request("victim@example.test", `203.0.113.${i + 1}`));
    assert.equal(response.status, 200);
    bodies.push(await response.json());
  }
  assert.equal(sent.length, 3);
  assert.equal(new Set(bodies.map((body) => JSON.stringify(body))).size, 1, "every response is identical");
});

test("the address limit is keyed on the normalized email", async () => {
  const sent: string[] = [];
  const POST = load({ user: { id: "u1", email: "victim@example.test", isEmailVerified: false }, sent });
  for (const email of ["victim@example.test", "  Victim@Example.TEST ", "VICTIM@example.test", "victim@example.test"]) {
    await POST(request(email, `198.51.100.${sent.length + 1}`));
  }
  assert.equal(sent.length, 3);
});

test("responses do not reveal whether the account exists, including once the address is limited", async () => {
  const existingSent: string[] = [];
  const existing = load({ user: { id: "u1", email: "known@example.test", isEmailVerified: false }, sent: existingSent });
  const unknownSent: string[] = [];
  const unknown = load({ user: null, sent: unknownSent });

  const results = [];
  for (let i = 0; i < 5; i += 1) {
    const a = await existing(request("known@example.test", `192.0.2.${i + 1}`));
    const b = await unknown(request("nobody@example.test", `192.0.2.${i + 100}`));
    results.push({ aStatus: a.status, aBody: await a.json(), bStatus: b.status, bBody: await b.json() });
  }
  for (const result of results) {
    assert.equal(result.aStatus, result.bStatus);
    assert.deepEqual(result.aBody, result.bBody);
  }
  assert.equal(existingSent.length, 3);
  assert.equal(unknownSent.length, 0);
});
