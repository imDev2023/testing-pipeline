"use client";

// Tabs (#264, the card system of #261): the parts of a card, one shown at a time under a row of tabs,
// as WAI-ARIA's tabs pattern has them: the arrow keys, Home and End move between the tabs, and only the
// chosen tab is in the page's tab order. Every part is in the page as it loads, the first shown, so
// what the server sent holds all of the card's words. The row scrolls in its own frame on a phone.
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import styles from "./Tabs.module.css";

export type Tab = { key: string; title: string; content: ReactNode };

export function Tabs({ tabs, label }: { tabs: readonly Tab[]; label: string }) {
  const [chosen, setChosen] = useState(0);
  const id = useId();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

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
      <div className={styles.row} role="tablist" aria-label={label} onKeyDown={onKeyDown}>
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
