"use client";

// The market page's head figures, live (#263, the approved mock-up's head and stat strip): the last
// trade's price with its change over 24 hours, and the stat strip (liquidity, the day's volume and
// trades, the day's range, Canary's round trip, the fees, when and by whom the market was created).
// One provider reads the market's hour candles in its own pair (../../marketDay) and the fee rates;
// Trades tells it when a swap lands, so the head moves with the chart. Every figure is the API's.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Candles, Fees, Market } from "terminal-api/contract";
import { ApiFailure, getFromApi } from "@/api";
import { LIVE_CANDLE_REFRESH_MS } from "@/config";
import { formatDate, formatDayOf, formatInteger, formatPercentPpm, formatPrice, formatTokenAmount } from "@/format";
import { dayFigures, dayPath, type Day, type DayFigures } from "@/marketDay";
import { feeFigure, feeNote, feeTotal, type FeeTotal } from "@/feeTotal";
import { useMarketOwnFee } from "@/products/marketFee";
import { ShortAddress } from "../Address";
import type { CanaryRead } from "../canary/MarketCanary";
import { inPairOrder, MintLiquidity } from "../MarketsTable";
import { MintLabel, mintLabelOf } from "../MintLabel";
import type { Loaded } from "../Panel";
import { Price, PriceSpelledOut } from "../Price";
import { Failure } from "../State";
import { StatStrip, type StripStat } from "../StatStrip";
import styles from "./MarketHead.module.css";

/** What the head reads: the day, the fee rates, and the market as the live room last sent it after a swap, null until then. */
type DayState = { day: Loaded<Day>; fees: Fees | null; market: Market | null; retry: () => void; traded: () => void; marketChanged: (market: Market) => void; refreshMarket: () => void };

const MarketDayContext = createContext<DayState | null>(null);

/**
 * The days pages drew that this browser has shown, by market and the server's read time: only a page
 * Back restores from the router's cache shows one again, and by then the reader may have seen a newer
 * day on it, so that one is read again.
 */
const drawnDaysShown = new Set<string>();

/** What the head reads, shared by its price and its stat strip; null outside a market page. */
export function useMarketDay(): DayState | null {
  return useContext(MarketDayContext);
}

/**
 * The head's reads, shared by its price, its stat strip and the trade box. The page reads the day and the
 * fee rates on the server and hands them in (`drawn`), so the price and the strip are in the first paint
 * and nothing moves when they arrive (#417, PIPESCOPE-334); what the server could not read, the browser
 * reads after the paint, and a drawn day it shows a second time it reads again behind what it shows. Keyed by the market where it is used, so another market's page starts afresh.
 */
export function MarketDayProvider({ market, drawn, children }: { market: Market; drawn: { day: Day | null; fees: Fees | null }; children: ReactNode }) {
  const path = dayPath(market);
  const [day, setDay] = useState<Loaded<Day>>(drawn.day ? { status: "loaded", data: drawn.day } : { status: "loading" });
  const [fees, setFees] = useState<Fees | null>(drawn.fees);
  const [live, setLive] = useState<Market | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Which day the page drew, and whether it drew the fees: the first read is then the server's, and Try again reads anew.
  const drawnDay = drawn.day ? `${market.address} ${drawn.day.at}` : null;
  const [drewDay, setDrewDay] = useState(drawnDay);
  const [drewFees] = useState(drawn.fees !== null);
  // The page drawn again on the server (router.refresh()): its newer day and fee rates are shown, as the
  // page's first read again, so an earlier Try again never reads over it, and the day is counted as shown,
  // so a Back to this payload reads it again.
  if (drawnDay !== null && drawnDay !== drewDay) {
    setDrewDay(drawnDay);
    setAttempt(0);
    setDay({ status: "loaded", data: drawn.day! });
    if (drawn.fees) setFees(drawn.fees);
  }

  useEffect(() => {
    // A day the page drew needs no read when first shown; shown again (a page Back restored from the
    // router's cache) it is read again behind what is shown, and kept if that read fails.
    const behind = attempt === 0 && drewDay !== null;
    if (behind && !drawnDaysShown.has(drewDay)) {
      drawnDaysShown.add(drewDay);
      return;
    }
    const controller = new AbortController();
    getFromApi(path, Candles, { signal: controller.signal }).then(
      (answer) => setDay({ status: "loaded", data: { candles: answer.candles, seconds: answer.seconds, at: Date.now() } }),
      (e: unknown) => !controller.signal.aborted && !behind && setDay({ status: "failed", message: e instanceof ApiFailure ? e.message : "Something went wrong on this page." }),
    );
    return () => controller.abort();
  }, [path, attempt, drewDay]);

  useEffect(() => {
    if (drewFees) return;
    const controller = new AbortController();
    getFromApi("/v1/fees", Fees, { signal: controller.signal }).then(setFees, () => undefined);
    return () => controller.abort();
  }, [drewFees]);

  // A swap landed: read the day again, at most once per LIVE_CANDLE_REFRESH_MS, behind what is shown, so
  // every figure in the head moves together. The market itself (its liquidity and its 24 hours, which the
  // page drew with the server's read) comes with the swap from the live room, read once by the indexer for
  // every viewer (#283), since the API's copy of it is shared for a period (SHARED_ANSWERS).
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => clearTimeout(timer.current ?? undefined), []);
  const traded = useCallback(() => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      getFromApi(path, Candles).then(
        (answer) => setDay({ status: "loaded", data: { candles: answer.candles, seconds: answer.seconds, at: Date.now() } }),
        () => undefined,
      );
    }, LIVE_CANDLE_REFRESH_MS);
  }, [path]);
  const marketChanged = useCallback((changed: Market) => {
    if (changed.address === market.address) setLive(changed);
  }, [market.address]);
  /** After the room reconnects or resyncs: the market read once, its shared answer (#283). */
  const refreshMarket = useCallback(() => {
    getFromApi(`/v1/markets/${market.address}`, Market).then(setLive, () => undefined);
  }, [market.address]);

  const retry = useCallback(() => {
    setDay({ status: "loading" });
    setAttempt((n) => n + 1);
  }, []);
  const value = useMemo(() => ({ day, fees, market: live, retry, traded, marketChanged, refreshMarket }), [day, fees, live, retry, traded, marketChanged, refreshMarket]);
  return <MarketDayContext.Provider value={value}>{children}</MarketDayContext.Provider>;
}

