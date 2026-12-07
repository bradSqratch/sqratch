import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  getExperienceWorkspaceTabs,
  getPublicExperiencePath,
  isExperienceWorkspaceTabActive,
} from "../src/lib/experience-workspace";

const LAYOUT = "src/app/(withSidebar)/dashboard/creator/experiences/[id]/layout.tsx";
const TABS = "src/components/creator/experience-workspace-tabs.tsx";
const QA = "src/app/(withSidebar)/dashboard/creator/qa/page.tsx";
const ANALYTICS = "src/app/(withSidebar)/dashboard/creator/analytics/page.tsx";

test("experience tabs link to scoped Q&A and analytics using the experienceId filter", () => {
  const tabs = getExperienceWorkspaceTabs("exp_1");
  const byKey = Object.fromEntries(tabs.map((tab) => [tab.key, tab]));

  assert.deepEqual(
    tabs.map((tab) => tab.label),
    ["Edit", "Courses & lessons", "Posts", "Questions", "Analytics"],
  );
  assert.equal(byKey.edit.href, "/dashboard/creator/experiences/exp_1/edit");
  assert.equal(byKey.courses.href, "/dashboard/creator/experiences/exp_1/courses");
  assert.equal(byKey.posts.href, "/dashboard/creator/experiences/exp_1/posts");
  assert.equal(byKey.questions.href, "/dashboard/creator/qa?experienceId=exp_1");
  assert.equal(byKey.analytics.href, "/dashboard/creator/analytics?experienceId=exp_1");
});

test("experience ids are encoded in tab hrefs", () => {
  const [edit] = getExperienceWorkspaceTabs("a b&c");
  assert.equal(edit.href, "/dashboard/creator/experiences/a%20b%26c/edit");
  const questions = getExperienceWorkspaceTabs("a b&c").find((tab) => tab.key === "questions");
  assert.equal(questions?.href, "/dashboard/creator/qa?experienceId=a%20b%26c");
});

test("tab highlighting matches the open screen and not sibling prefixes", () => {
  const edit = getExperienceWorkspaceTabs("exp_1").find((tab) => tab.key === "edit")!;
  assert.equal(isExperienceWorkspaceTabActive("/dashboard/creator/experiences/exp_1/edit", edit.pathPrefix), true);
  assert.equal(isExperienceWorkspaceTabActive("/dashboard/creator/experiences/exp_1/courses/c1", edit.pathPrefix), false);
  assert.equal(isExperienceWorkspaceTabActive("/dashboard/creator/experiences/exp_1/editor", edit.pathPrefix), false);
  assert.equal(isExperienceWorkspaceTabActive(null, edit.pathPrefix), false);
});

test("public experience path uses the /x route with an encoded slug", () => {
  assert.equal(getPublicExperiencePath("my-show"), "/x/my-show");
});

test("workspace layout checks ownership server-side and only links published experiences publicly", () => {
  const layout = readFileSync(LAYOUT, "utf8");
  assert.match(layout, /getOwnedExperienceForCreator\(id, creator\.userId\)/);
  assert.match(layout, /if \(!experience\) \{\s*notFound\(\);/);
  assert.match(layout, /const isPublished = experience\.isActive;/);
  assert.match(layout, /isPublished \? \(\s*<Link\s+href=\{getPublicExperiencePath\(experience\.slug\)\}/);
  assert.match(layout, /The public page is available after you publish\./);
  assert.match(layout, />\s*\{isPublished \? "Published" : "Draft"\}/);
  // Never trust a client-supplied experience or creator id.
  assert.doesNotMatch(layout, /searchParams/);
});

test("tab row highlights the active tab with usePathname and uses plain Next links", () => {
  const tabs = readFileSync(TABS, "utf8");
  assert.match(tabs, /"use client"/);
  assert.match(tabs, /usePathname\(\)/);
  assert.match(tabs, /import Link from "next\/link"/);
  assert.doesNotMatch(tabs, /router\.push|window\.location/);
});

test("the Q&A and analytics pages honor the experienceId filter the tabs emit", () => {
  assert.match(readFileSync(QA, "utf8"), /searchParams\.get\("experienceId"\)/);
  assert.match(readFileSync(ANALYTICS, "utf8"), /useUrlFilters\(\{ experienceId: ""/);
});

test("experience index redirects to the edit screen so the workspace has a landing page", () => {
  const index = readFileSync(
    "src/app/(withSidebar)/dashboard/creator/experiences/[id]/page.tsx",
    "utf8",
  );
  assert.match(index, /redirect\(`\/dashboard\/creator\/experiences\/\$\{encodeURIComponent\(id\)\}\/edit`\)/);
});

test("the public experience loader never resolves drafts, so draft public viewers 404", () => {
  const access = readFileSync("src/lib/experience-access.ts", "utf8");
  assert.match(access, /if \(!experience\.isActive\) \{\s*return null;/);
});
