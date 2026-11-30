"use client";

// Tabs (#264, the card system of #261): the parts of a card, one shown at a time under a row of tabs,
// as WAI-ARIA's tabs pattern has them: the arrow keys, Home and End move between the tabs, and only the
// chosen tab is in the page's tab order. Every part is in the page as it loads, the first shown, so
// what the server sent holds all of the card's words. A row wider than its card scrolls in its own frame,
// fading at whichever edge has more tabs beyond it, so a tab cut at the edge reads as more to come (#264's
// newcomer test).
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import styles from "./Tabs.module.css";

export type Tab = { key: string; title: string; content: ReactNode };

export function Tabs({ tabs, label }: { tabs: readonly Tab[]; label: string }) {
  const [chosen, setChosen] = useState(0);
  const id = useId();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const row = useRef<HTMLDivElement | null>(null);
  const [more, setMore] = useState<{ before: boolean; after: boolean }>({ before: false, after: false });

  // Which edges of the row have tabs beyond them, read again as it scrolls or changes size.
  const measure = useCallback(() => {
    const el = row.current;
    if (!el) return;
    const before = el.scrollLeft > 1;
    const after = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setMore((was) => (was.before === before && was.after === after ? was : { before, after }));
  }, []);
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);

  function choose(i: number) {
    setChosen(i);
    const button = buttons.current[i];
    button?.focus();
    button?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function onKeyDown(e: KeyboardEvent) {
    const last = tabs.length - 1;
    const to = e.key === "ArrowRight" ? (chosen === last ? 0 : chosen + 1) : e.key === "ArrowLeft" ? (chosen === 0 ? last : chosen - 1) : e.key === "Home" ? 0 : e.key === "End" ? last : null;
    if (to === null) return;
    e.preventDefault();
    choose(to);
  }

  return (
    <div className={styles.tabs}>
      <div
        ref={row}
        className={styles.row}
        role="tablist"
        aria-label={label}
        onKeyDown={onKeyDown}
        onScroll={measure}
        data-more-before={more.before || undefined}
        data-more-after={more.after || undefined}
      >
        {tabs.map((tab, i) => (
          <button
            key={tab.key}
            ref={(el) => {
              buttons.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${id}-tab-${tab.key}`}
            aria-selected={i === chosen}
            aria-controls={`${id}-panel-${tab.key}`}
            tabIndex={i === chosen ? 0 : -1}
            className={styles.tab}
            onClick={() => choose(i)}
          >
            {tab.title}
            {i === chosen && <span className={styles.underline} aria-hidden="true" data-accent="" />}
          </button>
        ))}
      </div>
      {tabs.map((tab, i) => (
        <div key={tab.key} role="tabpanel" id={`${id}-panel-${tab.key}`} aria-labelledby={`${id}-tab-${tab.key}`} hidden={i !== chosen} className={styles.panel}>
          {tab.content}
        </div>
      ))}
    </div>
  );
}
