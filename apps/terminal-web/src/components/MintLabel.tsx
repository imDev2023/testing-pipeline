import type { MarketMint } from "terminal-api/contract";
import { AviaryMark } from "./AviaryMark";
import styles from "./MintLabel.module.css";
import { ShortAddress } from "./ShortAddress";
import { TokenImage } from "./TokenImage";
import { AuthorText } from "./Voice";

/**
 * A mint as every page names it (docs/spec/pipescope-screens.md, "Token names and images";
 * PIPESCOPE-22, PIPESCOPE-82): SOL and USDC by Aviary's own name, set plainly, with the mark that
 * ships with the app; a token that names itself by its own symbol (or else its name) in the author's
 * style, with its image from Aviary's copy when one was kept and always with its mint's short
 * address beside it, since the name is the author's claim; any other mint by its short address alone.
 * A mint that shorts another, a Counterflow market's BEAR, which names nothing itself, is named from the
 * mint it shorts, "Short X", with its own short address beside it where X's name is its author's claim,
 * and on hover where X is named by Aviary or by its address (PIPESCOPE-183).
 */
export function MintLabel({
  mint,
  symbol,
  token,
  shortOf = null,
  pictured = true,
}: Pick<MarketMint, "mint" | "symbol"> & { token: MarketMint["token"]; shortOf?: ShortOf | null; /** False where an avatar beside it draws the picture already (#262). */ pictured?: boolean }) {
  if (shortOf) {
    const name = shortOf.symbol ?? shortOf.token?.symbol ?? shortOf.token?.name;
    return (
      <span className={styles.label} title={mint}>
        <span className={styles.short}>Short {shortOf.symbol ? shortOf.symbol : name ? <AuthorText>{name}</AuthorText> : <ShortAddress address={shortOf.mint} />}</span>
        {/* An author's name is a claim, so BEAR's own address stands beside it; beside Aviary's own name or X's address, on hover. */}
        {!shortOf.symbol && name && (
          <>
            {" "}
            <ShortAddress address={mint} />
          </>
        )}
      </span>
    );
  }
  if (symbol) {
    return (
      <span className={styles.unit} title={mint}>
        {pictured && <AviaryMark mint={mint} />}
        {symbol}
      </span>
    );
  }
  const name = token?.symbol ?? token?.name;
  if (!name) return <ShortAddress address={mint} />;
  return (
    <span className={styles.label}>
      <span className={styles.unit}>
        {/* Keyed by its hash, so a new image is tried even after an earlier one failed to load. */}
        {pictured && token?.image && <TokenImage key={token.image} hash={token.image} />}
        <AuthorText>{name}</AuthorText>
      </span>{" "}
      <ShortAddress address={mint} />
    </span>
  );
}

type ShortOf = Pick<MarketMint, "mint" | "symbol" | "token">;

/** A market's mint as a page knows it: its names, and the mint it shorts where its role is known. */
export type NamedMint = ShortOf & { short_of?: string | null };

/** A market's mint as MintLabel takes it, with the mint it shorts when it shorts one. */
export function mintLabelOf(market: { mints: readonly NamedMint[] }, mint: string): { mint: string; symbol: string | null; token: MarketMint["token"]; shortOf: ShortOf | null } {
  const held = market.mints.find((m) => m.mint === mint);
  const shorted = held?.short_of ? (market.mints.find((m) => m.mint === held.short_of) ?? null) : null;
  return { mint, symbol: held?.symbol ?? null, token: held?.token ?? null, shortOf: shorted && { mint: shorted.mint, symbol: shorted.symbol, token: shorted.token } };
}
