/**
 * Fonts are committed files so a production build never calls Google Fonts
 * (a changed font URL there crashed next/font/google and failed CI).
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";

const fonts = readFileSync("src/app/fonts/index.ts", "utf8");
const css = readFileSync("src/app/globals.css", "utf8");

describe("self-hosted fonts", () => {
  test("nothing under src loads fonts from Google", () => {
    for (const file of readdirSync("src", {
      recursive: true,
      encoding: "utf8",
    })) {
      if (!/\.(tsx?|css)$/.test(file)) continue;
      assert.doesNotMatch(
        readFileSync(`src/${file}`, "utf8"),
        /next\/font\/google|fonts\.googleapis\.com\/css|fonts\.gstatic\.com/,
        file,
      );
    }
  });

  test("every referenced file is a committed WOFF2 with its licence beside it", () => {
    const paths = new Set(
      [...fonts.matchAll(/path: "\.\/([^"]+)"/g)].map((m) => m[1]),
    );
    assert.equal(paths.size, 8);
    for (const path of paths) {
      assert.equal(
        readFileSync(`src/app/fonts/${path}`).subarray(0, 4).toString(),
        "wOF2",
        path,
      );
    }
    for (const family of ["geist", "geist-mono", "lexend-giga", "montserrat"]) {
      assert.ok(existsSync(`src/app/fonts/OFL-${family}.txt`), family);
    }
  });

  test("the original CSS variables are still defined from both subsets", () => {
    for (const family of [
      "geist-sans",
      "geist-mono",
      "lexend-giga",
      "montserrat",
    ]) {
      assert.match(
        css,
        new RegExp(
          `--font-${family}:\\s*var\\(--font-${family}-ext\\), var\\(--font-${family}-latin\\);`,
        ),
      );
    }
  });
});
