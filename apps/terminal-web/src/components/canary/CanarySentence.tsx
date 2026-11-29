import { Fragment, type ReactNode } from "react";
import type { MarketMint } from "terminal-api/contract";
import { MintLabel } from "../MintLabel";
import { ShortAddress } from "../ShortAddress";

type Mint = Pick<MarketMint, "mint" | "symbol" | "token"> & { short_of?: string | null };

/** An address as Canary writes one into a sentence: a whole base58 word of 32 to 44 characters. */
const ADDRESS = /(?<![1-9A-Za-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-Za-z])/g;

/**
 * A sentence Canary wrote, set as the pages set everything (docs/spec/pipescope-screens.md, "On
 * every page" and "Token names and images"; #244): Canary writes a mint by its whole address (or
 * "SOL"), so a mint of this market is named here by MintLabel, its name and short address, and any
 * other address short with the whole on hover; an identifier it marks in backticks is set as code.
 */
export function CanarySentence({ children, mints = [] }: { children: string; mints?: readonly Mint[] }) {
  return (
    <>
      {children.split("`").map((part, i) =>
        i % 2 === 1 ? (
          <code key={i}>{part}</code>
        ) : (
          <Fragment key={i}>{withAddresses(part, mints)}</Fragment>
        ),
      )}
    </>
  );
}

function withAddresses(text: string, mints: readonly Mint[]): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(ADDRESS)) {
    const address = match[0];
    out.push(text.slice(at, match.index));
    const mint = mints.find((m) => m.mint === address);
    // A Counterflow market's BEAR is named from the mint it shorts, as on the rest of the page.
    const shorted = mint?.short_of ? (mints.find((m) => m.mint === mint.short_of) ?? null) : null;
    out.push(mint ? <MintLabel key={match.index} mint={mint.mint} symbol={mint.symbol} token={mint.token} shortOf={shorted} /> : <ShortAddress key={match.index} address={address} />);
    at = match.index + address.length;
  }
  out.push(text.slice(at));
  return out;
}
