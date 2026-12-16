import localFont from "next/font/local";

/**
 * Self-hosted copies of the Google Fonts files the app previously downloaded at
 * build time, so a production build never depends on fonts.googleapis.com.
 * Licences (SIL OFL 1.1) are the OFL-*.txt files beside these.
 *
 * Each family is two files: `latin` (preloaded) and `latin-ext` (fetched only
 * when a page uses such a character). globals.css joins each pair back into the
 * original CSS variable. next/font requires literal values, hence the repetition.
 */

export const geistSans = localFont({
  src: [
    { path: "./geist-latin.woff2", weight: "400", style: "normal" },
    { path: "./geist-latin.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-geist-sans-latin",
});

export const geistSansExt = localFont({
  src: [
    { path: "./geist-latin-ext.woff2", weight: "400", style: "normal" },
    { path: "./geist-latin-ext.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-geist-sans-ext",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
});

export const geistMono = localFont({
  src: [
    { path: "./geist-mono-latin.woff2", weight: "100 900", style: "normal" },
  ],
  variable: "--font-geist-mono-latin",
});

export const geistMonoExt = localFont({
  src: [
    {
      path: "./geist-mono-latin-ext.woff2",
      weight: "100 900",
      style: "normal",
    },
  ],
  variable: "--font-geist-mono-ext",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
});

export const lexendGiga = localFont({
  src: [{ path: "./lexend-giga-latin.woff2", weight: "700", style: "normal" }],
  variable: "--font-lexend-giga-latin",
});

export const lexendGigaExt = localFont({
  src: [
    { path: "./lexend-giga-latin-ext.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-lexend-giga-ext",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
});

export const montserrat = localFont({
  src: [
    { path: "./montserrat-latin.woff2", weight: "400", style: "normal" },
    { path: "./montserrat-latin.woff2", weight: "500", style: "normal" },
    { path: "./montserrat-latin.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-montserrat-latin",
});

export const montserratExt = localFont({
  src: [
    { path: "./montserrat-latin-ext.woff2", weight: "400", style: "normal" },
    { path: "./montserrat-latin-ext.woff2", weight: "500", style: "normal" },
    { path: "./montserrat-latin-ext.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-montserrat-ext",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
});
