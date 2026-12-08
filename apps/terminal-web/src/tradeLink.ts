// The trade link (docs/spec/pipescope-telegram.md, "The trade link"; docs/spec/pipescope-screens.md,
// "Arriving from Telegram"; PIPESCOPE-54, PIPESCOPE-84): a market page's address with `in`, the input
// mint, `out`, the output mint, and optionally `amount`, a decimal amount of the input mint, which fill
// the trade box as if the trader had typed them. Each is checked here, apart from the box's drawing:
// a mint must be one of the market's and the two must differ, and the amount must parse in the input
// mint. A parameter that fails is ignored, without a message, and the box opens as it would without it.
import { parseAmount } from "./trade";

/** The link's parameters, by their names in the page's address. */
export const TRADE_LINK_PARAMS = { input: "in", output: "out", amount: "amount" } as const;

type LinkMarket = { base_mint: string; quote_mint: string; mints: readonly { mint: string; decimals: number | null }[] };

/**
 * The link's parameters as one key: a new trade link for the same market, reached without a page load
 * (Back, or a link followed inside the app), opens the box afresh from it (#130).
 */
export const tradeLinkKey = (params: { get(name: string): string | null }): string =>
  [TRADE_LINK_PARAMS.input, TRADE_LINK_PARAMS.output, TRADE_LINK_PARAMS.amount].map((name) => params.get(name) ?? "").join("|");

/** What the trade box opens on: the mint paid, the mint received and the amount typed, empty for none. */
export type TradeBoxStart = { pay: string; receive: string; amount: string };

export function readTradeLink(params: { get(name: string): string | null }, market: LinkMarket): TradeBoxStart {
  const isMint = (value: string | null): value is string => value !== null && market.mints.some((m) => m.mint === value);
  let input = params.get(TRADE_LINK_PARAMS.input);
  let output = params.get(TRADE_LINK_PARAMS.output);
  if (!isMint(input)) input = null;
  if (!isMint(output)) output = null;
  // Both mints must differ: the same one twice says nothing about the trade, so neither is taken.
  if (input !== null && input === output) input = output = null;

  // A side the link leaves out is the box's own: the pair it opens on, the other way where the link takes that side's mint.
  const pay = input ?? (output === market.quote_mint ? market.base_mint : market.quote_mint);
  const receive = output ?? (pay === market.base_mint ? market.quote_mint : market.base_mint);

  // The amount is of the input mint, so it counts only with an input mint that passed, and only as an amount the box would quote.
  const typed = (params.get(TRADE_LINK_PARAMS.amount) ?? "").trim();
  const decimals = market.mints.find((m) => m.mint === pay)?.decimals ?? null;
  const amount = input !== null && decimals !== null && parseAmount(typed, decimals).kind === "amount" ? typed : "";
  return { pay, receive, amount };
}
