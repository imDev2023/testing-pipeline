// Where each page lives, so a link is never written as a bare path.

/** The anchor of a market page's What Canary saw, far down the page, which the guide links straight to (#245). */
export const CANARY_ANCHOR = "what-canary-saw";

export const ROUTES = {
  feed: "/",
  feedStrategies: "/?tab=strategies",
  devnetHelp: "/devnet",
  guide: "/guide",
  fees: "/fees",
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
