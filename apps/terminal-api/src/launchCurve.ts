// A launch curve's shape (#305; docs/spec/pipescope-launches.md, The curve's shape): the one module that
// works out, from a curve account's own figures, the price at each point of the curve, where it opened,
// stands and graduates, how many times its price rises, and what a buy would move it to. Every readable
// curve (Pipeline UBC 1.2, the launch, perp and gacha curves) is a constant-product curve over virtual
// reserves: it prices as if it held `virtualQuote + quote` of the quote token and `tokensAtStart - sold`
// tokens, so at `sold` tokens sold its price is `k / (tokensAtStart - sold)²` on its invariant `k`.
//
// The line is drawn on the invariant the curve holds now, so the point it stands at lies on it
// (PIPESCOPE-267); its first token's price comes from its starting reserves. This is a picture, never a
// quote: the trade box's quote is the router's (`GET /v1/quote`). Pure, with no imports, so the web
// app draws with the same code the tests check.

/** The figures a curve is drawn from, as `terminal-indexer`'s readers take them from its account. */
export type CurveShape = {
  virtualQuote: bigint;
  /** The quote the curve holds on its line; null once a curve that sells out became a pool. */
  quote: bigint | null;
  tokensAtStart: bigint;
  sold: bigint;
  forSale: bigint;
  /** Tokens held back to seed the pool at graduation. */
  seeded: bigint;
  feeInReservesBps: number;
  pool: { quote: bigint; tokens: bigint } | null;
};

/** A curve's figures as `GET /v1/markets/{market}/launch` says them (`curve`, in strings of smallest units). */
export type CurveFiguresJson = {
  virtual_quote: string;
  quote: string | null;
  tokens_at_start: string;
  sold: string;
  for_sale: string;
  seeded: string;
  fee_in_reserves_bps: number;
  pool: { quote: string; tokens: string } | null;
};

/** The shape a launch read's `curve` says. */
export const shapeOf = (j: CurveFiguresJson): CurveShape => ({
  virtualQuote: BigInt(j.virtual_quote),
  quote: j.quote === null ? null : BigInt(j.quote),
  tokensAtStart: BigInt(j.tokens_at_start),
  sold: BigInt(j.sold),
  forSale: BigInt(j.for_sale),
  seeded: BigInt(j.seeded),
  feeInReservesBps: j.fee_in_reserves_bps,
  pool: j.pool && { quote: BigInt(j.pool.quote), tokens: BigInt(j.pool.tokens) },
});

/** The two mints' decimals, which turn a price in smallest units into quote for one whole token. */
export type Scale = { tokenDecimals: number; quoteDecimals: number };

/** A point of the curve: tokens sold, in the token's smallest units, and the price there, in quote for one whole token. */
export type CurvePoint = { sold: bigint; price: number };

export type CurveFigures = {
  /** Its first token, priced from its starting reserves. */
  start: CurvePoint;
  /** Where it stands on its line now: its next token's price before fees; its last token's once its line ended. */
  now: CurvePoint;
  /** Its last curve token, at which its pool opens. */
  graduation: CurvePoint;
  /** How many times the price rises from its first token to graduation. */
  rise: number;
  /** The quote, reaching the curve after every fee, that buys every token left on its line; 0 once it ended. */
  toComplete: bigint;
  /** The quote its whole line takes from its first token to graduation, on its invariant now. */
  wholeRaise: bigint;
  /** A curve that sold out into a pool: the pool's price now. */
  poolPrice: number | null;
  /** The price on the line at `sold` tokens sold. */
  priceAt: (sold: bigint) => number;
};

/** `n / d` as a number, for two positive integers each well inside a double's range. */
const ratio = (n: bigint, d: bigint) => Number(n) / Number(d);
const ceilDiv = (n: bigint, d: bigint) => (n + d - 1n) / d;

/** A price in smallest units, quote over tokens, as quote for one whole token. */
const wholeTokenPrice = (raw: number, scale: Scale) => raw * 10 ** (scale.tokenDecimals - scale.quoteDecimals);

/** The curve's reserves on its line now, `[x, y]`, and its invariant `k = x·y`. */
function reserves(c: CurveShape): { x: bigint; y: bigint; k: bigint } {
  const sold = c.quote === null ? c.forSale : c.sold;
  const y = c.tokensAtStart - sold;
  // A curve that sold out kept no record of its line's last reserves: they are its starting invariant at its end.
  const x = c.quote === null ? ceilDiv(c.virtualQuote * c.tokensAtStart, y) : c.virtualQuote + c.quote;
  return { x, y, k: x * y };
}

