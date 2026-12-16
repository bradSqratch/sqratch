/* eslint-disable @typescript-eslint/no-explicit-any -- stubbed Prisma call arguments */
import "./env-setup";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import { NextRequest, NextResponse } from "next/server";
import { summarizeCourseContent } from "../src/lib/creator-lesson-summary";
import { commerce7ClaimBrandName } from "../src/lib/commerce7-reward-domain";

test("summarizeCourseContent totals active products and checkpoint lessons", () => {
  const summary = summarizeCourseContent([
    { participationPolicy: "CHECKPOINT", productCount: 2 },
    { participationPolicy: "LEGACY_SELF_REPORTED", productCount: 1 },
    { productCount: 0 },
  ]);
  assert.deepEqual(summary, {
    productCount: 3,
    checkpointCount: 1,
    productsLabel: "3 products",
    checkpointsLabel: "1 checkpoint",
  });
  const empty = summarizeCourseContent([]);
  assert.equal(empty.productsLabel, "0 products");
  assert.equal(empty.checkpointsLabel, "0 checkpoints");
  assert.equal(summarizeCourseContent([{ productCount: 1 }]).productsLabel, "1 product");
  assert.equal(summarizeCourseContent([{ productCount: -4 }]).productCount, 0);
});

function loadRoute(path: string, dependencies: Record<string, unknown>) {
  const exports: Record<string, (...args: unknown[]) => Promise<Response>> = {};
  runInNewContext(
    ts.transpileModule(readFileSync(path, "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText,
    {
      exports,
      console,
      require(name: string) {
        if (name === "next/server") return { NextRequest, NextResponse };
        if (!(name in dependencies)) throw new Error(`Unexpected dependency ${name}`);
        return dependencies[name];
      },
    },
  );
  return exports;
}

test("creator course list loads all course counts in one owner-scoped query (no N+1)", async () => {
  const calls: Array<{ model: string; args: Record<string, any> }> = [];
  const db = {
    experience: {
      findFirst: async (args: Record<string, any>) => {
        calls.push({ model: "experience", args });
        return { id: "exp", title: "E", slug: "e" };
      },
    },
    course: {
      findMany: async (args: Record<string, any>) => {
        calls.push({ model: "course", args });
        return [
          { id: "c1", lessons: [{ id: "l1", participationPolicy: "CHECKPOINT", _count: { campaignProducts: 2 } }] },
          { id: "c2", lessons: [{ id: "l2", participationPolicy: "LEGACY_SELF_REPORTED", _count: { campaignProducts: 0 } }, { id: "l3", _count: { campaignProducts: 1 } }] },
          { id: "c3", lessons: [] },
        ];
      },
    },
    lesson: { count: async () => { throw new Error("per-course query"); }, findMany: async () => { throw new Error("per-course query"); } },
    campaignLessonProduct: { count: async () => { throw new Error("per-course query"); }, groupBy: async () => { throw new Error("per-course query"); } },
  };
  const route = loadRoute("src/app/api/creator/courses/route.ts", {
    "@/lib/creator-auth": { getCreatorContext: async () => ({ userId: "creator-user" }) },
    "@/lib/prisma": { __esModule: true, default: db },
    "@/lib/storage-upload": {},
    "@/lib/staged-assets": {},
    "@/lib/lesson-video-lifecycle": {},
    "@/lib/reward-points-input": {},
  });
  const response = await route.GET(new NextRequest("https://sqratch.example/api/creator/courses?experienceId=exp"));
  assert.equal(response.status, 200);
  const body = (await response.json()) as { data: { courses: Array<{ id: string; lessons: Array<Record<string, unknown>> }> } };

  assert.equal(calls.length, 2, "one ownership lookup plus one course query for any number of courses");
  assert.equal(JSON.stringify(calls[0].args.where.creator), JSON.stringify({ userId: "creator-user" }));
  assert.equal(calls[1].args.where.experienceId, "exp");
  assert.equal(
    JSON.stringify(calls[1].args.select.lessons.select._count),
    JSON.stringify({ select: { campaignProducts: { where: { isActive: true } } } }),
  );

  const [c1, c2, c3] = body.data.courses;
  assert.equal(summarizeCourseContent(c1.lessons as never).productCount, 2);
  assert.equal(summarizeCourseContent(c1.lessons as never).checkpointCount, 1);
  assert.equal(summarizeCourseContent(c2.lessons as never).productCount, 1);
  assert.equal(summarizeCourseContent(c3.lessons as never).productCount, 0);
  assert.equal("_count" in c1.lessons[0], false, "the raw relation count is not leaked");
});

test("creator course list denies a non-creator before any query", async () => {
  const route = loadRoute("src/app/api/creator/courses/route.ts", {
    "@/lib/creator-auth": { getCreatorContext: async () => null },
    "@/lib/prisma": { __esModule: true, default: {} },
    "@/lib/storage-upload": {},
    "@/lib/staged-assets": {},
    "@/lib/lesson-video-lifecycle": {},
    "@/lib/reward-points-input": {},
  });
  const response = await route.GET(new NextRequest("https://sqratch.example/api/creator/courses?experienceId=exp"));
  assert.equal(response.status, 403);
});

test("commerce7ClaimBrandName returns only the public brand name of the claim's own brand", () => {
  assert.equal(commerce7ClaimBrandName({ brandId: "b1" }, { brandId: "b1", brand: { name: "  Winery  " } }), "Winery");
  assert.equal(commerce7ClaimBrandName({ brandId: "b1" }, { brandId: "b2", brand: { name: "Other" } }), null, "other brand's name is never shown");
  assert.equal(commerce7ClaimBrandName({ brandId: "b1" }, { brandId: "b1", brand: { name: "   " } }), null);
  assert.equal(commerce7ClaimBrandName({ brandId: "b1" }, { brandId: "b1", brand: null }), null);
  assert.equal(commerce7ClaimBrandName({ brandId: "b1" }, null), null);
  const returned = commerce7ClaimBrandName({ brandId: "b1" }, { brandId: "b1", brand: { name: "Winery", id: "secret", email: "a@b.c" } as never });
  assert.equal(returned, "Winery");
});

test("claim UI and route expose only brandName with a graceful fallback", () => {
  const route = readFileSync("src/app/api/rewards/commerce7/route.ts", "utf8");
  assert.match(route, /brand: \{ select: \{ name: true \} \}/);
  assert.match(route, /brandName: commerce7ClaimBrandName\(claim, claim\.offer\)/);
  const ui = readFileSync("src/components/rewards/commerce7-rewards-client.tsx", "utf8");
  assert.match(ui, /\{reward\.brandName && <p/);
});
