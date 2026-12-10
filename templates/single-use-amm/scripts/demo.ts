// __PUBLIC_NAME__'s demo: lists the strategy on a Pipeline router, then creates, seeds and
// trades a market, step by step, building the market's creation and every action from
// metadata.json with Pipeline's TypeScript SDK and the suite's strategy-actions, as a
// terminal would, and reading the market back with the generated client (client/):
//
//   1. check the program is deployed and the upgrade-authority key is its upgrade authority;
//   2. check metadata.json, and the published copy at the metadata URI;
//   3. register the strategy, signed and paid for by the upgrade authority (once), or point
//      it at a new metadata URI;
//   4. create two test tokens, the token the market gates and the money it trades for;
//   5. compute, before sending anything, the addresses the creation will use;
//   6. create the market from the metadata's `init` form, with the router's fee account for
//      each mint and the metadata's `seed` action, in one transaction;
//   7. read the market state back: exactly the parameters sent, seeded with exactly the seed;
// @only time-gated
//   8. before the opening: a buy is refused with BuysNotOpen, and a sale is quoted, not refused;
//   9. once open: a buy and a sale, each delivering its quote, at the constant-product price.
// @end
// @only fixed-price-sale
//   8. before the opening: a buy is refused with BuysNotOpen;
//   9. once open: a buy at the sale price, and a sale of half of it back at the same price;
//  10. once closed: a buy is refused with SaleClosed, and the metadata's `settle` action, once
//      for each mint in one transaction, pays the money raised to the proceeds owner and the
//      unsold tokens to the seeder, exactly the vaults' balances, creating the proceeds
//      owner's account; settling again goes through and pays nothing more.
// @end
// @only allowlisted
//   8. while the list holds: a buy by a wallet not on it is refused with NotListed;
//   9. the metadata's `allow` action lists the wallet, which then buys at the
//      constant-product price;
//  10. the metadata's `disallow` action takes it off the list: its buys are refused again,
//      and its sale goes through.
// @end
//
// Made by scripts/single-use-amm.mts from the template in templates/single-use-amm/, grown
// from the tax AMM's demo. Deploy the program first; docs/toolchain.md says how, on a local
// validator ("Local demo run").
//
// Usage, from this directory after `pnpm install`:
//
//   node demo.ts --cluster <localnet|devnet|URL> \
//     --payer <keypair.json> --upgrade-authority <keypair.json> \
//     [--metadata-uri <URI>] [--program-id <address>] [--record <file>] [--register-only]
//
//   --cluster            localnet (http://127.0.0.1:8899), devnet, or an RPC URL of either;
//                        the cluster's genesis hash must be devnet's, or the URL a local
//                        validator's: devnet only until Pipeline is on mainnet
//   --payer              pays fees, creates the tokens and the market, seeds and trades it
//   --upgrade-authority  the program's upgrade authority; signs register_strategy and pays
//                        its listing fee (docs/spec/README.md, "Upgrade authority")
//   --metadata-uri       where metadata.json is published (default: this repo's main branch)
//   --program-id         the strategy program (default: the address in declare_id!)
//   --record             also write what the run did (addresses and signatures) to a file
//   --register-only      steps 1 to 3 only: after a deploy's metadata is pinned, point the
//                        router at the pinned copy (docs/toolchain.md, "Deploy to devnet")
//
// On a local cluster the script airdrops the SOL both keys need; on devnet it never does
// (fund them with devnet-airdrop, docs/toolchain.md).

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import {
    address,
    addSignersToTransactionMessage,
    appendTransactionMessageInstructions,
    createDefaultRpcTransport,
    createKeyPairSignerFromBytes,
    createSolanaRpcFromTransport,
    createTransactionMessage,
    generateKeyPairSigner,
    getAddressDecoder,
    getAddressEncoder,
    getBase64EncodedWireTransaction,
    getSignatureFromTransaction,
    isSolanaError,
    lamports,
    pipe,
    setTransactionMessageFeePayerSigner,
    setTransactionMessageLifetimeUsingBlockhash,
    signTransactionMessageWithSigners,
    type Address,
    type Instruction,
    type KeyPairSigner,
    type Signature,
} from '@solana/kit';
import { getCreateAccountInstruction } from '@solana-program/system';
import {
    AuthorityType,
    findAssociatedTokenPda,
    getCreateAssociatedTokenIdempotentInstructionAsync,
    getInitializeMint2Instruction,
    getMintSize,
    getMintToInstruction,
    getSetAuthorityInstruction,
    TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token';
import * as pipeline from '@pipeline-placeholder/sdk';
import { buildActionInstruction, findAction } from 'strategy-actions';

import { fetchMarket, findAuthorityPda, findVault0Pda, findVault1Pda, getInitParamsEncoder, SEED_BUY_DELAY_SECS, type InitParams } from './client/index.ts';

const DEFAULT_PROGRAM_ID = '__PROGRAM_ID__';
const DEFAULT_METADATA_URI = 'https://raw.githubusercontent.com/imDev2023/testing-pipeline/main/programs/__CRATE__/metadata.json';

/** The market the demo creates, its every number in one place. */
const MARKET = {
    /** The token the rules gate, then the money, each minted to the payer in full. */
    decimals: [6, 9] as const,
    // The token's whole supply is the seed, as every seed must be, so every token outside the
    // market was bought from it (docs/spec/single-use-amm.md, "What every rule set shares").
    // @only time-gated allowlisted
    minted: [500_000_000_000n, 1_000_000_000_000n] as const,
    // @end
    // @only fixed-price-sale
    minted: [400_000_000_000n, 1_000_000_000_000n] as const,
    // @end
    // @only time-gated allowlisted
    /** The market's own fee, kept in the pool. */
    feeBps: 30,
    /** What the seeder puts in: the token's whole supply, then money. */
    seed: [500_000_000_000n, 250_000_000_000n] as const,
    /** A buy's money and a sale's tokens. */
    buy: 1_000_000_000n,
    sell: 400_000n,
    // @end
    // @only time-gated
    /**
     * Seconds after creation buys open; they never close. A minute, as the devnet demo market's
     * (docs/spec/single-use-amm.md, "The examples"), so Canary's launch-clock checks at the
     * creation time and 10 seconds after meet the rule's refusal ("Canary checks").
     */
    opensIn: 60n,
    // @end
    // @only fixed-price-sale
    /** 1 money unit buys 2 token units. */
    priceMoney: 1n,
    priceTokens: 2n,
    /** The tokens for sale, the token's whole supply: the seed is those only. */
    seed: [400_000_000_000n, 0n] as const,
    /** Seconds after creation buys open, and the sale closes. */
    opensIn: 15n,
    closesIn: 45n,
    /** A buy's money; half of what it bought is sold back. */
    buy: 3_000_000_000n,
    // @end
};
/** The most SOL the router may take from the creator for the market's rent. */
const MAX_CREATOR_LAMPORTS = 100_000_000n;
/** What each key needs on a local validator. */
const LOCAL_FUNDING = { payer: 10_000_000_000n, upgradeAuthority: 1_000_000_000n };
const LOCALNET_URL = 'http://127.0.0.1:8899';
const DEVNET_URL = 'https://api.devnet.solana.com';
const GENESIS_HASHES = {
    devnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    mainnet: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    testnet: '4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY',
};
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]', '0.0.0.0'];
/** The token's and the money's index in the market: the token the rules gate first. */
const TOKEN = 0;
const MONEY = 1;
const NAMES = ['token', 'money'];

