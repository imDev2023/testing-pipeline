"use client";

// Adapted from Top-pad b833a7b, apps/web/src/components/coin/CandleChart.tsx; owned here since.
// The market page's chart (docs/spec/pipescope-screens.md, Chart; PIPESCOPE-69; #263, the approved
// mock-up): TradingView Lightweight Charts v5 drawing Aviary's own candles for the pair on show, an
// up candle in the gain colour and a down candle in the loss colour, with each period's volume in the
// quote mint under them in the same colours, softer, and the last price marked on its axis, all from
// the theme's tokens, so it follows the theme. Over it, the candle under the pointer, or the latest.
import {
  CandlestickSeries,
  ColorType,
  createChart,
  HistogramSeries,
  LineStyle,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import type { Candle } from "terminal-api/contract";
import { clearOfTag, formatPriceAxis, formatTimeTick } from "@/chartAxes";
import { CHART_CANDLE_SPACING_PX } from "@/config";
import { formatDate, formatInteger, formatPrice } from "@/format";
import { Price } from "../Price";
import styles from "./Market.module.css";

/** A token of the theme, resolved to the colour it is now: tokens are written as light-dark(), which only an element can resolve. */
function themeColor(probe: HTMLElement, token: string): string {
  probe.style.color = `var(${token})`;
  return getComputedStyle(probe).color;
}

function palette(probe: HTMLElement) {
  const font = getComputedStyle(document.documentElement).getPropertyValue("--font-sans").trim();
  return {
    sheet: themeColor(probe, "--sheet"),
    ink: themeColor(probe, "--ink"),
    ink2: themeColor(probe, "--ink2"),
    rule: themeColor(probe, "--rule"),
    gain: themeColor(probe, "--gain"),
    loss: themeColor(probe, "--loss"),
    gainSoft: themeColor(probe, "--chart-volume-gain"),
    lossSoft: themeColor(probe, "--chart-volume-loss"),
    font,
  };
}

/** The candle colours and the volume's, from the palette. */
const candleColors = (c: ReturnType<typeof palette>) => ({ upColor: c.gain, downColor: c.loss, borderUpColor: c.gain, borderDownColor: c.loss, wickUpColor: c.gain, wickDownColor: c.loss });

/** The chart's text size, in pixels, on its axes and their labels. */
const FONT_SIZE = 12;
/**
 * How far an axis label's middle must be from the last price's tag's middle to be drawn whole beside
 * it: half the tag (the text and Lightweight Charts' 3 px above and below it at 12 px) and half a
 * label, and a pixel between them (#289).
 */
const TAG_CLEARANCE = (FONT_SIZE + FONT_SIZE / 2) / 2 + FONT_SIZE / 2 + 1;
/** The price axis's margins: the candles above the volume, which keeps to the lowest fifth. */
const PRICE_MARGINS = { top: 0.1, bottom: 0.24 };

type Bar = CandlestickData<UTCTimestamp>;
const barOf = (c: Candle): Bar => ({ time: (Date.parse(c.start) / 1000) as UTCTimestamp, open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close) });
/** A period's volume in the quote mint's smallest units: only its height against the others matters, on a scale of its own with no labels. */
const volumeOf = (c: Candle, colors: { gain: string; loss: string }): HistogramData<UTCTimestamp> => ({
  time: (Date.parse(c.start) / 1000) as UTCTimestamp,
  value: Number(c.volume_quote),
  color: Number(c.close) >= Number(c.open) ? colors.gain : colors.loss,
});

