import { Children, Fragment, isValidElement, type ReactNode } from "react";

/**
 * Values drawn one a line (a market's amounts, a strategy's name and address), with a space between
 * each: the grid drawing them ignores it, and a screen reader or a copy of the text then reads
 * "1B 71UT...R99i 0.5332 SOL", not "1B 71UT...R99i0.5332 SOL" (#232).
 */
export function Lines({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <span className={className}>
      {Children.toArray(children).map((child, i) => (
        <Fragment key={isValidElement(child) && child.key !== null ? child.key : i}>
          {i > 0 && " "}
          {child}
        </Fragment>
      ))}
    </span>
  );
}
