"use client";

import { useEffect } from "react";
import { TARGETED_PART_SETTLE_MS } from "@/config";

/**
 * Rendered inside the part whose id is `anchor`: brings it into view when the page's address names
 * that anchor, for a part drawn only after a read of its own lands, when the browser has already
 * looked for the anchor and not found it (#245: a link straight to a market page's What Canary saw). It jumps rather than glides, since a
 * long smooth scroll stops short on phones, and holds the part at the top while the parts above it
 * finish loading and grow, until the reader scrolls, presses a key or touches the page.
 */
export function ScrollWhenTargeted({ anchor }: { anchor: string }) {
  useEffect(() => {
    const element = document.getElementById(anchor);
    if (!element || decodeURIComponent(window.location.hash.slice(1)) !== anchor) return;
    const bring = () => element.scrollIntoView({ block: "start", behavior: "instant" });
    bring();
    const resized = new ResizeObserver(bring);
    resized.observe(document.body);
    const stop = () => {
      resized.disconnect();
      clearTimeout(timer);
      for (const type of READER_EVENTS) window.removeEventListener(type, stop);
    };
    const timer = setTimeout(stop, TARGETED_PART_SETTLE_MS);
    for (const type of READER_EVENTS) window.addEventListener(type, stop, { passive: true });
    return stop;
  }, [anchor]);
  return null;
}

/** What says the reader has taken over the page's scrolling. */
const READER_EVENTS = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