function useFigures(): { state: DayState; figures: DayFigures | null } {
  const state = useMarketDay()!;
  const figures = state.day.status === "loaded" ? dayFigures(state.day.data.candles, state.day.data.seconds, state.day.data.at) : null;
  return { state, figures };
}

/** A change as a chip: its arrow, its sign and its colour together, so none is told by colour alone. */
function Change({ ratio }: { ratio: number }) {
  const percent = Math.abs(ratio * 100);
  const flat = percent < 0.005;
  const kind = flat ? styles.flat : ratio > 0 ? styles.up : styles.down;
  return (
    <span className={`${styles.change} ${kind}`} data-tone={flat ? undefined : ratio > 0 ? "gain" : "loss"}>
      <span aria-hidden="true">{flat ? "" : ratio > 0 ? "▲ " : "▼ "}</span>
      {flat ? "no change" : `${ratio > 0 ? "+" : "−"}${percent.toFixed(2)}%`}
    </span>
  );
}

/** The head's price: the last trade's, before fees, in the market's own pair (#243, PIPESCOPE-195), and its change over the day. */
export function HeadPrice({ market }: { market: Market }) {
  const { state, figures } = useFigures();
  const quote = <MintLabel {...mintLabelOf(market, market.quote_mint)} />;
  const base = <MintLabel {...mintLabelOf(market, market.base_mint)} />;
  if (state.day.status === "failed")
    return (
      <div className={styles.price}>
        <Failure compact retry={state.retry}>
          Could not load this market&apos;s price. {state.day.message}
        </Failure>
      </div>
    );
  // Until the day is read, only a placeholder: nothing that may turn out untrue, as a price line on a market with no trade.
  if (!figures)
    return (
      <div className={styles.price} aria-busy="true">
        <p className={styles.priceFigure}>
          <span className={styles.priceValue}>…</span>
        </p>
      </div>
    );
  return (
    <div className={styles.price} aria-busy="false">
      {figures.price === null ? (
        <p className={styles.priceNone}>No trade yet, so no price</p>
      ) : (
        <>
          <p className={styles.priceFigure}>
            <span className={styles.priceValue}>
              <Price value={figures.price} />
            </span>{" "}
            <span className={styles.priceUnit}>{quote}</span>
          </p>
          <p className={styles.priceLine}>
            <span>for one {base}, last trade&apos;s price before fees</span>
            {figures.change && (
              <span className={styles.changeLine}>
                <Change ratio={figures.change.ratio} /> <span className={styles.since}>{figures.change.since === "day" ? "24h" : "since its first trade"}</span>
              </span>
            )}
          </p>
          <PriceSpelledOut value={figures.price} />
        </>
      )}
    </div>
  );
}

/** A token amount as a stat's figure, the token's name beside it as the stat's unit. */
function amountStat(raw: string | null, mint: string, market: Market): { figure: ReactNode; unit: ReactNode } {
  const held = market.mints.find((m) => m.mint === mint)!;
  return { figure: raw === null || held.decimals === null ? "not read" : formatTokenAmount(BigInt(raw), held.decimals), unit: <MintLabel {...mintLabelOf(market, mint)} /> };
}

