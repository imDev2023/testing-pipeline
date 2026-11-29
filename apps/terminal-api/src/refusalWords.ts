// Why a market refuses every trade, in Aviary's plain words (#250, PIPESCOPE-205): one entry per
// error name a strategy gives, for the refusals devnet's markets give. A row's phrase says these words
// and keeps the error's name apart, for a builder; a name with no entry here reads as the market's own
// rules, and never as the error's name or the strategy author's message, which is the author's text,
// not Aviary's. Add a name here when a new refusal shows up in the feed.
export const REFUSAL_WORDS: Readonly<Record<string, string>> = {
  // A bonding curve that has stopped trading, such as one that has graduated (devnet's ETrm...5zAb: "Not allowed in the curve's current status").
  WrongStatus: "it is not open for trading in its current state",
  // A pool whose reserves would pay nothing for any amount Canary tried (devnet's Counterflow pools drained of their quote side).
  ZeroOutput: "any trade would pay out nothing",
  // The Aviary Lending AMM before its Kamino reserve is refreshed, a job its keeper runs (docs/spec/lending-amm.md).
  ReserveStale: "its lending reserve must be refreshed first, which its keeper does",
};
