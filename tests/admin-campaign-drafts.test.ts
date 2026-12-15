import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  isCampaignDraftDirty,
  reconcileCampaignDrafts,
  toCampaignDraft,
  type AdminCampaignSaved,
} from "@/lib/admin-campaign-drafts";

const a: AdminCampaignSaved = {
  id: "a",
  name: "Alpha",
  slug: "alpha",
  description: null,
  isActive: true,
  brand: { id: "b1" },
};
const b: AdminCampaignSaved = { ...a, id: "b", name: "Beta", slug: "beta", description: "Hi" };

describe("isCampaignDraftDirty", () => {
  test("an untouched draft is clean, including a null description", () => {
    assert.equal(isCampaignDraftDirty(a, toCampaignDraft(a)), false);
  });

  test("any changed field is dirty", () => {
    for (const patch of [
      { name: "x" },
      { slug: "x" },
      { description: "x" },
      { isActive: false },
    ]) {
      assert.equal(isCampaignDraftDirty(a, { ...toCampaignDraft(a), ...patch }), true);
    }
  });

  test("a missing draft is clean", () => {
    assert.equal(isCampaignDraftDirty(a, undefined), false);
  });
});

describe("reconcileCampaignDrafts", () => {
  test("saving one row keeps the edits of another row", () => {
    const drafts = {
      a: { ...toCampaignDraft(a), name: "Alpha 2" },
      b: { ...toCampaignDraft(b), description: "unsaved" },
    };
    const savedA = { ...a, name: "Alpha 2" };
    const next = reconcileCampaignDrafts([a, b], drafts, [savedA, b]);
    assert.equal(next.a.name, "Alpha 2");
    assert.equal(isCampaignDraftDirty(savedA, next.a), false);
    assert.equal(next.b.description, "unsaved");
    assert.equal(isCampaignDraftDirty(b, next.b), true);
  });

  test("a draft is reset when its saved value changed elsewhere", () => {
    const drafts = { a: { ...toCampaignDraft(a), name: "mine" } };
    const next = reconcileCampaignDrafts([a], drafts, [{ ...a, name: "theirs" }]);
    assert.equal(next.a.name, "theirs");
  });

  test("new campaigns get a fresh draft and removed ones are dropped", () => {
    const next = reconcileCampaignDrafts([a], { a: toCampaignDraft(a) }, [b]);
    assert.deepEqual(Object.keys(next), ["b"]);
    assert.deepEqual(next.b, toCampaignDraft(b));
  });

  test("first load builds drafts for every campaign", () => {
    const next = reconcileCampaignDrafts(null, {}, [a, b]);
    assert.deepEqual(next, { a: toCampaignDraft(a), b: toCampaignDraft(b) });
  });
});


test("the campaign creation text fields have explicit accessible names", () => {
  const page = readFileSync("src/app/(withSidebar)/dashboard/admin/campaigns/page.tsx", "utf8");
  for (const field of ["name", "slug", "description"]) {
    const id = `admin-create-campaign-${field}`;
    assert.match(page, new RegExp(`<label htmlFor="${id}"[^>]+>${field}</label>`, "i"));
    assert.match(page, new RegExp(`<(Input|Textarea)\\s+id="${id}"`));
  }
});
