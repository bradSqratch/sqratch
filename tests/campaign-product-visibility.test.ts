import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  campaignAssignmentAction,
  explainCampaignProductVisibility,
} from "@/lib/commerce/campaign-product-visibility";

type Assignment = "none" | "active" | "inactive";

function row(over: {
  eligible: boolean;
  available: boolean;
  publicUrl: boolean;
  assignment: Assignment;
  visibleInShop?: boolean;
}) {
  return {
    isCampaignEligible: over.eligible,
    isAvailable: over.available,
    hasPublicStorefrontUrl: over.publicUrl,
    isVisibleInShop: over.visibleInShop ?? false,
    assignment:
      over.assignment === "none"
        ? null
        : { id: "a1", isActive: over.assignment === "active", displayOrder: 0 },
  };
}

const BOOLS = [true, false];
const ASSIGNMENTS: Assignment[] = ["none", "active", "inactive"];
type Case = Parameters<typeof row>[0];

/** Every eligible/available/publicUrl/assignment/storefront combination. */
const GRID: Array<Case & { input: ReturnType<typeof row> }> = BOOLS.flatMap((eligible) =>
  BOOLS.flatMap((available) =>
    BOOLS.flatMap((publicUrl) =>
      ASSIGNMENTS.flatMap((assignment) =>
        BOOLS.map((visibleInShop) => {
          const c: Case = { eligible, available, publicUrl, assignment, visibleInShop };
          return { ...c, input: row(c) };
        }),
      ),
    ),
  ),
);

describe("explainCampaignProductVisibility", () => {
  test("the store restriction wins when there is no public storefront URL", () => {
    const text = explainCampaignProductVisibility(
      row({ eligible: true, available: true, publicUrl: false, assignment: "active", visibleInShop: true }),
    );
    assert.match(text, /^Not currently public on the merchant storefront/);
  });

  test("an unavailable product is stated as unavailable, not as visible", () => {
    const text = explainCampaignProductVisibility(
      row({ eligible: true, available: false, publicUrl: true, assignment: "active" }),
    );
    assert.equal(text, "Product is unavailable in the catalog and will not render publicly.");
  });

  test("an active assignment on an ineligible product says it is hidden until approved", () => {
    const text = explainCampaignProductVisibility(
      row({ eligible: false, available: true, publicUrl: true, assignment: "active" }),
    );
    assert.equal(text, "Assigned, hidden until approved for campaigns.");
  });

  test("an active, eligible, available product with no storefront flag is conditional on the store", () => {
    const text = explainCampaignProductVisibility(
      row({ eligible: true, available: true, publicUrl: true, assignment: "active", visibleInShop: false }),
    );
    assert.equal(text, "Visible through this campaign assignment only while the store is connected.");
  });

  test("an active, eligible, available, storefront-visible product is conditional on the store", () => {
    const text = explainCampaignProductVisibility(
      row({ eligible: true, available: true, publicUrl: true, assignment: "active", visibleInShop: true }),
    );
    assert.equal(
      text,
      "Active in this campaign and visible in the Brand storefront while the store is connected.",
    );
  });

  test("an inactive assignment keeps its existing storefront wording", () => {
    const text = explainCampaignProductVisibility(
      row({ eligible: true, available: true, publicUrl: true, assignment: "inactive", visibleInShop: true }),
    );
    assert.equal(
      text,
      "Campaign assignment inactive. This product can still appear through the Brand storefront.",
    );
  });

  test("no assignment and not storefront-visible keeps the hidden wording", () => {
    const text = explainCampaignProductVisibility(
      row({ eligible: true, available: true, publicUrl: true, assignment: "none", visibleInShop: false }),
    );
    assert.equal(text, "Not assigned to this campaign and hidden from Brand storefront.");
  });

  test("no assignment and storefront-visible is conditional on the store", () => {
    const text = explainCampaignProductVisibility(
      row({ eligible: true, available: true, publicUrl: true, assignment: "none", visibleInShop: true }),
    );
    assert.equal(
      text,
      "Not assigned to this campaign. Visible through the Brand storefront while the store is connected.",
    );
  });

  test("'Assigned, hidden until approved' appears only for an active, ineligible, listed product", () => {
    for (const c of GRID) {
      const text = explainCampaignProductVisibility(c.input);
      const expected = c.publicUrl && c.available && c.assignment === "active" && !c.eligible;
      assert.equal(
        text === "Assigned, hidden until approved for campaigns.",
        expected,
        `combination ${JSON.stringify(c)} produced: ${text}`,
      );
    }
  });

  test("every combination yields an explanation, and storefront-visible promises are conditional on the store", () => {
    for (const c of GRID) {
      const text = explainCampaignProductVisibility(c.input);
      assert.ok(text.length > 0, `empty explanation for ${JSON.stringify(c)}`);
      const reachesVisibilityCopy = c.publicUrl && c.available && !(c.assignment === "active" && !c.eligible);
      if (reachesVisibilityCopy && c.visibleInShop && c.assignment !== "inactive") {
        assert.match(text, /while the store is connected/, JSON.stringify(c));
      }
    }
  });
});

describe("campaignAssignmentAction", () => {
  test("Deactivate is always enabled with no reason, for every active assignment", () => {
    for (const c of GRID.filter((g) => g.assignment === "active")) {
      const action = campaignAssignmentAction(c.input);
      assert.deepEqual(action, { label: "Deactivate", disabled: false, reason: null }, JSON.stringify(c));
    }
  });

  test("Reactivate is disabled with a reason when the product is ineligible", () => {
    const action = campaignAssignmentAction(
      row({ eligible: false, available: true, publicUrl: true, assignment: "inactive" }),
    );
    assert.equal(action.label, "Reactivate");
    assert.equal(action.disabled, true);
    assert.match(action.reason ?? "", /not campaign-eligible/i);
  });

  test("Reactivate is disabled with a reason when the product is unavailable", () => {
    const action = campaignAssignmentAction(
      row({ eligible: true, available: false, publicUrl: true, assignment: "inactive" }),
    );
    assert.equal(action.label, "Reactivate");
    assert.equal(action.disabled, true);
    assert.match(action.reason ?? "", /unavailable/i);
  });

  test("Reactivate is enabled when eligible and available", () => {
    const action = campaignAssignmentAction(
      row({ eligible: true, available: true, publicUrl: true, assignment: "inactive" }),
    );
    assert.deepEqual(action, { label: "Reactivate", disabled: false, reason: null });
  });

  test("Assign follows the canAssign rule when there is no assignment", () => {
    for (const c of GRID.filter((g) => g.assignment === "none")) {
      const action = campaignAssignmentAction(c.input);
      const canAssign = c.eligible && c.available;
      assert.equal(action.label, "Assign");
      assert.equal(action.disabled, !canAssign, JSON.stringify(c));
      assert.equal(action.reason === null, canAssign, JSON.stringify(c));
    }
  });

  test("Reactivate is disabled with a reason exactly when ineligible or unavailable, for every inactive combination", () => {
    for (const c of GRID.filter((g) => g.assignment === "inactive")) {
      const action = campaignAssignmentAction(c.input);
      const blocked = !c.eligible || !c.available;
      assert.equal(action.label, "Reactivate");
      assert.equal(action.disabled, blocked, JSON.stringify(c));
      assert.equal(action.reason !== null, blocked, JSON.stringify(c));
    }
  });
});
