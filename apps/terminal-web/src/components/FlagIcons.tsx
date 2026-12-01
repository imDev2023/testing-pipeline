// Trust flags as compact icons (#262): each of Pipeline's flags drawn as a small outlined glyph, one
// glyph to a family of flags (the program's upgrades, a build's checks, the metadata, a mint's
// authorities and extensions), never coloured, since a flag is a fact and no verdict (FlagList). The
// glyphs, at most FEED_FLAG_ICONS of them with the rest counted, are one focus stop, whose tip names every flag as Pipeline's SDK writes it with its fixed
// description, on hover, on focus and on a tap.
import type { ReactNode } from "react";
import type { FlagFact } from "terminal-api/contract";
import { FEED_FLAG_ICONS } from "@/config";
import styles from "./Flags.module.css";
import { Tip } from "./Tip";

const circle = <circle cx="7" cy="7" r="5.25" />;

/** Each family's glyph, in a 14 unit box, drawn in strokes of the text's colour. */
const GLYPHS = {
  upgrade: (
    <>
      <path d="M11.6 5.6A4.9 4.9 0 0 0 3.2 4.1M2.4 8.4a4.9 4.9 0 0 0 8.4 1.5" />
      <path d="M3 1.8v2.6h2.6M11 12.2V9.6H8.4" />
    </>
  ),
  frozen: <path d="M7 1.5v11M2.2 4.25l9.6 5.5M2.2 9.75l9.6-5.5" />,
  missing: (
    <>
      {circle}
      <path d="M3.3 3.3l7.4 7.4" />
    </>
  ),
  passed: (
    <>
      {circle}
      <path d="M4.6 7.2l1.7 1.7 3.2-3.5" />
    </>
  ),
  pending: (
    <>
      {circle}
      <path d="M7 4.2v3l2 1.3" />
    </>
  ),
  failed: <path d="M7 1.8l5.6 10H1.4zM7 5.6v2.8M7 10.1v.2" />,
  metadata: <path d="M3.5 1.6h4.8L10.8 4v8.4H3.5zM5.4 7.2h3.4M5.4 9.6h3.4" />,
  authority: (
    <>
      {circle}
      <path d="M7 4.4v5.2M4.4 7h5.2" />
    </>
  ),
  hook: <path d="M9.6 1.8v6.4a2.6 2.6 0 0 1-5.2 0V6.6M2.9 8.1l1.5-1.5 1.5 1.5" />,
  fee: (
    <>
      <path d="M3.4 10.6l7.2-7.2" />
      <circle cx="4.2" cy="4.2" r="1.3" />
      <circle cx="9.8" cy="9.8" r="1.3" />
    </>
  ),
  delegate: (
    <>
      <circle cx="4.6" cy="9.4" r="2.3" />
      <path d="M6.3 7.7l5.4-5.4M9.6 4.4l1.6 1.6" />
    </>
  ),
  closed: <path d="M2.4 2.4h9.2v9.2H2.4zM5 5l4 4M9 5l-4 4" />,
  paused: <path d="M5.2 3.4v7.2M8.8 3.4v7.2" />,
  hidden: <path d="M1.5 7s2-3.7 5.5-3.7S12.5 7 12.5 7s-2 3.7-5.5 3.7S1.5 7 1.5 7zM2.6 2.6l8.8 8.8" />,
  burn: <path d="M7 1.8c2.5 2.6 3.7 4.6 3.7 6.4a3.7 3.7 0 0 1-7.4 0c0-1.3.6-2.4 1.6-3.4.2 1.2.8 1.9 1.6 2.2C6.2 5.4 6.3 3.6 7 1.8z" />,
  token2022: (
    <text x="7" y="9.6" textAnchor="middle" className={styles.glyphText}>
      22
    </text>
  ),
  unknown: (
    <>
      {circle}
      <path d="M5.4 5.6a1.7 1.7 0 1 1 2.4 1.5c-.5.3-.8.6-.8 1.2M7 10.1v.2" />
    </>
  ),
} satisfies Record<string, ReactNode>;

