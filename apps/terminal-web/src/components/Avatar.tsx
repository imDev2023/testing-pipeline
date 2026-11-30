// The feed's avatars (#262), drawn by #263's TokenAvatar so a token wears one picture and one colour on
// every page: a market's pair as its base token's avatar with its quote token's dot at its lower right,
// and a strategy's square tile with two characters of its name, or of its program address, on a ground
// chosen from that address the same way. Pictures only: the names beside them say what they are.
import type { MarketMint } from "terminal-api/contract";
import styles from "./Avatar.module.css";
import { avatarOf, TokenAvatar } from "./TokenAvatar";

type Mint = Pick<MarketMint, "mint" | "symbol" | "token">;

/** A pair's avatar: the base token's, with the quote token's dot at its lower right. */
export function PairAvatar({ base, quote }: { base: Mint; quote: Mint }) {
  return (
    <span className={styles.pair} aria-hidden="true">
      <TokenAvatar mint={base.mint} symbol={base.symbol} token={base.token} size="row" />
      <span className={styles.quote}>
        <TokenAvatar mint={quote.mint} symbol={quote.symbol} token={quote.token} size="dot" />
      </span>
    </span>
  );
}

/** A strategy's tile: two characters of its name, or of its program address, on the ground its address picks. */
export function StrategyAvatar({ program, name }: { program: string; name: string | null }) {
  const { initials, ground } = avatarOf(program, name ? { symbol: name, name: null, image: null } : null);
  return (
    <span className={styles.tile} aria-hidden="true" style={{ background: `var(${ground})` }}>
      {initials}
    </span>
  );
}
