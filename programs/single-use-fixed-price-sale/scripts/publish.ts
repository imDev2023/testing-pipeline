// Publishes Aviary Single-use AMM (fixed-price-sale example)'s metadata for a devnet deploy, with the steps every program of
// ours shares (packages/strategy-publish, which says what each command does; docs/toolchain.md,
// "Deploy to devnet"):
//
//   node publish.ts pin [--report-commit <commit>]
//   node publish.ts verify --uri <metadata URI> [--market <router market>]
//
// Run from this directory after `pnpm install`. `node scripts/single-use-amm.mts check` holds a
// pinned metadata.json to the template in every field the pin leaves alone.

import { publish } from 'strategy-publish';

await publish({ dir: 'programs/single-use-fixed-price-sale', name: 'single-use-fixed-price-sale', idl: 'single_use_fixed_price_sale.json', label: 'Aviary Single-use AMM (fixed-price-sale example)' });
