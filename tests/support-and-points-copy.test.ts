import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { courseRewardLine, lessonRewardLine } from "@/lib/checkpoint-copy";
import { SUPPORT_TOPICS } from "@/lib/support-topics";

describe("points are shown before the task, and only when they exist", () => {
  test("a course that pays shows its amount", () => {
    assert.equal(courseRewardLine({ points: 25, isOwner: false }), "Finish this course to earn 25 points");
    assert.equal(courseRewardLine({ points: 1, isOwner: false }), "Finish this course to earn 1 point");
  });
  test("a zero reward, a missing amount, or the creator's own course says nothing", () => {
    assert.equal(courseRewardLine({ points: 0, isOwner: false }), null);
    assert.equal(courseRewardLine({ points: Number.NaN, isOwner: false }), null);
    assert.equal(courseRewardLine({ points: 25, isOwner: true }), null);
  });
  test("lessons keep their existing line", () => {
    assert.equal(lessonRewardLine({ policy: "LEGACY_SELF_REPORTED", points: 5, isOwner: false }), "Finish this lesson to earn 5 points");
    assert.equal(lessonRewardLine({ policy: "LEGACY_SELF_REPORTED", points: 0, isOwner: false }), null);
  });
  test("the course API exposes the reward and the course page renders it only through the helper", () => {
    const route = readFileSync("src/app/api/public/experience/[experienceSlug]/courses/[courseSlug]/route.ts", "utf8");
    assert.match(route, /completionPointsReward: course\.completionPointsReward/);
    const client = readFileSync("src/components/experience/course-client.tsx", "utf8");
    assert.match(client, /courseRewardLine\(/);
  });
  test("the points guide no longer promises points for every lesson or course", () => {
    const page = readFileSync("src/app/(withSidebar)/dashboard/points/page.tsx", "utf8");
    assert.match(page, /Complete lessons or courses that offer points/);
    assert.doesNotMatch(page, /<span>Finish a course<\/span>/);
    assert.match(page, /before logging in on this browser count once you log in/);
  });
});

describe("support routes", () => {
  const text = SUPPORT_TOPICS.map((topic) => `${topic.title} ${topic.steps.join(" ")}`).join(" ");
  test("covers a used QR code, store linking and missing orders", () => {
    assert.deepEqual(SUPPORT_TOPICS.map((t) => t.id), ["qr-already-used", "link-store", "missing-orders"]);
  });
  test("names Commerce7 as well as Shopify", () => {
    assert.match(text, /Commerce7/);
    assert.match(text, /Shopify/);
  });
  test("every topic has concrete steps", () => {
    for (const topic of SUPPORT_TOPICS) assert.ok(topic.steps.length >= 2, topic.id);
  });
  test("the contact block comes after the recovery steps", () => {
    const page = readFileSync("src/app/support/page.tsx", "utf8");
    assert.ok(page.indexOf("SUPPORT_TOPICS.map") < page.indexOf("<ContactBlock"));
  });
  test("Commerce7 orders are explained as unavailable, not missed", () => {
    assert.match(text, /Attribution unavailable/);
  });
});
