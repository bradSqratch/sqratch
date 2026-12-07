import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";

function loadSignup(options: { existing: boolean }) {
  const sent: string[] = [];
  const keys: string[] = [];
  const writes: string[] = [];
  let hashed = 0;
  const modules: Record<string, unknown> = {
    "node:crypto": { createHash },
    "next/server": {
      NextResponse: { json: (body: unknown, init?: { status?: number }) => ({ body, status: init?.status ?? 200 }) },
    },
    "@/lib/prisma": {
      default: {
        user: { findUnique: async () => (options.existing ? { id: "u1" } : null) },
        $transaction: async () => {
          writes.push("create");
          return { user: { email: "a@example.test" }, code: "000000" };
        },
      },
    },
    bcryptjs: { default: { genSalt: async () => "salt", hash: async () => { hashed += 1; return "hash"; } } },
    "@/lib/rate-limit": { getRequestIp: () => "127.0.0.1", rateLimitResponse: () => ({ status: 429 }) },
    "@/lib/rate-limit-shared": { sharedRateLimit: async (key: string) => { keys.push(key); return { success: true, resetAt: 0 }; } },
    "@/lib/auth/email-verification": { issueEmailVerificationChallenge: async () => ({ code: "000000" }) },
    "@/lib/password-policy": { PASSWORD_POLICY_MESSAGE: "weak", validatePassword: () => null },
    "@/lib/auth/auth-response": { withAuthNoStore: (response: unknown) => response },
    "@/helpers/mailer": {
      sendVerificationEmail: async () => { sent.push("code"); },
      sendExistingAccountEmail: async () => { sent.push("notice"); },
    },
  };
  const code = ts.transpileModule(readFileSync("src/app/api/auth/signup/route.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const exports: { POST?: (request: unknown) => Promise<{ status: number; body: unknown }> } = {};
  vm.runInNewContext(code, {
    exports,
    console,
    require: (name: string) => {
      if (!(name in modules)) throw new Error(`Unexpected dependency: ${name}`);
      const value = modules[name] as Record<string, unknown>;
      return { __esModule: true, ...value };
    },
  });
  const request = { json: async () => ({ name: "A", email: "A@example.test", password: "Passw0rd!x", requestedRole: null }) };
  return { post: () => exports.POST!(request), sent, writes, keys, hashed: () => hashed };
}

test("signing up with a registered address answers exactly like a new one and creates nothing", async () => {
  const fresh = loadSignup({ existing: false });
  const taken = loadSignup({ existing: true });
  const [a, b] = [await fresh.post(), await taken.post()];
  assert.equal(a.status, 201);
  assert.deepEqual(JSON.parse(JSON.stringify(b)), JSON.parse(JSON.stringify(a)));
  assert.deepEqual(fresh.sent, ["code"]);
  assert.deepEqual(taken.sent, ["notice"]);
  assert.deepEqual(taken.writes, []);
  assert.equal(taken.hashed(), 1, "the registered path pays the same hashing cost");
  assert.ok(taken.keys.every((key) => !key.includes("@")), "rate-limit keys never hold the address");
});
