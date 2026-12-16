import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { learnerHomeSections } from "@/lib/learner-home-view";

describe("learnerHomeSections", () => {
  test("a brand-new learner sees only the first-visit instruction", () => {
    assert.deepEqual(learnerHomeSections({ hasResume: false, unlockedExperienceCount: 0, recentActivityCount: 0 }), {
      showResume: false, showExperiences: false, showActivity: false, showFirstVisit: true,
    });
  });
  test("empty sections are hidden once there is something to show", () => {
    const view = learnerHomeSections({ hasResume: true, unlockedExperienceCount: 2, recentActivityCount: 0 });
    assert.equal(view.showResume, true);
    assert.equal(view.showExperiences, true);
    assert.equal(view.showActivity, false);
    assert.equal(view.showFirstVisit, false);
  });
  test("unlocked experiences alone are enough to leave the first-visit state", () => {
    assert.equal(learnerHomeSections({ hasResume: false, unlockedExperienceCount: 1, recentActivityCount: 0 }).showFirstVisit, false);
  });
});

describe("learner home layout", () => {
  const home = readFileSync("src/app/(withSidebar)/dashboard/page.tsx", "utf8");
  const library = readFileSync("src/components/home/user-home-client.tsx", "utf8");

  test("Continue watching leads, with one Resume button and no repeated count cards", () => {
    assert.match(home, /Continue watching/);
    assert.match(home, /<Link href=\{summary\.resume\.href\}>Resume<\/Link>/);
    assert.doesNotMatch(home, /title="Unlocked Campaigns"/);
    assert.doesNotMatch(home, /title="Continue Watching"/);
  });
  test("first visit gives one instruction that does not imply every visitor needs a code", () => {
    assert.match(home, /Scan a SQRATCH sticker to unlock an experience/);
    assert.match(home, /Already used a code\?/);
  });
  test("My Learning is the full library and no longer repeats the dashboard counts", () => {
    assert.doesNotMatch(library, /Unlocked campaigns<\/p>/);
    assert.match(library, /CommonNavbar/);
  });
});
