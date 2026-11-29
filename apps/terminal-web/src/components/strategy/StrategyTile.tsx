// A strategy's tile (#264): two letters from its name, or its address, on a rounded square, in the
// accent for one of Aviary's own and on the wash for the rest; large in a strategy page's summary card,
// small beside a strategy in a list. It only marks the strategy: the name beside it says which.
import { aviaryStrategyName } from "terminal-api/config";
import { cardFor } from "@/content/strategyCards";
import { strategyInitials } from "@/strategyStats";
import styles from "./StrategyTile.module.css";

export function StrategyTile({ program, name, size = "large" }: { program: string; name: string | null; size?: "large" | "small" }) {
  const ours = cardFor(program).kind === "ours";
  return (
    <span className={`${styles.tile} ${styles[size]}`} aria-hidden="true" {...(ours ? { "data-accent": "" } : {})}>
      {strategyInitials(name ?? aviaryStrategyName(program), program)}
    </span>
  );
}
