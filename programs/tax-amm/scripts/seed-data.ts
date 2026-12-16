// Prints a tax market's creation parameters, Borsh-encoded as `pipeline_seed_liquidity` and
// `pipeline_check_seed` take them in `SeedRequest.data`, in hex: the seed data a launchpad
// such as Pipeline UBC stores at launch for its graduation target (docs/spec/tax-amm.md, "The
// seed"). The seeder is left as the default key, since the launchpad's PDA replaces it.
//
//   node seed-data.ts --recipient <wallet> [--tax-side 1] [--buy 300] [--sell 300] \
//     [--buy-range 0,1000] [--sell-range 0,1000] [--burn 0] [--tax-authority <wallet>]
//
// Defaults suit a token launched against SOL, mint 0 the token and mint 1 wrapped SOL: the tax
// taken in SOL (so no burn, which native SOL refuses), 3% each way, one recipient taking it
// all, no tax authority and no virtual reserve. Equal buy and sell taxes keep the market's mid
// price the curve's, which Pipeline UBC checks at graduation.
import { parseArgs } from 'node:util';
import { address } from '@solana/kit';
import { getInitParamsEncoder } from './client/index.ts';

const DEFAULT = address('11111111111111111111111111111111');

const { values } = parseArgs({
    options: {
        recipient: { type: 'string' },
        'tax-side': { type: 'string', default: '1' },
        buy: { type: 'string', default: '300' },
        sell: { type: 'string', default: '300' },
        'buy-range': { type: 'string', default: '0,1000' },
        'sell-range': { type: 'string', default: '0,1000' },
        burn: { type: 'string', default: '0' },
        'tax-authority': { type: 'string' },
    },
});
if (!values.recipient) throw new Error('--recipient names the wallet the tax goes to');
const range = (text: string) => text.split(',').map(Number) as [number, number];
const [buyMin, buyMax] = range(values['buy-range']);
const [sellMin, sellMax] = range(values['sell-range']);
const burn = Number(values.burn);
const data = getInitParamsEncoder().encode({
    taxSide: Number(values['tax-side']),
    buyTaxBps: Number(values.buy),
    sellTaxBps: Number(values.sell),
    buyTaxMinBps: buyMin,
    buyTaxMaxBps: buyMax,
    sellTaxMinBps: sellMin,
    sellTaxMaxBps: sellMax,
    taxAuthority: values['tax-authority'] ? address(values['tax-authority']) : DEFAULT,
    seeder: DEFAULT,
    recipients: [address(values.recipient), DEFAULT, DEFAULT, DEFAULT],
    shares: [10_000 - burn, 0, 0, 0],
    burnShareBps: burn,
    virtualSide: 0,
    virtualReserve: 0n,
});
console.log(Buffer.from(data).toString('hex'));