const plural = (n: number, one: string, many: string) => `${formatInteger(n)} ${n === 1 ? one : many}`;

/**
 * A range as a stat's figure, low to high: it breaks only before "to", so where its cell is too
 * narrow for one line the high end goes under the low whole, never "0.25% to" over "0.75%" (#289).
 */
function FigureRange({ low, high }: { low: ReactNode; high: ReactNode }) {
  return (
    <>
      <span className={styles.whole}>{low}</span>{" "}
      <span className={styles.whole}>
        <span className={styles.to}>to</span> {high}
      </span>
    </>
  );
}

/** A total's figure: one rate, or its range from its lowest to its highest. */
function FeeFigure({ total }: { total: FeeTotal }) {
  const { low, high } = feeFigure(total);
  return low === high ? <>{low}</> : <FigureRange low={low} high={high} />;
}

/** The stat strip under the head (the card system's, #264): the market's key figures, each a cell, the day's from the hour candles. */
export function MarketStats({ market: drawn, canary }: { market: Market; canary: CanaryRead }) {
  const { state, figures } = useFigures();
  // The market as read again after a swap, else as the page drew it.
  const market = state.market ?? drawn;
  const quote = market.mints.find((m) => m.mint === market.quote_mint)!;
  const others = inPairOrder(market).filter((m) => m.mint !== quote.mint);
  const ordinary = canary.ok ? canary.value.summary?.ordinary : null;
  const fees = state.fees;
  const own = useMarketOwnFee(market);
  const total = fees && own ? feeTotal(fees, own, market.mints.map((m) => m.mint)) : null;
  const dayLoading = state.day.status === "loading";
  const quoteLabel = <MintLabel {...mintLabelOf(market, market.quote_mint)} />;
  const baseLabel = <MintLabel {...mintLabelOf(market, market.base_mint)} />;
  const stats: StripStat[] = [
    {
      key: "liquidity",
      label: "Liquidity",
      ...amountStat(quote.liquidity, quote.mint, market),
      note: others.length > 0 && (
        <>
          and{" "}
          {others.map((m, i) => (
            <span key={m.mint}>
              {i > 0 && ", "}
              <MintLiquidity market={market} mint={m} />
            </span>
          ))}
        </>
      ),
    },
    market.stats_24h.trades === 0
      ? { key: "volume", label: "Volume, 24h", figure: "none", note: "no trade in 24 hours" }
      : { key: "volume", label: "Volume, 24h", ...amountStat(market.stats_24h.volume_quote, quote.mint, market), note: plural(market.stats_24h.trades, "trade", "trades") },
    {
      key: "range",
      label: "24h range",
      // A day at one price is that price, never "0.0₅9322 to 0.0₅9322" (#289).
      figure: figures?.range ? (
        formatPrice(figures.range.low) === formatPrice(figures.range.high) ? (
          <Price value={figures.range.low} />
        ) : (
          <FigureRange low={<Price value={figures.range.low} />} high={<Price value={figures.range.high} />} />
        )
      ) : dayLoading ? (
        "…"
      ) : (
        "none"
      ),
      note: figures?.range ? (
        <>
          {quoteLabel} for one {baseLabel}
        </>
      ) : state.day.status === "failed" ? (
        "not read"
      ) : dayLoading ? null : (
        "no trade in 24 hours"
      ),
    },
    {
      key: "round-trip",
      label: "Round trip",
      figure: ordinary ? formatPercentPpm(ordinary.return_ppm) : "not run",
      unit: ordinary ? "back" : undefined,
      note: ordinary ? `Canary, ${ordinary.amount_words} in` : canary.ok ? "Canary has not traded it" : "Canary not read",
    },
    {
      key: "fees",
      label: "Fees",
      // What a swap here pays, Pipeline's fee, the market's own and Aviary's added up, from a sale to a buy paid in SOL, its parts under it (#398, PIPESCOPE-328).
      ...(total ? { figure: <FeeFigure total={total} />, unit: total.extra ? `+ ${total.extra}` : undefined, note: feeNote(total) } : { figure: "…" }),
    },
    {
      key: "created",
      label: "Created",
      figure: (
        <time dateTime={market.created_at} title={formatDate(new Date(market.created_at))}>
          {formatDayOf(new Date(market.created_at))}
        </time>
      ),
      note: (
        <>
          by <ShortAddress address={market.created_by} />
        </>
      ),
    },
  ];
  return <StatStrip stats={stats} label="This market's figures" className={styles.stats} />;
}
