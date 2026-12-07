import "./env-setup";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// Loads the Deno function with stubbed `serve`, nodemailer, and Deno.env. Nothing is
// deployed or sent: the transport is a fake that records calls.
test("sendInviteEmail logs no recipient address, IP, or user agent", async () => {
  const logged: unknown[][] = [];
  let handler: ((req: Request) => Promise<Response>) | undefined;
  const sent: unknown[] = [];
  const modules: Record<string, unknown> = {
    "https://deno.land/std/http/server.ts": { serve: (fn: (req: Request) => Promise<Response>) => { handler = fn; } },
    "npm:nodemailer": { default: { createTransport: () => ({ sendMail: async (message: unknown) => { sent.push(message); } }) } },
  };
  const env: Record<string, string> = { CRON_SECRET: "cron-secret-value", MAILTRAP_HOST: "mail.example.test", ADMIN_EMAIL: "from@example.test" };
  const source = ts.transpileModule(readFileSync("supabase/functions/sendInviteEmail/index.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  runInNewContext(source, {
    exports: {},
    require: (id: string) => {
      if (!(id in modules)) throw new Error(`Unexpected dependency ${id}`);
      return modules[id];
    },
    Deno: { env: { get: (name: string) => env[name] } },
    console: {
      log: (...args: unknown[]) => logged.push(args),
      error: (...args: unknown[]) => logged.push(args),
    },
    Response,
    Request,
    Date,
    JSON,
    Number,
  });

  const recipient = "recipient.person@example.test";
  const ip = "203.0.113.77";
  const userAgent = "UniqueTestAgent/9.9";
  const req = new Request("https://example.test/functions/sendInviteEmail", {
    method: "POST",
    headers: { "x-cron-secret": "cron-secret-value", "x-forwarded-for": ip, "user-agent": userAgent, referer: "https://referrer.example.test/x" },
    body: JSON.stringify({ email: recipient, id: "record-1", subject: "Hello" }),
  });
  const response = await handler!(req);
  assert.equal(response.status, 200);
  assert.equal(sent.length, 1, "the email is still sent");

  const everything = JSON.stringify(logged);
  assert.doesNotMatch(everything, /recipient\.person|example\.test/, "recipient address is not logged");
  assert.doesNotMatch(everything, /203\.0\.113\.77|x-forwarded-for|referrer/, "request IP and referer are not logged");
  assert.doesNotMatch(everything, /UniqueTestAgent|user-agent/, "user agent is not logged");
  assert.doesNotMatch(everything, /cron-secret-value/, "secret is not logged");
});
