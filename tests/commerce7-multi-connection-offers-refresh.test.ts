/**
 * tests/commerce7-multi-connection-offers-refresh.test.ts
 *
 * (1) The brand Store page renders the Commerce7 settings, readiness and
 *     reconnect/disconnect controls for EACH Commerce7 connection in the
 *     connections list, keyed by its own connectionId — not only for the
 *     single ACTIVE connection returned by `/api/brand/commerce/status`.
 * (2) A refresh of the Commerce7 rewards workspace keeps the offers already
 *     on screen (re-read through `offersLimit`) instead of collapsing back to
 *     the first page.
 *
 * Same idiom as the other client tests in this repo: source-contract checks
 * on the component files plus a vm load of the pure `offersRefreshPath`
 * helper (no React testing library).
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const CLIENT = "src/app/(withSidebar)/dashboard/brand/commerce/BrandCommerceClient.tsx";
const REWARDS = "src/components/rewards/commerce7-brand-rewards.tsx";

function read(path: string): string {
  return readFileSync(path, "utf8");
}

/** Transpiles a component module and evaluates it with stubbed imports, returning its exports. Only pure exports are used. */
function loadPureExports(path: string): Record<string, unknown> {
  const exports: Record<string, unknown> = {};
  const stub = new Proxy(() => undefined, { get: () => stub, apply: () => undefined });
  const moduleObject = { exports };
  runInNewContext(
    ts.transpileModule(read(path), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }).outputText,
    { exports, module: moduleObject, require: () => stub, URLSearchParams, Set, Map, Array, Number, JSON, String, Promise, Math },
  );
  return moduleObject.exports;
}

// ---------------------------------------------------------------------------
// 1. Every Commerce7 connection gets its own controls
// ---------------------------------------------------------------------------

describe("Store page Commerce7 controls per connection", () => {
  test("1a. the connections list renders Commerce7 controls for each COMMERCE7 item, keyed by its own connectionId", () => {
    const source = read(CLIENT);
    assert.match(source, /item\.provider === "COMMERCE7"/);
    assert.match(source, /renderCommerce7Controls\(item\)/);
    assert.match(source, /renderCommerce7Controls\(connection: NonNullable<CommerceConnectionSummary>\): ReactNode/);
    assert.match(source, /<Commerce7StoreSettingsCard\s+connection=\{item\}/);
    assert.match(source, /<Commerce7ReadinessChecklist\s+connectionId=\{item\.connectionId\}/);
    assert.match(source, /<Commerce7ConnectionLifecycleControl connection=\{item\} onChanged=\{handleConnectionChanged\} \/>/);
  });

  test("1b. the controls are no longer gated on the single active status connection", () => {
    const source = read(CLIENT);
    assert.ok(
      !/connection\?\.provider === "COMMERCE7"/.test(source),
      "Commerce7 controls must not render only for the active status connection",
    );
    assert.ok(!/connection=\{connection\}\s+onChanged/.test(source), "no lifecycle control is bound to the active connection");
  });

  test("1c. the connections list is passed the reload key and the renderer", () => {
    const source = read(CLIENT);
    assert.match(source, /<ConnectionsOverview reloadKey=\{connectionsReloadKey\} renderCommerce7Controls=\{renderCommerce7Controls\} \/>/);
    assert.match(source, /useEffect\(\(\) => \{\s*void load\(\);\s*\}, \[load, reloadKey\]\);/);
  });

  test("1d. a settings sync reloads the list and bumps diagnostics; it no longer patches only the active connection", () => {
    const source = read(CLIENT);
    assert.match(source, /onSynced=\{\(\) => \{\s*setConnectionsReloadKey\(\(key\) => key \+ 1\);\s*bumpDiagnosticsRefresh\(\{ type: "SETTINGS_SYNC_SUCCEEDED" \}\);/);
    assert.ok(!/storefrontUrl: next\.storefrontUrl/.test(source), "a non-active connection must never receive the active connection's settings");
  });

  test("1e. OrderIngestionHealthCard stays keyed by connectionId and takes only the provider", () => {
    const source = read(CLIENT);
    assert.match(source, /function OrderIngestionHealthCard\(\{ provider \}: \{ provider: string \}\) \{/);
    assert.match(source, /<OrderIngestionHealthCard key=\{connection\.connectionId\} provider=\{connection\.provider\} \/>/);
  });

  test("1f. disconnect and reconnect still act on the item's own connectionId via the server routes", () => {
    const source = read(CLIENT);
    assert.match(source, /\/api\/brand\/commerce\/connections\/\$\{connection\.connectionId\}\/disconnect/);
    assert.match(source, /\/api\/brand\/commerce\/connections\/\$\{connection\.connectionId\}\/reconnect/);
    assert.match(source, /\/api\/brand\/commerce\/connections\/\$\{connection\.connectionId\}\/settings\/sync/);
  });
});

// ---------------------------------------------------------------------------
// 2. Offers refresh keeps the position
// ---------------------------------------------------------------------------

describe("Commerce7 offers refresh keeps the loaded position", () => {
  const { offersRefreshPath } = loadPureExports(REWARDS) as {
    offersRefreshPath(loadedOfferCount: number): string;
  };
  const DEFAULT = "/api/brand/rewards/commerce7";

  test("2a. nothing loaded, or only the first page, refreshes the default first page", () => {
    assert.equal(offersRefreshPath(0), DEFAULT);
    assert.equal(offersRefreshPath(1), DEFAULT);
    assert.equal(offersRefreshPath(50), DEFAULT);
  });

  test("2b. offers loaded beyond the first page are re-read in one request of the same size", () => {
    assert.equal(offersRefreshPath(51), `${DEFAULT}?offersLimit=51`);
    assert.equal(offersRefreshPath(100), `${DEFAULT}?offersLimit=100`);
  });

  test("2c. the window never exceeds the server's maximum offersLimit (100)", () => {
    assert.equal(offersRefreshPath(180), `${DEFAULT}?offersLimit=100`);
  });

  test("2d. the panel's load() uses the helper with the currently loaded offer count", () => {
    const source = read(REWARDS);
    assert.match(source, /fetchJson<Commerce7BrandRewardData>\(offersRefreshPath\(data\?\.offers\.length \?\? 0\)\)/);
    assert.ok(
      !/fetchJson<Commerce7BrandRewardData>\("\/api\/brand\/rewards\/commerce7"\)/.test(source),
      "load() must not hard-code the first page",
    );
  });

  test("2e. the server accepts the window the helper requests (offersLimit is 1..100)", () => {
    const route = read("src/lib/commerce7-brand-rewards-read.ts");
    assert.match(route, /offersLimit must be an integer between 1 and/);
    assert.match(route, /MAX_PAGE_SIZE/);
  });
});
