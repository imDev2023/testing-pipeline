// Each strategy's own fee or tax, as the create forms' earnings calculator works it out (#306;
// docs/spec/pipescope-screens.md, "What your settings earn"): a fee model per strategy, at the rates
// its create form holds, written from the strategy's own source (ours from programs/, the two
// third-party strategies from their published source or their behaviour on devnet) and checked
// against a real devnet trade of each (test/earnings-trades.test.ts). Fixed shares come from each
// program's published constants, never from this file.
import { feeOf } from "terminal-api/amounts";
import { DESIGNER_SHARE_BPS, SUITE_SHARE_BPS as BUY_WALL_SUITE_SHARE_BPS } from "terminal-api/products/buy-wall";
import { BURN_SLOT, SUITE_SHARE_BPS as TAX_SUITE_SHARE_BPS, SUITE_SLOT } from "tax-amm-scripts/client/index.ts";
import type { FeeModel, Share } from "./split";

const BPS = 10_000n;
const exact = (amount: bigint): Share => ({ amount, about: false });
const about = (amount: bigint): Share => ({ amount, about: true });

/** The tax AMM's split of one tax into its slots, exactly as the program books it (programs/tax-amm/src/split.rs): the suite share first, each part rounded down, the remainder to the first recipient. */
export function taxSlots(tax: bigint, shares: readonly number[], burnShareBps: number): bigint[] {
  const suite = (tax * BigInt(TAX_SUITE_SHARE_BPS)) / BPS;
  const rest = tax - suite;
  const slots = Array<bigint>(SUITE_SLOT + 1).fill(0n);
  let booked = 0n;
  shares.forEach((share, slot) => {
    slots[slot] = (rest * BigInt(share)) / BPS;
    booked += slots[slot]!;
  });
  slots[BURN_SLOT] = (rest * BigInt(burnShareBps)) / BPS;
  booked += slots[BURN_SLOT]!;
  slots[SUITE_SLOT] = suite;
  slots[0] = slots[0]! + (rest - booked);
  return slots;
}

export type TaxAmmSettings = {
  /** The tax side: the quote (SOL or USDC) or the token. */
  taxedIn: "quote" | "token";
  /** Taken when the tax-side mint is paid in, and when it is paid out (docs/spec/tax-amm.md, "Pricing and the tax"). */
  buyTaxBps: number;
  sellTaxBps: number;
  recipients: readonly string[];
  shares: readonly number[];
  burnShareBps: number;
};

/**
 * The tax AMM (docs/spec/tax-amm.md, "Pricing and the tax" and "Where the tax goes"): taxed in the
 * quote, a buy's tax is `ceil(net × buy tax)` of what reaches the market and a sale's `ceil(gross ×
 * sell tax)` of what the curve pays for the tokens; taxed in the token, a buy pays the sell tax on the
 * tokens it receives and a sale the buy tax on the tokens it brings, each valued at the trade's price.
 * Each tax is split into the market's slots, keyed `slot-<n>`, as the program books it.
 */
export function taxAmmModel(settings: TaxAmmSettings): FeeModel {
  // Every slot the market books to, whatever a small tax rounds it to: each recipient with a share, the burn with one, the suite share always.
  const booked = (slot: number) => slot === SUITE_SLOT || (slot === BURN_SLOT ? settings.burnShareBps > 0 : (settings.shares[slot] ?? 0) > 0);
  const slots = (tax: Share) => new Map(taxSlots(tax.amount, settings.shares, settings.burnShareBps).flatMap((amount, slot) => (booked(slot) ? [[`slot-${slot}`, { amount, about: tax.about }] as const] : [])));
  if (settings.taxedIn === "quote")
    return {
      buy: (net) => ({ parts: slots(exact(feeOf(net, settings.buyTaxBps))) }),
      sale: (gross) => {
        const tax = feeOf(gross, settings.sellTaxBps);
        return { parts: slots(exact(tax)), sent: exact(gross - tax) };
      },
    };
  return {
    buy: (net) => ({ parts: slots(about(feeOf(net, settings.sellTaxBps))) }),
    sale: (gross) => {
      const tax = feeOf(gross, settings.buyTaxBps);
      return { parts: slots(about(tax)), sent: about(gross - tax) };
    },
  };
}

export type BuyWallSettings = { feeBps: number; wallSplitBps: number };

