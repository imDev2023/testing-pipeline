"use client";

// A strategy's version history (docs/spec/pipescope-screens.md, Strategy page, "Version history";
// PIPESCOPE-19): one row for each strategy version, newest first, with its date, its slot and a link
// to its transaction. The newest is the one the page's results and explanation are for.
import { useCallback } from "react";
import { StrategyVersions, type StrategyVersion } from "terminal-api/contract";
import { getFromApi } from "@/api";
import { formatDate, formatInteger } from "@/format";
import { ShortSignature } from "../Address";
import table from "../ListingTable.module.css";
import { CardHead, useLoad } from "../Panel";
import panel from "../Panel.module.css";
import styles from "./Strategy.module.css";
import { Failure, Loading } from "../State";

export const CURRENT_VERSION_NOTE = "The current version. The results and explanation on this page are for it.";
export const EARLIER_VERSION_NOTE = "An earlier version, replaced by an upgrade.";

/** When a version was deployed: its transaction's time, or when Aviary first saw it while that transaction is not found. */
function When({ version }: { version: StrategyVersion }) {
  const iso = version.deployed_at ?? version.seen_at;
  return <time dateTime={iso}>{formatDate(new Date(iso))}</time>;
}

export function VersionHistory({ program }: { program: string }) {
  const load = useCallback((signal: AbortSignal) => getFromApi(`/v1/strategies/${encodeURIComponent(program)}/versions`, StrategyVersions, { signal }), [program]);
  const { state, retry } = useLoad(load);
  return (
    <section className={`${panel.panel} ${panel.flush}`} aria-labelledby="version-history" aria-busy={state.status === "loading"}>
      <CardHead id="version-history" title="Version history" count={state.status === "loaded" ? formatInteger(state.data.versions.length) : undefined} />
      {state.status === "loading" && <Loading>Loading this strategy&apos;s versions…</Loading>}
      {state.status === "failed" && <Failure retry={retry}>Could not load this strategy&apos;s versions. {state.message}</Failure>}
      {state.status === "loaded" &&
        (state.data.versions.length === 0 ? (
          <p className={styles.note}>Aviary has not read this strategy&apos;s program yet. Its versions appear here within a minute of the next read.</p>
        ) : (
          <div className={table.scroll} data-flush="">
            <table className={table.table}>
              <thead>
                <tr>
                  <th scope="col">Version</th>
                  <th scope="col" className={table.num}>
                    Deployed in slot
                  </th>
                  <th scope="col">Transaction</th>
                </tr>
              </thead>
              <tbody>
                {state.data.versions.map((v) => (
                  <tr key={v.deploy_slot} className={table.row}>
                    <td className={table.main}>
                      <When version={v} />
                      <span className={v.current ? styles.current : table.sub}>{v.current ? CURRENT_VERSION_NOTE : EARLIER_VERSION_NOTE}</span>
                    </td>
                    <td className={table.num}>
                      <span className={table.label}>Deployed in slot</span>
                      {formatInteger(v.deploy_slot)}
                    </td>
                    <td>
                      <span className={table.label}>Transaction</span>
                      {v.signature ? <ShortSignature signature={v.signature} /> : <span className={table.none}>not found yet</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </section>
  );
}
