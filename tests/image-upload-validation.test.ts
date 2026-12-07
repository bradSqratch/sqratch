import "./env-setup";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { NextRequest, NextResponse } from "next/server";
import { hasImageSignature } from "../src/lib/image-signature";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46];
const WEBP = [...Buffer.from("RIFF"), 0x24, 0, 0, 0, ...Buffer.from("WEBP"), ...Buffer.from("VP8 ")];
const blob = (bytes: number[]) => new Blob([new Uint8Array(bytes)]);
const HTML = Buffer.from("<html><script>alert(1)</script></html>").toJSON().data;

test("hasImageSignature accepts only files whose leading bytes match the declared type", async () => {
  assert.equal(await hasImageSignature(blob(PNG), "image/png"), true);
  assert.equal(await hasImageSignature(blob(JPEG), "image/jpeg"), true);
  assert.equal(await hasImageSignature(blob(JPEG), "image/jpg"), true);
  assert.equal(await hasImageSignature(blob(WEBP), "image/webp"), true);

  assert.equal(await hasImageSignature(blob(HTML), "image/png"), false, "HTML labelled as PNG");
  assert.equal(await hasImageSignature(blob(PNG), "image/jpeg"), false, "PNG labelled as JPEG");
  assert.equal(await hasImageSignature(blob([...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WAVE")]), "image/webp"), false, "RIFF/WAVE labelled as WebP");
  assert.equal(await hasImageSignature(blob(PNG), "image/gif"), false, "types outside the allow-list never match");
  assert.equal(await hasImageSignature(blob([0x89, 0x50]), "image/png"), false, "truncated headers do not match");
});

test("user avatar upload rejects a disguised file before storage, and stores a real PNG", async () => {
  const uploads: { path: string }[] = [];
  const modules: Record<string, unknown> = {
    "next/server": { NextRequest, NextResponse },
    "next-auth": { getServerSession: async () => ({ user: { id: "user-1" } }) },
    "@/app/api/auth/[...nextauth]/options": { authOptions: {} },
    "@/lib/image-signature": { hasImageSignature },
    "@/lib/storage-upload": {
      getMaxUploadBytes: () => 5 * 1024 * 1024,
      uploadFileToStorage: async ({ bucket, path }: { bucket: string; path: string }) => {
        uploads.push({ path });
        return { bucket, path, fileUrl: `https://example.test/${path}` };
      },
    },
  };
  const exports: Record<string, (request: NextRequest) => Promise<Response>> = {};
  const source = ts.transpileModule(readFileSync("src/app/api/uploads/user-avatar/route.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  runInNewContext(source, {
    exports,
    require: (id: string) => {
      if (!(id in modules)) throw new Error(`Unexpected dependency ${id}`);
      return modules[id];
    },
    console: { error() {}, log() {}, warn() {} },
    crypto,
    File,
    process: { env: {} },
  });

  const upload = (bytes: number[], type: string) => {
    const form = new FormData();
    form.append("file", new File([new Uint8Array(bytes)], "avatar.png", { type }));
    return exports.POST(new NextRequest("https://example.test/api/uploads/user-avatar", { method: "POST", body: form }));
  };

  const disguised = await upload(HTML, "image/png");
  assert.equal(disguised.status, 400);
  assert.equal(uploads.length, 0);

  const real = await upload(PNG, "image/png");
  assert.equal(real.status, 200);
  assert.equal(uploads.length, 1);
  assert.match(uploads[0].path, /^users\/user-1\/avatar\/[0-9a-f-]+\.png$/);
});

test("experience video storage path ignores the client's file name and takes its extension from the MIME type", async () => {
  const captured: string[] = [];
  const modules: Record<string, unknown> = {
    "next/server": { NextRequest, NextResponse },
    "@/lib/creator-auth": {
      getCreatorContext: async () => ({ userId: "creator-1" }),
      getOwnedExperienceForCreator: async () => ({ id: "exp-1" }),
      slugifyValue: (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
    },
    "@/lib/storage-upload": {
      getMaxVideoUploadBytes: () => 1024 * 1024 * 1024,
      createSignedUploadUrl: async ({ bucket, path }: { bucket: string; path: string }) => {
        captured.push(path);
        return { bucket, path, fileUrl: "https://example.test/f", signedUrl: "https://example.test/s" };
      },
    },
  };
  const exports: Record<string, (request: NextRequest) => Promise<Response>> = {};
  const source = ts.transpileModule(readFileSync("src/app/api/uploads/experience-video/route.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  runInNewContext(source, {
    exports,
    require: (id: string) => {
      if (!(id in modules)) throw new Error(`Unexpected dependency ${id}`);
      return modules[id];
    },
    console: { error() {}, log() {}, warn() {} },
    crypto,
    Date,
    process: { env: {} },
  });

  const request = (body: object) => new NextRequest("https://example.test/api/uploads/experience-video", { method: "POST", body: JSON.stringify(body) });
  const response = await exports.POST(request({ fileName: "../../clip.exe.html", fileType: "video/quicktime", fileSize: 1000, experienceId: "exp-1", experienceSlug: "My Experience" }));
  assert.equal(response.status, 200);
  assert.equal(captured.length, 1);
  assert.match(captured[0], /^experiences\/my-experience\/why\/\d+-[0-9a-f-]{36}\.mov$/);
  assert.doesNotMatch(captured[0], /clip|exe|html|\.\./);
});