/**
 * The buy wall AMM (docs/spec/pool4-for-solana.md, "The fee"): one fee always taken in SOL, `ceil(net
 * × fee)` of a buy's SOL and `ceil(gross × fee)` of what a sale frees, split as the program books it
 * (programs/buy-wall-amm/src/books.rs): the designer share and the suite share from the program's
 * constants, each rounded down, then the market's part between the buy wall (`wall`) and the fee
 * recipient (`recipient`), the wall's rounded down.
 */
export function buyWallModel(settings: BuyWallSettings): FeeModel {
  const parts = (fee: bigint) => {
    const designer = (fee * BigInt(DESIGNER_SHARE_BPS)) / BPS;
    const suite = (fee * BigInt(BUY_WALL_SUITE_SHARE_BPS)) / BPS;
    const rest = fee - designer - suite;
    const wall = (rest * BigInt(settings.wallSplitBps)) / BPS;
    return new Map([
      ["recipient", exact(rest - wall)],
      ["wall", exact(wall)],
      ["designer", exact(designer)],
      ["suite", exact(suite)],
    ]);
  };
  return {
    buy: (net) => ({ parts: parts(feeOf(net, settings.feeBps)) }),
    sale: (gross) => {
      const fee = feeOf(gross, settings.feeBps);
      return { parts: parts(fee), sent: exact(gross - fee) };
    },
  };
}

/** The lending AMM's LP fee on `amountIn` of either mint, `ceil(amountIn × lp fee)`, which stays in the market (programs/lending-amm/src/pricing.rs). */
export const lendingLpFee = (amountIn: bigint, lpFeeBps: number): bigint => feeOf(amountIn, lpFeeBps);

/**
 * The lending AMM (docs/spec/lending-pool.md, "Pricing"): an LP fee on every swap's input, kept in the
 * market for its LPs (`lps`); a buy pays it in the lent quote, exactly, and a sale in the token it
 * brings, valued at its rate of what the tokens fetch.
 */
export function lendingAmmModel({ lpFeeBps }: { lpFeeBps: number }): FeeModel {
  return {
    buy: (net) => ({ parts: new Map([["lps", exact(lendingLpFee(net, lpFeeBps))]]) }),
    sale: (gross) => {
      const fee = lendingLpFee(gross, lpFeeBps);
      return { parts: new Map([["lps", about(fee)]]), sent: about(gross - fee) };
    },
  };
}

/**
 * Counterflow, a strategy not ours (docs/spec/pipescope-counterflow.md): a pool fee on the quote side of
 * every leg, kept for its fee recipient (`recipient`), `ceil(net × fee)` of a buy's quote and `ceil(gross
 * × fee)` of what a sale frees. Its source is not published; the rounding is what its devnet pool did
 * (test/earnings-trades.test.ts).
 */
export function counterflowModel({ feeBps }: { feeBps: number }): FeeModel {
  return {
    buy: (net) => ({ parts: new Map([["recipient", exact(feeOf(net, feeBps))]]) }),
    sale: (gross) => {
      const fee = feeOf(gross, feeBps);
      return { parts: new Map([["recipient", exact(fee)]]), sent: exact(gross - fee) };
    },
  };
}

export type SniperTaxSettings = { startBps: number; endBps: number; durationSecs: number; protocolShareBps: number };

/**
 * Sniper Tax Launch, a strategy not ours (its published source, MajocoReborn/pipeline-sniper-tax-strategy
 * at 9d454a0, programs/sniper-tax-math/src/lib.rs): a buy tax that falls in a straight line from the
 * start rate to the end rate over the tax window, `ceil(net × rate)` of a buy's quote, split between the
 * protocol, `floor(tax × its share)` (`protocol`), and the creator, the rest (`creator`); sales and the
 * creator's own trades pay none. Worked out at the end rate, which every buy after the window pays.
 */
export function sniperTaxModel(settings: SniperTaxSettings): FeeModel {
  const parts = (tax: bigint) => {
    const protocol = (tax * BigInt(Math.min(settings.protocolShareBps, 10_000))) / BPS;
    return new Map([
      ["creator", exact(tax - protocol)],
      ["protocol", exact(protocol)],
    ]);
  };
  return {
    buy: (net) => ({ parts: parts(feeOf(net, Math.min(settings.endBps, 10_000))) }),
    sale: (gross) => ({ parts: parts(0n), sent: exact(gross) }),
  };
}
