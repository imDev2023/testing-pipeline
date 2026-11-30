"use client";

// The market page's tabs (#263, the approved mock-up; WAI-ARIA's tabs pattern), in the look of the card
// system's tabs (../Tabs, #264), which these extend with anchors, counts and live panels: one card under the
// chart whose tabs open Trades, Canary's checks, a product's panel, the facts, the explanation and the
// actions. Every panel stays on the page while another is open, so a live part (Trades, a product's
// reads) keeps its state and a server-rendered page holds every claim. The address's anchor opens the
// tab it names or the tab holding the part it names (the guide's link to What Canary saw, #245), and
// opening a tab writes its anchor into the address without moving the page, so a tab can be linked.
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { formatInteger } from "@/format";
import shared from "../Tabs.module.css";
import styles from "./MarketTabs.module.css";

export type MarketTab = {
  /** The tab's anchor, its panel's id. */
  id: string;
  label: string;
  /** A count beside the name: the trades, the checks. */
  count?: number | null;
  /** Anchors of parts inside the panel, whose links open this tab. */
  anchors?: readonly string[];
  /** Whether the panel's own heading is said only to screen readers, the tab already naming it. */
  untitled?: boolean;
  panel: ReactNode;
};

/** The tab the address's anchor opens: the one it names, or the one holding the part it names; null for any other. */
export function tabForHash(tabs: readonly MarketTab[], hash: string): string | null {
  const anchor = hash.replace(/^#/, "");
  if (!anchor) return null;
  return tabs.find((t) => t.id === anchor || t.anchors?.includes(anchor))?.id ?? null;
}

export function MarketTabs({ label, tabs }: { label: string; tabs: readonly MarketTab[] }) {
  const ids = useId();
  const [open, setOpen] = useState(tabs[0]!.id);
  const list = useRef<HTMLDivElement>(null);

  // The address's anchor, on arrival and whenever it changes (a link on the page, Back); never on a
  // re-render, which a live trade causes, so the page never moves under the reader. The tabs are read
  // through a ref, since the page draws a new list on every render.
  const latest = useRef(tabs);
  useEffect(() => {
    latest.current = tabs;
  });
  useEffect(() => {
    const follow = () => {
      const target = tabForHash(latest.current, window.location.hash);
      if (!target) return;
      setOpen(target);
      // A tab's own anchor brings the tabs into view; a part's anchor (the card's link to every check)
      // brings that part into view once its panel is shown, the frame after the tab opens. On arrival the
      // part's own ScrollWhenTargeted holds it in view while the parts above it load.
      const anchor = window.location.hash.slice(1);
      if (anchor === target) list.current?.scrollIntoView({ block: "start", behavior: "instant" });
      else requestAnimationFrame(() => document.getElementById(anchor)?.scrollIntoView({ block: "start", behavior: "instant" }));
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);

  const choose = (id: string, focus = false) => {
    setOpen(id);
    window.history.replaceState(window.history.state, "", `#${id}`);
    if (focus) document.getElementById(`${ids}-${id}`)?.focus();
  };

  // Arrow keys move along the tabs, Home and End to either end, as the pattern has it.
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const at = tabs.findIndex((t) => t.id === open);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    choose(tabs[(to + tabs.length) % tabs.length]!.id, true);
  };

  return (
    <section className={styles.card} aria-label={label}>
      <div ref={list} className={`${shared.row} ${styles.list}`} role="tablist" aria-label={label}>
        {tabs.map((t) => (
          <button
            key={t.id}
            id={`${ids}-${t.id}`}
            type="button"
            role="tab"
            aria-selected={t.id === open}
            aria-controls={t.id}
            tabIndex={t.id === open ? 0 : -1}
            className={`${shared.tab} ${styles.tab}`}
            onClick={() => choose(t.id)}
            onKeyDown={onKeyDown}
          >
            {t.label}
            {/* A space before the count, so the tab's name reads "Trades 132". */}
            {t.count !== undefined && t.count !== null && (
              <>
                {" "}
                <span className={styles.count}>{formatInteger(t.count)}</span>
              </>
            )}
            {/* The open tab's mark, the accent along its foot, as every card's tabs have it (#264, PIPESCOPE-67). */}
            {t.id === open && <span className={shared.underline} aria-hidden="true" data-accent="" />}
          </button>
        ))}
      </div>
      {tabs.map((t) => (
        <div key={t.id} id={t.id} role="tabpanel" aria-labelledby={`${ids}-${t.id}`} hidden={t.id !== open} className={`${styles.panel} ${t.untitled ? styles.untitled : ""}`}>
          {t.panel}
        </div>
      ))}
    </section>
  );
}
