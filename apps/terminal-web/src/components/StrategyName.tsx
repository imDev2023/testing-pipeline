import Link from "next/link";
import { aviaryStrategyName } from "terminal-api/config";
import { BRAND } from "@/brand";
import type { MetadataStatus } from "terminal-api/contract";
import { ShortAddress } from "./ShortAddress";
import { Tip } from "./Tip";
import styles from "./StrategyName.module.css";
import { AuthorText } from "./Voice";

/**
 * A strategy as every page names it (docs/spec/pipescope.md, "Listing"; PIPESCOPE-06, PIPESCOPE-65):
 * by the name its valid metadata gives, the author's words set in the author's style and always
 * beside its short address; or, without valid metadata, by its short address with "Metadata
 * unavailable", set plainly, under the name Aviary takes from a published source when it has one,
 * as Aviary's words saying so (PIPESCOPE-208). In a table (`lines`), each is a line of its own.
 */
export function StrategyName({
  program,
  name,
  metadata,
  lines = false,
  cell,
}: {
  program: string;
  name: string | null;
  metadata: MetadataStatus["status"];
  lines?: boolean;
  /** A feed row's two lines (#262): the name, kept to one line, then its short address, linked to the strategy's page with the link's class. */
  cell?: { href: string; linkClassName: string };
}) {
  const shown = metadata === "not-fetched" ? "Metadata not read yet" : "Metadata unavailable";
  const aviaryName = name ? null : aviaryStrategyName(program);
  const note = aviaryName ? `Named by Aviary; ${shown.toLowerCase()}` : shown;
  // A row's cell: a name Aviary gives is marked "named by Aviary", with why in a tip on hover, focus and a
  // tap (#401: a bare "named" said nothing until hovered); without any name, the
  // short address leads and the note follows. The strategies tab and the pages keep the note in full.
  if (cell) {
    // The strategy's link holds its name over its short address (and the note, without a name), so it is
    // named by both; the mark of a name Aviary gives follows the link, on the address's line in the text's
    // own flow, since a tip's button inside a link would follow the link when tapped (#401).
    const mark = aviaryName && (
      <>
        {" "}
        <Tip className={styles.namedTip} tip={`${shown}: ${BRAND.name} names it from a published source.`}>
          <span className={styles.named}>named by {BRAND.name}</span>
        </Tip>
      </>
    );
    return (
      <span className={styles.cell}>
        <Link href={cell.href} prefetch={false} className={cell.linkClassName}>
          {name ? (
            <>
              <span className={styles.cellName} title={name}>
                <AuthorText>{name}</AuthorText>
              </span>{" "}
              <ShortAddress address={program} />
            </>
          ) : aviaryName ? (
            <>
              <span className={styles.cellName} title={aviaryName}>
                {aviaryName}
              </span>{" "}
              <ShortAddress address={program} />
            </>
          ) : (
            <>
              <span className={styles.cellName}>
                <ShortAddress address={program} />
              </span>{" "}
              <span className={styles.note}>{shown}</span>
            </>
          )}
        </Link>
        {mark}
      </span>
    );
  }
  if (lines) {
    return (
      <span className={styles.lines}>
        {name ? (
          <>
            <span className={styles.line}>
              <AuthorText>{name}</AuthorText>
            </span>{" "}
            <span className={styles.line}>
              <ShortAddress address={program} />
            </span>
          </>
        ) : (
          <>
            {aviaryName && (
              <>
                <span className={styles.line}>{aviaryName}</span>{" "}
              </>
            )}
            <span className={styles.line}>
              <ShortAddress address={program} />
            </span>{" "}
            <span className={`${styles.line} ${styles.note}`}>{note}</span>
          </>
        )}
      </span>
    );
  }
  return (
    <span className={styles.name}>
      {name ? (
        <>
          <AuthorText>{name}</AuthorText> <ShortAddress address={program} />
        </>
      ) : (
        <>
          {aviaryName && (
            <>
              <span>{aviaryName}</span>{" "}
            </>
          )}
          <ShortAddress address={program} /> <span className={styles.note}>{note}</span>
        </>
      )}
    </span>
  );
}
