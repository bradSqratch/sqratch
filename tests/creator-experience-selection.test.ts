import assert from "node:assert/strict";
import { test } from "node:test";
import { creatorExperienceKey, selectCreatorExperience } from "../src/lib/creator-experience-selection";

test("experience selection restores only accessible selections and respects the picker", () => {
  assert.equal(selectCreatorExperience([], "old", false), null);
  assert.equal(selectCreatorExperience(["only"], null, false), "only");
  assert.equal(selectCreatorExperience(["one", "two"], "two", false), "two");
  assert.equal(selectCreatorExperience(["one", "two"], "deleted", false), null);
  assert.equal(selectCreatorExperience(["only"], "only", true), null);
  assert.notEqual(creatorExperienceKey("a"), creatorExperienceKey("b"));
});
