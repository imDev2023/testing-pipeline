// The place each of our products hangs its panel in Aviary (docs/spec/README.md, Our products live
// inside Aviary; SUITE-15, PIPESCOPE-147): keyed by the product's strategy program, a product adds a
// panel, which the market page shows after the trades and before the explanation and the forms, and
// its own forms, which it shows under Actions with the strategy's others, on that program's markets
// and nowhere else. A panel is Aviary's own reading of the chain, so it is set plainly, takes its
// colours from the theme stylesheet and uses no green or red (docs/spec/pipescope-screens.md, For
// other tickets). It reads the chain through the API's one-slot read of a market's state with the
// outside accounts it names (`GET /v1/markets/{market}/state`, PIPESCOPE-146).
//
// Filled by the products' Aviary tickets: the lending AMM's (#88), the buy wall AMM's (#57) and the
// tax AMM's (#75), and by Counterflow's (#235), a strategy not ours that Aviary shows as its own guide asks. The containment hook is not a strategy, so its panel (#76) is not keyed here: the
// market page's lower band shows it first on a contained token's home market (HOOK-55).
import type { ComponentType, ReactNode } from "react";
import { TAX_AMM_PROGRAM_ADDRESS } from "tax-amm-scripts/client/index.ts";
import type { Market, MarketRead } from "terminal-api/contract";
import type { OwnFee } from "@/feeTotal";
import { BUY_WALL_AMM_PROGRAM_ADDRESS } from "terminal-api/products/buy-wall";
import { BuyWallCreate } from "./buyWall/BuyWallCreate";
import { BUY_WALL_FORMS, BuyWallForms, useBuyWallClosedForms } from "./buyWall/BuyWallForms";
import { refreshBuyWall } from "./buyWall/useBuyWallRead";
import { BuyWallPanel } from "./buyWall/BuyWallPanel";
import { COUNTERFLOW } from "terminal-api/counterflow";
import { CounterflowFacts } from "./counterflow/CounterflowFacts";
import { CounterflowLive } from "./counterflow/live";
import { CounterflowPanel } from "./counterflow/CounterflowPanel";
import { LendingAmmCreate } from "./lendingAmm/LendingCreate";
import { LENDING_FORMS, LendingAmmForms } from "./lendingAmm/LendingForms";
import { LendingAmmPanel } from "./lendingAmm/LendingPanel";
import { LENDING_AMM_PROGRAM } from "./lendingAmm/program";
import { TaxLaunch } from "./taxAmm/TaxLaunch";
import { TaxPanel } from "./taxAmm/TaxPanel";
import { useBuyWallOwnFee, useCounterflowOwnFee, useLendingOwnFee, useTaxOwnFee } from "./ownFees";
import { buyWallOwnFee, counterflowOwnFeeOfState, lendingOwnFeeOfState } from "./ownFeeOf";
import { taxOwnFee } from "./taxAmm/panel";
import { refreshTax, useTaxClosedForms } from "./taxAmm/taxRead";

/**
 * The strategy's metadata forms a market says cannot run now, each with the reason in a sentence, such
 * as a seed on a market already seeded (#250, PIPESCOPE-204); a form not named is not closed.
 */
export type ClosedForms = Readonly<Record<string, string>>;

/** What one product adds to its markets' pages, and to the create-market page. */
export type ProductPlace = {
  /** Its tab's name on its markets' pages, which holds its panel (#263). */
  tab?: string;
  /** Its panel, in its own tab after Canary's checks and before the facts. */
  Panel?: ComponentType<{ market: Market }>;
  /** Its own forms, under Actions after the strategy's metadata forms. */
  Forms?: ComponentType<{ market: Market }>;
  /** The metadata forms its own forms fill in, which Actions then leaves out of the strategy's list. */
  replaces?: readonly string[];
  /** Its own create form on the create-market page, in place of the metadata's. */
  Create?: ComponentType<{ program: string }>;
  /** Its part of the facts panel, after what Canary saw. */
  Facts?: ComponentType<{ market: Market }>;
  /** What the facts say of exact out on its markets that support it, where the trade box offers it. */
  exactOutWords?: string;
  /** Which of the strategy's metadata forms this market says cannot run now, from the product's own read of its state, null while that is read; a hook, called by Actions. */
  useClosedForms?: (market: Market) => ClosedForms | null;
  /** Reads the market's state again for its panel, its forms and Actions, after a transaction of Actions' forms confirms (#250). */
  refresh?: (market: string) => void;
  /** Wraps the whole market page, to share one read of the product's state between its panel, its facts and the trade box (./tradeRules). */
  Live?: ComponentType<{ market: Market; children: ReactNode }>;
  /**
   * The market's own fee from the panel's read, which its head and trade box add to Pipeline's and
   * Aviary's (#398, PIPESCOPE-328; ./ownFees): undefined while it is read, null when it cannot be,
   * when the page falls back to the strategy's card; a hook, called by the head and the trade box.
   */
  useOwnFee?: (market: Market) => OwnFee | null | undefined;
  /**
   * The same fee from a read of the market's state alone (`GET /v1/markets/{market}/state` naming no
   * other account), which the page makes on the server to draw it with itself (#425): null for a state
   * that is no market of the product's. A plain function, never a hook, so the server can call it.
   */
  ownFeeOf?: (read: MarketRead) => OwnFee | null;
};

/** The products by strategy program. */
export type ProductRegistry = Readonly<Record<string, ProductPlace>>;

export const PRODUCT_PANELS: ProductRegistry = {
  [LENDING_AMM_PROGRAM]: { tab: "Lending AMM", Panel: LendingAmmPanel, Forms: LendingAmmForms, replaces: LENDING_FORMS, Create: LendingAmmCreate, useOwnFee: useLendingOwnFee, ownFeeOf: lendingOwnFeeOfState },
  [BUY_WALL_AMM_PROGRAM_ADDRESS]: { tab: "Buy wall AMM", Panel: BuyWallPanel, Forms: BuyWallForms, replaces: BUY_WALL_FORMS, Create: BuyWallCreate, useClosedForms: useBuyWallClosedForms, refresh: refreshBuyWall, useOwnFee: useBuyWallOwnFee, ownFeeOf: buyWallOwnFee },
  // The tax AMM (docs/spec/tax-amm.md, "In Aviary"): the tax panel and the launch form; its five custom actions are the generic forms'.
  [TAX_AMM_PROGRAM_ADDRESS]: { tab: "Taxes", Panel: TaxPanel, Create: TaxLaunch, useClosedForms: useTaxClosedForms, refresh: refreshTax, useOwnFee: useTaxOwnFee, ownFeeOf: taxOwnFee },
  // Counterflow, a third party's strategy, as its terminal guide says a terminal shows it (#235): its panel, its risks and trust flags, and its trade rules.
  [COUNTERFLOW.program]: {
    tab: "Counterflow",
    Panel: CounterflowPanel,
    Facts: CounterflowFacts,
    Live: CounterflowLive,
    useOwnFee: () => useCounterflowOwnFee(),
    ownFeeOf: counterflowOwnFeeOfState,
    exactOutWords: "Supported; the trade box offers a fixed output in the directions this pool takes it, which the Counterflow panel lists",
  },
};
