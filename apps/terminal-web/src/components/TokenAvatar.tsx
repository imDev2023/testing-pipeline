import type { MarketMint } from "terminal-api/contract";
import { AviaryMark } from "./AviaryMark";
import { TokenImage } from "./TokenImage";
import styles from "./TokenAvatar.module.css";

/** How many avatar grounds the theme defines (--avatar-1 to --avatar-6). */
const GROUNDS = 6;

/**
 * A generated avatar: the first two characters of the token's own symbol (or name), else of its mint,
 * on one of the theme's avatar grounds chosen from the mint alone, so one mint always wears one colour.
 */
export function avatarOf(mint: string, token: MarketMint["token"]): { initials: string; ground: string } {
  const name = token?.symbol ?? token?.name ?? mint;
  const initials = [...name.replace(/\s+/g, "")].slice(0, 2).join("").toUpperCase();
  let hash = 0;
  for (const c of mint) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return { initials, ground: `--avatar-${(hash % GROUNDS) + 1}` };
}

/**
 * A token's avatar (#263; docs/spec/pipescope-screens.md, "Token names and images"): a round picture
 * beside its name, never instead of it, so it is hidden from screen readers. The token's image from
 * Aviary's copy when one was kept (PIPESCOPE-82), Aviary's mark for SOL and USDC, which Aviary names,
 * and otherwise two characters on a ground chosen from the mint, all in the theme's colours. `size`
 * is the head's large avatar, the trade box's medium one or the small one beside a pair's.
 */
export function TokenAvatar({ mint, symbol, token, size = "m" }: Pick<MarketMint, "mint" | "symbol" | "token"> & { size?: "l" | "m" | "s" }) {
  const generated = avatarOf(mint, token);
  const image = !symbol && token?.image;
  return (
    <span className={`${styles.avatar} ${styles[size]} ${symbol ? styles.named : ""}`} aria-hidden="true" style={symbol || image ? undefined : { background: `var(${generated.ground})` }}>
      {symbol ? <AviaryMark mint={mint} /> : image ? <TokenImage key={image} hash={image} /> : generated.initials}
    </span>
  );
}
