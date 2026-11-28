import { formatPrice, priceInFull } from "@/format";
import styles from "./Price.module.css";

/**
 * A price as every page writes it (src/format.ts, formatPrice). One below 0.0001, written with its
 * zeros counted in a subscript, shows its full form on pointing (#245); its text stays the one
 * notation, so a page never mixes two and copying it copies what is seen.
 */
export function Price({ value }: { value: number }) {
  const full = priceInFull(value);
  if (!full) return <>{formatPrice(value)}</>;
  return (
    <span className={styles.small} title={full}>
      {formatPrice(value)}
    </span>
  );
}

/**
 * Under a market's latest price, where a newcomer first meets the notation: a subscripted price
 * written out in full, with what its subscript counts (#245); nothing for a price written in full.
 */
export function PriceSpelledOut({ value }: { value: number }) {
  const full = priceInFull(value);
  if (!full) return null;
  // The count in plain digits: a subscript in this line's smaller type is too small to make out.
  const zeros = full.slice("0.".length).search(/[1-9]/);
  return (
    <p className={styles.spelledOut}>
      That is {full}: the small {zeros} counts the zeros after the decimal point.
    </p>
  );
}
