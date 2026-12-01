"use client";

// The feed (docs/spec/pipescope-screens.md, Feed; PIPESCOPE-70): one table of markets, newest first,
// with strategies on a second tab, each tab with its count, under a head that says how many there
// are and that nothing is curated. Above the markets, the filters (PIPESCOPE-05, PIPESCOPE-72, #274),
// kept in the page's address, with the line under them; each strategy named from its valid metadata
// in the author's style, what Canary saw on each row (#125), and every row's trust flags.
// Live (docs/spec/pipescope-architecture.md, Live rooms): the feed's room sends each market new or
// changed; a new one joins the top, a changed one updates in place, and while the pointer or the
// focus is on the table new rows wait, so the row under it never moves. While a filter or a sort is
// on, the room's news is read again through the API with them, so no row the filters leave out
// arrives and every row stands where the API's order puts it. Since #262 each row is one line, and
// the columns of figures sort from their heads, by the API, so every page of the feed agrees.
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { MarketsPage, StrategiesList, type FlagFact, type LiveEvent, type Market, type Stale as StaleMark, type Strategy } from "terminal-api/contract";
import { ApiFailure, getFromApi } from "@/api";
import { BRAND } from "@/brand";
import { FEED_CATCH_UP_MARGIN_MS, FEED_ROWS_PER_LOAD, LAUNCH_FILTER_RESYNC_MS } from "@/config";
import { SHARED_ANSWERS } from "terminal-api/config";
import { aviaryStrategyName } from "terminal-api/config";
import { apiQuery, clearHref, describeFilters, filtersOn, NO_FILTERS, pageHref, sortedBy, sortHref, sortWords, type FeedFilters } from "@/feedFilters";
import { formatInteger } from "@/format";
import { placeMarkets, refreshFirstPage } from "@/liveMerge";
import { LIVE_ROOMS, useLiveRoom } from "@/live";
import { ROUTES } from "@/routes";
import { StrategyAvatar } from "../Avatar";
import { FlagIcons, FlagKey } from "../FlagIcons";
import { descriptionsOf } from "../Flags";
import { Age, MarketsTable } from "../MarketsTable";
import { ShortAddress } from "../ShortAddress";
import { StrategyName } from "../StrategyName";
import { FilterBar } from "./FilterBar";
import table from "../ListingTable.module.css";
import rows from "../MarketRows.module.css";
import { StrategyCanaryCell } from "../canary/CanaryCell";
import styles from "./Feed.module.css";
import { Empty, Failure, Loading, Stale } from "../State";

export type FeedTab = "markets" | "strategies";

type Loaded = {
  markets: Market[];
  /** Every market, and those the filters keep, and those with no SOL side. */
  total: number;
  matching: number;
  noSolSide: number;
  /** Every flag any market has, for "Hide markets with", and any strategy has, for the strategies' rows. */
  marketFlags: FlagFact[];
  strategyFlags: FlagFact[];
  next: string | null;
  strategies: Strategy[];
  /** Set while the first page, or the strategies, came from the API's last good copy, Postgres not answering (#283). */
  marketsStale?: StaleMark;
  strategiesStale?: StaleMark;
};
type State = { status: "loading" } | { status: "failed"; message: string } | { status: "loaded"; data: Loaded };

const plural = (n: number, one: string, many: string) => `${formatInteger(n)} ${n === 1 ? one : many}`;
/** Of two stale marks, the older, so the notice never claims figures newer than some shown. */
const earliest = (a: StaleMark | undefined, b: StaleMark | undefined) => (a && b ? (a.read_at < b.read_at ? a : b) : (a ?? b));
const failureOf = (e: unknown) => (e instanceof ApiFailure ? e.message : "Something went wrong on this page.");

