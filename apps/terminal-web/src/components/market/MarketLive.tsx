"use client";

// The market page's top band (docs/spec/pipescope-screens.md, Market page: Chart and Trades), live:
// the market's room sends each swap as it is indexed, which joins Trades and moves the forming
// candle; a page that joins the room again resyncs through the API from the last trade it saw
// (docs/spec/pipescope-architecture.md, Live rooms). New rows arrive at the top, the row under the
// pointer never moves, and nothing flashes for a reader who asked for reduced motion.
import { usePathname, useSearchParams } from "next/navigation";
import { tradeLinkKey } from "@/tradeLink";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Candles, TradesPage, type Candle, type LiveEvent, type Market, type Trade } from "terminal-api/contract";
import { ApiFailure, getFromApi } from "@/api";
import { BRAND } from "@/brand";
import { CHART_INTERVALS, CHART_OPENS_AT, LIVE_CANDLE_REFRESH_MS, MARKET_TRADES_SHOWN } from "@/config";
import { chartIntervalOf } from "@/marketChart";
import type { DrawnChart } from "@/serverReads";
import { formatAge, formatAmount, formatDate, formatInteger } from "@/format";
import { heldCount, holdArrivals, releaseHeld as released, takeResyncPage, type Held } from "@/heldTrades";
import { afterCursor, mergeCandles, mergeTrades, readTrade, sortArrivals } from "@/liveMerge";
import { LIVE_ROOMS, useLiveRoom } from "@/live";
import { ShortAddress, ShortSignature } from "../Address";
import { MintLabel, mintLabelOf } from "../MintLabel";
import type { Loaded } from "../Panel";
import table from "../ListingTable.module.css";
import { CandleChart } from "./CandleChart";
import { TradeBox } from "./TradeBox";
import { useLiveContainment } from "@/products/containment/live";
import { StrandedPanel, type CanaryRead } from "../canary/MarketCanary";
import { CancelledPanel } from "../launch/CancelledPanel";
import { StrandedLaunchPanel } from "../launch/StrandedLaunchPanel";
import { useLaunchSummary } from "../launch/LaunchLive";
import styles from "./Market.module.css";
import { Price } from "../Price";
import { useMarketDay } from "./MarketDay";
import { MarketTabs, type MarketTab } from "./MarketTabs";
import { stickyTop } from "@/stickyColumn";
import { Empty, Failure, Loading } from "../State";

const failureOf = (e: unknown) => (e instanceof ApiFailure ? e.message : "Something went wrong on this page.");
const plural = (n: number, one: string, many: string) => `${formatInteger(n)} ${n === 1 ? one : many}`;

type TradesState = { list: Trade[]; next: string | null };
const NONE_HELD: Held = { trades: [], replaces: null };

/** What the page drew with itself (#425): its chart and its first page of trades, each null when the server's read failed or was slow. */
export type DrawnLive = { chart: DrawnChart | null; trades: TradesState | null };
const NOTHING_DRAWN: DrawnLive = { chart: null, trades: null };

/**
 * The chart, the trade box's column and the tabs, as items of the page's grid (`MarketLayout`), which
 * draws the overview above the chart itself (#398); `tabs` are the
 * tabs after Trades (Canary's checks, a product's panel, the facts, the explanation and the actions),
 * drawn by the page; `aside` is what follows the trade box in its column, the strategy's card. The page
 * reads the chart and the first page of trades on the server and hands them in (`drawn`), so they are
 * in the first paint and nothing under them moves when they arrive (#425); the browser then reads only
 * what is newer, behind what is shown, since the page may be older than it looks (a page Back restored
 * from the router's cache), and the live room keeps them current from there.
 */
