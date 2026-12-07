// src/app/contact/page.tsx
"use client";

import React from "react";
import { motion } from "framer-motion";
import CommonNavbar from "@/components/commonNavbar";
import SiteFooter from "@/components/home/site-footer";
import { ContactBlock } from "@/components/contact/contact-block";

export default function ContactPage() {
  return (
    <div className="relative min-h-screen bg-page text-ink overflow-hidden">
      {/* Background vibe (similar language to homepage) */}
      <div className="pointer-events-none absolute inset-0">
        {/* base gradient */}
        <div className="absolute inset-0 bg-[radial-gradient(1200px_600px_at_50%_0%,rgba(var(--glow-primary-rgb),0.28),rgba(var(--scene-rgb),0)_70%)]" />
        {/* deeper fade */}
        <div className="absolute inset-0 bg-[radial-gradient(900px_500px_at_15%_25%,rgba(var(--glow-secondary-rgb),0.20),rgba(var(--scene-rgb),0)_60%)]" />
        <div className="absolute inset-0 bg-[radial-gradient(900px_500px_at_85%_30%,rgba(var(--glow-tertiary-rgb),0.18),rgba(var(--scene-rgb),0)_60%)]" />
        {/* bottom fade into #020121 */}
        <div className="absolute inset-x-0 bottom-0 h-64 bg-linear-to-b from-transparent to-section" />
      </div>

      {/* Navbar */}
      <CommonNavbar />

      {/* Content */}
      <main className="relative z-10 mx-auto flex min-h-screen max-w-6xl flex-col items-center justify-center px-6 pt-28 pb-16 sm:pt-32">
        {/* Top pill */}
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: "easeOut" }}
          className="flex items-center justify-center rounded-full border border-edge/20 bg-glass-5 px-6 py-1 text-center text-[14px] leading-[150%] font-normal text-ink backdrop-blur-md shadow-[0_8px_28px_rgba(72,57,34,0.06)] dark:shadow-[0_10px_40px_rgba(15,23,42,0.7)]"
        >
          Press & Address
        </motion.div>

        {/* Headline */}
        <motion.h1
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, ease: "easeOut", delay: 0.05 }}
          className="
            mt-10 w-full text-center
            text-[40px] sm:text-[56px] lg:text-[64px]
            font-bold leading-[105%] tracking-[-0.03em]
            bg-[image:var(--heading-gradient)]
            bg-clip-text text-transparent
            drop-shadow-[0_0_12px_rgba(236,236,236,0.50)]
          "
        >
          Contact SQRATCH
        </motion.h1>

        <motion.p
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.5, ease: "easeOut", delay: 0.12 }}
          className="mt-3 max-w-3xl text-center text-[16px] sm:text-[18px] leading-[160%] text-copy-75"
        >
          For product help, account access, Shopify app questions, or press
          inquiries, use the contacts below.
        </motion.p>

        {/* Glass card */}
        <motion.div
          initial={{ opacity: 0, y: 16, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.55, ease: "easeOut", delay: 0.18 }}
          className="
            mt-10 w-full max-w-4xl
            rounded-[28px]
            border border-edge/15
            bg-glass-6
            backdrop-blur-xl
            shadow-[0_8px_28px_rgba(72,57,34,0.06)] dark:shadow-[0_30px_90px_rgba(0,0,0,0.55)]
            overflow-hidden
          "
        >
          {/* subtle inner border glow */}
          <div className="pointer-events-none absolute inset-0 rounded-[28px] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]" />

          <div className="p-6 sm:p-10">
            <ContactBlock />
          </div>
        </motion.div>
      </main>

      <div className="relative z-10">
        <SiteFooter />
      </div>
    </div>
  );
}
