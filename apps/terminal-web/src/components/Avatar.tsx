"use client";

// Avatars (#262): a token drawn as a small disc, its own image from Aviary's copy where one was kept
// (PIPESCOPE-82), Aviary's own mark for SOL and USDC, and otherwise a disc made from its mint, in one of
// the theme's eight avatar colours chosen by the mint's address and with the first two letters of its
// name or address, so the same mint looks the same on every row. A pair is its base token's avatar with
// its quote token's small at its lower right. Avatars are pictures only: the name beside them says it.
import { useState } from "react";
import type { MarketMint } from "terminal-api/contract";
import { API_URL } from "@/config";
import { AviaryMark } from "./AviaryMark";
import styles from "./Avatar.module.css";

const COLOURS = [styles.c1, styles.c2, styles.c3, styles.c4, styles.c5, styles.c6, styles.c7, styles.c8];

/** The colour an address is drawn in: the same address, the same colour, spread over the eight. */
export function avatarColour(address: string): number {
  let h = 0;
  for (const ch of address) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % COLOURS.length;
}

/** The two letters a disc shows: of the token's symbol or name where it gives one, else of its address. */
export const avatarLetters = (address: string, name?: string | null) => [...(name?.trim() || address)].slice(0, 2).join("");

type Mint = Pick<MarketMint, "mint" | "symbol" | "token">;

/** A disc made from an address, in its colour, with its letters where it is large enough to read them. */
export function MadeAvatar({ address, name, small = false, square = false }: { address: string; name?: string | null; small?: boolean; square?: boolean }) {
  return (
    // The letters are drawn from the attribute, so they are no part of the row's text when it is read or copied.
    <span
      className={[styles.avatar, small ? styles.small : undefined, square ? styles.square : undefined, COLOURS[avatarColour(address)]].filter(Boolean).join(" ")}
      aria-hidden="true"
      data-avatar="made"
      data-letters={small ? undefined : avatarLetters(address, name)}
    />
  );
}

/** A mint's avatar: its kept image, Aviary's mark for SOL and USDC, or one made from its mint. */
export function MintAvatar({ mint, small = false }: { mint: Mint; small?: boolean }) {
  // The image that failed to load, so a new one the live room brings is tried again.
  const [failed, setFailed] = useState<string | null>(null);
  const size = small ? styles.small : undefined;
  if (mint.symbol) {
    return (
      <span className={[styles.avatar, styles.aviary, size].filter(Boolean).join(" ")} aria-hidden="true" data-avatar="aviary">
        <AviaryMark mint={mint.mint} />
      </span>
    );
  }
  const image = mint.token?.image;
  if (image && failed !== image) {
    return (
      // A plain <img>: the bytes are Aviary's own copy already, so Next's image optimiser has nothing to add.
      // eslint-disable-next-line @next/next/no-img-element
      <img className={[styles.avatar, styles.image, size].filter(Boolean).join(" ")} src={`${API_URL}/images/${image}`} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(image)} data-avatar="image" />
    );
  }
  return <MadeAvatar address={mint.mint} name={mint.token?.symbol ?? mint.token?.name} small={small} />;
}

/** A pair's avatar: the base token's, with the quote token's small at its lower right. */
export function PairAvatar({ base, quote }: { base: Mint; quote: Mint }) {
  return (
    <span className={styles.pair} aria-hidden="true">
      <MintAvatar mint={base} />
      <span className={styles.quote}>
        <MintAvatar mint={quote} small />
      </span>
    </span>
  );
}
