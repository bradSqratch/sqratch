import { test } from "node:test";
import assert from "node:assert/strict";
import {
  courseDraftFromSaved,
  courseDraftsEqual,
  isCourseDraftDirty,
  summarizeCourse,
} from "../src/lib/course-draft";

const course = {
  id: "c1",
  title: "Intro",
  description: null as string | null,
  access: "PUBLIC" as const,
  sortOrder: 1,
  completionPointsReward: 0,
  lessons: [{ id: "l1" }],
};

test("a reloaded course with identical saved values does not reset or dirty a row", () => {
  const before = courseDraftFromSaved(course);
  const reloaded = { ...course, lessons: [{ id: "l1" }, { id: "l2" }] };
  const after = courseDraftFromSaved(reloaded);
  assert.notEqual(before, after);
  assert.equal(courseDraftsEqual(before, after), true);
  assert.equal(isCourseDraftDirty(before, after), false);
});

test("a change to a saved value is seen as a different saved draft", () => {
  const before = courseDraftFromSaved(course);
  assert.equal(courseDraftsEqual(before, courseDraftFromSaved({ ...course, title: "Renamed" })), false);
  assert.equal(courseDraftsEqual(before, courseDraftFromSaved({ ...course, access: "PRIVATE" })), false);
  assert.equal(courseDraftsEqual(before, courseDraftFromSaved({ ...course, completionPointsReward: 5 })), false);
});

test("null description is treated as empty and dirty tracks edits", () => {
  const saved = courseDraftFromSaved(course);
  assert.equal(saved.description, "");
  assert.equal(isCourseDraftDirty(saved, saved), false);
  assert.equal(isCourseDraftDirty({ ...saved, description: "x" }, saved), true);
  assert.equal(isCourseDraftDirty({ ...saved, sortOrder: 2 }, saved), true);
});

test("summary uses loaded access, points and lesson count", () => {
  assert.deepEqual(summarizeCourse(course), {
    accessLabel: "Public",
    pointsLabel: "No completion points",
    lessonCountLabel: "1 lesson",
  });
  assert.deepEqual(
    summarizeCourse({ ...course, access: "PRIVATE", completionPointsReward: 1, lessons: [] }),
    { accessLabel: "Private", pointsLabel: "1 point on completion", lessonCountLabel: "0 lessons" },
  );
});
