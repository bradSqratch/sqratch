import type { NextConfig } from "next";

function getRemotePatterns() {
  const patterns: NonNullable<NextConfig["images"]>["remotePatterns"] = [
    {
      protocol: "https",
      hostname: "cdn.shopify.com",
    },
    {
      protocol: "https",
      hostname: "**.supabase.co",
    },
    {
      protocol: "https",
      hostname: "sqratch.com",
    },
    {
      protocol: "https",
      hostname: "images.commerce7.com",
    },
  ];

  const candidates = [
    process.env.SUPABASE_STORAGE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_URL,
  ].filter(Boolean) as string[];

  for (const candidate of candidates) {
    try {
      const url = new URL(candidate);
      patterns.push({
        protocol: url.protocol.replace(":", "") as "http" | "https",
        hostname: url.hostname,
      });
    } catch {
      // Ignore invalid env values. Static patterns above cover the common hosts.
    }
  }

  return patterns;
}

// Report-only: violations show in the browser console and nothing is blocked or
// reported to any server. Tighten and enforce only after observing production.
function reportOnlyCsp() {
  const dev = process.env.NODE_ENV !== "production";
  const storage = [
    "https://*.supabase.co",
    ...[process.env.SUPABASE_STORAGE_URL, process.env.NEXT_PUBLIC_SUPABASE_URL]
      .flatMap((value) => (value && URL.canParse(value) ? [new URL(value).origin] : [])),
  ];
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "form-action 'self'",
    // Next.js emits inline bootstrap scripts and styles; no nonce pipeline exists.
    `script-src 'self' 'unsafe-inline' https://www.youtube.com${dev ? " 'unsafe-eval' https://va.vercel-scripts.com" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: https:",
    "font-src 'self' data:",
    `connect-src 'self' ${[...new Set(storage)].join(" ")}${dev ? " ws:" : ""}`,
    "worker-src 'self' blob:",
    // Lesson and hub videos use the YouTube iframe player.
    "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com",
  ].join("; ");
}

const nextConfig: NextConfig = {
  images: {
    remotePatterns: getRemotePatterns(),
    unoptimized: process.env.NODE_ENV !== "production",
  },
  async headers() {
    // PHASE 16B — the cache restrictions below apply to exactly the two
    // Commerce7 paths. The global no-referrer policy also protects auth
    // redirects and assets.
    const noReferrerNoStore = [
      // Both pages carry query-string credentials (a Commerce7 account JWT on
      // /connect, a short-lived one-time link token on /link) that must never
      // leak via the Referer header on an outbound link/asset request, and
      // must never be cached (by the browser or an intermediary) where a
      // later party on the same device/network path could replay them.
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "Cache-Control", value: "no-store" },
    ];

    return [
      { source: "/:path*", headers: [{ key: "Referrer-Policy", value: "no-referrer" }, { key: "X-Content-Type-Options", value: "nosniff" }, { key: "Strict-Transport-Security", value: "max-age=63072000" }, { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=(), usb=()" }] },
      {
        // Clickjacking protection for everything except the three embed-aware
        // routes: /shopify sets its own frame-ancestors per shop, and the two
        // Commerce7 routes have their own rules below.
        source: "/((?!shopify$|commerce7/connect$|commerce7/link$).*)",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'self';" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy-Report-Only", value: reportOnlyCsp() },
        ],
      },
      {
        // Permits the Commerce7 Admin App Extension iframe to embed this page
        // from Commerce7's admin origins and denies every other embedder. This
        // and /shopify are the only routes another origin may frame.
        source: "/commerce7/connect",
        headers: [
          {
            key: "Content-Security-Policy",
            value:
              "frame-ancestors https://admin.platform.commerce7.com https://dev-center.platform.commerce7.com https://*.commerce7.com;",
          },
          ...noReferrerNoStore,
        ],
      },
      {
        // /commerce7/link is a TOP-LEVEL page, never meant to be framed by
        // anyone (see its own doc comment) — 'none' both documents that intent
        // and stops it from ever being embedded, e.g. if a future change
        // linked to it from an unexpected context.
        source: "/commerce7/link",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none';" },
          ...noReferrerNoStore,
        ],
      },
    ];
  },
  webpack: (config) => {
    config.resolve.fallback = {
      ...config.resolve.fallback,
      fs: false,
      net: false,
      tls: false,
    };
    return config;
  },
};

export default nextConfig;
