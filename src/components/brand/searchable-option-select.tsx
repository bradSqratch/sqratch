"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { fetchJson, getErrorMessage } from "@/components/experience/client-utils";
import { useLatestRequest } from "@/hooks/use-latest-request";

export type PickedOption = { id: string; name: string };
type OptionItem = PickedOption & { detail: string | null };
type OptionsPage = { items: OptionItem[]; nextCursor: string | null };

/**
 * Next highlighted option index for a listbox key press, or null when the key
 * is not a navigation key. -1 means no option is highlighted yet.
 */
export function nextActiveOptionIndex(current: number, key: string, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case "ArrowDown":
      return current < 0 ? 0 : Math.min(current + 1, count - 1);
    case "ArrowUp":
      return current < 0 ? count - 1 : Math.max(current - 1, 0);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/**
 * A filter choice that searches the server instead of listing everything, so
 * a brand with thousands of batches or campaigns can still find any of them.
 * Results arrive a page at a time; "Load more" follows the server cursor.
 */
export function SearchableOptionSelect({
  label,
  type,
  value,
  onChange,
  allLabel,
  params,
  includeAll = true,
}: {
  label: string;
  type: "batches" | "campaigns";
  value: PickedOption | null;
  onChange: (option: PickedOption | null) => void;
  allLabel: string;
  /** Extra query parameters, for example the archived view or a campaign scope. */
  params?: Record<string, string | null | undefined>;
  includeAll?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<OptionItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const beginRequest = useLatestRequest();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const listId = useId();
  const paramsKey = JSON.stringify(params ?? {});
  // "All" (null) is the first option when shown; the rest follow the loaded items.
  const options: Array<PickedOption | null> = [
    ...(includeAll ? [null] : []),
    ...items.map((item) => ({ id: item.id, name: item.name })),
  ];
  const active = activeIndex < options.length ? activeIndex : -1;
  const optionId = (index: number) => `${listId}-option-${index}`;

  const load = useCallback(
    async (cursor: string | null) => {
      const request = beginRequest();
      setLoading(true);
      setError(null);
      try {
        const search = new URLSearchParams({ type, limit: "25" });
        if (query.trim()) search.set("q", query.trim());
        if (cursor) search.set("cursor", cursor);
        for (const [key, entry] of Object.entries(JSON.parse(paramsKey) as Record<string, string | null | undefined>)) {
          if (entry) search.set(key, entry);
        }
        const page = await fetchJson<OptionsPage>(`/api/brand/qr-batches/options?${search.toString()}`, { signal: request.signal });
        if (!request.isCurrent()) return;
        setItems((current) => (cursor ? [...current, ...page.items] : page.items));
        setNextCursor(page.nextCursor);
      } catch (loadError) {
        if (request.isCurrent()) setError(getErrorMessage(loadError, "Could not load options."));
      } finally {
        if (request.isCurrent()) setLoading(false);
      }
    },
    [beginRequest, type, query, paramsKey],
  );

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => void load(null), query ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [open, load, query]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("touchstart", onPointerDown as unknown as EventListener);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("touchstart", onPointerDown as unknown as EventListener);
    };
  }, [open]);

  useEffect(() => {
    if (active < 0) return;
    document.getElementById(`${listId}-option-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, listId]);

  function close() {
    setOpen(false);
    setActiveIndex(-1);
    triggerRef.current?.focus();
  }

  function choose(option: PickedOption | null) {
    onChange(option);
    setQuery("");
    close();
  }

  return (
    <div ref={rootRef} className="relative flex w-full min-w-0 items-center gap-3 text-sm text-copy-70 sm:w-auto">
      <span id={`${listId}-label`} className="shrink-0">{label}</span>
      <button
        type="button"
        ref={triggerRef}
        aria-expanded={open}
        aria-labelledby={`${listId}-label`}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key === "Escape") close();
        }}
        className="relative h-9 min-w-0 flex-1 truncate rounded-lg sm:min-w-[220px] sm:max-w-[280px] sm:flex-none border border-edge/15 bg-inset/20 pl-3 pr-9 text-left text-sm text-ink outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        {value ? value.name : allLabel}
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-copy-55"
        >
          <path d="m5 8 5 5 5-5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open ? (
        <div
          className="absolute left-0 top-11 z-30 w-full sm:w-[min(320px,calc(100vw-2rem))] rounded-xl border border-edge/20 bg-card p-3 shadow-xl dark:bg-[#050814]"
          role="group"
          aria-label={`${label} choices`}
          onKeyDown={(event) => {
            if (event.key === "Escape") close();
          }}
        >
          <input
            autoFocus
            type="search"
            role="combobox"
            aria-label={`Search ${label.toLowerCase()}`}
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={active >= 0 ? optionId(active) : undefined}
            placeholder={`Search ${label.toLowerCase()}...`}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(-1);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                if (active < 0) return;
                event.preventDefault();
                choose(options[active]);
                return;
              }
              const next = nextActiveOptionIndex(active, event.key, options.length);
              if (next === null) return;
              event.preventDefault();
              setActiveIndex(next);
            }}
            className="mb-2 h-9 w-full rounded-lg border border-edge/10 bg-inset/20 px-3 text-sm text-ink"
          />
          <ul id={listId} role="listbox" aria-label={`${label} options`} className="max-h-60 overflow-y-auto">
            {options.map((option, index) => {
              const selected = option ? value?.id === option.id : !value;
              const item = option ? items[index - (includeAll ? 1 : 0)] : null;
              return (
                <li
                  key={option ? option.id : "__all"}
                  id={optionId(index)}
                  role="option"
                  aria-selected={selected}
                  onClick={() => choose(option)}
                  onMouseEnter={() => setActiveIndex(index)}
                  className={`cursor-pointer rounded-md px-2 py-1.5 text-left text-sm text-ink ${active === index ? "bg-glass-10" : "hover:bg-glass-10"}`}
                >
                  {item ? (
                    <>
                      <span className="block truncate">{item.name}</span>
                      {item.detail ? <span className="block truncate text-xs text-copy-55">{item.detail}</span> : null}
                    </>
                  ) : (
                    allLabel
                  )}
                </li>
              );
            })}
          </ul>
          {loading ? <p className="px-2 py-1 text-xs text-copy-60">Loading...</p> : null}
          {!loading && !error && items.length === 0 ? <p className="px-2 py-1 text-xs text-copy-60">No matches.</p> : null}
          {error ? (
            <p role="alert" className="px-2 py-1 text-xs text-red-700 dark:text-red-300">
              {error}{" "}
              <button type="button" className="underline" onClick={() => void load(null)}>
                Retry
              </button>
            </p>
          ) : null}
          {nextCursor && !loading ? (
            <button type="button" onClick={() => void load(nextCursor)} className="mt-1 w-full rounded-md px-2 py-1.5 text-left text-xs text-copy-70 underline">
              Load more
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
