"use client";

import { useState, type ReactNode } from "react";
import { Check, Copy, LifeBuoy, Mail, MapPin, Newspaper } from "lucide-react";

// Single source of truth for SQRATCH contact details, shared by /contact and
// /support. Each page supplies its own surrounding copy through props.
export const CONTACT_DETAILS = {
  company: "Sqratch Inc.",
  addressLine1: "280 Albert Street, Suite 706",
  addressLine2: "Ottawa ON K1P 5P3",
  pressEmail: "press@sqratch.com",
  supportEmail: "support@sqratch.com",
} as const;

type CopyKey = "support" | "press" | "address";

const focusRingClass =
  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";
const cardClass = "rounded-[20px] border border-edge/15 bg-inset/25 p-6";
const iconTileClass =
  "grid h-10 w-10 place-items-center rounded-xl bg-glass-5 ring-1 ring-edge/10";
const eyebrowClass = "text-[14px] uppercase tracking-[0.25em] text-copy-75";
const emailRowClass =
  "mt-4 flex items-center justify-between gap-3 rounded-2xl border border-edge/10 bg-inset/30 px-4 py-3";
const emailLinkClass =
  `min-w-0 truncate rounded-sm text-[15px] font-medium text-ink underline decoration-edge/30 underline-offset-4 hover:decoration-ink sm:text-[16px] ${focusRingClass}`;
const pillButtonClass =
  `shrink-0 inline-flex items-center gap-2 rounded-full border border-edge/15 bg-glass-5 px-3 py-1.5 text-[13px] text-copy-90 hover:bg-glass-10 transition ${focusRingClass}`;
const primaryLinkClass =
  `inline-flex w-full items-center justify-center gap-2 rounded-full border border-edge bg-primary text-primary-foreground px-5 py-3 text-[15px] font-medium hover:scale-[1.01] active:scale-[0.99] transition ${focusRingClass}`;

export function ContactBlock({
  supportNote,
  pressNote,
  extra,
}: {
  /** Page-specific copy shown under the support email. */
  supportNote?: ReactNode;
  /** Page-specific copy shown under the press email. */
  pressNote?: ReactNode;
  /** Page-specific cards appended after the shared ones (e.g. legal links). */
  extra?: ReactNode;
}) {
  const [copied, setCopied] = useState<CopyKey | null>(null);
  const { company, addressLine1, addressLine2, pressEmail, supportEmail } =
    CONTACT_DETAILS;

  const copyToClipboard = async (text: string, which: CopyKey) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      window.setTimeout(() => setCopied(null), 1200);
    } catch {
      // Clipboard blocked: nothing to do.
    }
  };

  const copyLabel = (which: CopyKey, idle: string) =>
    copied === which ? (
      <>
        <Check className="h-4 w-4" /> Copied
      </>
    ) : (
      <>
        <Copy className="h-4 w-4" /> {idle}
      </>
    );

  const fullAddress = `${company}\n${addressLine1}\n${addressLine2}`;

  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
      <div className={`${cardClass} border-t-2 border-t-primary/60`}>
        <div className="flex items-center gap-3">
          <div className={iconTileClass}>
            <LifeBuoy className="h-5 w-5 text-copy-90" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className={eyebrowClass}>Support</p>
            <h2 className="text-[20px] font-semibold text-ink">
              Product help
            </h2>
          </div>
        </div>
        <div className={emailRowClass}>
          <a href={`mailto:${supportEmail}`} className={emailLinkClass}>
            {supportEmail}
          </a>
          <button
            type="button"
            onClick={() => copyToClipboard(supportEmail, "support")}
            className={pillButtonClass}
          >
            {copyLabel("support", "Copy")}
          </button>
        </div>
        {supportNote ? (
          <p className="mt-3 text-[15px] leading-7 text-copy-75">{supportNote}</p>
        ) : null}
        <div className="mt-5">
          <a
            href={`mailto:${supportEmail}?subject=${encodeURIComponent(
              "Support inquiry — SQRATCH",
            )}`}
            className={primaryLinkClass}
          >
            Email Support <Mail className="h-4 w-4" />
          </a>
        </div>
      </div>

      <div className={cardClass}>
        <div className="flex items-center gap-3">
          <div className={iconTileClass}>
            <Newspaper className="h-5 w-5 text-copy-90" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <p className={eyebrowClass}>Press</p>
            <h2 className="text-[20px] font-semibold text-ink">
              Press and media
            </h2>
          </div>
        </div>
        <div className={emailRowClass}>
          <a href={`mailto:${pressEmail}`} className={emailLinkClass}>
            {pressEmail}
          </a>
          <button
            type="button"
            onClick={() => copyToClipboard(pressEmail, "press")}
            className={pillButtonClass}
          >
            {copyLabel("press", "Copy")}
          </button>
        </div>
        {pressNote ? (
          <p className="mt-3 text-[15px] leading-7 text-copy-75">{pressNote}</p>
        ) : null}
        <div className="mt-5">
          <a
            href={`mailto:${pressEmail}?subject=${encodeURIComponent(
              "Press inquiry — SQRATCH",
            )}`}
            className={primaryLinkClass}
          >
            Email Press <Mail className="h-4 w-4" />
          </a>
        </div>
      </div>

      <div className="rounded-[24px] border border-edge/10 bg-inset/25 p-6 md:col-span-2">
        <div className="grid gap-5 md:grid-cols-[1fr_auto] md:items-center">
          <div className="flex items-start gap-4">
            <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-glass-5 ring-1 ring-edge/10">
              <MapPin className="h-5 w-5 text-purple-700 dark:text-purple-200" />
            </div>
            <div>
              <p className={eyebrowClass}>Office</p>
              <h2 className="mt-1 text-[24px] font-semibold tracking-[-0.02em] text-ink">
                {company}
              </h2>
              <p className="mt-2 text-[17px] leading-relaxed text-copy-75">
                {addressLine1}
                <br />
                {addressLine2}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-3 md:justify-end">
            <button
              type="button"
              onClick={() => copyToClipboard(fullAddress, "address")}
              className={`inline-flex items-center gap-2 rounded-full border border-edge/15 bg-glass-5 px-4 py-2 text-[14px] text-copy-90 hover:bg-glass-10 transition ${focusRingClass}`}
            >
              {copyLabel("address", "Copy address")}
            </button>
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                `${addressLine1}, ${addressLine2}`,
              )}`}
              target="_blank"
              rel="noreferrer"
              className={`inline-flex items-center justify-center rounded-full border border-edge/15 bg-glass-5 px-4 py-2 text-[14px] text-copy-90 hover:bg-glass-10 transition ${focusRingClass}`}
            >
              Open in Maps
            </a>
          </div>
        </div>
      </div>

      {extra}
    </div>
  );
}
