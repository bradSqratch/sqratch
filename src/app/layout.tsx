import type { Metadata } from "next";
import { PrivacyAnalytics } from "@/components/PrivacyAnalytics";
import "./globals.css";
import AuthProvider from "@/context/AuthProvider";
import GoogleAnalytics from "@/components/GoogleAnalytics";
import { Suspense } from "react";
import { ThemeProvider } from "@/components/theme-provider";
import {
  geistMono,
  geistMonoExt,
  geistSans,
  geistSansExt,
  lexendGiga,
  lexendGigaExt,
  montserrat,
  montserratExt,
} from "./fonts";

const fontVariables = [
  geistSans,
  geistSansExt,
  geistMono,
  geistMonoExt,
  lexendGiga,
  lexendGigaExt,
  montserrat,
  montserratExt,
]
  .map((font) => font.variable)
  .join(" ");

export const metadata: Metadata = {
  title: {
    default: "SQRATCH",
    template: "%s — SQRATCH",
  },
  description:
    "SQRATCH empowers brands and builders to create private, real-person communities.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {

  const isProd = process.env.NODE_ENV === "production";

  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${fontVariables} font-sans antialiased app-bg`}
      >
        <ThemeProvider>
          <AuthProvider>
            {isProd && (
              <Suspense fallback={null}>
                <GoogleAnalytics />
              </Suspense>
            )}
            {children}
            <Suspense fallback={null}><PrivacyAnalytics /></Suspense>
          </AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
