import { BRAND } from "@/brand";
import { AuthorText } from "../Voice";
import page from "./Strategy.module.css";

/** A description's sentences: each ends at a stop followed by a space, so "0.25%" stays whole. */
const sentencesOf = (text: string) => text.trim().split(/(?<=[.!?])\s+/).filter(Boolean);
/** A sentence or clause as compared: its case, curly apostrophes, spacing and closing stop set aside. */
const comparable = (text: string) => text.toLowerCase().replaceAll("\u2019", "'").replace(/\s+/g, " ").trim().replace(/[.!?;:,]+$/, "");

/**
 * The part of a strategy's description its page shows under the card's summary (PIPESCOPE-325,
 * #400): every sentence but those the summary already says, whole or as one of its clauses, so a
 * credit both carry ("a port of IMD's Pool4 design") is read once, in the summary; null when
 * nothing is left. The author's words that remain are theirs, unchanged, and the pinned metadata
 * is never republished for it.
 */
export function descriptionShown(description: string, summary: string | null): string | null {
  if (!summary) return description;
  const said = new Set([summary, ...summary.trim().split(/(?<=[.!?;])\s+/)].map(comparable));
  const kept = sentencesOf(description).filter((sentence) => !said.has(comparable(sentence)));
  return kept.length ? kept.join(" ") : null;
}

/**
 * A strategy's description under its name, in the author's style (PIPESCOPE-120). When the
 * normaliser cut it at its cap (EXPLAINER-08), Aviary says so after it, plainly, so the reader
 * never takes a word stopped short for the author's own.
 */
export function StrategyDescription({ text, cut }: { text: string; cut: boolean }) {
  return (
    <p className={page.description}>
      <AuthorText>{text}</AuthorText>
      {cut && <span className={page.cut}>… {BRAND.name} cut the author&apos;s description at its length cap.</span>}
    </p>
  );
}