export function Feed({ tab, filters = NO_FILTERS }: { tab: FeedTab; filters?: FeedFilters }) {
  const router = useRouter();
  const query = apiQuery(filters);
  // A filter, or a sort other than newest first: the room's news is read again through the API.
  const filtered = filtersOn(filters) || filters.sort !== null;
  const marketsPath = `/v1/markets?limit=${FEED_ROWS_PER_LOAD}${query ? `&${query}` : ""}`;
  const [state, setState] = useState<State>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [more, setMore] = useState<{ status: "idle" | "loading" } | { status: "failed"; message: string }>({ status: "idle" });
  /**
   * The markets path whose first page the table shows: after a filter or a sort changes, the rows before
   * stay until the new first page arrives, marked busy, and "Show more" waits for it, since its cursor
   * belongs to the new list (#262).
   */
  const [shownPath, setShownPath] = useState<string | null>(null);
  const stale = shownPath !== marketsPath;

  // What the page shows, kept in step with every change as it is made, so live arrivals, a resync and
  // a further page each build on the latest and none overwrites another.
  const loaded = useRef<Loaded | null>(null);
  const show = useCallback((data: Loaded) => {
    loaded.current = data;
    setState({ status: "loaded", data });
  }, []);
  /** The room opened before the first page arrived: what changed in between is read once it has. */
  const resyncDue = useRef(false);

  // ---- Live ----
  const holding = useRef(false);
  const [held, setHeld] = useState<Market[]>([]);
  const heldNow = useRef<Market[]>([]);
  /** How many of the held markets the counts shown do not include yet: those the room sent, not those a resync's counts already hold. */
  const heldUncounted = useRef(0);
  /** A filtered resync's first page that arrived while the reader was on the table, put in place once they leave it. */
  const pendingPage = useRef<MarketsPage | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  /** The markets path the page shows now: an answer to an earlier one (the filters changed while it was on its way) is dropped. */
  const pathNow = useRef(marketsPath);

  /**
   * Markets from the room or a resync, put in place: a market shown updates where it is, a newer one
   * joins the top or, while the reader is on the table, waits; an older one not loaded yet stays for
   * its own page (placeMarkets). `counted` says the counts shown already include them, as a
   * resync's, which come from the API, do.
   */
  const arrive = useCallback(
    (arriving: Market[], { counted }: { counted: boolean }) => {
      const data = loaded.current;
      if (!data || !arriving.length) return;
      const { markets: placed, added } = placeMarkets([...heldNow.current, ...data.markets], arriving);
      const waiting = placed.slice(0, heldNow.current.length);
      const markets = placed.slice(heldNow.current.length);
      if (added.length) setFresh((before) => new Set([...before, ...added.map((m) => m.address)]));
      const more = counted ? 0 : added.length;
      if (holding.current) {
        heldNow.current = [...added, ...waiting];
        heldUncounted.current += more;
        setHeld(heldNow.current);
        show({ ...data, markets });
        return;
      }
      heldNow.current = waiting;
      show({ ...data, markets: [...added, ...markets], total: data.total + more, matching: data.matching + more });
    },
    [show],
  );

  /** A filtered resync's first page in place of the rows shown, with the API's counts: a market the filters no longer keep goes. */
  const replaceFirstPage = useCallback(
    (page: MarketsPage) => {
      const data = loaded.current;
      if (!data) return;
      const shown = new Set(data.markets.map((m) => m.address));
      const added = page.markets.filter((m) => !shown.has(m.address));
      if (added.length) setFresh((before) => new Set([...before, ...added.map((m) => m.address)]));
      // Rows the reader loaded past the first page stay, and so does the cursor after them (#262).
      const { markets, next } = refreshFirstPage(data, page, FEED_ROWS_PER_LOAD);
      show({ ...data, markets, next, total: page.total, matching: page.matching, noSolSide: page.no_sol_side, marketFlags: page.flags_present, marketsStale: page.stale });
    },
    [show],
  );

  const releaseHeld = useCallback(() => {
    holding.current = false;
    const waiting = heldNow.current;
    const uncounted = heldUncounted.current;
    const pending = pendingPage.current;
    heldNow.current = [];
    heldUncounted.current = 0;
    pendingPage.current = null;
    setHeld([]);
    if (pending) return replaceFirstPage(pending);
    const data = loaded.current;
    if (waiting.length && data) show({ ...data, markets: [...waiting, ...data.markets], total: data.total + uncounted, matching: data.matching + uncounted });
  }, [show, replaceFirstPage]);

  /**
   * Whatever changed while the page was away from its room, or before it joined, or (with a filter
   * on) whatever the room said changed: the first page read again. Unfiltered, it is put in place;
   * filtered, it replaces the rows shown, so a market the filters no longer keep goes. Either way the
   * API's counts are then the ones shown.
   */
  const resync = useCallback(() => {
    if (!loaded.current) {
      resyncDue.current = true;
      return;
    }
    const path = marketsPath;
    getFromApi(path, MarketsPage).then(
      (page) => {
        if (pathNow.current !== path || !loaded.current) return;
        if (filtered) {
          if (holding.current) pendingPage.current = page;
          else replaceFirstPage(page);
          return;
        }
        arrive(page.markets, { counted: true });
        heldUncounted.current = 0;
        const data = loaded.current;
        show({ ...data, total: page.total, matching: page.matching, noSolSide: page.no_sol_side, marketFlags: page.flags_present, marketsStale: page.stale });
      },
      () => {},
    );
  }, [arrive, marketsPath, show, filtered, replaceFirstPage]);

  useLiveRoom(LIVE_ROOMS.feed, {
    onEvents: (events: LiveEvent[]) => {
      // With a filter on, a market the room sends may be one the filters leave out, or one they no longer keep: read the page again.
      if (filtered || events.some((e) => e.type === "resync")) return resync();
      arrive(
        events.flatMap((e) => (e.type === "market" ? [e.market] : [])),
        { counted: false },
      );
    },
    onOpen: resync,
  });

  // A launch's stage turns with the clock as well as with events: a deadline or a closed graduation window
  // moves it to refunding with no event the room could send (#274). With the launch filter on, the first
  // page is read again every LAUNCH_FILTER_RESYNC_MS while the page is shown, so it never keeps a launch the
  // filter no longer would.
  useEffect(() => {
    if (!filters.launch) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") resync();
    }, LAUNCH_FILTER_RESYNC_MS);
    return () => clearInterval(timer);
  }, [filters.launch, resync]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    loaded.current = null;
    pathNow.current = marketsPath;
    heldNow.current = [];
    heldUncounted.current = 0;
    pendingPage.current = null;
    Promise.all([getFromApi(marketsPath, MarketsPage, { signal }), getFromApi("/v1/strategies", StrategiesList, { signal })]).then(
      ([page, list]) => {
        // Markets held for the filters before belong to no list now.
        setHeld([]);
        setShownPath(marketsPath);
        show({
          markets: page.markets,
          total: page.total,
          matching: page.matching,
          noSolSide: page.no_sol_side,
          marketFlags: page.flags_present,
          strategyFlags: list.flags_present,
          next: page.next,
          strategies: list.strategies,
          marketsStale: page.stale,
          strategiesStale: list.stale,
        });
        if (resyncDue.current) {
          resyncDue.current = false;
          resync();
        }
      },
      (e: unknown) => {
        if (!signal.aborted) setState({ status: "failed", message: failureOf(e) });
      },
    );
    return () => controller.abort();
  }, [attempt, show, resync, marketsPath]);

  // The unfiltered first page is the API's shared copy, read at most SHARED_ANSWERS' period before this page
  // (#283): a market made between that read and the room's opening is in neither, so the first page is read
  // once more when that period is over, by which time any copy the API serves was read after the room opened.
  useEffect(() => {
    if (filtered || shownPath !== marketsPath) return;
    const timer = setTimeout(resync, SHARED_ANSWERS.periodSeconds.feedPage * 1000 + FEED_CATCH_UP_MARGIN_MS);
    return () => clearTimeout(timer);
  }, [filtered, shownPath, marketsPath, resync]);

  const retry = useCallback(() => {
    setState({ status: "loading" });
    setAttempt((n) => n + 1);
  }, []);

  const loadMore = useCallback(async () => {
    const next = loaded.current?.next;
    if (!next) return;
    const path = marketsPath;
    setMore({ status: "loading" });
    try {
      const page = await getFromApi(`${path}&before=${encodeURIComponent(next)}`, MarketsPage);
      // An answer for filters no longer shown belongs to no list on the page now.
      const data = loaded.current;
      if (pathNow.current !== path || !data) return setMore({ status: "idle" });
      // Built on what the page shows now, live arrivals during the read included; a market already shown is not shown twice.
      const shown = new Set(data.markets.map((m) => m.address));
      show({ ...data, markets: [...data.markets, ...page.markets.filter((m) => !shown.has(m.address))], total: page.total, matching: page.matching, noSolSide: page.no_sol_side, next: page.next });
      setMore({ status: "idle" });
    } catch (e) {
      if (pathNow.current === path) setMore({ status: "failed", message: failureOf(e) });
    }
  }, [show, marketsPath]);

  /** Each change of a filter is a new address, so the feed can be linked as it is shown. */
  const choose = useCallback((next: FeedFilters) => router.replace(pageHref(next), { scroll: false }), [router]);

  return (
    <div className={styles.feed}>
      <header className={styles.head}>
        <h2>New on Pipeline</h2>
        {state.status === "loaded" && (
          <p className={styles.lede}>
            {plural(state.data.total, "market", "markets")} on {plural(state.data.strategies.length, "strategy", "strategies")}, {sortWords(filters)}. Anyone can register a
            strategy and Pipeline vets none of them, so every one is listed here with what {BRAND.name} read and measured.
          </p>
        )}
      </header>

      {state.status === "loaded" && <Stale stale={earliest(state.data.marketsStale, state.data.strategiesStale)} />}
      {state.status === "loading" && <Loading lines={6}>Loading the markets and strategies…</Loading>}
      {state.status === "failed" && <Failure retry={retry}>Could not load the markets and strategies. {state.message}</Failure>}
      {state.status === "loaded" && (
        <>
          {/* The tabs keep the reader where they are, under the welcome (#233), rather than at the page's top. */}
          <nav className={styles.tabs} aria-label="Show">
            <Link href={pageHref(filters)} scroll={false} aria-current={tab === "markets" ? "page" : undefined} className={styles.tab}>
              Markets <span className={styles.count}>{formatInteger(state.data.total)}</span>
            </Link>
            <Link href={pageHref(filters, "strategies")} scroll={false} aria-current={tab === "strategies" ? "page" : undefined} className={styles.tab}>
              Strategies <span className={styles.count}>{formatInteger(state.data.strategies.length)}</span>
            </Link>
          </nav>
          {tab === "markets" ? (
            <section aria-label="Markets" className={styles.section}>
              <FilterBar filters={filters} flags={state.data.marketFlags} onChange={choose} />
              <FilterLine filters={filters} data={state.data} />
              <FlagKey facts={state.data.marketFlags} rows={state.data.markets} />
              {held.length > 0 && (
                <p>
                  <button type="button" onClick={releaseHeld}>
                    Show {plural(held.length, "new market", "new markets")}
                  </button>
                </p>
              )}
              <div
                aria-busy={stale}
                onPointerEnter={() => (holding.current = true)}
                onPointerLeave={releaseHeld}
                onFocus={() => (holding.current = true)}
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) releaseHeld();
                }}
              >
                {state.data.markets.length === 0 && filtersOn(filters) ? (
                  <Empty>
                    <p>No market matches these filters. Loosen one, or clear them all.</p>
                  </Empty>
                ) : (
                  <MarketsTable
                    markets={state.data.markets}
                    flagDescriptions={descriptionsOf(state.data.marketFlags)}
                    rowClass={(m) => (fresh.has(m.address) ? styles.fresh : undefined)}
                    sort={{ current: sortedBy(filters), href: (by) => sortHref(filters, by) }}
                  />
                )}
              </div>
              {state.data.next && (
                <div className={styles.more}>
                  <button type="button" onClick={loadMore} disabled={more.status === "loading" || stale}>
                    {more.status === "loading" ? "Loading more markets…" : `Show ${FEED_ROWS_PER_LOAD} more markets`}
                  </button>
                  {more.status === "failed" && (
                    <Failure compact retry={loadMore}>
                      Could not load more markets. {more.message}
                    </Failure>
                  )}
                </div>
              )}
            </section>
          ) : (
            <section aria-label="Strategies" className={styles.section}>
              <FlagKey facts={state.data.strategyFlags} rows={state.data.strategies} />
              <StrategiesTable strategies={state.data.strategies} flagDescriptions={descriptionsOf(state.data.strategyFlags)} />
            </section>
          )}
        </>
      )}
    </div>
  );
}

