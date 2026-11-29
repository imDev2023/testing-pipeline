import type { Metadata } from "next";
import { Fees, StrategiesList } from "terminal-api/contract";
import { ApiFailure, getFromApi } from "@/api";
import { Failure } from "@/components/State";
import { StrategyGuide } from "@/components/strategyGuide/StrategyGuide";
import styles from "@/components/strategyGuide/StrategyGuide.module.css";
import { STRATEGY_GUIDE_TEXT } from "@/content/strategyGuide";

export const metadata: Metadata = { title: STRATEGY_GUIDE_TEXT.heading, description: STRATEGY_GUIDE_TEXT.lede };

/**
 * The guide to choosing a strategy (#266; docs/spec/pipescope-screens.md, "Choosing a strategy"): every
 * strategy the feed lists, read with the page with who can upgrade it and what Canary measured, and the
 * fees Pipeline and Aviary take, so no figure on it is written into its words.
 */
export default async function StrategyGuidePage() {
  let read: [StrategiesList, Fees];
  try {
    read = await Promise.all([getFromApi("/v1/strategies", StrategiesList), getFromApi("/v1/fees", Fees)]);
  } catch (e) {
    return (
      <article className={styles.page}>
        <h1>{STRATEGY_GUIDE_TEXT.heading}</h1>
        <Failure retry="refresh">
          {STRATEGY_GUIDE_TEXT.failure} {e instanceof ApiFailure ? e.message : "Something went wrong on this page."}
        </Failure>
      </article>
    );
  }
  const [{ strategies }, fees] = read;
  return <StrategyGuide strategies={strategies} fees={fees} />;
}