export function CandleChart({ candles }: { candles: Candle[] }) {
  const box = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volume = useRef<ISeriesApi<"Histogram"> | null>(null);
  const volumeColors = useRef({ gain: "", loss: "" });
  const drawn = useRef<Candle[]>([]);
  const [hovered, setHovered] = useState<Candle | null>(null);
  const latest = useRef(candles);
  useEffect(() => {
    latest.current = candles;
  });

  useEffect(() => {
    const colors = palette(probe.current!);
    /**
     * The price axis's labels, in one notation (#250), less any the last price's tag would be drawn
     * over (#289): Lightweight Charts draws the tag on top of the axis's labels and hides none of them.
     */
    const axisLabels = (prices: number[]) => {
      const s = series.current;
      const close = latest.current.at(-1)?.close;
      const labels = formatPriceAxis(prices);
      if (!s || close === undefined) return labels;
      const ys = prices.map((p) => s.priceToCoordinate(p));
      const tag = s.priceToCoordinate(Number(close));
      const drawn = clearOfTag(labels, ys, tag, TAG_CLEARANCE);
      // What the axis draws, and where, which the canvas does not tell a test: the end-to-end suite reads it (#289).
      box.current?.setAttribute("data-axis", JSON.stringify({ tag, clearance: TAG_CLEARANCE, labels: drawn.map((label, i) => ({ label, y: ys[i] })) }));
      return drawn;
    };
    const created = createChart(box.current!, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: colors.ink2, fontFamily: colors.font, fontSize: FONT_SIZE, attributionLogo: false },
      // Price levels across the chart, and no lines down it, so the candles stand out.
      grid: { vertLines: { visible: false }, horzLines: { color: colors.rule } },
      // The candles above the volume, which keeps to the lowest fifth.
      rightPriceScale: { borderColor: colors.rule, entireTextOnly: true, scaleMargins: PRICE_MARGINS },
      // A steady width per candle, the newest at the right with a little room, so a lone candle is drawn at a readable size.
      // Day labels say they are days ("28 Nov"), beside hours in UTC, as the legend writes them (#250).
      timeScale: { borderColor: colors.rule, timeVisible: true, secondsVisible: false, barSpacing: CHART_CANDLE_SPACING_PX, rightOffset: 2, tickMarkFormatter: formatTimeTick },
      crosshair: { vertLine: { color: colors.ink2, labelBackgroundColor: colors.ink }, horzLine: { color: colors.ink2, labelBackgroundColor: colors.ink } },
      // The crosshair's label is one price; the axis's labels are written together, in one notation (#250).
      localization: { priceFormatter: formatPrice, tickmarksPriceFormatter: axisLabels },
    });
    const volumeSeries = created.addSeries(HistogramSeries, { priceScaleId: "volume", priceLineVisible: false, lastValueVisible: false, priceFormat: { type: "volume" } });
    created.priceScale("volume").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 }, visible: false });
    volumeColors.current = { gain: colors.gainSoft, loss: colors.lossSoft };
    const candleSeries = created.addSeries(CandlestickSeries, {
      ...candleColors(colors),
      // The last price, dashed across the chart and labelled on its axis.
      priceLineVisible: true,
      priceLineStyle: LineStyle.Dashed,
      priceLineWidth: 1,
      lastValueVisible: true,
      priceFormat: { type: "custom", formatter: formatPrice, minMove: 1e-15 },
      // One swap, or swaps all at one price, would give the scale no height to draw in.
      autoscaleInfoProvider: (original: () => { priceRange: { minValue: number; maxValue: number } | null } | null) => {
        const scale = original();
        if (scale?.priceRange && scale.priceRange.minValue === scale.priceRange.maxValue) {
          const v = scale.priceRange.minValue;
          scale.priceRange = { minValue: v * 0.97, maxValue: v * 1.03 };
        }
        return scale;
      },
    });
    created.subscribeCrosshairMove((param) => {
      const time = param.time as number | undefined;
      setHovered(time === undefined ? null : (latest.current.find((c) => Date.parse(c.start) / 1000 === time) ?? null));
    });
    chart.current = created;
    series.current = candleSeries;
    volume.current = volumeSeries;

    // The theme: the footer's control sets data-theme, and the device's choice applies until it does.
    const repaint = () => {
      const c = palette(probe.current!);
      created.applyOptions({
        layout: { textColor: c.ink2 },
        grid: { horzLines: { color: c.rule } },
        rightPriceScale: { borderColor: c.rule },
        timeScale: { borderColor: c.rule },
        crosshair: { vertLine: { color: c.ink2, labelBackgroundColor: c.ink }, horzLine: { color: c.ink2, labelBackgroundColor: c.ink } },
      });
      candleSeries.applyOptions(candleColors(c));
      volumeColors.current = { gain: c.gainSoft, loss: c.lossSoft };
      volumeSeries.setData(latest.current.map((x) => volumeOf(x, volumeColors.current)));
    };
    const observer = new MutationObserver(repaint);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const device = window.matchMedia("(prefers-color-scheme: dark)");
    device.addEventListener("change", repaint);
    return () => {
      observer.disconnect();
      device.removeEventListener("change", repaint);
      created.remove();
      chart.current = null;
      series.current = null;
      volume.current = null;
      drawn.current = [];
    };
  }, []);

  useEffect(() => {
    const s = series.current;
    if (!s) return;
    const before = drawn.current;
    // A live update only changes the forming candle or adds the next: drawn in place, the view stays where the reader left it.
    const tail = before.length && candles.length >= before.length && candles.slice(0, before.length - 1).every((c, i) => c === before[i]);
    if (tail) {
      for (const c of candles.slice(before.length - 1)) {
        s.update(barOf(c));
        volume.current?.update(volumeOf(c, volumeColors.current));
      }
    } else {
      s.setData(candles.map(barOf));
      volume.current?.setData(candles.map((c) => volumeOf(c, volumeColors.current)));
      chart.current?.timeScale().applyOptions({ barSpacing: CHART_CANDLE_SPACING_PX });
      chart.current?.timeScale().scrollToRealTime();
    }
    drawn.current = candles;
    // The axis keeps its labels until its range or margins change, but the tag moves with each trade:
    // setting the margins again has its labels written again, clear of where the tag is now (#289).
    chart.current?.priceScale("right").applyOptions({ scaleMargins: PRICE_MARGINS });
  }, [candles]);

  const shown = hovered ?? candles.at(-1) ?? null;
  return (
    <div className={styles.chartFrame}>
      <span ref={probe} hidden />
      <p className={styles.legend} aria-live="off">
        {shown && (
          <>
            <span>{formatDate(new Date(shown.start))}</span>
            <span>
              Open <b><Price value={Number(shown.open)} /></b>
            </span>
            <span>
              High <b><Price value={Number(shown.high)} /></b>
            </span>
            <span>
              Low <b><Price value={Number(shown.low)} /></b>
            </span>
            <span>
              Close <b><Price value={Number(shown.close)} /></b>
            </span>
            <span>
              {formatInteger(shown.trades)} {shown.trades === 1 ? "trade" : "trades"}
            </span>
          </>
        )}
      </p>
      <div ref={box} className={styles.chart} role="img" aria-label="Price chart, one candle per period, with each period's volume under it" />
    </div>
  );
}
