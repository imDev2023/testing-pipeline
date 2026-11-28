// Counterflow's rules in Aviary's trading path (#235; its terminal guide, "Building a swap" and
// "Refusals"): exact-out only where the pool and the router both take it and only in the directions it
// allows; a quote naming BEAR on a pool with rent priced at its second, built with at least
// COUNTERFLOW_TRADE.minSlippageBpsOnClock of slippage so a swap that lands a few seconds later is not
// refused for the rent of the delay; and the guide's plain sentence for each refusal, MintKappa's with
// the most the trader can type now.
import { getBase64Encoder } from "@solana/kit";
import { AVIARY_MINT_NAMES } from "../../config";
import type { ProductTrading } from "../trading";
import { COUNTERFLOW, COUNTERFLOW_TRADE } from "./config";
import { poolFigures, readPool, takesExactOut } from "./pool";
import { capacityTyped, CLOCK_SYSVAR, clockTime } from "./read";
import { counterflowSentence } from "./refusals";

const base64 = getBase64Encoder();
const ROLE_WORDS = ["QUOTE", "X", "BEAR"] as const;

/** Base units written as a trader would type them: every digit, no grouping. */
const typedAmount = (value: bigint, decimals: number) => {
  if (decimals === 0) return String(value);
  const scale = 10n ** BigInt(decimals);
  const fraction = String(value % scale).padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${value / scale}.${fraction}` : String(value / scale);
};

export const counterflowTrading: ProductTrading = {
  async read(rpc, market, { integratorBps }) {
    const read = await rpc.getMultipleAccounts([market.view.marketState, CLOCK_SYSVAR], { encoding: "base64", commitment: "confirmed" }).send();
    const [poolAccount, clockAccount] = read.value;
    const parsed = poolAccount ? readPool(new Uint8Array(base64.encode(poolAccount.data[0]))) : ({ ok: false, reason: "This market's pool could not be read." } as const);
    const supports = market.view.supportsExactOut;
    const pool = parsed.ok ? parsed.pool : null;
    const [quote, x] = market.mints;
    const figures = pool && clockAccount && quote && x ? poolFigures(pool, { quoteDecimals: quote.decimals, xDecimals: x.decimals, now: clockTime(new Uint8Array(base64.encode(clockAccount.data[0]))), holding: null }) : null;
    const names = (i: number) => i === COUNTERFLOW.bearMintIndex;
    const nameOf = (mint: string, index: number) => AVIARY_MINT_NAMES[mint] ?? ROLE_WORDS[index] ?? "the token paid";
    const capacityLeft = figures && quote ? `${typedAmount(capacityTyped(figures.capacityLeft, integratorBps(quote.address)), quote.decimals)} ${nameOf(quote.address, 0)}, fees included` : null;
    return {
      // A pool the program would not load, or one that could not be read, is neither priced nor traded (the guide, section 3).
      refusal: parsed.ok ? null : `${parsed.reason} Aviary neither prices nor trades a pool it does not know.`,
      exactOut(input, output) {
        if (pool && takesExactOut(pool, supports, input, output)) return { ok: true };
        return { ok: false, sentence: supports && pool?.exactOut ? "This pair only takes trades with a fixed input amount." : "This market only takes trades with a fixed input amount." };
      },
      clocked: (input, output) => Boolean(pool?.rent) && (names(input) || names(output)),
      minSlippageBps: (input, output) => (pool?.rent && (names(input) || names(output)) ? COUNTERFLOW_TRADE.minSlippageBpsOnClock : 0),
      explain: (failure, { input }) =>
        counterflowSentence(failure, {
          supportsExactOut: supports,
          // The most that can be bought is in QUOTE, so it is named only to a trader paying in QUOTE; X → BEAR mints too.
          capacityLeft: input === COUNTERFLOW.quoteMintIndex ? capacityLeft : null,
          capacityFull: figures !== null && figures.capacityLeft === 0n,
          inputToken: input === null ? null : nameOf(market.mints[input]?.address ?? "", input),
        }),
    };
  },
};
