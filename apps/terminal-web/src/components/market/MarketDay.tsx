"use client";

// The market page's head figures, live (#263, the approved mock-up's head and stat strip): the last
// trade's price with its change over 24 hours, and the stat strip (liquidity, the day's volume and
// trades, the day's range, Canary's round trip, the fees, when and by whom the market was created).
// One provider reads the market's hour candles in its own pair (../../marketDay) and the fee rates;
// Trades tells it when a swap lands, so the head moves with the chart. Every figure is the API's.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Candles, Fees, Market } from "terminal-api/contract";
import { ApiFailure, getFromApi } from "@/api";
import { BRAND } from "@/brand";
import { LIVE_CANDLE_REFRESH_MS } from "@/config";
import { formatDate, formatDayOf, formatInteger, formatPercentPpm, formatTokenAmount } from "@/format";
import { DAY_CANDLES, dayFigures, type DayFigures } from "@/marketDay";
import { formatBps } from "@/trade";
import { ShortAddress } from "../Address";
import type { CanaryRead } from "../canary/MarketCanary";
import { inPairOrder, MintLiquidity } from "../MarketsTable";
import { MintLabel, mintLabelOf } from "../MintLabel";
import type { Loaded } from "../Panel";
import { Price, PriceSpelledOut } from "../Price";
import { Failure } from "../State";
import styles from "./MarketHead.module.css";

/** The hour candles as read, and when: the day is the 24 hours before that read. */
type Day = { candles: Candles["candles"]; seconds: number; at: number };
/** What the head reads: the day, the fee rates, and the market read again after each swap, null until then. */
type DayState = { day: Loaded<Day>; fees: Fees | null; market: Market | null; retry: () => void; traded: () => void };

const MarketDayContext = createContext<DayState | null>(null);

/** What the head reads, shared by its price and its stat strip; null outside a market page. */
export function useMarketDay(): DayState | null {
  return useContext(MarketDayContext);
}

export function MarketDayProvider({ market, children }: { market: Market; children: ReactNode }) {
  const path = `/v1/markets/${market.address}/candles?interval=1h&limit=${DAY_CANDLES}&base=${market.base_mint}&quote=${market.quote_mint}`;
  const [day, setDay] = useState<Loaded<Day>>({ status: "loading" });
  const [fees, setFees] = useState<Fees | null>(null);
  const [live, setLive] = useState<Market | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    getFromApi(path, Candles, { signal: controller.signal }).then(
      (answer) => setDay({ status: "loaded", data: { candles: answer.candles, seconds: answer.seconds, at: Date.now() } }),
      (e: unknown) => !controller.signal.aborted && setDay({ status: "failed", message: e instanceof ApiFailure ? e.message : "Something went wrong on this page." }),
    );
    return () => controller.abort();
  }, [path, attempt]);

  useEffect(() => {
    const controller = new AbortController();
    getFromApi("/v1/fees", Fees, { signal: controller.signal }).then(setFees, () => undefined);
    return () => controller.abort();
  }, []);

  // A swap landed: read the day and the market again (its liquidity and its 24 hours, which the page drew
  // with the server's read), at most once per LIVE_CANDLE_REFRESH_MS, behind what is shown, so every
  // figure in the head moves together.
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
      getFromApi(`/v1/markets/${market.address}`, Market).then(setLive, () => undefined);
    }, LIVE_CANDLE_REFRESH_MS);
  }, [path, market.address]);

  const retry = useCallback(() => {
    setDay({ status: "loading" });
    setAttempt((n) => n + 1);
  }, []);
  const value = useMemo(() => ({ day, fees, market: live, retry, traded }), [day, fees, live, retry, traded]);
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

/** One cell of the stat strip: its name, its figure and a line under it. */
function Stat({ name, figure, under, long = false }: { name: string; figure: ReactNode; under?: ReactNode; long?: boolean }) {
  return (
    <div className={styles.stat}>
      <dt>{name}</dt>
      <dd className={long ? `${styles.figure} ${styles.long}` : styles.figure}>{figure}</dd>
      {under && <dd className={styles.under}>{under}</dd>}
    </div>
  );
}

