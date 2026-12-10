// The callbacks the bot's buttons send back (docs/spec/pipescope-telegram.md, The market card, The
// strategy card and Commands): a press of a list's entry, or of Canary results, Facts, Explanation,
// Markets or Watch under a card, or Unwatch under a watch-list reply (#134), arrives at the webhook as its button's callback data. The bot makes each one
// itself, a short kind and an address, well inside Telegram's 64 bytes; but anyone can send a bot any
// callback data, so what arrives is read only through `parseCallback`, which takes nothing else.

/** What a press asks for, by its kind in the callback data. */
export const CALLBACK_KINDS = {
  /** A market's card, from a list's entry. */
  market: "m",
  /** A strategy's card, from a list's entry. */
  strategy: "s",
  /** Every Canary result of a market's current strategy version. */
  marketCanary: "mc",
  /** A market's whole facts panel. */
  marketFacts: "mf",
  /** The explanation of a strategy's current version (a market's, by its strategy). */
  explanation: "e",
  /** A strategy's markets, as a list. */
  strategyMarkets: "sm",
  /** A strategy's Canary roll-up, with every market that warns or fails. */
  strategyCanary: "sc",
  /** A strategy's facts. */
  strategyFacts: "sf",
  /** Adds a market or a strategy to the chat's watch list (#134). */
  watch: "w",
  /** Takes a market or a strategy off the chat's watch list (#134). */
  unwatch: "u",
} as const;
export type CallbackKind = keyof typeof CALLBACK_KINDS;

const BY_CODE = new Map(Object.entries(CALLBACK_KINDS).map(([kind, code]) => [code as string, kind as CallbackKind]));
const SHAPE = /^([a-z]{1,3}):([1-9A-HJ-NP-Za-km-z]{32,44})$/;

/** The callback data of a button that asks for `kind` of `address`. */
export function callbackData(kind: CallbackKind, address: string): string {
  const data = `${CALLBACK_KINDS[kind]}:${address}`;
  if (!SHAPE.test(data)) throw new Error(`${JSON.stringify(address)} is not an address a button can carry.`);
  return data;
}

/** What a press's callback data asks for, or null for anything the bot did not make. */
export function parseCallback(data: string | undefined): { kind: CallbackKind; address: string } | null {
  const m = SHAPE.exec(data ?? "");
  const kind = m ? BY_CODE.get(m[1]!) : undefined;
  return m && kind ? { kind, address: m[2]! } : null;
}