/** The line under the filters: what is listed, a link that clears them, and the note on markets with no SOL side. */
function FilterLine({ filters, data }: { filters: FeedFilters; data: Loaded }) {
  const line = describeFilters(filters, { total: data.total, matching: data.matching, noSolSide: data.noSolSide });
  return (
    <p className={styles.line} aria-live="polite">
      {line.text}
      {line.solNote && <> {line.solNote}</>}
      {line.clear && (
        <>
          {" "}
          <Link href={clearHref(filters)} scroll={false}>
            Clear the filters
          </Link>
        </>
      )}
    </p>
  );
}

/** Who can upgrade a strategy's program, in a row. */
function upgradedBy(s: Strategy) {
  if (s.upgrade_authority) return <>Upgradeable by <ShortAddress address={s.upgrade_authority} /></>;
  if (s.flags.includes("frozen")) return "Frozen";
  if (s.flags.includes("program-missing")) return "No program deployed";
  return <span className={table.none}>Not read yet</span>;
}

function StrategiesTable({ strategies, flagDescriptions }: { strategies: Strategy[]; flagDescriptions: ReadonlyMap<string, string> }) {
  return (
    <div className={table.scroll}>
      {/* As cards on a phone too, no word breaks where it would fit its cell (#288; the e2e shell's brokenWords). */}
      <table className={`${table.table} ${rows.table}`} data-whole-words="">
        <thead>
          <tr>
            <th scope="col">Strategy</th>
            <th scope="col" className={rows.numHead}>
              Markets
            </th>
            <th scope="col">This version</th>
            <th scope="col">Canary</th>
            <th scope="col">Trust flags</th>
            <th scope="col" className={rows.numHead}>
              Registered
            </th>
          </tr>
        </thead>
        <tbody>
          {strategies.map((s) => (
            <tr key={s.program} className={`${rows.row} ${rows.strategyRow}`}>
              <td className={rows.main}>
                <StrategyAvatar program={s.program} name={s.name ?? aviaryStrategyName(s.program)} />
                <span className={rows.name}>
                  <Link href={ROUTES.strategy(s.program)} prefetch={false} className={table.rowLink}>
                    <StrategyName program={s.program} name={s.name} metadata={s.metadata.status} lines />
                  </Link>
                </span>
              </td>
              <td className={`${rows.num} ${rows.markets}`}>
                <span className={`${table.label} ${rows.label}`}>Markets</span>
                {formatInteger(s.market_count)}
              </td>
              <td className={rows.version}>
                <span className={`${table.label} ${rows.label}`}>This version</span>
                <span className={rows.stack} data-align="start">
                  {s.current_version ? `Slot ${formatInteger(s.current_version.deploy_slot)}` : <span className={table.none}>Not read yet</span>}{" "}
                  <span className={rows.sub}>{upgradedBy(s)}</span>
                </span>
              </td>
              <td className={rows.canary}>
                <span className={`${table.label} ${rows.label}`}>Canary</span>
                <StrategyCanaryCell canary={s.canary} />
              </td>
              <td className={rows.flags}>
                <span className={`${table.label} ${rows.label}`}>Trust flags</span>
                <FlagIcons flags={s.flags} descriptions={flagDescriptions} />
              </td>
              <td className={`${rows.num} ${rows.age}`}>
                <span className={`${table.label} ${rows.label}`}>Registered</span>
                <Age iso={s.registered_at} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
