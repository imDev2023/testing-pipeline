"use client";

// A tip (#262): what a compact cell of a row stands for, said in full on hover and on focus, and on a
// tap where there is no pointer to hover with. The trigger is a button, so the keyboard reaches it and
// a screen reader reads the tip as its description; the tip opens in the top layer (a manual popover),
// so no table that scrolls sideways clips it, placed under its trigger, or over it where the window
// has no room below, and never past the window's sides. Escape closes it.
import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import styles from "./Tip.module.css";

/** How far a tip stands from its trigger and from the window's edges, in pixels. */
const GAP = 6;

export function Tip({ children, tip, label, className }: { children: ReactNode; tip: ReactNode; label?: string; className?: string }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const pinned = useRef(false);
  const pointer = useRef<string>("keyboard");

  useLayoutEffect(() => {
    const el = box.current;
    const at = trigger.current;
    if (!el || !at) return;
    if (!open) {
      if (el.matches(":popover-open")) el.hidePopover();
      return;
    }
    if (!el.matches(":popover-open")) el.showPopover();
    const place = () => {
      const t = at.getBoundingClientRect();
      const { width, height } = el.getBoundingClientRect();
      const below = t.bottom + GAP + height <= innerHeight - GAP;
      el.style.top = `${below ? t.bottom + GAP : Math.max(GAP, t.top - GAP - height)}px`;
      el.style.left = `${Math.min(Math.max(GAP, t.left), Math.max(GAP, innerWidth - GAP - width))}px`;
    };
    place();
    // A tip follows its trigger while the page or a table under it scrolls.
    addEventListener("scroll", place, true);
    addEventListener("resize", place);
    return () => {
      removeEventListener("scroll", place, true);
      removeEventListener("resize", place);
    };
  }, [open]);

  const show = useCallback(() => setOpen(true), []);
  const hide = useCallback(() => {
    if (!pinned.current) setOpen(false);
  }, []);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={[styles.trigger, className].filter(Boolean).join(" ")}
        aria-describedby={id}
        aria-expanded={open}
        data-tip-trigger=""
        aria-label={label}
        onPointerDown={(e) => (pointer.current = e.pointerType)}
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse") show();
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === "mouse") hide();
        }}
        // The keyboard's focus opens it; a tap's focus does not, since the tap that follows toggles it.
        onFocus={(e) => {
          if (e.currentTarget.matches(":focus-visible")) show();
        }}
        onBlur={() => {
          pinned.current = false;
          setOpen(false);
        }}
        // A mouse's click keeps the tip open after the pointer leaves, until the next click; a tap or
        // Enter opens and closes it.
        onClick={() => {
          if (pointer.current === "mouse") {
            pinned.current = !pinned.current;
            setOpen(true);
          } else {
            pinned.current = !open;
            setOpen(!open);
          }
          pointer.current = "keyboard";
        }}
        onKeyDown={(e) => {
          pointer.current = "keyboard";
          if (e.key !== "Escape" || !open) return;
          e.stopPropagation();
          pinned.current = false;
          setOpen(false);
        }}
      >
        {children}
      </button>
      <span ref={box} id={id} role="tooltip" popover="manual" className={styles.tip}>
        {tip}
      </span>
    </>
  );
}
