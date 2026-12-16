import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PasswordInput } from "@/components/auth/password-input";

const read = (path: string) => readFileSync(path, "utf8");

describe("shared PasswordInput", () => {
  test("renders hidden by default with an accessible toggle, with or without hideSignal", () => {
    for (const props of [{}, { hideSignal: 3 }]) {
      const html = renderToStaticMarkup(
        createElement(PasswordInput, { id: "p", defaultValue: "x", ...props }),
      );
      assert.match(html, /type="password"/);
      assert.match(html, /aria-label="Show password"/);
      assert.match(html, /aria-pressed="false"/);
      // hideSignal is control-only and must never reach the DOM.
      assert.doesNotMatch(html, /hidesignal/i);
    }
  });

  test("hideSignal resets visibility during render, without remounting", () => {
    const source = read("src/components/auth/password-input.tsx");
    assert.match(source, /seenHideSignal !== hideSignal/);
    assert.match(source, /setVisible\(false\)/);
  });
});

describe("profile password dialog reuses the shared component", () => {
  const profile = read("src/app/(withSidebar)/profile/page.tsx");

  test("no local show/hide copy remains", () => {
    assert.match(profile, /import \{ PasswordInput \} from "@\/components\/auth\/password-input"/);
    assert.doesNotMatch(profile, /function PasswordInput/);
    assert.doesNotMatch(profile, /\bEyeOff?\b/);
    assert.doesNotMatch(profile, /onToggleVisibility|showCurrentPassword|showNewPassword|showConfirmPassword/);
  });

  test("visibility resets on every submit attempt and on dialog close; policy and submit are intact", () => {
    assert.equal((profile.match(/hideSignal=\{passwordHideSignal\}/g) ?? []).length, 3);
    assert.match(
      profile,
      /setPasswordSubmitAttempted\(true\);\s*setPasswordServerError\(null\);\s*setPasswordHideSignal/,
    );
    assert.match(profile, /if \(!open\) \{[\s\S]*setPasswordHideSignal/);
    assert.match(profile, /validatePassword\(newPassword\)/);
    assert.match(profile, /\/api\/user\/change-password/);
    assert.match(profile, /autoComplete="current-password"/);
  });
});

describe("public shop page simplification", () => {
  const shop = read("src/components/experience/shop-client.tsx");

  test("the redundant intro and loaded-count panel are gone; one empty message remains", () => {
    assert.doesNotMatch(shop, /Products from this experience and its brands/);
    assert.doesNotMatch(shop, /Shop items loaded/);
    assert.equal(
      (shop.match(/No products have been linked to this experience yet\./g) ?? []).length,
      1,
    );
  });

  test("each product has one primary action in the public pink, naming that it opens a new tab", () => {
    assert.equal((shop.match(/View product/g) ?? []).length, 1);
    assert.match(shop, /#c73484/);
    assert.match(shop, /\(opens in a new tab\)/);
    assert.match(shop, /aria-hidden="true"/);
  });

  test("mobile layout is single-column and long text wraps", () => {
    assert.match(shop, /grid grid-cols-1 gap-4 sm:grid-cols-2/);
    assert.match(shop, /break-words/);
    assert.match(shop, /min-w-0/);
  });

  test("click evidence, visibility and rewards logic are untouched", () => {
    assert.match(shop, /handleOpenProduct\(product\)/);
    assert.match(shop, /products\/click\/campaign\//);
    assert.match(shop, /products\/click\/catalog\//);
    assert.match(shop, /window\.open\(target, "_blank", "noopener,noreferrer"\)/);
    assert.match(shop, /Commerce7RewardsClient/);
  });
});
