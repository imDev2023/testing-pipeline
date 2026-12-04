// A launch curve's shape on the Launch tab (#305; docs/spec/pipescope-launches.md, The curve's shape):
// price against tokens sold, drawn from the curve account's own figures by terminal-api's launch-curve
// module, with its first token, where it stands now and graduation marked and keyed with their prices,
// then in plain words how far the price rises, what is held back for the pool and what a few example buys
// would move it to. A picture, never a quote: the trade box quotes the router.
//
// The line is an SVG stretched to the chart's box, its stroke kept a hairline whatever the stretch, and
// the marks and their tags are laid over it in percentages, so they stay round and legible at any width
// down to a 360 px phone. The price runs on a log scale: a launch curve rises ten thousand times.
import type { Market, MarketLaunch } from "terminal-api/contract";
import { buyMove, curveFigures, exampleBuys, shapeOf, type CurveFigures, type Scale } from "terminal-api/launch-curve";
import type { ReactNode } from "react";
import { LAUNCH_CURVE_EXAMPLE_SHARES } from "@/config";
import { formatMove, formatRise, LAUNCH_CURVE } from "@/content/launches";
import { formatTokenAmount } from "@/format";
import factStyles from "../facts/Facts.module.css";
import { MintLabel, mintLabelOf } from "../MintLabel";
import { Price } from "../Price";
import styles from "./Launch.module.css";

type Figures = NonNullable<MarketLaunch["launch"]>;

/** How many points the line is drawn through. */
const POINTS = 96;
/** The SVG's own box, which the chart stretches to its size. */
const BOX = 1000;

/** Where the curve's points fall in the chart's box, each from 0 to 1: across by tokens sold, down by price on a log scale. */
function placing(f: CurveFigures, forSale: bigint) {
  const lo = Math.log(Math.min(f.start.price, f.priceAt(0n)));
  // A curve's rounding can leave it a hair past its last token: the scale reaches it.
  const hi = Math.log(Math.max(f.graduation.price, f.now.price));
  const span = hi - lo;
  const within = (fraction: number) => Math.min(1, Math.max(0, fraction));
  return {
    x: (sold: bigint) => within(Number((sold * 1_000_000n) / forSale) / 1_000_000),
    y: (price: number) => (span > 0 ? within(1 - (Math.log(price) - lo) / span) : 0.5),
  };
}

const pc = (fraction: number) => `${(fraction * 100).toFixed(3)}%`;