/** Each of Pipeline's flags, by its family's glyph; a flag the SDK adds later takes the unknown one. */
export const FLAG_GLYPHS: Readonly<Record<string, keyof typeof GLYPHS>> = {
  upgradeable: "upgrade",
  frozen: "frozen",
  "program-missing": "missing",
  "verified-build": "passed",
  "unverified-build": "pending",
  unregistered: "missing",
  "metadata-missing": "metadata",
  "metadata-unreachable": "metadata",
  "metadata-invalid": "failed",
  "conformance-report": "passed",
  "conformance-stale": "pending",
  "checks-passed": "passed",
  "checks-failed": "failed",
  "checks-pending": "pending",
  "mint-unreadable": "missing",
  "token-2022": "token2022",
  "mint-authority": "authority",
  "freeze-authority": "frozen",
  "transfer-hook": "hook",
  "transfer-hook-authority": "hook",
  "transfer-fee": "fee",
  "transfer-fee-authority": "fee",
  "permanent-delegate": "delegate",
  "non-transferable": "closed",
  "default-frozen": "frozen",
  pausable: "paused",
  paused: "paused",
  "closable-mint": "closed",
  "interest-bearing": "fee",
  "scaled-ui-amount": "fee",
  "confidential-transfers": "hidden",
  "permissioned-burn": "burn",
  "unknown-extension": "unknown",
};

function Glyph({ flag }: { flag: string }) {
  return (
    <span className={styles.icon} data-flag={flag}>
      <svg viewBox="0 0 14 14" aria-hidden="true" focusable="false">
        {GLYPHS[FLAG_GLYPHS[flag] ?? "unknown"]}
      </svg>
    </span>
  );
}

/** A row's trust flags as icons, with a tip naming and describing each; "none" without any. */
export function FlagIcons({ flags, descriptions }: { flags: string[]; descriptions: ReadonlyMap<string, string> }) {
  if (!flags.length) return <span className={styles.none}>none</span>;
  return (
    <Tip
      label={`Trust flags: ${flags.join(", ")}`}
      tip={
        <ul className={styles.tipList}>
          {flags.map((flag) => (
            <li key={flag}>
              <span className={styles.flag}>{flag}</span> {descriptions.get(flag)}
            </li>
          ))}
        </ul>
      }
    >
      <span className={styles.icons}>
        {flags.slice(0, flags.length > FEED_FLAG_ICONS ? FEED_FLAG_ICONS - 1 : FEED_FLAG_ICONS).map((flag) => (
          <Glyph key={flag} flag={flag} />
        ))}
        {flags.length > FEED_FLAG_ICONS && <span className={`${styles.icon} ${styles.more}`}>+{flags.length - FEED_FLAG_ICONS + 1}</span>}
      </span>
    </Tip>
  );
}

/**
 * The key to a list's icons (#288): each trust flag any row shown has, its icon beside its name as
 * Pipeline's SDK writes it, so a reader sees what an icon stands for without hovering, and Pipeline's
 * fixed description in a tip on hover, on focus and on a tap. `facts` names and describes the flags,
 * in the API's order; a flag no row shown has, as when a filter hides every market with it, is left
 * out. Nothing when no row shown has a flag.
 */
export function FlagKey({ facts, rows }: { facts: readonly FlagFact[]; rows: readonly { flags: readonly string[] }[] }) {
  const shown = new Set(rows.flatMap((row) => row.flags));
  const keyed = facts.filter((fact) => shown.has(fact.flag));
  if (!keyed.length) return null;
  return (
    <div className={styles.key}>
      <span className={styles.keyHead}>Trust flags</span>
      <ul className={styles.keyList}>
        {keyed.map(({ flag, description }) => (
          <li key={flag}>
            <Tip className={styles.keyItem} tip={description}>
              <Glyph flag={flag} /> <span data-flag-name={flag}>{flag}</span>
            </Tip>
          </li>
        ))}
      </ul>
    </div>
  );
}