/** A token amount as a stat's figure: the number large, the token's name beside it at the text's size. */
function Figure({ raw, mint, market }: { raw: string | null; mint: string; market: Market }) {
  const held = market.mints.find((m) => m.mint === mint)!;
  return (
    <>
      {raw === null || held.decimals === null ? "not read" : formatTokenAmount(BigInt(raw), held.decimals)} <span className={styles.unit}><MintLabel {...mintLabelOf(market, mint)} /></span>
    </>
  );
}

const plural = (n: number, one: string, many: string) => `${formatInteger(n)} ${n === 1 ? one : many}`;

/** The stat strip under the head: the market's key figures, each a cell, the day's from the hour candles. */
export function StatStrip({ market: drawn, canary }: { market: Market; canary: CanaryRead }) {
  const { state, figures } = useFigures();
  // The market as read again after a swap, else as the page drew it.
  const market = state.market ?? drawn;
  const quote = market.mints.find((m) => m.mint === market.quote_mint)!;
  const others = inPairOrder(market).filter((m) => m.mint !== quote.mint);
  const ordinary = canary.ok ? canary.value.summary?.ordinary : null;
  const fees = state.fees;
  const charged = fees?.fee_mints.some((f) => market.mints.some((m) => m.mint === f.mint)) ?? false;
  const dayLoading = state.day.status === "loading";
  return (
    <dl className={styles.strip} aria-label="This market's figures">
      <Stat
        name="Liquidity"
        figure={<Figure raw={quote.liquidity} mint={quote.mint} market={market} />}
        under={
          others.length > 0 && (
            <>
              and{" "}
              {others.map((m, i) => (
                <span key={m.mint}>
                  {i > 0 && ", "}
                  <MintLiquidity market={market} mint={m} />
                </span>
              ))}
            </>
          )
        }
      />
      <Stat
        name="Volume, 24h"
        figure={market.stats_24h.trades === 0 ? "none" : <Figure raw={market.stats_24h.volume_quote} mint={quote.mint} market={market} />}
        under={market.stats_24h.trades === 0 ? "no trade in 24 hours" : plural(market.stats_24h.trades, "trade", "trades")}
      />
      <Stat
        name="24h range"
        long
        figure={
          figures?.range ? (
            <>
              <Price value={figures.range.low} /> <span className={styles.to}>to</span> <Price value={figures.range.high} />
            </>
          ) : dayLoading ? (
            "…"
          ) : (
            "none"
          )
        }
        under={
          figures?.range ? (
            <>
              <MintLabel {...mintLabelOf(market, market.quote_mint)} /> for one <MintLabel {...mintLabelOf(market, market.base_mint)} />
            </>
          ) : state.day.status === "failed" ? (
            "not read"
          ) : dayLoading ? null : (
            "no trade in 24 hours"
          )
        }
      />
      <Stat
        name="Round trip"
        figure={
          ordinary ? (
            <>
              {formatPercentPpm(ordinary.return_ppm)} <span className={styles.unit}>back</span>
            </>
          ) : (
            "not run"
          )
        }
        under={ordinary ? `Canary, ${ordinary.amount_words} in` : canary.ok ? "Canary has not traded it" : "Canary not read"}
      />
      <Stat
        name="Fees"
        // Aviary's fee is charged only on a swap paid in a fee mint, so where the market has one the fee is a range: a sale into it pays Pipeline's alone.
        figure={fees ? (charged ? `${formatBps(fees.pipeline_fee_bps)} to ${formatBps(fees.pipeline_fee_bps + fees.integrator_fee_bps)}` : formatBps(fees.pipeline_fee_bps)) : "…"}
        long={charged}
        under={
          fees &&
          (charged
            ? `Pipeline ${formatBps(fees.pipeline_fee_bps)}, and ${BRAND.name} ${formatBps(fees.integrator_fee_bps)} when paying in ${fees.fee_mints.map((m) => m.symbol).join(" or ")}`
            : `Pipeline ${formatBps(fees.pipeline_fee_bps)}; no ${BRAND.name} fee here`)
        }
      />
      <Stat
        name="Created"
        figure={
          <time dateTime={market.created_at} title={formatDate(new Date(market.created_at))}>
            {formatDayOf(new Date(market.created_at))}
          </time>
        }
        under={
          <>
            by <ShortAddress address={market.created_by} />
          </>
        }
      />
    </dl>
  );
}
