process.env.DATABASE_URL = "postgresql://blocked:blocked@127.0.0.1:1/sqratch_blocked";
process.env.NEXTAUTH_SECRET = "test-route-inventory-secret";

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { config as middlewareConfig } from "../src/middleware";
import { activeChildUrl, allNavSets, getNavSet, type NavItem } from "../src/lib/dashboard-nav";

const root = path.resolve(import.meta.dirname, "..");
const appDir = path.join(root, "src", "app");

function read(...segments: string[]) {
  return readFileSync(path.join(root, ...segments), "utf8");
}

// Pages that another change is still adding. Each must be linked from the menu
// already; remove the entry once the page file lands (the test then enforces it).
const PENDING_PAGES = new Set<string>();

/** Every URL pattern served by a page.tsx / route.ts, with route groups removed. */
function discoverRoutes() {
  const routes = new Map<string, string>();
  const walk = (dir: string, segments: string[]) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) {
        const isGroup = entry.startsWith("(") && entry.endsWith(")");
        walk(full, isGroup ? segments : [...segments, entry]);
      } else if (entry === "page.tsx" || entry === "route.ts") {
        routes.set(`/${segments.join("/")}`.replace(/\/$/, "") || "/", full);
      }
    }
  };
  walk(appDir, []);
  return routes;
}

const routes = discoverRoutes();

