// Where each page lives, so a link is never written as a bare path.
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
  strategy: (address: string) => `/strategies/${address}`,
};
