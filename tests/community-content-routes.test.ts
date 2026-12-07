import "./env-setup";
import * as limits from "../src/lib/community-content-limits";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { NextRequest, NextResponse } from "next/server";
import { publicDisplayName } from "../src/lib/display-name";

type Handler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

function load(file: string, db: object, viewerId: string, role = "USER") {
  const exports: Record<string, Handler> = {};
  const viewer = { userId: viewerId, session: { user: { role } } };
  const access = { canInteract: true, isCreatorOwner: viewerId === "owner", viewer, experience: { id: "exp", slug: "exp", title: "Experience" } };
  const modules: Record<string, unknown> = {
    "next/server": { NextRequest, NextResponse },
    "@/lib/display-name": { publicDisplayName },
    "@/lib/experience-access": {
      getViewerContext: async () => viewer,
      getExperienceAccessContext: async () => access,
      isExperienceVisibleToViewer: (experience: { isActive: boolean; creator: { userId: string } }, id: string) =>
        experience.isActive || experience.creator.userId === id,
    },
    "@/lib/brand-context": { resolveActiveBrandContext: async () => null },
    "@/lib/prisma": { __esModule: true, default: db },
    "@/lib/community-content-limits": limits,
  };
  const source = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  runInNewContext(source, {
    exports,
    require: (id: string) => {
      if (!(id in modules)) throw new Error(`Unexpected dependency ${id}`);
      return modules[id];
    },
    console: { error() {}, log() {}, warn() {} },
    Date,
  });
  return exports;
}

const params = (values: Record<string, string>) => ({ params: Promise.resolve(values) });
const COMMENTS = "src/app/api/posts/[postId]/comments/route.ts";
const COMMENT_ITEM = "src/app/api/posts/[postId]/comments/[commentId]/route.ts";
const POSTS = "src/app/api/posts/route.ts";

test("comment bodies are capped at 2000 characters on create", async () => {
  let writes = 0;
  const comment = { id: "c1", body: "x", createdAt: new Date(), user: { id: "author", name: "A" } };
  const db = {
    post: { findUnique: async () => ({ experience: { slug: "exp", creator: { userId: "owner" }, campaigns: [] } }) },
    postComment: { create: async () => { writes++; return comment; } },
  };
  const { POST } = load(COMMENTS, db, "author") as { POST: Handler };
  const atLimit = await POST(new NextRequest("https://example.test/x", { method: "POST", body: JSON.stringify({ body: "a".repeat(2000) }) }), params({ postId: "post" }));
  assert.equal(atLimit.status, 201);
  const over = await POST(new NextRequest("https://example.test/x", { method: "POST", body: JSON.stringify({ body: "a".repeat(2001) }) }), params({ postId: "post" }));
  assert.equal(over.status, 400);
  assert.match((await over.json()).error, /2000 characters or fewer/);
  assert.equal(writes, 1);
});

test("post titles and bodies are capped at 200 and 10000 characters on create", async () => {
  let writes = 0;
  const db = {
    experience: { findUnique: async () => ({ id: "exp", creator: { userId: "owner" } }) },
    post: { create: async ({ data }: { data: object }) => { writes++; return { id: "p", ...data, isPinned: false, createdAt: new Date() }; } },
  };
  const { POST } = load(POSTS, db, "owner") as { POST: Handler };
  const send = (title: string, body: string) =>
    POST(new NextRequest("https://example.test/api/posts", { method: "POST", body: JSON.stringify({ experienceId: "exp", title, body }) }), params({}));

  assert.equal((await send("t".repeat(200), "b".repeat(10000))).status, 201);
  const longTitle = await send("t".repeat(201), "ok");
  assert.equal(longTitle.status, 400);
  assert.match((await longTitle.json()).error, /title must be 200/);
  const longBody = await send("ok", "b".repeat(10001));
  assert.equal(longBody.status, 400);
  assert.match((await longBody.json()).error, /body must be 10000/);
  assert.equal(writes, 1);
});

test("a comment's author can delete it, and no other user can", async () => {
  const comment = (isActive = true) => ({
    postId: "post",
    userId: "author",
    post: { experience: { isActive, creator: { userId: "owner" }, campaigns: [] } },
  });
  const removed: string[] = [];
  const db = (row: object) => ({
    postComment: {
      findUnique: async () => row,
      delete: async ({ where }: { where: { id: string } }) => { removed.push(where.id); return {}; },
    },
  });

  const asAuthor = load(COMMENT_ITEM, db(comment()), "author") as { DELETE: Handler };
  const ok = await asAuthor.DELETE(new NextRequest("https://example.test/x", { method: "DELETE" }), params({ postId: "post", commentId: "c1" }));
  assert.equal(ok.status, 200);

  const asOther = load(COMMENT_ITEM, db(comment()), "other") as { DELETE: Handler };
  const denied = await asOther.DELETE(new NextRequest("https://example.test/x", { method: "DELETE" }), params({ postId: "post", commentId: "c1" }));
  assert.equal(denied.status, 403);

  const hidden = load(COMMENT_ITEM, db(comment(false)), "author") as { DELETE: Handler };
  const gone = await hidden.DELETE(new NextRequest("https://example.test/x", { method: "DELETE" }), params({ postId: "post", commentId: "c1" }));
  assert.equal(gone.status, 404, "the experience visibility check still applies to the author");

  assert.deepEqual(removed, ["c1"]);
});

test("comment list marks only the viewer's own comments as deletable unless they moderate", async () => {
  const rows = [
    { id: "mine", body: "a", createdAt: new Date(), user: { id: "author", name: "Me" } },
    { id: "theirs", body: "b", createdAt: new Date(), user: { id: "someone", name: "Them" } },
  ];
  const db = {
    post: { findUnique: async () => ({ experience: { slug: "exp", creator: { userId: "owner" }, campaigns: [] } }) },
    postComment: { findMany: async () => rows },
  };
  const asAuthor = load(COMMENTS, db, "author") as { GET: Handler };
  const authorView = await (await asAuthor.GET(new NextRequest("https://example.test/x"), params({ postId: "post" }))).json();
  assert.deepEqual(authorView.data.map((c: { canDelete: boolean }) => c.canDelete), [true, false]);

  const asOwner = load(COMMENTS, db, "owner") as { GET: Handler };
  const ownerView = await (await asOwner.GET(new NextRequest("https://example.test/x"), params({ postId: "post" }))).json();
  assert.deepEqual(ownerView.data.map((c: { canDelete: boolean }) => c.canDelete), [true, true]);
});
