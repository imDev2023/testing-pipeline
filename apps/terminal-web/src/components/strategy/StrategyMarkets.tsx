"use client";

// A strategy's markets (docs/spec/pipescope-screens.md, Strategy page, "Its markets"): the feed's
// table without the strategy column, newest first, loaded as the feed loads its rows.
import { useCallback, useState } from "react";
import { MarketsPage } from "terminal-api/contract";
import { ApiFailure, getFromApi } from "@/api";
import { STRATEGY_MARKETS_PER_LOAD } from "@/config";
import { formatInteger } from "@/format";
import { descriptionsOf } from "../Flags";
import { FlagKey } from "../FlagIcons";
import { MarketsTable } from "../MarketsTable";
import { CardHead, useLoad } from "../Panel";
import panel from "../Panel.module.css";
import styles from "./Strategy.module.css";
import { Empty, Failure, Loading } from "../State";

const pageOf = (program: string, before?: string) =>
  `/v1/markets?strategy=${encodeURIComponent(program)}&limit=${STRATEGY_MARKETS_PER_LOAD}${before ? `&before=${encodeURIComponent(before)}` : ""}`;

export function StrategyMarkets({ program }: { program: string }) {
  const load = useCallback((signal: AbortSignal) => getFromApi(pageOf(program), MarketsPage, { signal }), [program]);
  const { state, retry } = useLoad(load);
  const [later, setLater] = useState<{ markets: MarketsPage["markets"]; next: string | null } | null>(null);
  const [more, setMore] = useState<{ status: "idle" | "loading" } | { status: "failed"; message: string }>({ status: "idle" });

  const next = later ? later.next : state.status === "loaded" ? state.data.next : null;
  const loadMore = useCallback(async () => {
    if (!next) return;
    setMore({ status: "loading" });
    try {
      const page = await getFromApi(pageOf(program, next), MarketsPage);
      setLater((had) => ({ markets: [...(had?.markets ?? []), ...page.markets], next: page.next }));
      setMore({ status: "idle" });
    } catch (e) {
      setMore({ status: "failed", message: e instanceof ApiFailure ? e.message : "Something went wrong on this page." });
    }
  }, [next, program]);

  return (
    <section id="strategy-markets" className={`${panel.panel} ${panel.flush}`} aria-labelledby="strategy-markets-heading" aria-busy={state.status === "loading"}>
      <CardHead id="strategy-markets-heading" title="Its markets" count={state.status === "loaded" ? formatInteger(state.data.total) : undefined} />
      {state.status === "loading" && <Loading>Loading this strategy&apos;s markets…</Loading>}
      {state.status === "failed" && <Failure retry={retry}>Could not load this strategy&apos;s markets. {state.message}</Failure>}
      {state.status === "loaded" &&
        (state.data.total === 0 ? (
          <Empty>
            <p>No market has been created from this strategy yet.</p>
          </Empty>
        ) : (
          <>
            <FlagKey facts={state.data.flags_present} rows={[...state.data.markets, ...(later?.markets ?? [])]} />
            <div data-flush="">
              <MarketsTable markets={[...state.data.markets, ...(later?.markets ?? [])]} strategyColumn={false} flagDescriptions={descriptionsOf(state.data.flags_present)} />
            </div>
            {next && (
              <div className={styles.more}>
                <button type="button" onClick={loadMore} disabled={more.status === "loading"}>
                  {more.status === "loading" ? "Loading more markets…" : `Show ${STRATEGY_MARKETS_PER_LOAD} more markets`}
                </button>
                {more.status === "failed" && (
                  <Failure compact retry={loadMore}>
                    Could not load more markets. {more.message}
                  </Failure>
                )}
              </div>
            )}
          </>
        ))}
    </section>
  );
}