const { values: options } = parseArgs({
    options: {
        cluster: { type: 'string' },
        payer: { type: 'string' },
        'upgrade-authority': { type: 'string' },
        'metadata-uri': { type: 'string', default: DEFAULT_METADATA_URI },
        'program-id': { type: 'string', default: DEFAULT_PROGRAM_ID },
        record: { type: 'string' },
        'register-only': { type: 'boolean', default: false },
    },
});

function usage(message: string): never {
    console.error(`${message}\nUsage: node demo.ts --cluster <localnet|devnet|URL> --payer <keypair.json> --upgrade-authority <keypair.json> [--metadata-uri <URI>] [--program-id <address>] [--record <file>] [--register-only]`);
    process.exit(2);
}

function clusterUrl(cluster: string | undefined): { url: string; local: boolean } {
    if (cluster === undefined) usage('--cluster is required');
    if (cluster === 'localnet') return { url: LOCALNET_URL, local: true };
    if (cluster === 'devnet') return { url: DEVNET_URL, local: false };
    const url = new URL(cluster);
    return { url: cluster, local: LOCAL_HOSTS.includes(url.hostname) };
}

const cluster = clusterUrl(options.cluster);
const payerPath = options.payer ?? usage('--payer is required');
const upgradeAuthorityPath = options['upgrade-authority'] ?? usage('--upgrade-authority is required');
const metadataUri = options['metadata-uri'];
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Public RPC endpoints rate-limit bursts (HTTP 429) and drop connections now and then; retry
// both with back-off, as the tax AMM's demo does. A rate-limited request was refused, so even a
// transaction is sent again; a dropped connection can come after the node took a transaction,
// so a send is never retried on one (its signature is what `send` then waits for). Public devnet
// answered this demo's confirmation poll with 429 on 2026-12-10 (#338).
const baseTransport = createDefaultRpcTransport({ url: cluster.url });
const rateLimited = (error: unknown) =>
    // An HTTP error carries its status in its context (Kit's RPC transport HTTP error; its code's
    // name is not written here, since the generator reads double underscores as placeholders).
    (isSolanaError(error) && (error.context as { statusCode?: number }).statusCode === 429);
const rateLimitedAnswer = (response: unknown) => {
    const message = (response as { error?: { message?: unknown } } | null)?.error?.message;
    return typeof message === 'string' && /too many requests|rate limit/i.test(message);
};
const dropped = (error: unknown) => error instanceof TypeError && error.message === 'fetch failed';
const retryingTransport = (async (...args: Parameters<typeof baseTransport>) => {
    const sending = (args[0].payload as { method?: string } | undefined)?.method === 'sendTransaction';
    for (let attempt = 0; ; attempt++) {
        try {
            const response = await baseTransport(...args);
            // Some providers answer a burst with HTTP 200 and a JSON-RPC error instead, which the
            // transport returns as it is: Kit turns it into an error only after the transport.
            if (attempt < 8 && rateLimitedAnswer(response)) {
                await sleep(500 * 2 ** attempt);
                continue;
            }
            return response;
        } catch (error) {
            if (attempt >= 8 || !(rateLimited(error) || (dropped(error) && !sending))) throw error;
            await sleep(500 * 2 ** attempt);
        }
    }
}) as typeof baseTransport;
const rpc = createSolanaRpcFromTransport(retryingTransport);