export function MarketLive({ market, canary, tabs = [], aside = null, drawn = NOTHING_DRAWN }: { market: Market; canary: CanaryRead; tabs?: readonly MarketTab[]; aside?: ReactNode; drawn?: DrawnLive }) {
  // The trade box's rule follows the containment panel's latest read (#76).
  const containment = useLiveContainment()?.shown ?? null;
  const pathname = usePathname();
  const params = useSearchParams();
  const launch = useLaunchSummary(market);
  const interval = chartIntervalOf(params.get("interval"));
  const flipped = params.get("flip") === "1";
  const pair = flipped ? { base: market.quote_mint, quote: market.base_mint } : { base: market.base_mint, quote: market.quote_mint };
  const mintOf = (address: string) => market.mints.find((m) => m.mint === address)!;
  const decimals = useMemo(() => Object.fromEntries(market.mints.map((m) => [m.mint, m.decimals])), [market.mints]);

  // The chart's length and Flip live in the page's address, so a chart can be linked as it is shown.
  const hrefWith = (change: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(change)) {
      if (value === null) next.delete(key);
      else next.set(key, value);
    }
    const query = next.toString();
    return query ? `${pathname}?${query}` : pathname;
  };
  // Changed in place, through the history the router follows (its own state is kept by the router, which
  // ignores a call that passes it), so the chart reads its candles in the browser and the page is not
  // drawn again on the server, which would read everything it draws (#425).
  const showChart = (change: Record<string, string | null>) => window.history.replaceState(null, "", hrefWith(change));

  // ---- Candles ----
  // `chartPath` (@/marketChart) as the page read it on the server, written out here for the React Compiler, which keeps a callback's string dependency only when it is built in place.
  const candlesPath = `/v1/markets/${market.address}/candles?interval=${interval}&base=${pair.base}&quote=${pair.quote}`;
  // What was loaded, and for which length and pair: another one is loading until its answer arrives. The chart the page drew is loaded from the first paint.
  const [candlesFor, setCandlesFor] = useState<{ path: string; state: Loaded<{ candles: Candle[]; tradeCount: number }> } | null>(() =>
    drawn.chart ? { path: drawn.chart.path, state: { status: "loaded", data: { candles: drawn.chart.candles, tradeCount: drawn.chart.tradeCount } } } : null,
  );
  const candles: Loaded<{ candles: Candle[]; tradeCount: number }> = candlesFor?.path === candlesPath ? candlesFor.state : { status: "loading" };
  const [candleAttempt, setCandleAttempt] = useState(0);
  const shownCandles = useRef<Candle[]>(drawn.chart?.candles ?? []);
  const setCandles = useCallback((state: Loaded<{ candles: Candle[]; tradeCount: number }>) => setCandlesFor({ path: candlesPath, state }), [candlesPath]);
  // The chart the page drew, until the reader asks for another.
  const drawnPath = useRef(drawn.chart?.path ?? null);
  useEffect(() => {
    const controller = new AbortController();
    if (candleAttempt === 0 && drawnPath.current === candlesPath) {
      // The chart the page drew, read from its last candle on, behind what is shown, and merged in.
      const from = shownCandles.current.at(-1)?.start;
      getFromApi(`${candlesPath}${from ? `&from=${Date.parse(from) / 1000}` : ""}`, Candles, { signal: controller.signal }).then(
        (answer) => {
          shownCandles.current = mergeCandles(shownCandles.current, answer.candles);
          setCandles({ status: "loaded", data: { candles: shownCandles.current, tradeCount: answer.trade_count } });
        },
        () => undefined,
      );
      return () => controller.abort();
    }
    drawnPath.current = null;
    shownCandles.current = [];
    getFromApi(candlesPath, Candles, { signal: controller.signal }).then(
      (answer) => {
        shownCandles.current = answer.candles;
        setCandles({ status: "loaded", data: { candles: answer.candles, tradeCount: answer.trade_count } });
      },
      (e: unknown) => !controller.signal.aborted && setCandles({ status: "failed", message: failureOf(e) }),
    );
    return () => controller.abort();
  }, [candlesPath, candleAttempt, setCandles]);

  /**
   * Reads the forming candle again (and any after it), at most once per LIVE_CANDLE_REFRESH_MS while
   * trades land. A read belongs to the length and pair it was asked for: when the reader picks
   * another length or flips the pair, a pending read is dropped and an answer still on its way is
   * thrown away, so one series is never mixed into another.
   */
  const showing = useRef(candlesPath);
  const refreshing = useRef<{ timer: ReturnType<typeof setTimeout> | null; last: number }>({ timer: null, last: 0 });
  useEffect(() => {
    showing.current = candlesPath;
    const state = refreshing.current;
    return () => {
      clearTimeout(state.timer ?? undefined);
      state.timer = null;
    };
  }, [candlesPath]);
  // The head's price and day move with the chart (./MarketDay).
  const day = useMarketDay();
  const dayRef = useRef(day);
  useEffect(() => {
    dayRef.current = day;
  });
  const refreshCandles = useCallback(() => {
    dayRef.current?.traded();
    const state = refreshing.current;
    if (state.timer) return;
    const path = candlesPath;
    const run = async () => {
      state.timer = null;
      state.last = Date.now();
      const from = shownCandles.current.at(-1)?.start;
      try {
        const answer = await getFromApi(`${path}${from ? `&from=${Date.parse(from) / 1000}` : ""}`, Candles);
        if (showing.current !== path) return;
        shownCandles.current = mergeCandles(shownCandles.current, answer.candles);
        setCandlesFor({ path, state: { status: "loaded", data: { candles: shownCandles.current, tradeCount: answer.trade_count } } });
      } catch {
        // The next trade, or the next visit, reads it again.
      }
    };
    state.timer = setTimeout(run, Math.max(0, state.last + LIVE_CANDLE_REFRESH_MS - Date.now()));
  }, [candlesPath]);

  // ---- Trades ----
  const tradesPath = `/v1/markets/${market.address}/trades`;
  // The first page of trades the page drew is loaded from the first paint.
  const [tradesFor, setTradesFor] = useState<{ path: string; state: Loaded<TradesState> } | null>(() => (drawn.trades ? { path: tradesPath, state: { status: "loaded", data: drawn.trades } } : null));
  const trades: Loaded<TradesState> = tradesFor?.path === tradesPath ? tradesFor.state : { status: "loading" };
  const setTrades = useCallback((state: Loaded<TradesState>) => setTradesFor({ path: tradesPath, state }), [tradesPath]);
  const [tradesAttempt, setTradesAttempt] = useState(0);
  const [earlier, setEarlier] = useState<{ status: "idle" | "loading" } | { status: "failed"; message: string }>({ status: "idle" });
  /** Trades that arrived while the pointer or the focus was on the table, so no row moved under it (./heldTrades). */
  const [held, setHeld] = useState<Held>(NONE_HELD);
  const heldNow = useRef<Held>(NONE_HELD);
  const hold = useCallback((next: Held) => {
    heldNow.current = next;
    setHeld(next);
  }, []);
  const holding = useRef(false);
  /** Trades that arrived live, drawn with a brief wash for readers who allow motion. */
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const shownTrades = useRef<TradesState | null>(drawn.trades);
  const resyncDue = useRef(false);

  const show = useCallback(
    (state: TradesState) => {
      shownTrades.current = state;
      setTrades({ status: "loaded", data: state });
    },
    [setTrades],
  );

  /** New trades, from the room or a resync: at the top, unless the reader is on the table, when they wait. */
  const arrive = useCallback(
    (arriving: Trade[]) => {
      const current = shownTrades.current;
      if (!current || !arriving.length) return;
      const { fresh: fresher, updates } = sortArrivals([...current.list, ...heldNow.current.trades], arriving);
      // The indexer's copy of a fast-path trade replaces its provisional row where it stands.
      if (updates.length) {
        hold(holdArrivals(heldNow.current, updates.filter((u) => heldNow.current.trades.some((h) => h.signature === u.signature && h.event_index === u.event_index))));
        show({ ...current, list: mergeTrades(current.list, updates.filter((u) => current.list.some((t) => t.signature === u.signature && t.event_index === u.event_index))) });
      }
      if (!fresher.length) return;
      const now = shownTrades.current!;
      setFresh((before) => new Set([...before, ...fresher.map((t) => `${t.signature}:${t.event_index}`)]));
      if (holding.current) hold(holdArrivals(heldNow.current, fresher));
      else show({ ...now, list: mergeTrades(now.list, fresher) });
    },
    [hold, show],
  );

  /**
   * Whatever landed since the newest trade shown, through the API; with more than a page of them, the
   * newest page replaces the list, once the reader leaves the table if they are on it.
   */
  const catchUp = useCallback(async () => {
    const current = shownTrades.current;
    if (!current) {
      resyncDue.current = true;
      return;
    }
    const after = afterCursor(mergeTrades(current.list, heldNow.current.trades));
    try {
      if (!after) {
        const page = await getFromApi(`${tradesPath}?limit=${MARKET_TRADES_SHOWN}`, TradesPage);
        arrive(page.trades);
      } else {
        const page = await getFromApi(`${tradesPath}?limit=${MARKET_TRADES_SHOWN}&after=${after}`, TradesPage);
        if (page.next) {
          const taken = takeResyncPage(shownTrades.current ?? current, heldNow.current, { trades: page.trades, next: page.next }, holding.current);
          hold(taken.held);
          if (taken.shown !== shownTrades.current) show(taken.shown);
        } else arrive(page.trades);
      }
    } catch {
      // The room's next connection resyncs again.
    }
  }, [arrive, hold, show, tradesPath]);

  /** After the room opens: the trades and then the forming candle, and with it the head's day. */
  const resync = useCallback(async () => {
    await catchUp();
    refreshCandles();
  }, [catchUp, refreshCandles]);

  /**
   * Swaps missed while the room was away (a reconnection, or more at once than a room sends) came with no
   * market event: the market's shared answer, which the indexer kept with every market view the room sent,
   * is at least as new as the head (./MarketDay). Not on the room's first opening, just after the page read it.
   */
  const roomOpened = useRef(false);
  const caughtUp = useCallback(() => {
    dayRef.current?.refreshMarket();
    void resync();
  }, [resync]);

  useEffect(() => {
    // The trades the page drew, caught up behind what is shown (the chart reads its own); none drawn, the first page.
    if (tradesAttempt === 0 && shownTrades.current) {
      void catchUp();
      return;
    }
    const controller = new AbortController();
    shownTrades.current = null;
    getFromApi(`${tradesPath}?limit=${MARKET_TRADES_SHOWN}`, TradesPage, { signal: controller.signal }).then(
      (page) => {
        show({ list: page.trades, next: page.next });
        // The room opened while this page was read: what landed in between is read now.
        if (resyncDue.current) {
          resyncDue.current = false;
          void resync();
        }
      },
      (e: unknown) => !controller.signal.aborted && setTrades({ status: "failed", message: failureOf(e) }),
    );
    return () => controller.abort();
    // The resync is read through its ref-held state; reloading on its identity would refetch on every arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tradesPath, tradesAttempt, show, setTrades]);

  const releaseHeld = useCallback(() => {
    holding.current = false;
    const waiting = heldNow.current;
    const current = shownTrades.current;
    hold(NONE_HELD);
    if (current) {
      const next = released(current, waiting);
      if (next !== current) show(next);
    }
  }, [hold, show]);

  const loadEarlier = async () => {
    const current = shownTrades.current;
    if (!current?.next) return;
    setEarlier({ status: "loading" });
    try {
      const page = await getFromApi(`${tradesPath}?limit=${MARKET_TRADES_SHOWN}&before=${encodeURIComponent(current.next)}`, TradesPage);
      show({ list: mergeTrades(current.list, page.trades), next: page.next });
      setEarlier({ status: "idle" });
    } catch (e) {
      setEarlier({ status: "failed", message: failureOf(e) });
    }
  };

  useLiveRoom(LIVE_ROOMS.market(market.address), {
    onEvents: (events: LiveEvent[]) => {
      // More swaps landed at once than a room is sent: caught up through the API, as after a reconnection.
      // The market as the indexer read it after its swaps: the head's liquidity and day (./MarketDay).
      for (const e of events) if (e.type === "market") dayRef.current?.marketChanged(e.market);
      if (events.some((e) => e.type === "resync")) return caughtUp();
      const arriving = events.flatMap((e) => (e.type === "trade" && e.trade.market === market.address ? [e.trade] : []));
      if (!arriving.length) return;
      arrive(arriving);
      refreshCandles();
    },
    onOpen: () => {
      const reopened = roomOpened.current;
      roomOpened.current = true;
      if (reopened) caughtUp();
      else void resync();
    },
  });

  /** A trade the trade box sent, read back by the fast path: at the top of Trades now, replaced in place once the indexer has it. */
  const traded = useCallback(
    (arriving: Trade[]) => {
      arrive(arriving.filter((t) => t.market === market.address));
      refreshCandles();
    },
    [arrive, refreshCandles, market.address],
  );

  // ---- The trade column ----
  // It stays in view as the page scrolls; one taller than the window moves with the page, so it never
  // scrolls on its own and the strategy's card is never cut off, and it never jumps when it grows (#289).
  const tradeColumn = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const column = tradeColumn.current;
    if (!column) return;
    const gap = parseFloat(getComputedStyle(column).getPropertyValue("--aside-gap")) || 0;
    let top = gap;
    let scrollY = window.scrollY;
    let frame = 0;
    const place = () => {
      frame = 0;
      top = stickyTop({ top, scrolled: window.scrollY - scrollY, window: window.innerHeight, column: column.offsetHeight, gap });
      scrollY = window.scrollY;
      column.style.setProperty("--aside-top", `${top}px`);
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(place);
    };
    place();
    const observer = new ResizeObserver(later);
    observer.observe(column);
    window.addEventListener("resize", later);
    window.addEventListener("scroll", later, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", later);
      window.removeEventListener("scroll", later);
    };
  }, []);

  // ---- The chart's panel ----
  const baseMint = mintOf(pair.base);
  const quoteMint = mintOf(pair.quote);
  const last = candles.status === "loaded" ? candles.data.candles.at(-1) : undefined;

  const quoteLabel = <MintLabel {...mintLabelOf(market, quoteMint.mint)} />;
  const baseLabel = <MintLabel {...mintLabelOf(market, baseMint.mint)} />;

  const tradesPanel = (
    <section className={styles.tradesArea} aria-labelledby="panel-trades" aria-busy={trades.status === "loading"}>
      <h2 id="panel-trades" className={styles.srOnly}>
        Trades
      </h2>
      {heldCount(held).trades > 0 && (
        <div className={styles.tradesHead}>
          <button type="button" onClick={releaseHeld}>
            {heldCount(held).more ? `Show ${formatInteger(heldCount(held).trades)}+ new trades` : `Show ${plural(heldCount(held).trades, "new trade", "new trades")}`}
          </button>
        </div>
      )}
      {trades.status === "loading" && <Loading>Loading this market&apos;s trades…</Loading>}
      {trades.status === "failed" && (
        <Failure
          retry={() => {
            setTrades({ status: "loading" });
            setTradesAttempt((n) => n + 1);
          }}
        >
          Could not load this market&apos;s trades. {trades.message}
        </Failure>
      )}
      {trades.status === "loaded" && trades.data.list.length === 0 && (
        <Empty>
          <p>No swap has gone through Pipeline on this market yet.</p>
        </Empty>
      )}
      {trades.status === "loaded" && trades.data.list.length > 0 && (
        <>
          <div
            className={`${table.scroll} ${styles.tradesFrame}`}
            onPointerEnter={() => (holding.current = true)}
            onPointerLeave={releaseHeld}
            onFocus={() => (holding.current = true)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) releaseHeld();
            }}
          >
            <TradesTable trades={trades.data.list} pair={pair} decimals={decimals} symbols={market.mints} fresh={fresh} />
          </div>
          {/* The trade box's own two ends, and the chart's price (#243, PIPESCOPE-194, PIPESCOPE-195). */}
          <p className={styles.note}>
            Paid includes each fee taken from what was paid, Pipeline&apos;s and any integrator&apos;s such as {BRAND.name}&apos;s; Received is what arrived and stayed, less each fee taken from it; Price is before those fees, as on the chart.
          </p>
          {trades.data.next && (
            <div className={styles.more}>
              <button type="button" onClick={loadEarlier} disabled={earlier.status === "loading"}>
                {earlier.status === "loading" ? "Loading earlier trades…" : "Show earlier trades"}
              </button>
              {earlier.status === "failed" && (
                <Failure compact retry={loadEarlier}>
                  Could not load earlier trades. {earlier.message}
                </Failure>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
  // The count beside Trades: every swap of the pair, all time, as the chart counts them; a market of more than two mints trades other pairs too, so it has none.
  const tradeCount = market.mints.length === 2 && candles.status === "loaded" ? candles.data.tradeCount : null;

  return (
    <>
      <section className={`${styles.card} ${styles.chartArea}`} aria-labelledby="panel-price">
        <div className={styles.chartTop}>
          {/* Which price this is (#243, PIPESCOPE-195): the last trade's, as the chart's candles are priced, in the pair on show. */}
          <div className={styles.chartTitle}>
            <h2 id="panel-price" className={styles.chartHeading}>
              Price in {quoteLabel} for one {baseLabel}, before fees
            </h2>
            <a
              className={styles.flip}
              href={hrefWith({ flip: flipped ? null : "1" })}
              title="Show the price the other way round"
              onClick={(e) => {
                // A plain click flips in place; one that opens a new tab or window is the browser's.
                if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                showChart({ flip: flipped ? null : "1" });
              }}
            >
              Flip
            </a>
          </div>
          <div className={styles.lengths} role="group" aria-label="Candle length">
            {CHART_INTERVALS.map((length) => (
              <button
                key={length}
                type="button"
                aria-pressed={length === interval}
                onClick={() => showChart({ interval: length === CHART_OPENS_AT ? null : length })}
              >
                {length}
              </button>
            ))}
          </div>
        </div>
        {candles.status === "loading" && <Loading>Loading the chart…</Loading>}
        {candles.status === "failed" && (
          <Failure
            retry={() => {
              setCandles({ status: "loading" });
              setCandleAttempt((n) => n + 1);
            }}
          >
            Could not load the chart. {candles.message}
          </Failure>
        )}
        {candles.status === "loaded" && candles.data.candles.length === 0 && (
          <Empty>
            <p>No swap has gone through Pipeline on this market yet, so there is no price to chart.</p>
          </Empty>
        )}
        {candles.status === "loaded" && last && (
          <>
            <CandleChart candles={candles.data.candles} />
            {/* What a trade's price is, and how it differs from a quote, is the guide's (#308, "A trade's price"). */}
            <p className={styles.note}>
              From {plural(candles.data.tradeCount, "swap", "swaps")} through Pipeline on this market so far, priced before fees in the market&apos;s own tokens.
            </p>
          </>
        )}
      </section>

      <div ref={tradeColumn} className={styles.aside}>
        {canary.ok && canary.value.summary?.stranded ? (
          // A stranded market has no trade box: its strategy's current version can give no quote and take no swap.
          <StrandedPanel market={market} canary={canary.value} />
        ) : launch?.stage === "cancelled" ? (
          // A launch cancelled before it opened has none either: its curve never takes a swap (#457).
          <CancelledPanel />
        ) : launch?.stranded ? (
          // Nor a launch whose program no longer reads its curve, before Canary has seen it (#471).
          <StrandedLaunchPanel />
        ) : market.mints.every((m) => m.decimals !== null) ? (
          // Keyed on the trade link, so a new link for this market opens the box afresh from it (#130).
          <TradeBox key={tradeLinkKey(params)} market={market} canary={canary} containment={containment} onTraded={traded} />
        ) : (
          <p className={`${styles.card} ${styles.unread}`}>This market&apos;s mints have not been read yet, so it cannot be quoted. Try again in a minute.</p>
        )}
        {aside}
      </div>

      <div className={styles.tabsArea}>
        <MarketTabs label="This market" tabs={[{ id: "trades", label: "Trades", count: tradeCount, panel: tradesPanel }, ...tabs]} />
      </div>
    </>
  );
}

function TradesTable({
  trades,
  pair,
  decimals,
  symbols,
  fresh,
}: {
  trades: Trade[];
  pair: { base: string; quote: string };
  decimals: Readonly<Record<string, number | null>>;
  symbols: Market["mints"];
  fresh: ReadonlySet<string>;
}) {
  const label = (mint: string) => <MintLabel {...mintLabelOf({ mints: symbols }, mint)} />;
  const amount = (value: number | null, mint: string) => (
    <span>
      {value === null ? "not read" : formatAmount(value)} {label(mint)}
    </span>
  );
  return (
    <table className={`${table.table} ${styles.trades}`}>
      <thead>
        <tr>
          <th scope="col">When</th>
          <th scope="col">Side</th>
          <th scope="col" className={table.num}>
            Paid, fees included
          </th>
          <th scope="col" className={table.num}>
            Received
          </th>
          <th scope="col" className={table.num}>
            Price
          </th>
          <th scope="col">Trader</th>
          <th scope="col">Transaction</th>
        </tr>
      </thead>
      <tbody>
        {trades.map((t) => {
          const read = readTrade(t, pair, decimals);
          const id = `${t.signature}:${t.event_index}`;
          // Each cell names its place in a phone's rows (Market.module.css), and carries its column's name for a screen reader there.
          const name = (text: string) => <span className={styles.cellLabel}>{text}</span>;
          return (
            <tr key={id} className={`${table.row} ${styles.tradeRow} ${fresh.has(id) ? styles.fresh : ""}`}>
              <td data-cell="when">
                {name("When")}
                {t.block_time ? (
                  // Drawn on the server with the page since #425, and again in the browser a moment later: an age that moved on a second in between is the browser's to show.
                  <time dateTime={t.block_time} title={formatDate(new Date(t.block_time))} className={table.age} suppressHydrationWarning>
                    {formatAge(new Date(t.block_time))}
                  </time>
                ) : (
                  <span className={table.none}>slot {formatInteger(t.slot)}</span>
                )}
              </td>
              <td data-cell="side">
                {name("Side")}
                {/* A buy in the gain colour and a sale in the loss colour, each with its arrow and its word, so neither is told by colour alone (#263). */}
                <span className={`${styles.side} ${read.side === "Buy" ? styles.buy : styles.sell}`} data-tone={read.side === "Buy" ? "gain" : "loss"}>
                  <span className={styles.arrow} aria-hidden="true">
                    {read.side === "Buy" ? "▲" : "▼"}
                  </span>
                  {read.side}
                </span>
              </td>
              {/* On a phone, what was paid with what was received under it (Market.module.css); a table's two columns on wide screens. */}
              <td data-cell="swap">
                {name("Paid, fees included")}
                {amount(read.paid.amount, read.paid.mint)}
                <span className={styles.received}>
                  <span aria-hidden="true">→ </span>
                  {name("Received")}
                  {amount(read.received.amount, read.received.mint)}
                </span>
              </td>
              <td data-cell="paid" className={table.num}>
                {name("Paid, fees included")}
                {amount(read.paid.amount, read.paid.mint)}
              </td>
              <td data-cell="received" className={table.num}>
                {name("Received")}
                {amount(read.received.amount, read.received.mint)}
              </td>
              <td data-cell="price" className={table.num}>
                {name("Price")}
                <span className={styles.phoneMark} aria-hidden="true">
                  price{" "}
                </span>
                {read.price === null ? <span className={table.none}>not read</span> : <Price value={read.price} />}
                {/* A trade between two other mints of the market is priced in its own pair, which is named. */}
                {!read.pricedIn.onShow && (
                  <span className={styles.pricedIn}>
                    {label(read.pricedIn.quote)} for one {label(read.pricedIn.base)}
                  </span>
                )}
              </td>
              <td data-cell="trader">
                {name("Trader")}
                <ShortAddress address={t.trader} />
              </td>
              <td data-cell="tx">
                {name("Transaction")}
                <ShortSignature signature={t.signature} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
