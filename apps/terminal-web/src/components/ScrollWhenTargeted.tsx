"use client";

import { useEffect } from "react";
import { TARGETED_PART_SETTLE_MS } from "@/config";

/**
 * Rendered inside the part whose id is `anchor`: brings it into view when the page's address names
 * that anchor, for a part drawn only after a read of its own lands, when the browser has already
 * looked for the anchor and not found it (#245: a link straight to a market page's What Canary saw). It jumps rather than glides, since a
 * long smooth scroll stops short on phones, and holds the part at the top while the parts above it
 * finish loading and grow, until the reader scrolls (by any means, the scrollbar too), presses a key
 * or touches the page.
 */
export function ScrollWhenTargeted({ anchor }: { anchor: string }) {
  useEffect(() => {
    const element = document.getElementById(anchor);
    // Compared as written, not decoded: an anchor is plain ASCII, and decoding a mangled address would throw.
    if (!element || window.location.hash !== `#${anchor}`) return;
    return holdInView(element);
  }, [anchor]);
  return null;
}

/**
 * Brings `element` to the top of the window at once and holds it there while the page around it grows,
 * as parts above it or inside it finish loading, until the reader scrolls (by any means, the scrollbar
 * too), presses a key or touches the page, or for TARGETED_PART_SETTLE_MS; returns what stops it early.
 * Used for a targeted part (above) and for Create market's chosen form (#401).
 */
export function holdInView(element: HTMLElement): () => void {
  // Where this last put the page: any other position is the reader's, as when they drag the scrollbar.
  let placed = window.scrollY;
  const bring = () => {
    element.scrollIntoView({ block: "start", behavior: "instant" });
    placed = window.scrollY;
  };
  const scrolled = () => {
    if (Math.abs(window.scrollY - placed) > 1) stop();
  };
  const stop = () => {
    resized.disconnect();
    clearTimeout(timer);
    window.removeEventListener("scroll", scrolled);
    for (const type of READER_EVENTS) window.removeEventListener(type, stop);
  };
  const resized = new ResizeObserver(bring);
  const timer = setTimeout(stop, TARGETED_PART_SETTLE_MS);
  bring();
  resized.observe(document.body);
  window.addEventListener("scroll", scrolled, { passive: true });
  for (const type of READER_EVENTS) window.addEventListener(type, stop, { passive: true });
  return stop;
}

/** What says the reader has taken over the page's scrolling, besides a scroll this component did not make. */
const READER_EVENTS = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
