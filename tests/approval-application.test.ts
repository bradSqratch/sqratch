import assert from "node:assert/strict";
import { test } from "node:test";
import { parseApplicationReason } from "../src/lib/approval-application";

test("creator signup JSON becomes labelled fields while pending", () => {
  const reason = JSON.stringify({
    displayName: "Ada <b>Creator</b>",
    websiteOrSocial: "https://example.test/ada",
    shortReason: "I review skincare.",
  });
  assert.deepEqual(parseApplicationReason(reason, "PENDING"), {
    kind: "fields",
    fields: [
      { key: "displayName", label: "Display name", value: "Ada <b>Creator</b>" },
      { key: "websiteOrSocial", label: "Website or social", value: "https://example.test/ada" },
      { key: "shortReason", label: "Why they want access", value: "I review skincare." },
    ],
  });
});

test("brand signup JSON keeps the Shopify store and goal rows in order", () => {
  const reason = JSON.stringify({ shortGoal: "Launch a bundle", shopifyDomain: "acme.myshopify.com" });
  assert.deepEqual(parseApplicationReason(reason, "PENDING"), {
    kind: "fields",
    fields: [
      { key: "shopifyDomain", label: "Shopify store", value: "acme.myshopify.com" },
      { key: "shortGoal", label: "Goal", value: "Launch a bundle" },
    ],
  });
});

test("blank values are dropped and whitespace is trimmed", () => {
  const reason = JSON.stringify({ displayName: "  Ada  ", websiteOrSocial: "", shortReason: null, unknown: "x" });
  assert.deepEqual(parseApplicationReason(reason, "PENDING"), {
    kind: "fields",
    fields: [{ key: "displayName", label: "Display name", value: "Ada" }],
  });
});

test("JSON with known keys but no values is empty, not raw JSON", () => {
  assert.deepEqual(parseApplicationReason('{"displayName":"","shortGoal":null}', "PENDING"), { kind: "empty" });
});

test("legacy plain text is returned as text while pending", () => {
  assert.deepEqual(parseApplicationReason("  Please let me in.  ", "PENDING"), {
    kind: "text",
    text: "Please let me in.",
  });
});

test("empty, null and whitespace-only reasons are empty", () => {
  for (const reason of [null, undefined, "", "   "]) {
    assert.deepEqual(parseApplicationReason(reason, "PENDING"), { kind: "empty" });
  }
});

test("malformed JSON falls back to text and never throws", () => {
  assert.deepEqual(parseApplicationReason('{"displayName":', "PENDING"), { kind: "text", text: '{"displayName":' });
  assert.doesNotThrow(() => parseApplicationReason("{", "PENDING"));
});

test("JSON that is not an object or has no known keys is shown as text", () => {
  for (const reason of ["42", "null", "true", '"quoted"', "[1,2]", '{"other":"value"}']) {
    assert.deepEqual(parseApplicationReason(reason, "PENDING"), { kind: "text", text: reason });
  }
});

test("after a decision the stored text is never parsed as JSON", () => {
  const decision = '{"displayName":"Ada"}';
  for (const status of ["APPROVED", "REJECTED"]) {
    assert.deepEqual(parseApplicationReason(decision, status), { kind: "text", text: decision });
  }
});

test("non-string reasons are treated as empty", () => {
  assert.deepEqual(parseApplicationReason(42, "PENDING"), { kind: "empty" });
  assert.deepEqual(parseApplicationReason({ displayName: "Ada" }, "PENDING"), { kind: "empty" });
});
