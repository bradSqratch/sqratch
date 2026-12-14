"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createObjectUrlSlot, type ObjectUrlSlot } from "@/lib/object-url-slot";

/**
 * One object-URL preview per call. Setting a new file revokes only this
 * hook's previous URL; the URL is revoked on unmount.
 */
export function useObjectUrlPreview(): [string | null, (file: File | null) => void] {
  const slotRef = useRef<ObjectUrlSlot | null>(null);
  if (slotRef.current === null) {
    slotRef.current = createObjectUrlSlot({
      create: (file) => URL.createObjectURL(file),
      revoke: (url) => URL.revokeObjectURL(url),
    });
  }

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  const setFile = useCallback((file: File | null) => {
    const slot = slotRef.current;
    if (!slot) return;
    if (file) {
      slot.set(file);
    } else {
      slot.clear();
    }
    setPreviewUrl(slot.current());
  }, []);

  useEffect(() => {
    return () => {
      slotRef.current?.dispose();
    };
  }, []);

  return [previewUrl, setFile];
}
