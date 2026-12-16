import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(path, "utf8");

test("auth password fields share a labelled show/hide toggle", () => {
  const component = read("src/components/auth/password-input.tsx");
  assert.match(component, /aria-label=\{visible \? "Hide password" : "Show password"\}/);
  assert.match(component, /aria-pressed=\{visible\}/);
  assert.match(component, /type=\{visible \? "text" : "password"\}/);

  for (const path of [
    "src/app/(auth)/login/page.tsx",
    "src/app/(auth)/signup/page.tsx",
    "src/app/(auth)/reset-password/page.tsx",
  ]) {
    const source = read(path);
    assert.match(source, /import \{ PasswordInput \} from "@\/components\/auth\/password-input"/, path);
    assert.doesNotMatch(source, /type="password"/, path);
  }
});

test("auth pages use visible focus rings and readable hint colours", () => {
  for (const path of [
    "src/app/(auth)/login/page.tsx",
    "src/app/(auth)/signup/page.tsx",
    "src/app/(auth)/verify-email/page.tsx",
    "src/app/(auth)/forgot-password/page.tsx",
    "src/app/(auth)/reset-password/page.tsx",
    "src/components/auth/auth-page-shell.tsx",
  ]) {
    const source = read(path);
    assert.doesNotMatch(source, /focus-visible:ring-0/, path);
    assert.doesNotMatch(source, /text-copy-(35|40|45|55)\b/, path);
  }
});

test("verification code submits through a form so Enter verifies", () => {
  const page = read("src/app/(auth)/verify-email/page.tsx");
  assert.match(page, /<form[\s\S]*onSubmit=\{\(e\) => \{[\s\S]*verifyOtp\(\)/);
  assert.match(page, /type="submit"/);
});
