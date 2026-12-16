import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { resolveExperienceGate, type GateSurface } from "@/lib/experience-gate-copy";

const base = { isLoggedIn: false, hasUnlockedCampaign: false, hasRedeemedQrWarning: false, surface: "qa" as GateSurface };

describe("resolveExperienceGate", () => {
  test("a guest who already unlocked the campaign is asked to sign in, never to unlock again", () => {
    const view = resolveExperienceGate({ ...base, hasUnlockedCampaign: true });
    assert.equal(view.state, "SIGN_IN_TO_CLAIM");
    assert.equal(view.title, "You've unlocked this campaign. Sign in to ask a question.");
    assert.ok(view.showLogin && view.showSignup && view.showKeepBrowsing);
    assert.ok(!view.showCampaignLink);
    assert.match(view.description, /claims your unlock/);
    assert.ok(!/keep watching/i.test(`${view.title} ${view.description}`), "a guest cannot open private lessons");
  });

  test("a visitor with no unlock is told to scan, and a guest is also offered sign-in", () => {
    const guest = resolveExperienceGate(base);
    assert.equal(guest.state, "NEEDS_SCAN");
    assert.ok(guest.showLogin && guest.showSignup && guest.showCampaignLink);
    const member = resolveExperienceGate({ ...base, isLoggedIn: true });
    assert.equal(member.state, "NEEDS_SCAN");
    assert.ok(!member.showLogin && !member.showSignup && member.showCampaignLink);
  });

  test("a used QR code never offers sign-up as a way to unlock", () => {
    const view = resolveExperienceGate({ ...base, hasRedeemedQrWarning: true });
    assert.equal(view.state, "QR_ALREADY_USED");
    assert.ok(!view.showSignup);
    assert.ok(view.showLogin);
    assert.equal(resolveExperienceGate({ ...base, isLoggedIn: true, hasRedeemedQrWarning: true }).showLogin, false);
    assert.ok(view.showKeepBrowsing, "public content needs no login");
    assert.ok(!/log in to browse/i.test(view.description));
  });

  test("the title names the action for each surface", () => {
    const titles = (["qa", "posts", "course", "lesson"] as const).map(
      (surface) => resolveExperienceGate({ ...base, hasUnlockedCampaign: true, surface }).title,
    );
    assert.equal(new Set(titles).size, 4);
  });
});

describe("experience surfaces use the shared gate", () => {
  const shell = readFileSync("src/components/experience/experience-shell.tsx", "utf8");

  test("GatePanel takes its copy from the resolver", () => {
    assert.match(shell, /resolveExperienceGate\(/);
    assert.doesNotMatch(shell, /Sign Up to Unlock/);
  });

  test("every surface passes its own surface name instead of hand-written copy", () => {
    for (const [file, surface] of [
      ["qa-client", "qa"], ["posts-client", "posts"], ["hub-client", "posts"], ["hub-client", "qa"], ["course-client", "course"], ["lesson-client", "lesson"],
    ] as const) {
      const source = readFileSync(`src/components/experience/${file}.tsx`, "utf8");
      assert.match(source, new RegExp(`surface="${surface}"`), `${file} ${surface}`);
      assert.doesNotMatch(source, /(Is|Are) Locked/, `${file} has no hand-written locked title`);
    }
  });

  test("the header does not say 'Campaign unlocked' for a guest as if their account held it", () => {
    assert.match(shell, /Campaign unlocked on this device/);
  });
});
