// Prints a buy wall market's creation parameters, Borsh-encoded as `pipeline_seed_liquidity` and
// `pipeline_check_seed` take them in `SeedRequest.data`, in hex: the seed data a launchpad such as
// Pipeline UBC stores at launch for its graduation target (docs/spec/pool4-for-solana.md, "The seed").
// The seeder is left as the default key, since the launchpad's PDA replaces it.
//
//   node seed-data.ts --fee-recipient <wallet> [--rewards-recipient <wallet>] [--fee 100] \
//     [--wall-split 5000] [--reward-share 1500] [--cap-floor 2000] [--cap-decay 2000]
//
// Defaults are IMD's launch values, as Aviary's create form pre-fills them (docs/spec/pool4-for-solana.md,
// "Creation parameters"); with no rewards recipient the reward share is 0. A launch's token is the
// market's token and the quote wrapped SOL, the order Pipeline UBC seeds them in.
import { parseArgs } from 'node:util';
import { address } from '@solana/kit';
import { getInitParamsEncoder } from './client/index.ts';

const DEFAULT = address('11111111111111111111111111111111');

const { values } = parseArgs({
    options: {
        'fee-recipient': { type: 'string' },
        'rewards-recipient': { type: 'string' },
        fee: { type: 'string', default: '100' },
        'wall-split': { type: 'string', default: '5000' },
        'reward-share': { type: 'string', default: '1500' },
        'cap-floor': { type: 'string', default: '2000' },
        'cap-decay': { type: 'string', default: '2000' },
    },
});
if (!values['fee-recipient']) throw new Error('--fee-recipient names the wallet the market share of each fee goes to');
const rewardsRecipient = values['rewards-recipient'] ? address(values['rewards-recipient']) : DEFAULT;
const data = getInitParamsEncoder().encode({
    feeBps: Number(values.fee),
    wallSplitBps: Number(values['wall-split']),
    feeRecipient: address(values['fee-recipient']),
    rewardShareBps: rewardsRecipient === DEFAULT ? 0 : Number(values['reward-share']),
    rewardsRecipient,
    capFloorBps: Number(values['cap-floor']),
    capDecayBps: Number(values['cap-decay']),
    seeder: DEFAULT,
});
console.log(Buffer.from(data).toString('hex'));
