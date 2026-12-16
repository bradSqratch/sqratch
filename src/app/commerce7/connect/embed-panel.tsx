import type { ReactNode } from "react";

/**
 * Presentation for the Commerce7 Admin App Extension page (/commerce7/connect).
 *
 * Server components only — no client JavaScript is needed to render or size
 * this page, and nothing here sees an account token or a connection secret.
 *
 * WHY THE SCRIPT IS A PLAIN <script async> AND NOT next/script
 * Commerce7's loader (v2/commerce7.js) is, in full:
 *     window.onload = loadScript;   // loadScript() injects iframe.js + c7.js
 * It only works if it runs BEFORE the window `load` event. `next/script` with
 * strategy="afterInteractive" injects the tag after hydration, which in
 * practice is after `load` has already fired: `onload` is then assigned too
 * late, iframe.js is never requested, the host never receives a size and the
 * iframe stays at the browser default of 150px (with scrolling disabled by the
 * host). A parser-inserted async script delays `load` until it has run, so the
 * hook is always in place, and a slow or failed script cannot break the page.
 *
 * Sizing remains Commerce7's job (their iframe-resizer measures
 * body.offsetHeight). This page only has to (a) give that measurement an
 * honest, content-driven body and (b) stay usable at 150px when it is not
 * applied, which is why the layout is compact and puts the action first.
 */
const COMMERCE7_FRAME_SCRIPT =
  "https://dev-center.platform.commerce7.com/v2/commerce7.js";

/**
 * The root layout gives <body> `min-height: 100vh`. Inside an auto-sizing
 * iframe that makes the body as tall as the frame, so the frame could grow but
 * never shrink back to its content. This page opts out for itself only.
 */
const BODY_SIZING_OVERRIDE = "html body.app-bg{min-height:0!important}";

export type PanelTone = "neutral" | "error" | "success" | "warning";

const toneBorder: Record<PanelTone, string> = {
  neutral: "border-border",
  error: "border-destructive/60",
  warning: "border-amber-500/60",
  success: "border-emerald-600/60",
};

export function EmbeddedFrame({ children }: { children: ReactNode }) {
  return (
    <>
      <script async src={COMMERCE7_FRAME_SCRIPT} />
      <style>{BODY_SIZING_OVERRIDE}</style>
      <main className="w-full max-w-3xl p-2 sm:p-3">{children}</main>
    </>
  );
}

export function Panel({
  tone = "neutral",
  live,
  children,
}: {
  tone?: PanelTone;
  /** "alert" for failures the merchant must notice, "status" for a result. */
  live?: "alert" | "status";
  children: ReactNode;
}) {
  return (
    <section
      role={live}
      className={`rounded-lg border bg-card p-3 text-card-foreground sm:p-4 ${toneBorder[tone]}`}
    >
      {children}
    </section>
  );
}

/**
 * Heading and details, with an optional primary action.
 *
 * With an action, wide frames get two columns: the content on the left and the
 * action centred in the whole right-hand column. Narrow frames stack, and the
 * DOM order (heading, action, details) keeps the action above the long text.
 */
export function PanelLayout({
  title,
  subtitle,
  action,
  indicator,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  action?: ReactNode;
  indicator?: ReactNode;
  children?: ReactNode;
}) {
  const heading = (
    <>
      <h1 className="flex items-center gap-2 text-base font-semibold leading-tight">
        {indicator}
        <span className="min-w-0 break-words">{title}</span>
      </h1>
      {subtitle ? (
        <p className="mt-0.5 break-words text-sm text-muted-foreground">
          {subtitle}
        </p>
      ) : null}
    </>
  );

  if (!action) {
    return (
      <>
        {heading}
        {children}
      </>
    );
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(12rem,30%)] sm:gap-x-6 md:gap-x-8">
      <div className="min-w-0 sm:col-start-1">{heading}</div>
      <div className="mt-3 flex items-center justify-center sm:col-start-2 sm:row-span-2 sm:row-start-1 sm:mt-0">
        {action}
      </div>
      <div className="min-w-0 sm:col-start-1">{children}</div>
    </div>
  );
}

const actionClass =
  "inline-flex min-h-11 w-full shrink-0 items-center justify-center rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground no-underline hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:w-auto";

/** A link that opens a TOP-LEVEL tab. Always noopener/noreferrer: the href may carry a one-time token. */
export function NewTabAction({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={actionClass}
    >
      {children}
    </a>
  );
}

export function SuccessDot() {
  return (
    <span
      aria-hidden="true"
      className="inline-block size-2.5 shrink-0 rounded-full bg-emerald-600"
    />
  );
}

export function Tenant({ children }: { children: ReactNode }) {
  return (
    <strong className="break-all font-semibold text-foreground">
      {children}
    </strong>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return (
    <p className="mt-2 break-words text-sm text-muted-foreground">{children}</p>
  );
}

export function Facts({
  items,
}: {
  items: Array<{ label: string; value: ReactNode }>;
}) {
  return (
    <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
      {items.map((item) => (
        <div key={item.label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{item.label}</dt>
          <dd className="m-0 break-words font-semibold">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
