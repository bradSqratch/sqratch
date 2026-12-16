"use client";

import React, { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/**
 * Password field with a labelled show/hide toggle. Visibility is local state.
 * Callers that keep the field mounted across submits can change the optional
 * `hideSignal` to hide the password again without remounting (and so without
 * losing focus).
 */
export function PasswordInput({
  className,
  hideSignal,
  ...props
}: Omit<React.ComponentProps<typeof Input>, "type"> & { hideSignal?: number }) {
  const [visible, setVisible] = useState(false);
  const [seenHideSignal, setSeenHideSignal] = useState(hideSignal);
  if (seenHideSignal !== hideSignal) {
    setSeenHideSignal(hideSignal);
    setVisible(false);
  }

  return (
    <div className="relative">
      <Input
        type={visible ? "text" : "password"}
        className={cn("pr-10", className)}
        {...props}
      />
      <button
        type="button"
        onClick={() => setVisible((prev) => !prev)}
        aria-label={visible ? "Hide password" : "Show password"}
        aria-pressed={visible}
        disabled={props.disabled}
        className="absolute inset-y-0 right-0 flex items-center rounded-r-2xl px-3 text-copy-65 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 cursor-pointer"
      >
        {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}
