// What the create forms' earnings calculator shows (#306; docs/spec/pipescope-screens.md, "What your
// settings earn"): for each receiver, what a buy and a sale of the size chosen pay it, and what it
// would receive a day and a month at the daily volume typed, half of it buys and half sales, a month
// of 30 days (PIPESCOPE-275, the screens' config module).
import { EARNINGS } from "@/config";
import { buySplit, saleSplit, type FeeModel, type RouterRates, type Share } from "./split";

/** One receiver's figures: of a buy and of a sale of the size chosen, and a day and a month at the volume typed. */
export type Figures = { buy: Share; sale: Share; day: Share; month: Share };

export type Estimate = {
  /** By receiver: the strategy's own parts' keys (./models), then `pipeline` and `aviary`. */
  rows: ReadonlyMap<string, Figures>;
  /** Every receiver together. */
  total: Figures;
};

const BPS = 10_000n;
const ZERO: Share = { amount: 0n, about: false };
const add = (a: Share, b: Share): Share => ({ amount: a.amount + b.amount, about: a.about || b.about });
const times = (a: Share, n: bigint): Share => ({ amount: a.amount * n, about: a.about });

/** The figures for a trade `size` and a `dailyVolume`, both in the quote mint's smallest units. */
export function estimate(model: FeeModel, rates: RouterRates, { size, dailyVolume }: { size: bigint; dailyVolume: bigint }): Estimate {
  const buy = buySplit(size, model, rates);
  const sale = saleSplit(size, model, rates);
  const bought = (dailyVolume * BigInt(EARNINGS.buyShareBps)) / BPS;
  const dayBuys = buySplit(bought, model, rates);
  const daySales = saleSplit(dailyVolume - bought, model, rates);
  const days = BigInt(EARNINGS.daysAMonth);
  const figures = (of: (split: typeof buy) => Share): Figures => {
    const day = add(of(dayBuys), of(daySales));
    return { buy: of(buy), sale: of(sale), day, month: times(day, days) };
  };
  const rows = new Map([...buy.parts.keys()].map((key) => [key, figures((split) => split.parts.get(key) ?? ZERO)]));
  return { rows, total: figures((split) => split.total) };
}
