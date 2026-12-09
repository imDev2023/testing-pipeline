// The amount `/buy` and `/sell` fill into a trade link (docs/spec/pipescope-telegram.md, "Buy, Sell and
// Trade"): read as the trade box reads what is typed into it (terminal-web's parseAmount), so the link
// the bot makes always fills the box; an amount the box would not quote is refused here with its reason.

const U64_MAX = 2n ** 64n - 1n;

export type TypedAmount = { ok: true; text: string } | { ok: false; reason: string };

/** `text` as an amount of a mint with `decimals` places, or why it is not one. */
export function typedAmount(text: string, decimals: number): TypedAmount {
  const typed = text.trim();
  const match = /^(\d*)(?:\.(\d*))?$/.exec(typed);
  if (!typed || !match || (match[1] === "" && (match[2] ?? "") === "")) return { ok: false, reason: "Type the amount as a number, such as 0.5." };
  const [whole = "", fraction = ""] = [match[1], match[2]];
  if (fraction.replace(/0+$/, "").length > decimals) return { ok: false, reason: `That token has ${decimals} decimal places.` };
  const value = BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt((fraction.slice(0, decimals) || "0").padEnd(decimals, "0"));
  if (value > U64_MAX) return { ok: false, reason: "That is more than a token account can hold." };
  if (value === 0n) return { ok: false, reason: "Type an amount above zero." };
  return { ok: true, text: typed };
}
