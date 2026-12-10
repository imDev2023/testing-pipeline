// Where each page lives, so a link is never written as a bare path.

/** The anchor of a market page's What Canary saw, far down the page, which the guide links straight to (#245). */
export const CANARY_ANCHOR = "what-canary-saw";

export const ROUTES = {
  feed: "/",
  feedStrategies: "/?tab=strategies",
  devnetHelp: "/devnet",
  guide: "/guide",
  /** One step of the guide by its anchor (src/content/guide.ts, a step's id), such as Create market's way on for a creator with no token (#401). */
  guideStep: (id: string) => `/guide#${id}`,
  /** The guide to choosing a strategy (#266), and one strategy's section on it by its anchor (src/content/strategyGuide.ts, guideAnchor). */
  strategyGuide: "/guide/strategies",
  strategyGuideSection: (anchor: string) => `/guide/strategies#${anchor}`,
  fees: "/fees",
  /** The public API page (#276): the reads other terminals may build on. */
  api: "/api",
  /** The single-use AMM offering page (#339, SINGLE-13). */
  singleUse: "/single-use",
  create: "/create",
  createWith: (strategy: string) => `/create?strategy=${encodeURIComponent(strategy)}`,
  keeper: "/keeper",
  wallet: "/wallet",
  searchHome: "/search",
  search: (query: string) => `/search?q=${encodeURIComponent(query)}`,
  market: (address: string) => `/markets/${address}`,
  marketCanary: (address: string) => `/markets/${address}#${CANARY_ANCHOR}`,
  strategy: (address: string) => `/strategies/${address}`,
};