function resolvePage(url: string) {
  const target = url.split(/[?#]/)[0].replace(/\/$/, "") || "/";
  if (routes.has(target)) return routes.get(target)!;
  const parts = target.split("/");
  for (const [pattern, file] of routes) {
    const p = pattern.split("/");
    if (p.length === parts.length && p.every((seg, i) => seg.startsWith("[") || seg === parts[i])) {
      return file;
    }
  }
  return null;
}

function matcherCovers(url: string) {
  return (middlewareConfig.matcher as string[]).some((m) => {
    if (m.endsWith("/:path*")) {
      const base = m.slice(0, -"/:path*".length);
      return url === base || url.startsWith(`${base}/`);
    }
    return m === url;
  });
}

function flatten(items: NavItem[]): NavItem[] {
  return items.flatMap((i) => [i, ...flatten(i.children ?? [])]);
}

describe("route inventory: pre-change and legacy paths still resolve", () => {
  // Every page route linked from the pre-change sidebar plus moved/legacy entry points.
  const preChangeRoutes = [
    "/dashboard",
    "/dashboard/points",
    "/profile",
    "/dashboard/creator/experiences",
    "/dashboard/creator/courses",
    "/dashboard/creator/posts",
    "/dashboard/creator/qa",
    "/dashboard/creator/analytics",
    "/dashboard/brand/profile",
    "/dashboard/brand/campaigns",
    "/dashboard/brand/qr-batches",
    "/dashboard/brand/qr-batches/new",
    "/dashboard/brand/commerce",
    "/dashboard/brand/commerce/orders",
    "/dashboard/brand/shopify",
    "/dashboard/brand/shopify/install",
    "/dashboard/brand/products",
    "/dashboard/brand/rewards",
    "/dashboard/brand/analytics",
    "/dashboard/admin/approvals",
    "/admin/user-management",
    "/dashboard/admin/users",
    "/dashboard/admin/brands",
    "/dashboard/admin/campaigns",
    "/home",
    "/generateQR",
    "/redeemQR/camp_1/qr_1",
    "/q/some-qr-data",
    "/shopify",
    "/contact",
    "/support",
  ];

  for (const url of preChangeRoutes) {
    test(`${url} has a page, route handler or redirect`, () => {
      assert.ok(resolvePage(url), `no page/route file serves ${url}`);
    });
  }

  test("moved/legacy paths keep their redirects", () => {
    assert.match(
      read("src/app/(withSidebar)/dashboard/admin/users/page.tsx"),
      /redirect\("\/admin\/user-management"\)/,
    );
    const generateQr = read("src/app/(withSidebar)/generateQR/page.tsx");
    assert.match(generateQr, /redirect\("\/dashboard\/brand\/qr-batches\/new"\)/);
    assert.match(generateQr, /redirect\("\/login"\)/);
    assert.match(generateQr, /redirect\("\/dashboard"\)/);
    const home = read("src/app/home/page.tsx");
    assert.match(home, /redirect\("\/login"\)/);
  });

  test("/redeemQR, /q and /shopify entry points remain untouched public routes", () => {
    for (const url of ["/redeemQR/c/q", "/q/x", "/shopify"]) {
      assert.equal(matcherCovers(url), false, `${url} must not gain middleware gating`);
    }
    // /shopify keeps its own handler (embedded app entry), not a page redirect.
    assert.match(read("src/app/shopify/route.ts"), /export function GET/);
  });
});

describe("route inventory: middleware matcher and role guards", () => {
  test("matcher still covers protected prefixes", () => {
    for (const url of [
      "/dashboard",
      "/dashboard/admin/audit",
      "/dashboard/brand/campaigns/abc/edit",
      "/dashboard/creator/experiences/abc",
      "/admin/user-management",
      "/profile",
      "/login",
      "/api/shopify/webhooks/orders",
    ]) {
      assert.ok(matcherCovers(url), `matcher does not cover ${url}`);
    }
  });

  test("middleware still gates /admin/* to ADMIN and anonymous users to login", () => {
    const mw = read("src/middleware.ts");
    assert.match(mw, /url\.pathname\.startsWith\("\/admin"\)/);
    assert.match(mw, /role !== "ADMIN"/);
    assert.match(mw, /url\.pathname\.startsWith\("\/dashboard"\)/);
    assert.match(mw, /url\.pathname\.startsWith\("\/profile"\)/);
  });

  test("role layouts keep their server-side guards", () => {
    assert.match(
      read("src/app/(withSidebar)/dashboard/admin/layout.tsx"),
      /session\?\.user\?\.role !== "ADMIN"/,
    );
    assert.match(
      read("src/app/(withSidebar)/dashboard/creator/layout.tsx"),
      /getCreatorContext\(\)/,
    );
    assert.ok(existsSync(path.join(root, "src/app/(withSidebar)/dashboard/brand/layout.tsx")));
    assert.match(
      read("src/app/(withSidebar)/dashboard/brand/layout.tsx"),
      /AccessDeniedPanel/,
    );
  });
});

describe("sidebar navigation sets", () => {
  const sets = allNavSets();

  test("every sidebar href resolves to an existing page", () => {
    for (const [role, set] of Object.entries(sets)) {
      for (const item of flatten(set.items)) {
        if (PENDING_PAGES.has(item.url)) continue;
        assert.ok(resolvePage(item.url), `${role}: "${item.title}" -> ${item.url} has no page`);
      }
    }
  });

  test("pending pages are linked from the admin menu", () => {
    const adminHrefs = flatten(sets.ADMIN.items).map((i) => i.url);
    for (const url of PENDING_PAGES) assert.ok(adminHrefs.includes(url));
  });

  test("role menus link only into their own guarded area", () => {
    const shared = new Set(["/dashboard", "/profile", "/dashboard/points"]);
    const area: Record<string, RegExp> = {
      CREATOR: /^\/dashboard\/creator(\/|$)/,
      BRAND_ADMIN: /^\/dashboard\/brand(\/|$)/,
      ADMIN: /^(\/dashboard\/admin|\/admin)(\/|$)/,
    };
    for (const [role, pattern] of Object.entries(area)) {
      for (const item of flatten(sets[role as keyof typeof sets].items)) {
        assert.ok(
          shared.has(item.url) || pattern.test(item.url),
          `${role} menu links outside its area: ${item.url}`,
        );
      }
    }
  });

  test("menu labels per role", () => {
    const top = (role: "USER" | "CREATOR" | "BRAND_ADMIN" | "ADMIN") =>
      getNavSet(role).items.map((i) => i.title);
    assert.deepEqual(top("USER"), ["Home", "My Learning", "Points and Rewards", "Profile and security"]);
    assert.deepEqual(top("CREATOR"), ["Overview", "Experiences", "Questions", "Analytics", "Profile and security"]);
    assert.deepEqual(top("BRAND_ADMIN"), [
      "Overview", "Campaigns", "Commerce", "Rewards", "Analytics", "Brand settings", "Profile and security",
    ]);
    assert.deepEqual(top("ADMIN"), [
      "Overview", "Approvals", "Accounts and Brands", "Campaigns", "Operations", "Profile and security",
    ]);
  });

  test("Commerce keeps Store, Products and Orders visible, and only the current one is highlighted", () => {
    const commerce = getNavSet("BRAND_ADMIN").items.find((item) => item.title === "Commerce");
    assert.deepEqual(commerce?.children?.map((child) => child.title), ["Store", "Products", "Orders"]);
    const children = commerce!.children!;
    assert.equal(activeChildUrl("/dashboard/brand/commerce", children), "/dashboard/brand/commerce");
    assert.equal(activeChildUrl("/dashboard/brand/commerce/orders", children), "/dashboard/brand/commerce/orders");
    assert.equal(activeChildUrl("/dashboard/brand/commerce/orders/abc", children), "/dashboard/brand/commerce/orders");
    assert.equal(activeChildUrl("/dashboard/brand/shopify", children), "/dashboard/brand/commerce");
    assert.equal(activeChildUrl("/dashboard/brand/products", children), "/dashboard/brand/products");
    assert.equal(activeChildUrl("/dashboard/brand/rewards", children), null);
  });

  test("the personal points link never competes with Brand Rewards", () => {
    const titles = (role: "CREATOR" | "BRAND_ADMIN" | "ADMIN") =>
      getNavSet(role).items.flatMap((item) => (item.children ?? []).map((child) => child.title));
    for (const role of ["CREATOR", "BRAND_ADMIN", "ADMIN"] as const) {
      assert.ok(titles(role).includes("My points"), role);
      assert.ok(!titles(role).includes("Points and Rewards"), role);
    }
  });

  test("global lists stay one click away", () => {
    const hrefs = (role: "CREATOR" | "BRAND_ADMIN" | "ADMIN") =>
      flatten(getNavSet(role).items).map((i) => i.url);
    for (const url of ["/dashboard/brand/qr-batches", "/dashboard/brand/products", "/dashboard/brand/commerce", "/dashboard/brand/commerce/orders"]) {
      assert.ok(hrefs("BRAND_ADMIN").includes(url), url);
    }
    for (const url of ["/dashboard/creator/courses", "/dashboard/creator/posts"]) {
      assert.ok(hrefs("CREATOR").includes(url), url);
    }
    for (const url of ["/dashboard/admin/audit", "/dashboard/admin/operations", "/dashboard/admin/brands", "/admin/user-management"]) {
      assert.ok(hrefs("ADMIN").includes(url), url);
    }
  });
});

describe("shared contact block", () => {
  test("contact and support pages both use the shared block without duplicating details", () => {
    for (const file of ["src/app/contact/page.tsx", "src/app/support/page.tsx"]) {
      const src = read(file);
      assert.match(src, /<ContactBlock/);
      assert.doesNotMatch(src, /@sqratch\.com/);
      assert.doesNotMatch(src, /Albert Street/);
    }
    const block = read("src/components/contact/contact-block.tsx");
    assert.match(block, /support@sqratch\.com/);
    assert.match(block, /press@sqratch\.com/);
    assert.ok(resolvePage("/contact") && resolvePage("/support"));
  });
});
