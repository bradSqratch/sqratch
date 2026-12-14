"use client";

import { useId } from "react";
import { conversionDateBasisNote, fallbackOrdersNote } from "@/lib/commerce/analytics-labels";
import type { OrderDateBasis } from "@/lib/commerce/order-date-basis";

/** Chooses which date places an order in the reporting period. */
export function DateBasisSelect({
  value,
  onChange,
  className = "mt-3",
}: {
  value: OrderDateBasis;
  onChange: (next: OrderDateBasis) => void;
  className?: string;
}) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className={`flex flex-col gap-1.5 text-xs font-medium text-copy-70 sm:flex-row sm:items-center sm:gap-2.5 ${className}`}
    >
      <span className="shrink-0">Order date</span>
      <div className="relative w-full sm:w-auto">
        <select
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value as OrderDateBasis)}
          className="block h-9 w-full appearance-none rounded-lg border border-edge/15 bg-inset/20 pl-3 pr-9 text-sm font-normal text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 sm:min-w-[280px]"
        >
          <option value="provider">Date the store recorded (recommended)</option>
          <option value="ingested">Date SQRATCH received the order</option>
        </select>
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-copy-55"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </div>
    </label>
  );
}

/** States the basis in effect, and how many orders could not use the store's date. */
export function DateBasisNotes({ basis, fallbackOrderCount }: { basis: OrderDateBasis; fallbackOrderCount: number }) {
  return (
    <>
      <p className="mt-2 text-xs text-copy-45">{conversionDateBasisNote(basis)}</p>
      {basis === "provider" && fallbackOrderCount > 0 ? (
        <p role="status" className="mt-1 text-xs text-amber-700 dark:text-amber-200">
          {fallbackOrdersNote(fallbackOrderCount)}
        </p>
      ) : null}
    </>
  );
}
