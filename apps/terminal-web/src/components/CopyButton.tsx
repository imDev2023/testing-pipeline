"use client";

import { useEffect, useRef, useState } from "react";

export type CopyWords = { copy: string; copied: string; failed: string };

const WORDS: CopyWords = { copy: "Copy", copied: "Copied", failed: "Could not copy" };

/** A button that copies `text` and says for a moment whether it could, in words a screen reader hears. */
export function CopyButton({ text, words = WORDS, className }: { text: string; words?: CopyWords; className?: string }) {
  const [outcome, setOutcome] = useState<"idle" | "copied" | "failed">("idle");
  const reset = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(reset.current), []);
  async function copy() {
    try {
      // The clipboard exists only in a secure context, and a browser may refuse it.
      await navigator.clipboard.writeText(text);
      setOutcome("copied");
    } catch {
      setOutcome("failed");
    }
    clearTimeout(reset.current);
    reset.current = setTimeout(() => setOutcome("idle"), 2000);
  }
  return (
    <button type="button" className={className} onClick={copy} aria-live="polite">
      {outcome === "copied" ? words.copied : outcome === "failed" ? words.failed : words.copy}
    </button>
  );
}
