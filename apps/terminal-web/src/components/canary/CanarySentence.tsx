import { Fragment, type ReactNode } from "react";
import { MintLabel, mintLabelOf, type NamedMint } from "../MintLabel";
import { ShortAddress } from "../ShortAddress";

/** An address as Canary writes one into a sentence: a whole base58 word of 32 to 44 characters. */
const ADDRESS = /(?<![1-9A-Za-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-Za-z])/g;

/**
 * A sentence Canary wrote, set as the pages set everything (docs/spec/pipescope-screens.md, "On
 * every page" and "Token names and images"; #244): Canary writes a mint by its whole address (or
 * "SOL"), so a mint of this market is named here by MintLabel, its name and short address, and any
 * other address short with the whole on hover; an identifier it marks in backticks is set as code.
 */
export function CanarySentence({ children, mints = [] }: { children: string; mints?: readonly NamedMint[] }) {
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

function withAddresses(text: string, mints: readonly NamedMint[]): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(ADDRESS)) {
    const address = match[0];
    out.push(text.slice(at, match.index));
    // A Counterflow market's BEAR is named from the mint it shorts, as on the rest of the page.
    out.push(mints.some((m) => m.mint === address) ? <MintLabel key={match.index} {...mintLabelOf({ mints }, address)} /> : <ShortAddress key={match.index} address={address} />);
    at = match.index + address.length;
  }
  out.push(text.slice(at));
  return out;
}