/** What the run did, printed at the end for the record. */
const record: [string, string][] = [];

const step = (title: string) => console.log(`\n== ${title}`);
const info = (message: string) => console.log(`   ${message}`);
const show = (value: unknown) => JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v));

function fail(message: string): never {
    console.error(`\nStopped: ${message}`);
    process.exit(1);
}

/** An explorer link on devnet; on a local validator the bare value, which no explorer knows. */
function explorer(kind: 'tx' | 'address', value: string) {
    return cluster.local ? value : `https://orbmarkets.io/${kind}/${value}?cluster=devnet`;
}

/** Stops unless the cluster is devnet, or a local validator that is not a public cluster. */
async function checkCluster() {
    const genesis = await rpc.getGenesisHash().send();
    if (genesis === GENESIS_HASHES.mainnet || genesis === GENESIS_HASHES.testnet) {
        fail(`${cluster.url} is not devnet or a local validator; this demo runs only there`);
    }
    if (!cluster.local && genesis !== GENESIS_HASHES.devnet) fail(`${cluster.url} is not devnet (genesis hash ${genesis})`);
    info(`cluster: ${cluster.local ? 'a local validator' : 'devnet'} (genesis hash ${genesis})`);
}

async function loadKey(path: string): Promise<KeyPairSigner> {
    return createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(path, 'utf8'))));
}

async function waitFor(label: string, signature: Signature) {
    for (let i = 0; ; i++) {
        const { value } = await rpc.getSignatureStatuses([signature]).send();
        const status = value[0];
        if (status?.err) fail(`${label} failed: ${show(status.err)} (${explorer('tx', signature)})`);
        if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') return;
        if (i > 120) fail(`${label}: not confirmed after 60 s (${explorer('tx', signature)})`);
        await sleep(500);
    }
}

/** A version 0 transaction of `instructions`, signed. */
async function buildSigned(feePayer: KeyPairSigner, instructions: Instruction[], extra: KeyPairSigner[] = []) {
    const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
    const message = pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayerSigner(feePayer, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
        (m) => appendTransactionMessageInstructions(instructions, m),
        (m) => addSignersToTransactionMessage(extra, m),
    );
    const signed = await signTransactionMessageWithSigners(message);
    return { signature: getSignatureFromTransaction(signed), wire: getBase64EncodedWireTransaction(signed) };
}

/** Sends a transaction and waits for its confirmation by polling. */
async function send(label: string, feePayer: KeyPairSigner, instructions: Instruction[], extra: KeyPairSigner[] = []) {
    const { signature, wire } = await buildSigned(feePayer, instructions, extra);
    await rpc.sendTransaction(wire, { encoding: 'base64', preflightCommitment: 'confirmed' }).send();
    await waitFor(label, signature);
    info(`${label}: ${explorer('tx', signature)}`);
    record.push([label, signature]);
    return signature;
}

/** The error name the program logged when `run` failed in simulation, or null when it went through. */
async function refusal(run: () => Promise<unknown>): Promise<string | null> {
    try {
        await run();
        return null;
    } catch (error) {
        const logs = (error as { logs?: readonly string[] }).logs ?? [];
        const named = logs.map((line) => /Error Code: (\w+)/.exec(line)?.[1]).find((name) => name !== undefined);
        if (named) return named;
        throw error;
    }
}

// @only fixed-price-sale
/** Simulates `instructions` and returns the error name the program logged, or null. */
async function simulatedRefusal(feePayer: KeyPairSigner, instructions: Instruction[]): Promise<string | null> {
    const { wire } = await buildSigned(feePayer, instructions);
    const { value } = await rpc.simulateTransaction(wire, { encoding: 'base64', commitment: 'confirmed' }).send();
    if (!value.err) return null;
    const named = (value.logs ?? []).map((line) => /Error Code: (\w+)/.exec(line)?.[1]).find((name) => name !== undefined);
    return named ?? fail(`the simulation failed without a program error: ${show(value.err)}`);
}
// @end

/** On a local validator, tops `key` up to `amount` lamports. */
async function fundLocally(label: string, key: Address, amount: bigint) {
    const { value: balance } = await rpc.getBalance(key, { commitment: 'confirmed' }).send();
    if (balance >= amount) return;
    for (let attempt = 0; ; attempt++) {
        try {
            const signature = await rpc.requestAirdrop(key, lamports(amount - balance)).send();
            await waitFor(`airdrop to the ${label}`, signature);
            info(`airdropped ${Number(amount - balance) / 1e9} SOL to the ${label}`);
            return;
        } catch (error) {
            // A validator that has just started can refuse its first airdrop.
            if (attempt >= 5) throw error;
            await sleep(2_000);
        }
    }
}

async function accountData(account: Address): Promise<Uint8Array | null> {
    const { value } = await rpc.getAccountInfo(account, { encoding: 'base64', commitment: 'confirmed' }).send();
    return value ? new Uint8Array(Buffer.from(value.data[0], 'base64')) : null;
}

async function tokenBalance(account: Address): Promise<bigint> {
    if (!(await accountData(account))) return 0n;
    const { value } = await rpc.getTokenAccountBalance(account, { commitment: 'confirmed' }).send();
    return BigInt(value.amount);
}

