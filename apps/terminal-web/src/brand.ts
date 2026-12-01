// The brand module (docs/spec/README.md, Names; PIPESCOPE-85): the public name, the address, the
// fee label and the credit to Aviary's builder (PIPESCOPE-265), the only place in code that carries
// them. Code identifiers stay `terminal-*` (SUITE-24), so a rename changes this file alone.
export const BRAND = {
  name: "Aviary",
  address: "aviary.trade",
  feeLabel: "Aviary fee",
} as const;

/**
 * The credit at the top of every page (#295, PIPESCOPE-265): who built Aviary, as their X handle, and
 * the profile it links to, here alone so another builder or handle changes this one value.
 */
const BUILDER_X_HANDLE = "Rare_Conviction";
export const BUILT_BY = {
  handle: `@${BUILDER_X_HANDLE}`,
  url: `https://x.com/${BUILDER_X_HANDLE}`,
} as const;