export function LaunchCurve({ market, launch }: { market: Market; launch: Figures }) {
  const decimals = (mint: string) => market.mints.find((m) => m.mint === mint)?.decimals ?? null;
  const tokenDecimals = decimals(launch.token_mint);
  const quoteDecimals = decimals(launch.quote_mint);
  const frame = (children: ReactNode) => (
    <section className={factStyles.part} aria-label={LAUNCH_CURVE.title} data-curve="">
      <h3 className={factStyles.partTitle}>{LAUNCH_CURVE.title}</h3>
      {children}
    </section>
  );
  // An answer from before the API sent the curve's figures has none to draw.
  if (!launch.curve) return null;
  if (tokenDecimals === null || quoteDecimals === null) return frame(<p className={styles.note}>{LAUNCH_CURVE.noDecimals}</p>);

  const scale: Scale = { tokenDecimals, quoteDecimals };
  const shape = shapeOf(launch.curve);
  const f = curveFigures(shape, scale);
  if (!f) return frame(<p className={styles.note}>{LAUNCH_CURVE.cannotDraw}</p>);
  const at = placing(f, shape.forSale);
  // Whether the curve still trades on its line: open or not open yet, and not sold out.
  const onLine = (launch.stage === "on-curve" || launch.stage === "awaiting-funds") && shape.quote !== null;
  const quote = <MintLabel {...mintLabelOf(market, launch.quote_mint)} />;
  const token = <MintLabel {...mintLabelOf(market, launch.token_mint)} />;
  const quoteAmount = (raw: bigint) => (
    <span data-raw={String(raw)}>
      {formatTokenAmount(raw, quoteDecimals)} {quote}
    </span>
  );
  const price = (value: number) => (
    <>
      <Price value={value} /> {quote}
    </>
  );

  const line = Array.from({ length: POINTS + 1 }, (_, i) => {
    const sold = (shape.forSale * BigInt(i)) / BigInt(POINTS);
    return [at.x(sold) * BOX, at.y(f.priceAt(sold)) * BOX] as const;
  });
  const nowX = at.x(f.now.sold);
  const nowY = at.y(f.now.price);
  const toPath = (points: readonly (readonly [number, number])[]) => points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  // The part of the line already sold, shaded down to the axis.
  const soldPart = [...line.filter(([x]) => x <= nowX * BOX), [nowX * BOX, nowY * BOX] as const];
  const area = `${toPath(soldPart)} L${(nowX * BOX).toFixed(1)} ${BOX} L0 ${BOX} Z`;
  const nowName = onLine ? LAUNCH_CURVE.now : LAUNCH_CURVE.stoppedAt;
  const marks = [
    { mark: "start", name: LAUNCH_CURVE.start, x: 0, y: at.y(f.start.price), price: f.start.price },
    { mark: "now", name: nowName, x: nowX, y: nowY, price: f.now.price },
    { mark: "graduation", name: LAUNCH_CURVE.graduation, x: 1, y: at.y(f.graduation.price), price: f.graduation.price },
  ];
  const buys = onLine ? exampleBuys(shape, scale, LAUNCH_CURVE_EXAMPLE_SHARES) : [];

  return frame(
    <>
      <div className={styles.curve}>
        <span className={styles.axis}>{LAUNCH_CURVE.axisPrice}</span>
        <div className={styles.chart} role="img" aria-label={LAUNCH_CURVE.chart(formatRise(f.rise))}>
          <div className={styles.plot}>
            <svg className={styles.lines} viewBox={`0 0 ${BOX} ${BOX}`} preserveAspectRatio="none" aria-hidden="true">
              {[marks[0]!, marks[2]!].map((m) => (
                <line key={m.mark} className={styles.grid} x1={0} x2={BOX} y1={m.y * BOX} y2={m.y * BOX} vectorEffect="non-scaling-stroke" />
              ))}
              <path className={styles.soldArea} d={area} />
              <path className={styles.line} d={toPath(line)} vectorEffect="non-scaling-stroke" />
            </svg>
            {marks.map((m) => (
              <span key={m.mark} className={styles.mark} data-mark={m.mark} style={{ left: pc(m.x), top: pc(m.y) }} aria-hidden="true" />
            ))}
            {/* Tags off the line, which rises to the right: now's below and right of it before the middle (above and right near the axis), above and left past it; graduation's left of it at its height, above the line. */}
            <span className={styles.tag} data-side={nowX > 0.6 ? "above" : nowY > 0.75 ? "above-right" : "below"} style={{ left: pc(nowX), top: pc(nowY) }} aria-hidden="true">
              {nowName}
            </span>
            <span className={styles.tag} data-side="left" style={{ left: pc(1), top: pc(marks[2]!.y) }} aria-hidden="true">
              {LAUNCH_CURVE.graduation}
            </span>
          </div>
        </div>
        <span className={styles.axisSold}>
          <span>0</span>
          <span>{LAUNCH_CURVE.axisSold}</span>
          <span>{formatTokenAmount(shape.forSale, tokenDecimals)}</span>
        </span>
      </div>

      <dl className={styles.key}>
        {marks.map((m) => (
          <div key={m.mark} className={styles.keyEntry} data-key={m.mark}>
            <dt>
              <span className={styles.keyMark} data-mark={m.mark} aria-hidden="true" />
              {m.name}
            </dt>
            <dd>{price(m.price)}</dd>
          </div>
        ))}
        {f.poolPrice !== null && (
          <div className={styles.keyEntry} data-key="pool">
            <dt>{LAUNCH_CURVE.poolNow}</dt>
            <dd>{price(f.poolPrice)}</dd>
          </div>
        )}
      </dl>

      <p className={styles.state}>
        {LAUNCH_CURVE.rise} <strong className={styles.figure}>{LAUNCH_CURVE.times(formatRise(f.rise))}</strong>, from {price(f.start.price)} to {price(f.graduation.price)}.{" "}
        <span data-raw={String(shape.seeded)}>
          {formatTokenAmount(shape.seeded, tokenDecimals)} {token}
        </span>{" "}
        {LAUNCH_CURVE.seeded}
      </p>

      {onLine && (
        <div className={styles.buys}>
          <span className={styles.buysTitle}>{LAUNCH_CURVE.buys}</span>
          <ul className={styles.buyList}>
            {buys.map((size) => {
              const move = buyMove(shape, scale, size);
              return (
                move && (
                  <li key={String(size)} data-buy={String(size)}>
                    {quoteAmount(size)} {LAUNCH_CURVE.intoTheCurve} {LAUNCH_CURVE.wouldMove} {price(move.priceAfter)} <span className={styles.move}>({formatMove(move.priceAfter / f.now.price)})</span>
                  </li>
                )
              );
            })}
            {f.toComplete > 0n && (
              <li data-buy="rest">
                {quoteAmount(f.toComplete)} {LAUNCH_CURVE.intoTheCurve} {LAUNCH_CURVE.rest}
              </li>
            )}
          </ul>
        </div>
      )}

      <p className={styles.note}>
        {onLine ? LAUNCH_CURVE.nowIs : f.poolPrice !== null ? LAUNCH_CURVE.poolIs : null} {shape.feeInReservesBps > 0 && LAUNCH_CURVE.feeInReserves} {onLine && LAUNCH_CURVE.amountsAfterFees} {LAUNCH_CURVE.notAQuote}
      </p>
    </>,
  );
}
