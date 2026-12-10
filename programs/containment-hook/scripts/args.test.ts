// How the launch script reads each token's terms from its flags: the nth `--goal`, `--deadline`,
// `--unlock` and `--quote-mint` are the nth token's.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseTokens, UsageError, WRAPPED_SOL } from './args.ts';

const USDC_DEVNET = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';

test('one --goal and --deadline launch one token against wrapped SOL, left contained', () => {
    assert.deepEqual(parseTokens({ goal: ['5000000000'], deadline: ['2026-12-12T07:58:31Z'] }), [
        { unlockGoal: 5_000_000_000n, unlockDeadline: 1_797_062_311n, unlockBy: undefined, quoteMint: WRAPPED_SOL, home: 'tax' },
    ]);
});

test('--home buy-wall homes a token on a buy wall AMM market, given once for every token or once for each (docs/spec/containment-hook.md, "Launch")', () => {
    const homes = (flags: Parameters<typeof parseTokens>[0]) => parseTokens(flags).map(({ home }) => home);
    assert.deepEqual(homes({ goal: ['1'], deadline: ['1797000000'], home: ['buy-wall'] }), ['buy-wall']);
    assert.deepEqual(homes({ goal: ['1', '2'], deadline: ['1797000000', '1797000000'], home: ['buy-wall'] }), ['buy-wall', 'buy-wall']);
    assert.deepEqual(homes({ goal: ['1', '2'], deadline: ['1797000000', '1797000000'], home: ['tax', 'buy-wall'] }), ['tax', 'buy-wall']);
    assert.deepEqual(homes({ goal: ['1', '2'], deadline: ['1797000000', '1797000000'], home: ['buy-wall', 'tax'], quoteMint: [WRAPPED_SOL, 'new'] }), ['buy-wall', 'tax']);
});

test('each token takes its own --unlock and --quote-mint, and "none" leaves a token contained', () => {
    const tokens = parseTokens({
        goal: ['5000000000', '100000000', '50000'],
        deadline: ['1797000000', '1797086400', '1797086400'],
        unlock: ['deadline', 'goal', 'none'],
        quoteMint: [WRAPPED_SOL, WRAPPED_SOL, 'new'],
    });
    assert.deepEqual(
        tokens.map(({ unlockBy, quoteMint }) => [unlockBy, quoteMint]),
        [
            ['deadline', WRAPPED_SOL],
            ['goal', WRAPPED_SOL],
            [undefined, 'new'],
        ],
    );
});

test('one --quote-mint applies to every token', () => {
    const tokens = parseTokens({ goal: ['1', '2'], deadline: ['1797000000', '1797000000'], quoteMint: [USDC_DEVNET] });
    assert.deepEqual(
        tokens.map(({ quoteMint }) => quoteMint),
        [USDC_DEVNET, USDC_DEVNET],
    );
});

test('flags that do not pair up with the tokens are refused', () => {
    const refused = (flags: Parameters<typeof parseTokens>[0], message: RegExp) => assert.throws(() => parseTokens(flags), (error) => error instanceof UsageError && message.test(error.message));
    refused({}, /--goal is required/);
    refused({ goal: ['1'] }, /--deadline is required/);
    refused({ goal: ['1'], deadline: ['1797000000', '1797000000'] }, /one --goal for each --deadline/);
    refused({ goal: ['1', '2'], deadline: ['1797000000', '1797000000'], unlock: ['goal'] }, /--unlock for every token or for none/);
    refused({ goal: ['1'], deadline: ['1797000000'], unlock: ['soon'] }, /--unlock must be goal, deadline or none/);
    refused({ goal: ['1', '2', '3'], deadline: ['1797000000', '1797000000', '1797000000'], quoteMint: ['new', 'new'] }, /--quote-mint once for every token, or once for each/);
    refused({ goal: ['1'], deadline: ['1797000000'], quoteMint: ['not-an-address'] }, /--quote-mint must be an address or "new"/);
    refused({ goal: ['1.5'], deadline: ['1797000000'] }, /--goal must be a whole number/);
    refused({ goal: ['18446744073709551616'], deadline: ['1797000000'] }, /--goal must fit in a u64/);
    refused({ goal: ['1'], deadline: ['2026-12-12T07:58:31'] }, /time zone/);
    refused({ goal: ['1'], deadline: ['99999999999999'] }, /--deadline is too far away to be a time/);
    refused({ goal: ['1'], deadline: ['1797000000'], home: ['meteora'] }, /--home must be tax or buy-wall/);
    refused({ goal: ['1', '2', '3'], deadline: ['1797000000', '1797000000', '1797000000'], home: ['tax', 'buy-wall'] }, /--home once for every token, or once for each/);
    // A buy wall market trades its token against wrapped SOL only.
    refused({ goal: ['1'], deadline: ['1797000000'], home: ['buy-wall'], quoteMint: ['new'] }, /token 1: a buy wall home market is quoted in wrapped SOL/);
    refused({ goal: ['1'], deadline: ['1797000000'], home: ['buy-wall'], quoteMint: [USDC_DEVNET] }, /token 1: a buy wall home market is quoted in wrapped SOL/);
});
