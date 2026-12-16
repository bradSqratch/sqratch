/**
 * /commerce7/connect is rendered inside a Commerce7 admin iframe.
 *
 * Commerce7's loader (https://dev-center.platform.commerce7.com/v2/commerce7.js) is only
 * `window.onload = loadScript`, which injects the iframe-resizer child. If the loader runs after the
 * window `load` event (as next/script `afterInteractive` does) it never starts, the host never gets a
 * size and the iframe stays at 150px with scrolling off — the connect button ends up out of sight.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, describe, before } from "node:test";
import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
// tsx compiles the panel with the classic JSX runtime, which expects React in scope.
(globalThis as unknown as { React: typeof React }).React = React;
let EmbeddedFrame: typeof import("../src/app/commerce7/connect/embed-panel").EmbeddedFrame;
let NewTabAction: typeof import("../src/app/commerce7/connect/embed-panel").NewTabAction;
let Panel: typeof import("../src/app/commerce7/connect/embed-panel").Panel;
let PanelLayout: typeof import("../src/app/commerce7/connect/embed-panel").PanelLayout;
before(async () => {
  ({ EmbeddedFrame, NewTabAction, Panel, PanelLayout } =
    await import("../src/app/commerce7/connect/embed-panel"));
});

const page = readFileSync("src/app/commerce7/connect/page.tsx", "utf8");
const panel = readFileSync("src/app/commerce7/connect/embed-panel.tsx", "utf8");
const code = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const config = readFileSync("next.config.ts", "utf8");

describe("commerce7.js initialisation", () => {
  test("the loader is a server-rendered, parser-inserted async script, never next/script", () => {
    const html = renderToStaticMarkup(createElement(EmbeddedFrame, null, "x"));
    assert.match(
      html,
      /<script async="" src="https:\/\/dev-center\.platform\.commerce7\.com\/v2\/commerce7\.js"><\/script>/,
    );
    for (const source of [code(page), code(panel)]) {
      assert.doesNotMatch(source, /from\s+["']next\/script["']/);
      assert.doesNotMatch(source, /afterInteractive|lazyOnload/);
    }
  });

  test("there is exactly one loader tag and no custom resize protocol", () => {
    assert.equal((code(panel).match(/v2\/commerce7\.js/g) ?? []).length, 1);
    for (const source of [code(page), code(panel)]) {
      assert.doesNotMatch(
        source,
        /postMessage|window\.parent|iFrameResizer|ResizeObserver/,
      );
      assert.doesNotMatch(source, /"use client"/);
      assert.doesNotMatch(source, /localStorage|sessionStorage/);
    }
  });
});

describe("content-driven height", () => {
  test("the page opts out of the root layout's min-height: 100vh body, for itself only", () => {
    const html = renderToStaticMarkup(createElement(EmbeddedFrame, null, "x"));
    assert.match(
      html,
      /<style>html body\.app-bg\{min-height:0!important\}<\/style>/,
    );
    assert.doesNotMatch(
      readFileSync("src/app/globals.css", "utf8"),
      /commerce7/i,
    );
  });

  test("no viewport-height or hidden-overflow layout that would hide content or fight the resizer", () => {
    for (const source of [code(page), code(panel)]) {
      assert.doesNotMatch(
        source,
        /100vh|100dvh|min-h-screen|h-screen|min-h-svh|h-svh/,
      );
      assert.doesNotMatch(source, /overflow-hidden|overflow:\s*hidden/);
    }
  });

  test("the primary action comes straight after the heading, before any explanatory paragraph", () => {
    const connectBlock = page.slice(page.indexOf('title="Connect to SQRATCH"'));
    assert.ok(
      connectBlock.indexOf("action={<NewTabAction") <
        connectBlock.indexOf("<Note>"),
    );
    const html = renderToStaticMarkup(
      createElement(
        Panel,
        null,
        createElement(PanelLayout, {
          title: "T",
          action: createElement(NewTabAction, { href: "/x" } as never, "Go"),
        }),
      ),
    );
    assert.ok(html.indexOf("<h1") < html.indexOf("<a "));
  });

  test("actions have a touch-sized target and wrap under the heading on narrow frames", () => {
    assert.match(panel, /min-h-11/);
  });

  test("wide frames use two columns with the action centred; narrow frames stack it above the details", () => {
    const html = renderToStaticMarkup(
      createElement(
        PanelLayout,
        {
          title: "T",
          action: createElement(NewTabAction, { href: "/x" } as never, "Go"),
        },
        createElement("p", null, "details"),
      ),
    );
    assert.ok(html.indexOf("<h1") < html.indexOf("<a "));
    assert.ok(html.indexOf("<a ") < html.indexOf(">details<"));
    assert.match(html, /sm:grid-cols-\[minmax\(0,1fr\)_minmax\(12rem,30%\)\]/);
    assert.match(html, /sm:row-span-2/);
    assert.match(html, /items-center justify-center sm:col-start-2/);
    assert.match(html, /sm:gap-x-6 md:gap-x-8/);
    assert.match(panel, /w-full[^"]*sm:w-auto/);
  });
});

describe("security guarantees are unchanged", () => {
  test("the new-tab link is noopener noreferrer and application-relative", () => {
    const html = renderToStaticMarkup(
      createElement(
        NewTabAction,
        { href: "/commerce7/link?t=abc" } as never,
        "Go",
      ),
    );
    assert.match(html, /target="_blank"/);
    assert.match(html, /rel="noopener noreferrer"/);
    assert.match(
      page,
      /const linkUrl = `\/commerce7\/link\?t=\$\{encodeURIComponent\(intent\.rawToken\)\}`;/,
    );
  });

  test("Open SQRATCH is a constant internal Store path and forwards nothing from Commerce7", () => {
    assert.match(
      page,
      /const STORE_WORKSPACE_HREF = "\/dashboard\/brand\/commerce";/,
    );
    assert.match(page, /<NewTabAction href=\{STORE_WORKSPACE_HREF\}>/);
    assert.doesNotMatch(
      page,
      /href=\{[^}]*(accountToken|tenantId|connection\.)/,
    );
  });

  test("only a CONNECTED connection is called connected, and the raw status enum is never shown", () => {
    assert.match(page, /const healthy = connection\.status === "CONNECTED"/);
    assert.match(
      page,
      /title=\{healthy \? "Connected to SQRATCH" : view\.headline\}/,
    );
    assert.doesNotMatch(page, /\{connection\.status\}/);
    assert.match(page, /describeConnectionStatus\(/);
  });

  test("framing rules are untouched: connect is frameable only by Commerce7, link by nobody", () => {
    assert.match(
      config,
      /source: "\/commerce7\/connect"[\s\S]*frame-ancestors https:\/\/admin\.platform\.commerce7\.com https:\/\/dev-center\.platform\.commerce7\.com https:\/\/\*\.commerce7\.com;/,
    );
    assert.match(
      config,
      /source: "\/commerce7\/link"[\s\S]*frame-ancestors 'none';/,
    );
  });

  test("token verification, role gate and one-time intent order are unchanged", () => {
    const verify = page.indexOf("verifyCommerce7AccountToken(");
    const install = page.indexOf("commerceProviderInstallation.findUnique");
    const existing = page.indexOf("commerceConnection.findUnique");
    const role = page.indexOf("commerce7RoleCanLink(");
    const intent = page.indexOf("createLinkIntent(tx");
    assert.ok(
      verify > 0 &&
        verify < install &&
        install < existing &&
        existing < role &&
        role < intent,
    );
  });
});