/**
 * Whether the figures make a line: a token side left at graduation and where it stands, and a virtual
 * quote, so no price divides by zero or falls to nothing. Any other account is drawn as
 * nothing, never as a guess.
 */
const drawable = (c: CurveShape) => c.virtualQuote > 0n && c.forSale > 0n && c.tokensAtStart > c.forSale && c.tokensAtStart > c.sold;

/** The curve's figures, or null when its account's figures make no line (`drawable`). */
export function curveFigures(c: CurveShape, scale: Scale): CurveFigures | null {
  if (!drawable(c)) return null;
  const { x, y, k } = reserves(c);
  const priceAt = (sold: bigint) => {
    const left = c.tokensAtStart - sold;
    return wholeTokenPrice(ratio(k, left * left), scale);
  };
  const end = c.tokensAtStart - c.forSale;
  const start = { sold: 0n, price: wholeTokenPrice(ratio(c.virtualQuote, c.tokensAtStart), scale) };
  const graduation = { sold: c.forSale, price: priceAt(c.forSale) };
  const left = c.forSale - (c.tokensAtStart - y);
  return {
    start,
    now: { sold: c.tokensAtStart - y, price: wholeTokenPrice(ratio(x, y), scale) },
    graduation,
    rise: graduation.price / start.price,
    // The launch curves' `cost_for`: ceil(x·left / (y − left)).
    toComplete: left > 0n ? ceilDiv(x * left, y - left) : 0n,
    wholeRaise: ceilDiv(k, end) - ceilDiv(k, c.tokensAtStart),
    poolPrice: c.pool && c.pool.tokens > 0n ? wholeTokenPrice(ratio(c.pool.quote, c.pool.tokens), scale) : null,
    priceAt,
  };
}

/** What a buy of `quoteIn`, reaching the curve after every fee, takes and moves the price to; null when it would complete the curve, or the curve no longer trades on its line. */
export function buyMove(c: CurveShape, scale: Scale, quoteIn: bigint): { tokens: bigint; priceAfter: number } | null {
  if (quoteIn <= 0n || c.quote === null || !drawable(c)) return null;
  const { x, y } = reserves(c);
  // The curves' `out_given_in`: floor(y·in / (x + in)).
  const tokens = (y * quoteIn) / (x + quoteIn);
  if (tokens >= c.forSale - c.sold || tokens === 0n) return null;
  return { tokens, priceAfter: wholeTokenPrice(ratio(x + quoteIn, y - tokens), scale) };
}

/** `value` rounded down to 1, 2 or 5 of a power of ten; 0 below 1. */
function roundedDown(value: bigint): bigint {
  if (value < 1n) return 0n;
  const power = 10n ** BigInt(value.toString().length - 1);
  const lead = value / power;
  return (lead >= 5n ? 5n : lead >= 2n ? 2n : 1n) * power;
}

/** The example buys (PIPESCOPE-268): each share of the curve's whole raise, rounded down to 1, 2 or 5 of a power of ten, only those below what completes it, without repeats. */
export function exampleBuys(c: CurveShape, scale: Scale, shares: readonly number[]): bigint[] {
  const f = curveFigures(c, scale);
  if (!f) return [];
  const sizes = shares.map((share) => roundedDown(BigInt(Math.floor(Number(f.wholeRaise) * share)))).filter((size) => size > 0n && size < f.toComplete);
  return [...new Set(sizes)].sort((a, b) => (a < b ? -1 : 1));
}

/** The power of ten of a price's fourth significant figure, after rounding to four (9999.6 rounds to 10000, one power up). */
function fourthFigure(price: number): number {
  const exponent = Math.floor(Math.log10(price)) - 3;
  return Math.round(price / 10 ** exponent) >= 10_000 ? exponent + 1 : exponent;
}

/**
 * How many units of the fourth significant figure two prices are apart, at the larger one's: how a drawn
 * price now is checked against the router's for the market, which must be at most one (PIPESCOPE-269).
 */
export function ticksApart(a: number, b: number): number {
  const at = fourthFigure(Math.max(a, b));
  return Math.abs(Math.round(a / 10 ** at) - Math.round(b / 10 ** at));
}