async function walletTokenAccount(owner: Address, mint: Address): Promise<Address> {
    return (await findAssociatedTokenPda({ owner, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0];
}

/** The cluster's Unix time, at its latest confirmed slot. */
async function clusterTime(): Promise<bigint> {
    const slot = await rpc.getSlot({ commitment: 'confirmed' }).send();
    return (await rpc.getBlockTime(slot).send()) ?? fail(`slot ${slot} has no block time`);
}

/** Waits until the cluster's clock reaches `unix`. */
async function waitUntil(label: string, unix: bigint) {
    info(`waiting for ${label} at ${unix} (the cluster's clock is at ${await clusterTime()})`);
    while ((await clusterTime()) < unix) await sleep(1_000);
}

/** A new SPL Token mint, `amount` minted to the wallet, with no mint authority left, as the seed requires. */
async function createTestToken(wallet: KeyPairSigner, label: string, decimals: number, amount: bigint) {
    const mint = await generateKeyPairSigner();
    const space = BigInt(getMintSize());
    const rent = await rpc.getMinimumBalanceForRentExemption(space).send();
    const holder = await walletTokenAccount(wallet.address, mint.address);
    await send(
        `create the ${label}`,
        wallet,
        [
            getCreateAccountInstruction({ payer: wallet, newAccount: mint, lamports: rent, space, programAddress: TOKEN_PROGRAM_ADDRESS }),
            getInitializeMint2Instruction({ mint: mint.address, decimals, mintAuthority: wallet.address }),
            await getCreateAssociatedTokenIdempotentInstructionAsync({ payer: wallet, owner: wallet.address, mint: mint.address }),
            getMintToInstruction({ mint: mint.address, token: holder, mintAuthority: wallet, amount }),
            getSetAuthorityInstruction({ owned: mint.address, owner: wallet, authorityType: AuthorityType.MintTokens, newAuthority: null }),
        ],
        [mint],
    );
    info(`${label}: ${mint.address}`);
    return mint.address;
}

/** The creation parameters in the metadata's own names, as its `init` form takes them. */
function metadataArgs(params: InitParams): Record<string, number | bigint | Address> {
    return {
        seeder: params.seeder,
        token_index: params.tokenIndex,
        // @only time-gated allowlisted
        fee_bps: params.feeBps,
        // @end
        // @only time-gated
        opens_at: params.opensAt,
        buys_close_at: params.buysCloseAt,
        // @end
        // @only fixed-price-sale
        price_money: params.priceMoney,
        price_tokens: params.priceTokens,
        opens_at: params.opensAt,
        closes_at: params.closesAt,
        proceeds_owner: params.proceedsOwner,
        // @end
        // @only allowlisted
        list_authority: params.listAuthority,
        public_at: params.publicAt,
        // @end
    };
}

/** The SHA-256 of a market's terms, its two mints and its creation parameters, as `seed` checks it, in base58. */
function termsArg(mints: readonly Address[], params: InitParams): Address {
    const hash = createHash('sha256');
    for (const mint of mints) hash.update(new Uint8Array(getAddressEncoder().encode(mint)));
    hash.update(new Uint8Array(getInitParamsEncoder().encode(params)));
    return getAddressDecoder().decode(new Uint8Array(hash.digest()));
}

// @only time-gated allowlisted
/** The spec's constant-product price, `floor(r_out × in × (1 − fee) / (r_in + in × (1 − fee)))`, charging the whole amount. */
function specPrice(reserves: readonly bigint[], feeBps: number, input: number, output: number, amount: bigint): Priced {
    const inAfterFee = amount * (10_000n - BigInt(feeBps));
    return { out: (reserves[output]! * inAfterFee) / (reserves[input]! * 10_000n + inAfterFee), charged: amount };
}
// @end
// @only fixed-price-sale
/**
 * The spec's sale price: a buy pays out `floor(m × price_tokens / price_money)`, a sale `floor(t × price_money / price_tokens)`,
 * and each is charged only what that output costs at the price, rounding up, the rest refunded.
 */
function specPrice(params: InitParams, output: number, amount: bigint): Priced {
    const [numerator, denominator] = output === TOKEN ? [params.priceTokens, params.priceMoney] : [params.priceMoney, params.priceTokens];
    const out = (amount * numerator) / denominator;
    return { out, charged: (out * denominator + numerator - 1n) / numerator };
}
// @end

/** The side a trade into `outputMint` pays Pipeline's fee on, from the market the router recorded. */
async function routerFeeSide(market: Address, outputMint: Address): Promise<pipeline.FeeSide> {
    const recorded = pipeline.decodeMarket((await accountData(market)) ?? new Uint8Array());
    if (!recorded) fail(`the router has no market at ${market}`);
    return pipeline.feeSideOf(recorded, outputMint);
}

/** What the spec says a trade pays out and is charged of its amount (the rest is refunded). */
type Priced = { out: bigint; charged: bigint };

/** A trade request by `trader`, exact-in. */
function tradeOf(trader: Address, input: number, output: number, amount: bigint) {
    return { mode: pipeline.TradeMode.ExactIn, inputIndex: input, outputIndex: output, amount, trader, extra: new Uint8Array() };
}

/** Quotes a trade by `trader` as a terminal does: its accounts resolved, then the quote, by simulation. */
async function quoteTrade(view: pipeline.MarketView, trader: Address, input: number, output: number, amount: bigint) {
    const trade = tradeOf(trader, input, output, amount);
    const simulation = { commitment: 'confirmed' } as const;
    const strategyAccounts = await pipeline.resolveAccounts(rpc, view, trade, trader, simulation);
    const { quote, unitsConsumed } = await pipeline.quoteStrategy(rpc, view, trade, strategyAccounts, trader, simulation);
    return { quote, unitsConsumed, strategyAccounts };
}

/** Stops unless quoting the trade is refused with the program's error `expected`. */
async function expectRefused(view: pipeline.MarketView, trader: Address, input: number, output: number, amount: bigint, expected: string) {
    const label = `a quote of ${amount} ${NAMES[input]} for ${NAMES[output]}`;
    const named = await refusal(() => quoteTrade(view, trader, input, output, amount));
    if (named !== expected) fail(`${label}: expected the refusal ${expected}, got ${named ?? 'a quote'}`);
    info(`${label}: refused with ${expected}, as the rule says`);
}

/**
 * Swaps through the router with the SDK, the quote as the minimum, and stops unless the quote
 * is `expected` and the swap delivered it. Returns what the market paid out, which moves its
 * reserve, and what the trader kept, which is less when Pipeline's fee is taken from the
 * output (a trade into the market's fee mint).
 */
async function tradeChecked(payer: KeyPairSigner, programId: Address, view: pipeline.MarketView, input: number, output: number, amount: bigint, expected: Priced) {
    const label = `swap ${amount} ${NAMES[input]} for ${NAMES[output]}`;
    const accounts = await Promise.all(view.mints.map((mint) => walletTokenAccount(payer.address, mint)));
    const { quote, unitsConsumed, strategyAccounts } = await quoteTrade(view, payer.address, input, output, amount);
    if (quote.amountIn !== expected.charged || quote.amountOut !== expected.out) {
        fail(`${label}: quoted ${quote.amountOut} for ${quote.amountIn}, but the spec prices ${expected.out} for ${expected.charged}`);
    }
    info(`${label}: quoted ${quote.amountOut} for ${quote.amountIn}, the spec's price (${unitsConsumed} CU)`);
    const feeSide = await routerFeeSide(view.market, view.mints[output]!);
    const kept = feeSide === 'output' ? pipeline.keptAfterOutputFee(quote.amountOut) : quote.amountOut;
    const before = await tokenBalance(accounts[output]!);
    await send(label, payer, [
        await getCreateAssociatedTokenIdempotentInstructionAsync({ payer, owner: payer.address, mint: view.mints[output]! }),
        await pipeline.swap(
            {
                trader: payer.address,
                strategyProgram: programId,
                marketState: view.marketState,
                traderInput: accounts[input]!,
                traderOutput: accounts[output]!,
                inputVault: view.vaults[input]!,
                inputMint: view.mints[input]!,
                outputMint: view.mints[output]!,
                inputTokenProgram: view.tokenPrograms[input]!,
                outputTokenProgram: view.tokenPrograms[output]!,
                strategyAccounts,
            },
            { mode: pipeline.TradeMode.ExactIn, amountIn: amount, amountOut: 0n, minAmountOut: kept, integratorFeeBps: 0, extra: new Uint8Array() },
            feeSide,
        ),
    ]);
    const received = (await tokenBalance(accounts[output]!)) - before;
    if (received !== kept) fail(`${label}: received ${received}, but the quote was ${quote.amountOut} (${kept} kept after Pipeline's fee)`);
    info(`${label}: received exactly the quote, ${received} kept`);
    return { out: quote.amountOut, charged: quote.amountIn, kept: received };
}

/** Stops unless the market state's reserves are `expected`. */
async function checkReserves(marketState: Address, expected: readonly bigint[]) {
    const { data } = await fetchMarket(rpc, marketState, { commitment: 'confirmed' });
    if (show(data.reserves) !== show(expected)) fail(`the market state's reserves are ${show(data.reserves)}, not ${show(expected)}`);
    info(`reserves ${show(data.reserves)}, as this script reckons them`);
    return data;
}

/** Steps 4 to the end: the market, created, seeded and traded under its rules. */
async function demoMarket(payer: KeyPairSigner, programId: Address, metadata: pipeline.StrategyMetadata) {
    const init = metadata.init ?? fail('metadata.json needs `init` for this demo');
    if ((init.market_state ?? 'new_keypair') !== 'new_keypair') fail("a single-use market's state is a new keypair (SINGLE-21)");

    step('4. Creating two test tokens');
    const tokenMint = await createTestToken(payer, 'token', MARKET.decimals[TOKEN], MARKET.minted[TOKEN]);
    const moneyMint = await createTestToken(payer, 'money', MARKET.decimals[MONEY], MARKET.minted[MONEY]);
    const mints = [tokenMint, moneyMint];
    const tokenPrograms = mints.map(() => TOKEN_PROGRAM_ADDRESS);

    step('5. Computing the addresses the creation will use, before sending it');
    const marketStateKey = await generateKeyPairSigner();
    const marketState = marketStateKey.address;
    const now = await clusterTime();
    const params: InitParams = {
        seeder: payer.address,
        tokenIndex: TOKEN,
        // @only time-gated allowlisted
        feeBps: MARKET.feeBps,
        // @end
        // @only time-gated
        opensAt: now + MARKET.opensIn,
        buysCloseAt: 0n,
        // @end
        // @only fixed-price-sale
        priceMoney: MARKET.priceMoney,
        priceTokens: MARKET.priceTokens,
        opensAt: now + MARKET.opensIn,
        closesAt: now + MARKET.closesIn,
        // A fresh wallet, which has no token account until the settle creates it.
        proceedsOwner: (await generateKeyPairSigner()).address,
        // @end
        // @only allowlisted
        listAuthority: payer.address,
        // Listed wallets only, for good.
        publicAt: 0n,
        // @end
    };
    const { instruction: createMarket, resolved } = await pipeline.buildCreateMarketFromMetadata({
        init,
        strategyProgram: programId,
        creator: payer.address,
        marketState,
        args: metadataArgs(params),
        inputs: { mint_0: tokenMint, mint_1: moneyMint },
        tokenPrograms: Object.fromEntries(mints.map((mint, i) => [mint, tokenPrograms[i]!])),
        maxCreatorLamports: MAX_CREATOR_LAMPORTS,
        rpc,
    });
    const initAccount = (name: string) => {
        const index = init.accounts?.findIndex((account) => account.name === name) ?? -1;
        return resolved.strategyAccounts[index]?.address ?? fail(`metadata init has no account "${name}"`);
    };
    const [authority] = await findAuthorityPda({ marketState }, { programAddress: programId });
    const [vault0] = await findVault0Pda({ marketState, mint0: tokenMint }, { programAddress: programId });
    const [vault1] = await findVault1Pda({ marketState, mint1: moneyMint }, { programAddress: programId });
    const vaults = [vault0, vault1];
    if (initAccount('authority') !== authority || initAccount('vault_0') !== vault0 || initAccount('vault_1') !== vault1) {
        fail("the metadata's init accounts are not the program's PDAs");
    }
    const market = await pipeline.marketPda(programId, marketState);
    if (resolved.market !== market || resolved.marketState !== marketState) fail('the SDK resolved a different market or market state');
    for (const [label, account] of [
        ['router market', market],
        ['market state', marketState],
        ['vault authority', authority],
        ['token vault', vault0],
        ['money vault', vault1],
    ] as const) {
        if (await accountData(account)) fail(`the ${label} ${account} exists before the creation`);
        info(`${label.padEnd(16)} ${account}`);
    }

    step("6. Creating the market from the metadata's init form, with its fee accounts and its seed action");
    const initFeeAccounts = await Promise.all(
        mints.map((mint, i) => pipeline.initFeeAccount({ payer: payer.address, market, mint, tokenProgram: tokenPrograms[i]! })),
    );
    const view: pipeline.MarketView = { market, strategyProgram: programId, marketState, mints, vaults, tokenPrograms, supportsExactOut: false };
    const seed = await buildActionInstruction({
        action: findAction(metadata, 'seed') ?? fail('metadata.json has no seed action'),
        market: view,
        wallet: payer.address,
        args: { amount_0: MARKET.seed[0], amount_1: MARKET.seed[1], expected_terms: termsArg(mints, params) },
    });
    await send('create_market + init_fee_account x2 + seed', payer, [createMarket, ...initFeeAccounts, seed], [marketStateKey]);
    info(`market ${explorer('address', market)}`);
    record.push(['market', market], ['market state', marketState]);

    step('7. Reading the market state back');
    const routerMarket = pipeline.decodeMarket((await accountData(market)) ?? new Uint8Array());
    if (!routerMarket) fail(`the router has no market at ${market}`);
    const recorded = pipeline.marketViewFromMarket(market, routerMarket, tokenPrograms);
    if (recorded.mints.join() !== mints.join() || recorded.vaults.join() !== vaults.join()) {
        fail(`the router recorded mints ${recorded.mints.join(', ')} and vaults ${recorded.vaults.join(', ')}`);
    }
    info("router market: the mints in the creator's order, with the vaults computed in step 5");
    const { data: state } = await fetchMarket(rpc, marketState, { commitment: 'confirmed' });
    if (show(state.params) !== show(params)) fail(`the market state holds ${show(state.params)}, but ${show(params)} was sent`);
    if (!state.seeded || show(state.reserves) !== show(MARKET.seed) || state.marketSigner !== market) {
        fail(`the market state is seeded ${state.seeded}, with reserves ${show(state.reserves)} and market signer ${state.marketSigner}`);
    }
    for (const [i, vault] of vaults.entries()) {
        if ((await tokenBalance(vault)) !== MARKET.seed[i]) fail(`the ${NAMES[i]} vault does not hold the seed`);
    }
    if (state.seededAt <= 0n) fail(`the market state records its seed at ${state.seededAt}`);
    info('the market state holds exactly the parameters sent, seeded with exactly the seed, which the vaults hold');
    // Buys open no earlier than the seed's buy delay after it, on every rule set.
    const afterSeed = state.seededAt + SEED_BUY_DELAY_SECS;
    const firstBuy = (opensAt: bigint) => (opensAt > afterSeed ? opensAt : afterSeed);
    info(`seeded at ${state.seededAt}: buys open from ${afterSeed} at the earliest`);

    // @only time-gated allowlisted
    let reserves: bigint[] = [...MARKET.seed];
    /** A trade at the spec's price, then the reserves this script reckons. */
    const trade = async (input: number, output: number, amount: bigint) => {
        const { out, charged, kept } = await tradeChecked(payer, programId, view, input, output, amount, specPrice(reserves, MARKET.feeBps, input, output, amount));
        reserves = reserves.map((reserve, i) => (i === input ? reserve + charged : i === output ? reserve - out : reserve));
        await checkReserves(marketState, reserves);
        return kept;
    };
    // @end
    // @only time-gated
    step('8. Before the opening: a buy is refused, a sale is not');
    await expectRefused(view, payer.address, MONEY, TOKEN, MARKET.buy, 'BuysNotOpen');
    // Nobody holds the token yet, its whole supply being in the pool, so the sale is shown by its
    // quote, which the rules leave priced.
    const saleBefore = (await quoteTrade(view, payer.address, TOKEN, MONEY, MARKET.sell)).quote;
    const specSale = specPrice(reserves, MARKET.feeBps, TOKEN, MONEY, MARKET.sell);
    if (saleBefore.amountOut !== specSale.out || saleBefore.amountIn !== specSale.charged) {
        fail(`a sale's quote before the opening is ${saleBefore.amountOut} for ${saleBefore.amountIn}, not the spec's ${specSale.out}`);
    }
    info(`a sale of ${MARKET.sell} ${NAMES[TOKEN]} before the opening: quoted ${saleBefore.amountOut}, the spec's price, not refused`);
    record.push(['before the opening', 'the buy refused with BuysNotOpen, a sale quoted at the spec\'s price']);

    step('9. Once open: a buy and a sale, each at the spec\'s price');
    await waitUntil('the opening', firstBuy(params.opensAt));
    const bought = await trade(MONEY, TOKEN, MARKET.buy);
    await trade(TOKEN, MONEY, bought / 2n);
    record.push(['once open', 'a buy and a sale, each delivering its quote at the spec\'s price']);
    // @end
    // @only fixed-price-sale
    step('8. Before the opening: a buy is refused');
    await expectRefused(view, payer.address, MONEY, TOKEN, MARKET.buy, 'BuysNotOpen');

    step('9. Once open: a buy at the sale price, and half of it sold back at the same price');
    await waitUntil('the opening', firstBuy(params.opensAt));
    const bought = await tradeChecked(payer, programId, view, MONEY, TOKEN, MARKET.buy, specPrice(params, TOKEN, MARKET.buy));
    const back = bought.kept / 2n;
    const sold = await tradeChecked(payer, programId, view, TOKEN, MONEY, back, specPrice(params, MONEY, back));
    await checkReserves(marketState, [MARKET.seed[TOKEN] - bought.out + sold.charged, bought.charged - sold.out]);
    record.push(['once open', 'a buy and a sale back, each at the sale price']);

    step("10. Once closed: buys refused, and the metadata's settle action pays the two owners");
    await waitUntil('the close', params.closesAt);
    await expectRefused(view, payer.address, MONEY, TOKEN, MARKET.buy, 'SaleClosed');
    const settleAction = findAction(metadata, 'settle') ?? fail('metadata.json has no settle action');
    // The inputs its description says to read from the market state: the token is mint 0 here.
    const owners = [state.params.seeder, state.params.proceedsOwner];
    // One settle for each mint: each is paid on its own, so a refusing account never holds back the other.
    const settles = await Promise.all(
        [0, 1].map((mintIndex) =>
            buildActionInstruction({ action: settleAction, market: view, wallet: payer.address, args: { mint_index: mintIndex }, inputs: { owner_0: owners[0]!, owner_1: owners[1]! } }),
        ),
    );
    const payouts = await Promise.all(owners.map((owner, i) => walletTokenAccount(owner, mints[i]!)));
    const held = await Promise.all(vaults.map(tokenBalance));
    const before = await Promise.all(payouts.map(tokenBalance));
    if (await accountData(payouts[MONEY]!)) fail("the proceeds owner's account exists before the settle");
    await send('settle x2', payer, settles);
    for (const i of [TOKEN, MONEY]) {
        const paid = (await tokenBalance(payouts[i]!)) - before[i]!;
        if (paid !== held[i] || (await tokenBalance(vaults[i]!)) !== 0n) fail(`the settle paid ${paid} of the ${NAMES[i]} vault's ${held[i]}`);
        info(`paid the ${NAMES[i]} vault's whole ${held[i]} to ${owners[i]}`);
    }
    const { data: settled } = await fetchMarket(rpc, marketState, { commitment: 'confirmed' });
    if (!settled.settled) fail('the market is not marked settled');
    const again = await simulatedRefusal(payer, settles);
    if (again !== null) fail(`settling again was refused with ${again}, though each vault is empty and settling is open to anyone`);
    info('settling again goes through and has nothing more to pay');
    record.push(['settle', `the proceeds owner was paid ${held[MONEY]}, the seeder ${held[TOKEN]}, the vaults' whole balances`]);
    // @end
    // @only allowlisted
    step('8. While the list holds: a buy by a wallet not on it is refused');
    await expectRefused(view, payer.address, MONEY, TOKEN, MARKET.buy, 'NotListed');

    step("9. The metadata's allow action lists the wallet, which then buys");
    const action = (name: string) => findAction(metadata, name) ?? fail(`metadata.json has no ${name} action`);
    await send('allow', payer, [await buildActionInstruction({ action: action('allow'), market: view, wallet: payer.address, args: { wallet: payer.address } })]);
    await waitUntil('the first buy after the seed', firstBuy(0n));
    const bought = await trade(MONEY, TOKEN, MARKET.buy);
    record.push(['allow', 'the listed wallet bought at the spec\'s price']);

    step("10. The metadata's disallow action takes it off: its buys are refused, its sale is not");
    await send('disallow', payer, [await buildActionInstruction({ action: action('disallow'), market: view, wallet: payer.address, args: { wallet: payer.address } })]);
    await expectRefused(view, payer.address, MONEY, TOKEN, MARKET.buy, 'NotListed');
    // Half of what it bought, since the router takes Pipeline's fee from the input on top.
    await trade(TOKEN, MONEY, bought / 2n);
    record.push(['disallow', 'the buy refused with NotListed, the sale through']);
    // @end
}

async function main() {
    const payer = await loadKey(payerPath);
    const upgradeAuthority = await loadKey(upgradeAuthorityPath);
    const programId = address(options['program-id']);
    console.log(`Pipeline router ${pipeline.PIPELINE_PROGRAM_ADDRESS} on ${cluster.url}`);
    console.log(`Strategy ${programId} (__PUBLIC_NAME__)`);
    console.log(`Payer ${payer.address}, upgrade authority ${upgradeAuthority.address}`);
    record.push(['strategy program', programId]);
    await checkCluster();

    if (cluster.local) {
        step('0. Funding both keys on the local validator');
        await fundLocally('payer', payer.address, LOCAL_FUNDING.payer);
        await fundLocally('upgrade authority', upgradeAuthority.address, LOCAL_FUNDING.upgradeAuthority);
    }

    step('1. Checking the program');
    const program = await pipeline.inspectProgram(rpc, programId, { hashExecutable: false });
    if (!program.deployed) fail(`nothing is deployed at ${programId}. Deploy it first (docs/toolchain.md).`);
    if (program.upgradeAuthority !== upgradeAuthority.address) {
        fail(`registration must be signed by the program's upgrade authority (${program.upgradeAuthority ?? 'none: the program is frozen'}), not ${upgradeAuthority.address}`);
    }
    info(`deployed (${program.loader} loader), upgrade authority ${program.upgradeAuthority}`);

    step('2. Checking metadata');
    const local = pipeline.parseStrategyMetadata(JSON.parse(readFileSync(new URL('../metadata.json', import.meta.url), 'utf8')));
    if (!local.ok) fail(`metadata.json is invalid:\n   ${local.errors.join('\n   ')}`);
    if (local.warnings.length > 0) fail(`metadata.json must pass with zero warnings:\n   ${local.warnings.join('\n   ')}`);
    info(`metadata.json is valid with zero warnings: "${local.value.name}"`);
    const published = await pipeline.fetchStrategyMetadata(metadataUri);
    const problem = published.ok ? published.warnings.join('; ') : `${published.reason}: ${published.errors.join('; ')}`;
    if (published.ok && published.warnings.length === 0) {
        info(`${metadataUri} is valid with zero warnings`);
    } else if (!cluster.local) {
        // Pipeline's registry and every terminal read the strategy through this URI.
        fail(`${metadataUri} must resolve and pass the validator with zero warnings before it is registered on devnet: ${problem}`);
    } else {
        info(`warning: ${metadataUri} can't be used yet (${problem}); terminals show the strategy without metadata until it can`);
    }

    step('3. Registering the strategy');
    const config = pipeline.decodeConfig((await accountData(await pipeline.configPda())) ?? new Uint8Array());
    if (!config) fail('the Pipeline router has no config on this cluster');
    const strategyData = await accountData(await pipeline.strategyPda(programId));
    if (!strategyData) {
        info(`registering, which costs the listing fee: ${Number(config.listingFeeLamports) / 1e9} SOL`);
        await send(
            'register_strategy',
            payer,
            [
                await pipeline.registerStrategy({
                    payer: upgradeAuthority.address,
                    registrar: upgradeAuthority.address,
                    strategyProgram: programId,
                    listingFeeRecipient: config.listingFeeRecipient,
                    metadataUri,
                    maxListingFeeLamports: config.listingFeeLamports,
                }),
            ],
            [upgradeAuthority],
        );
    } else if (pipeline.decodeStrategy(strategyData)?.metadataUri !== metadataUri) {
        info('already registered; pointing it at the new metadata URI');
        await send('update_metadata', payer, [await pipeline.updateMetadata({ registrar: upgradeAuthority.address, strategyProgram: programId, metadataUri })], [upgradeAuthority]);
    } else {
        info('already registered with this metadata URI');
    }

    if (!options['register-only']) await demoMarket(payer, programId, local.value);

    step(`Done on ${cluster.url}`);
    const width = Math.max(...record.map(([label]) => label.length));
    for (const [label, value] of record) info(`${label.padEnd(width)}  ${value}`);
    if (options.record) {
        writeFileSync(options.record, `${JSON.stringify({ cluster: cluster.local ? cluster.url : 'devnet', metadataUri, at: new Date().toISOString(), record }, null, 2)}\n`);
        info(`written to ${options.record}`);
    }
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
