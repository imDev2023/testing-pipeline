// The containment hook's launch script: launches contained tokens on their home markets, tax
// AMM markets (docs/spec/containment-hook.md, "Launch in v1") or buy wall AMM markets ("Home
// markets on the buy wall AMM", "Launch"), step by step, building each market creation and
// action from the home strategy's metadata.json with Pipeline's TypeScript SDK, as Aviary
// does, and reading the binding back with the generated client (client/). Each `--goal` and
// `--deadline` pair launches one token, one after another in one run, each through every step
// below; where a buy wall home differs, the step says so:
//
//   1. check the hook and each home strategy are deployed and the strategies are registered
//      with the router;
//   2. compute, before sending anything, every address the launch will use;
//   3. create the mint with the hook as its transfer hook and its unlock PDA as hook
//      authority, no freeze authority and no other extension, and mint the supply;
//   4. create the home market with a fee account for each mint (a tax market with its tax on
//      the quote mint; a buy wall market with IMD's launch values, its reward share going to
//      its own stake pool, HOOK-71), and `bind` with the goal and the deadline, in the same
//      transaction when it fits (measured each run), otherwise in the next one;
//   5. check the mint, revoke its mint authority on a tax home, which `bind` needed and which
//      both strategies' seeds refuse (TAX-16, HOOK-12, POOL4-48), and read back from the config
//      exactly the market, market state, vault, fee account, quote mint, goal and deadline
//      expected;
//   6. seed the market through the metadata's `seed` action, with the hook accounts after the
//      action's own: a tax home single-sided on its virtual quote reserve; a buy wall home with
//      the whole supply and BUY_WALL_HOME's wrapped SOL, in one transaction with the mint
//      authority's revocation, so a refused seed reverts it (C005 of #374), then its stake pool
//      opened with `open_staking`; and show in simulation `unlock` refused while neither the
//      goal nor the deadline is reached;
//   7. buy the token through the router with the SDK, the hook accounts after the strategy's
//      accounts, and stop unless the buy delivered its quote;
//   8. sell some of it back the same way, the hook accounts as the router's input hook
//      accounts, and stop unless it delivered its quote and Pipeline's fee, in the token,
//      went into the market's fee account;
//   9. sweep Pipeline's fee from the fee account to its treasury with the router's
//      `sweep_fees`, the hook accounts after its own, and stop unless the treasury got exactly
//      what the fee account held;
//  10. show the hook refusing a wallet-to-wallet `transfer_checked`, sent past the preflight
//      so the refusal lands on chain with a signature, and, in simulation, a sell that carries
//      an integrator fee above zero; on a buy wall home also a stake, on chain (HOOK-60);
//  10a. with `--pipeline-check`, show in simulation the hook refusing a router buy of the
//      token into a fresh token account without the immutable owner extension, as the checker
//      writes its own traders' accounts, then run Pipeline's conformance checker on the home
//      market while the token is contained, and stop unless every check passed but
//      `exact_out_refund`, and the two that buy into the checker's own accounts, which must
//      fail with error 6023, accepted as the hook's refusal only on that evidence (HOOK-47,
//      R2T-10).
//
// With `--unlock`, it goes on to unlock the token (docs/spec/containment-hook.md, "Unlock"):
//
//  11. wait for the unlock to fall due: with `--unlock goal`, send `unlock` while the home
//      market's `tax_collected` (a buy wall home's `fees_collected`) is still below the goal,
//      landing its refusal on chain, then buy and sell back through the router until it
//      reaches the goal; with
//      `--unlock deadline`, wait until the cluster's clock reaches the deadline;
//  12. send `unlock` from a fresh wallet with no tie to the token, and stop unless it was
//      unlocked by what step 11 waited for, the mint's transfer hook program and hook
//      authority are both unset, the config records the unlock time, and a second `unlock`
//      is refused in simulation;
//  13. show the token free of the hook: a wallet-to-wallet `transfer_checked`, a buy and a
//      sell, each sent without hook accounts, all succeed without the hook running;
//  14. with `--pipeline-check`, run the conformance checker on the home market again.
//
// The hook accounts (the config, the hook program and the validation account) are resolved
// from the validation account with Token-2022's own client, `resolveExtraAccountMetasForExecute`
// from @solana-program/token-2022, because neither Pipeline client resolves them. Revoking the
// mint authority must come after `bind` and before the seed (or with it). Deploy the hook and
// the home strategies and register the strategies first; docs/toolchain.md says how, on a
// local validator and on devnet.
//
// Usage, from this directory after `pnpm install` (docs/toolchain.md, "Containment hook"):
//
//   node launch.ts --cluster <localnet|devnet|URL> --launcher <keypair.json> \
//     --goal <quote-mint base units> --deadline <ISO 8601 time or Unix seconds> \
//     [--unlock <goal|deadline|none>] [--quote-mint <address|new>] [--home <tax|buy-wall>] \
//     [--goal ... --deadline ... [--unlock ...] [--quote-mint ...] [--home ...]] \
//     [--pipeline-check <binary> [--conformance-out <dir>]] \
//     [--record <file.json>]
//
//   --cluster     localnet (http://127.0.0.1:8899), devnet, or an RPC URL of either; the
//                 cluster's genesis hash must be devnet's, or the URL a local validator's
//   --launcher    pays for everything, is the mint authority, signs `bind`, is the market's
//                 seeder (on a tax home its tax authority and tax recipient, on a buy wall
//                 home its fee recipient), and makes the buy and the sell
//   --goal        the unlock goal: tax (on a buy wall home, fees) the home market must
//                 collect, in quote-mint base units (lamports for wrapped SOL); required, no
//                 default
//   --deadline    the unlock deadline; required, no default; the hook refuses one that is
//                 not in the future or too far away
//   --quote-mint  the SPL Token mint the token trades against and its tax is taken in
//                 (default: wrapped SOL), or `new` for a fresh SPL Token mint the script
//                 creates once per run and mints the launcher; given once, it is every token's;
//                 a buy wall home is quoted in wrapped SOL only
//   --home        the home market's strategy, `tax` (the default) or `buy-wall`; given once,
//                 it is every token's
//   --unlock      unlock the token after the launch, by the goal (the script trades until
//                 it is reached) or by the deadline (the script waits for it); without it,
//                 or with `none`, the script stops after step 10a and the token stays contained
//   --pipeline-check  Pipeline's `pipeline-check` binary (built in fixtures/pipeline), run with
//                 `--fail-on-warn` on each home market while contained and after the unlock
//                 (bar, "Test layers" 7); without it, steps 10a and 14 say so and check nothing
//   --conformance-out  a directory to keep each `pipeline-check` report in, as
//                 <market>-contained.json and <market>-unlocked.json
//   --record      a JSON file to write every signature and address of the run to, also when
//                 it stops part way
//
// Giving `--goal` and `--deadline` again launches another token after the first, the nth of
// each flag being the nth token's; `--unlock` is then given for every token or for none, and
// `--quote-mint` and `--home` once for all or once for each. Each token's terms are checked again when its
// launch starts, so one whose deadline the tokens before it outlasted stops before it sends
// anything. The devnet launch gives three: first one unlocked by a short deadline, then one by
// a small goal, both against wrapped SOL, then one quoted in a fresh mint and left contained,
// whose sells pay Pipeline's fee in the token (HOOK-40, HOOK-41; docs/toolchain.md,
// "Containment hook").
//
// On a local cluster the script airdrops the SOL the launcher needs; on devnet it never does
// (fund it with devnet-airdrop, docs/toolchain.md).

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';

import {
    address,
    AccountRole,
    compressTransactionMessageUsingAddressLookupTables,
    generateKeyPairSigner,
    getAddressEncoder,
    getBase64EncodedWireTransaction,
    getSignatureFromTransaction,
    getTransactionMessageSize,
    getTransactionMessageSizeLimit,
    signTransactionMessageWithSigners,
    type Address,
    type Instruction,
    type KeyPairSigner,
} from '@solana/kit';
import { getCreateAccountInstruction, getTransferSolInstruction } from '@solana-program/system';
import {
    findAssociatedTokenPda,
    getCreateAssociatedTokenIdempotentInstructionAsync,
    getInitializeMint2Instruction,
    getMintToInstruction,
    getSyncNativeInstruction,
    getTransferCheckedInstruction,
    TOKEN_PROGRAM_ADDRESS,
} from '@solana-program/token';
import {
    AuthorityType,
    getCloseAccountInstruction,
    getInitializeAccount3Instruction,
    getSetAuthorityInstruction,
    getTokenSize,
    resolveExtraAccountMetasForExecute,
} from '@solana-program/token-2022';
import * as pipeline from '@pipeline-placeholder/sdk';
import { buildActionInstruction, findAction } from 'strategy-actions';

import { parseTokens, UsageError, type Home, type TokenTerms } from './args.ts';
import { clusterUrl, connect, DEVNET_URL, fail, hookCompute, info, loadKey, refusedByTheHook, show, sleep, Stopped, TOKEN_2022_PROGRAM_ADDRESS, type ContainedView, type HookAccountsFor } from './chain.ts';
import { judgeConformance, type ConformanceReport } from './conformance.ts';
import { goalCounter, HOME_PROGRAM } from './home.ts';

import {
    CONTAINMENT_HOOK_ERROR__ALREADY_UNLOCKED,
    CONTAINMENT_HOOK_ERROR__DESTINATION_OWNER_CAN_CHANGE,
    CONTAINMENT_HOOK_ERROR__TRANSFER_REFUSED,
    CONTAINMENT_HOOK_ERROR__UNLOCK_NOT_DUE,
    CONTAINMENT_HOOK_PROGRAM_ADDRESS,
    fetchConfig,
    findConfigPda,
    findExtraAccountMetasPda,
    findUnlockPda,
    getBindInstructionAsync,
    getUnlockInstructionAsync,
    MAX_UNLOCK_DEADLINE_SECS,
} from './client/index.ts';
import { BUY_WALL_AMM_PROGRAM_ADDRESS, fetchMarketState, findSolVaultPda, findStakePoolPda, findStakeVaultPda, findTokenVaultPda } from '../../buy-wall-amm/scripts/client/index.ts';
import { fetchTaxMarket, findVault0Pda, findVault1Pda, MarketStatus, TAX_AMM_PROGRAM_ADDRESS } from '../../tax-amm/scripts/client/index.ts';
import { termsArg, termsHash } from '../../tax-amm/scripts/terms.ts';

const WRAPPED_SOL = address('So11111111111111111111111111111111111111112');
const DEFAULT_ADDRESS = address('11111111111111111111111111111111');

// The launch's own choices, in one place: the token and its home market. None of them is a
// policy value of the hook, whose limits live in its config module and are enforced on
// chain; the goal and the deadline are flags with no default (docs/spec/containment-hook.md,
// "Where its policy values live"). The contained token is the market's mint 0 and the quote
// mint its mint 1, which every tax is taken in.
const TOKEN = { decimals: 6, supply: 1_000_000_000_000_000n } as const;
const HOME_MARKET = {
    buyTaxBps: 300,
    sellTaxBps: 500,
    buyTaxRangeBps: [100, 800],
    sellTaxRangeBps: [0, 900],
    // All of the creator's part of the tax to the launcher; wrapped SOL cannot be burned.
    shares: [10_000, 0, 0, 0],
    burnShareBps: 0,
    // Prices the token against a virtual quote reserve until real quote liquidity arrives.
    virtualReserve: 30_000_000_000n,
    // The seed: the whole supply, so the launcher holds none outside the pool to sell into the
    // real quote buyers pay in (HOOK-50); and no quote mint, which the virtual reserve prices.
    seed: [TOKEN.supply, 0n],
} as const;
// A buy wall home market (docs/spec/containment-hook.md, "Home markets on the buy wall AMM",
// "Launch"): its creation parameters are IMD's launch values, as Aviary's create form pre-fills
// them (the buy wall AMM's `launch_params`), the launcher its fee recipient and seeder, and
// its reward share going to the market's own stake pool, the one rewards recipient `bind`
// accepts for a buy wall home (HOOK-71). Its seed is the whole supply, as on a tax home
// (HOOK-50), against `seedLamports` of wrapped SOL, which stays in the market for good: twice
// the buy wall AMM's MIN_SEED_LAMPORTS. Its trades are smaller than a tax home's, `buyLamports`
// a buy, since the seed's SOL never comes back.
// A buy wall market state's `status` once seeded (`STATUS_OPEN` in the program's state.rs).
const BUY_WALL_STATUS_OPEN = 2;
const BUY_WALL_HOME = {
    feeBps: 100,
    wallSplitBps: 5_000,
    rewardShareBps: 1_500,
    capFloorBps: 2_000,
    capDecayBps: 2_000,
    seedLamports: 200_000_000n,
    buyLamports: 100_000_000n,
} as const;
// The trades the launch makes after the seed: a buy spending this many whole units of the
// quote mint (1 SOL with wrapped SOL) on a tax home, `BUY_WALL_HOME.buyLamports` on a buy wall
// home, then a sell of half of what it bought; and the integrator fee of the sell the hook
// refuses. The stake the hook refuses on a buy wall home is `stakeUnits` of the token. On a buy
// wall home the sell is of everything bought but `buyWallKeptUnits`, which the refused transfers
// and the stake need: a buy wall market's inventory cap falls only as far as the curve's
// holdings (docs/spec/pool4-for-solana.md, "After pricing" step 6), so tokens left outside the
// curve hold back every trim until a day of decay credit has worked them off, and with them the
// retired tokens `settle` and the keeper's reward jobs act on.
const TRADES = { buyUnits: 1n, integratorFeeBps: 50, stakeUnits: 1_000_000n, buyWallKeptUnits: 100_000_000n } as const;
// The trade sizes `pipeline-check` runs on the home market, in base units of whichever mint goes
// in. It sizes its trades from vault balances unless told, and a home market launched
// single-sided on a virtual quote reserve holds little real quote to pay a large sell from, so
// it is checked with explicit amounts (docs/spec/tax-amm.md, "Virtual reserve"), the ones the
// tax AMM's own conformance test gives such a market, each covered by the real quote reserve
// the launch's own buy leaves.
const CONFORMANCE_AMOUNTS = [1_000_000n, 100_000_000n, 1_000_000_000n] as const;
// A buy wall home holds real reserves on both sides, so `pipeline-check` sizes its trades from
// the vaults, as on the buy wall AMM's own demo market: one list of sizes cannot serve both
// directions there, since a token unit is worth a fraction of a lamport, so a sell of 1,000,000
// units brings nothing and is refused with `ZeroOutput`.
// The fewest decimals a quote mint may have for those sizes: the launch's buy is one whole unit
// of it, so with fewer the real quote reserve it leaves cannot pay a sell of the largest size.
// Wrapped SOL's 9 and the fresh mint's 6 both passed on devnet on 2026-11-22.
const CONFORMANCE_MIN_QUOTE_DECIMALS = 6;
// How `--unlock` waits for the unlock and sends it. By the goal, the script buys with
// `TRADES.buyUnits` and sells the same amount of the token back, round after round, and
// refuses up front a goal that would take more rounds than `maxGoalRounds`, counting only each
// round's buy tax; each round's cost is estimated as both taxes plus `roundMarginBps` for
// Pipeline's fees. By the deadline, it refuses up front a deadline less than
// `minDeadlineLeadSecs` away, which the launch's setup could outlast, or further than
// `maxDeadlineWaitSecs`, and a goal the launch's own buy and sell could reach, both taxes on
// the whole buy. The unlock is sent by a fresh wallet the launcher gives `unlockerLamports`,
// enough for its fee and a system account's rent.
const UNLOCKING = {
    maxGoalRounds: 10,
    roundMarginBps: 100n,
    minDeadlineLeadSecs: 60n,
    maxDeadlineWaitSecs: 600n,
    unlockerLamports: 2_000_000n,
} as const;
// `--quote-mint new`: one fresh SPL Token mint per run, with no freeze authority, whose whole
// `supply` is minted to the launcher to trade with and whose mint authority is then revoked,
// since a tax market's seed refuses a mint that keeps one unless it is a quote mint (TAX-16,
// TAX-58); every token given `new` is quoted in it (HOOK-41: Pipeline 0.3 takes its fee in
// the token on such a market).
const NEW_QUOTE_MINT = { decimals: 6, supply: 1_000_000_000_000n } as const;
const SPL_MINT_SIZE = 82;
// What the launch's rents and fees may cost beyond the market's setup and the buy, which the
// launcher must hold before anything is sent, so a launch never stops halfway for want of SOL.
const RENT_AND_FEES = 200_000_000n;
const CONTAINED_INDEX = 0;
const QUOTE_INDEX = 1;
// The most SOL the tax AMM's setup may spend on rent; the router returns the rest.
const MAX_CREATOR_LAMPORTS = 100_000_000n;
// What a local run airdrops when the launcher holds less.
const LOCAL_FUNDING = 10_000_000_000n;
// A Token-2022 mint with only the transfer hook extension: the base padded to a token
// account's length, the account type, then the extension's type, length and 64-byte value.
const HOOKED_MINT_SIZE = 165 + 1 + 4 + 64;
// Token-2022's `TransferHookExtension` instruction, and its `Initialize`.
const TRANSFER_HOOK_EXTENSION = 36;
const TRANSFER_HOOK_INITIALIZE = 0;

// How long one run of `pipeline-check` may take before the script stops it.
const PIPELINE_CHECK_TIMEOUT_MS = 600_000;

const { values: options } = parseArgs({
    options: {
        cluster: { type: 'string' },
        launcher: { type: 'string' },
        goal: { type: 'string', multiple: true },
        deadline: { type: 'string', multiple: true },
        'quote-mint': { type: 'string', multiple: true },
        unlock: { type: 'string', multiple: true },
        home: { type: 'string', multiple: true },
        'pipeline-check': { type: 'string' },
        'conformance-out': { type: 'string' },
        record: { type: 'string' },
    },
    strict: true,
});

function usage(message: string): never {
    console.error(`${message}\n`);
    console.error(
        'Usage: node launch.ts --cluster <localnet|devnet|URL> --launcher <keypair.json> --goal <quote-mint base units> --deadline <ISO 8601 time or Unix seconds> [--unlock <goal|deadline|none>] [--quote-mint <address|new>] [--home <tax|buy-wall>] [--goal ... --deadline ... [--unlock ...] [--quote-mint ...] [--home ...]] [--pipeline-check <binary> [--conformance-out <dir>]] [--record <file.json>]',
    );
    process.exit(2);
}

const cluster = clusterUrl(options.cluster, usage);
const launcherPath = options.launcher ?? usage('--launcher is required');
type Terms = TokenTerms;
let tokens: Terms[];
try {
    tokens = parseTokens({ goal: options.goal, deadline: options.deadline, unlock: options.unlock, quoteMint: options['quote-mint'], home: options.home });
} catch (error) {
    if (error instanceof UsageError) usage(error.message);
    throw error;
}
const onDevnet = !cluster.local;
// Both paths are resolved against the current directory, as the checks below resolve them, so
// a bare file name is never looked up on PATH instead.
const pipelineCheck = options['pipeline-check'] && resolve(options['pipeline-check']);
const conformanceOut = options['conformance-out'];
if (conformanceOut && !pipelineCheck) usage('--conformance-out needs --pipeline-check, whose reports it keeps');
if (pipelineCheck && !existsSync(pipelineCheck)) usage(`--pipeline-check: no file at ${pipelineCheck}`);
const recordPath = options.record && resolve(options.record);
// The record is written at the end of a run that spends SOL, so a path it cannot be written to
// is refused before anything is sent.
if (recordPath && !existsSync(dirname(recordPath))) usage(`--record: no directory ${dirname(recordPath)} to write ${basename(recordPath)} in`);

const record: [string, string][] = [];
const { rpc, explorer, checkCluster, landed, landedTransaction, latestBlockhash, message, send, simulate, fundLocally, account, tokenBalance, clusterTime, routerFeeSide, swapInstruction, trade } = connect(cluster, record);

/** Names the token being launched in each step's title, when the run launches several. */
let stepPrefix = '';

function step(title: string) {
    console.log(`\n== ${stepPrefix}${title}`);
}

/** Token-2022's `InitializeTransferHook`: the hook authority and the hook program of `mint`. */
function initializeTransferHook(mint: Address, authority: Address, program: Address): Instruction {
    const encoder = getAddressEncoder();
    const data = new Uint8Array(2 + 32 + 32);
    data.set([TRANSFER_HOOK_EXTENSION, TRANSFER_HOOK_INITIALIZE]);
    data.set(encoder.encode(authority), 2);
    data.set(encoder.encode(program), 34);
    return {
        programAddress: TOKEN_2022_PROGRAM_ADDRESS,
        accounts: [{ address: mint, role: AccountRole.WRITABLE }],
        data,
    };
}

/** Simulates `instruction` and stops unless the hook refuses it with the error `name`. */
async function expectRefused(
    label: string,
    feePayer: KeyPairSigner,
    instruction: Instruction,
    [name, code]: [string, number] = ['TransferRefused', CONTAINMENT_HOOK_ERROR__TRANSFER_REFUSED],
) {
    const { err, logs } = await simulate(feePayer, instruction);
    if (!err || !refusedByTheHook(logs, name, code)) fail(`${label} was not refused by the hook: ${show(err)}\n${logs.join('\n')}`);
    info(`${label}: refused by the hook with ${name} (${code})`);
}

/**
 * Sends `instruction` past the preflight simulation, so the refusal lands on chain with a
 * signature anyone can look up, and stops unless it failed there with the hook's error `name`.
 */
async function sendRefused(
    label: string,
    feePayer: KeyPairSigner,
    instruction: Instruction,
    [name, code]: [string, number] = ['TransferRefused', CONTAINMENT_HOOK_ERROR__TRANSFER_REFUSED],
) {
    const signed = await signTransactionMessageWithSigners(message(feePayer, [instruction], [], await latestBlockhash()));
    const signature = getSignatureFromTransaction(signed);
    await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: 'base64', skipPreflight: true }).send();
    const err = await landed(label, signature);
    if (!err) fail(`${label} was not refused: it succeeded on chain (${explorer('tx', signature)})`);
    const logs = (await landedTransaction(label, signature)).meta?.logMessages ?? [];
    if (!refusedByTheHook(logs, name, code)) fail(`${label} failed on chain, but not by the hook with ${name}: ${show(err)} (${explorer('tx', signature)})\n${logs.join('\n')}`);
    info(`${label}: refused on chain by the hook with ${name} (${code}): ${explorer('tx', signature)}`);
    record.push([`${label} (refused by the hook with ${name})`, signature]);
    return signature;
}

/**
 * The evidence `judgeConformance` needs before it accepts the known failures on a contained
 * market (R2T-10), since the checker's failure text names error 6023 but not the program that
 * raised it, and 6023 is other programs' number too: a router buy of the token, simulated, into
 * a fresh keypair Token-2022 account written as `pipeline-check` writes its traders' (the
 * transfer hook account extension the mint requires, no immutable owner). Returns whether the
 * logs show the containment hook failing with `DestinationOwnerCanChange`. The account is
 * created for the simulation, which cannot run on an account that does not exist, and closed
 * after it, so the launcher gets its rent back.
 */
async function showHookRefusal(trader: KeyPairSigner, view: ContainedView, quoteHolder: Address, hookAccounts: HookAccountsFor): Promise<boolean> {
    const account = await generateKeyPairSigner();
    const space = getTokenSize([{ __kind: 'TransferHookAccount', transferring: false }]);
    const rent = await rpc.getMinimumBalanceForRentExemption(BigInt(space), { commitment: 'confirmed' }).send();
    await send("create a token account without the immutable owner extension, as pipeline-check writes its traders'", trader, [
        getCreateAccountInstruction({ payer: trader, newAccount: account, lamports: rent, space, programAddress: TOKEN_2022_PROGRAM_ADDRESS }),
        getInitializeAccount3Instruction({ account: account.address, mint: view.mints[CONTAINED_INDEX]!, owner: trader.address }),
    ]);
    // The smallest size pipeline-check itself buys with.
    const { instruction } = await swapInstruction(trader, view, QUOTE_INDEX, CONTAINED_INDEX, CONFORMANCE_AMOUNTS[0], account.address, quoteHolder, hookAccounts);
    const { err, logs } = await simulate(trader, instruction);
    await send('close that token account', trader, [getCloseAccountInstruction({ account: account.address, destination: trader.address, owner: trader })]);
    const shown = err !== null && refusedByTheHook(logs, 'DestinationOwnerCanChange', CONTAINMENT_HOOK_ERROR__DESTINATION_OWNER_CAN_CHANGE);
    if (shown) {
        info(`a buy into ${account.address}, an account without the immutable owner extension: refused by the hook with DestinationOwnerCanChange (${CONTAINMENT_HOOK_ERROR__DESTINATION_OWNER_CAN_CHANGE}), in simulation`);
        record.push(['a buy into an account like pipeline-check\'s', 'refused by the hook with DestinationOwnerCanChange, in simulation']);
    } else {
        info(`a buy into ${account.address}, an account without the immutable owner extension, was not refused by the hook with DestinationOwnerCanChange: ${show(err)}\n${logs.join('\n')}`);
    }
    return shown;
}

/**
 * Runs `pipeline-check --fail-on-warn` on `market` (bar, "Test layers" 7), with the trade
 * sizes `amounts` its home's real reserve covers (`CONFORMANCE_AMOUNTS` for a tax home on a
 * virtual reserve; null, the checker's own sizes from the vaults, for a buy wall home), keeps its report
 * in `--conformance-out` when given, and stops unless every check passed but
 * `exact_out_refund`, skipped because neither strategy supports exact-out, and while the token is
 * contained the two checks that buy into the checker's own accounts, which must fail and only
 * for the hook's refusal (`HOOK-47`), accepted as the hook's only when `hookRefusalShown`
 * ([`showHookRefusal`]).
 */
async function checkConformance(market: Address, when: 'contained' | 'unlocked', amounts: readonly bigint[] | null, hookRefusalShown = false) {
    if (!pipelineCheck) {
        info('not checked: give --pipeline-check <binary> to run Pipeline\'s conformance checker on the home market');
        return;
    }
    // The RPC the launch uses, named `devnet` when it is the public one, as the reports say.
    const args = ['--url', cluster.url === DEVNET_URL ? 'devnet' : cluster.url, '--market', market, ...(amounts ? ['--amounts', amounts.join(',')] : []), '--fail-on-warn', '--json'];
    let stdout: string;
    let exited = 'exited 0';
    try {
        ({ stdout } = await promisify(execFile)(pipelineCheck, args, { maxBuffer: 64 * 1024 * 1024, timeout: PIPELINE_CHECK_TIMEOUT_MS }));
    } catch (error) {
        // `--fail-on-warn` exits non-zero on a warn or a fail, with the report still printed.
        const failed = error as { stdout?: string; stderr?: string; message: string; code?: number | string; killed?: boolean };
        exited = failed.killed ? `was stopped after ${PIPELINE_CHECK_TIMEOUT_MS / 1000} s` : `exited ${failed.code ?? 'abnormally'}`;
        if (!failed.stdout) fail(`pipeline-check did not run: ${failed.message}\n${failed.stderr ?? ''}`);
        stdout = failed.stdout;
    }
    let report: ConformanceReport;
    try {
        report = JSON.parse(stdout) as ConformanceReport;
        if (typeof report?.market?.address !== 'string' || !Array.isArray(report.checks)) throw new Error('not a pipeline-check-report/1');
    } catch (error) {
        fail(`pipeline-check ${exited} without a report on ${market} (${error instanceof Error ? error.message : String(error)}); it printed:\n${stdout.slice(0, 2_000)}`);
    }
    if (conformanceOut) {
        mkdirSync(conformanceOut, { recursive: true });
        const file = join(conformanceOut, `${market}-${when}.json`);
        writeFileSync(file, stdout.endsWith('\n') ? stdout : `${stdout}\n`);
        info(`report: ${file}`);
    }
    const verdict = judgeConformance(report, market, { contained: when === 'contained', hookRefusalShown });
    if (!verdict.ok) fail(`pipeline-check on the home market ${market} while ${when}:\n${verdict.problems.join('\n')}`);
    const known = verdict.known?.length ? `, ${verdict.known.join(' and ')} failing as known for the checker's own accounts (HOOK-47)` : '';
    info(`pipeline-check --fail-on-warn: ${verdict.passed} pass, ${verdict.skipped.join(', ')} skipped${known}`);
    record.push([`pipeline-check, ${when}`, `${verdict.passed} pass, ${verdict.skipped.join(', ')} skipped${known}`]);
}

/** Writes what the run did to `--record`, also when it stopped part way. */
function writeRecord(outcome: string) {
    if (!recordPath) return;
    writeFileSync(recordPath, `${JSON.stringify({ cluster: onDevnet ? 'devnet' : cluster.url, at: new Date().toISOString(), outcome, record }, null, 2)}\n`);
    console.log(`Record written to ${recordPath}`);
}

async function main() {
    const launcher = await loadKey(launcherPath);
    const hookProgram = CONTAINMENT_HOOK_PROGRAM_ADDRESS;
    // The strategies the tokens are homed on, each checked and recorded once.
    const homes = [...new Set(tokens.map(({ home }) => home))];
    const homeName = (home: Home) => (home === 'tax' ? 'tax AMM' : 'buy wall AMM');
    console.log(`Pipeline router ${pipeline.PIPELINE_PROGRAM_ADDRESS} on ${cluster.url}`);
    console.log(`Containment hook ${hookProgram}, ${homes.map((home) => `${homeName(home)} ${HOME_PROGRAM[home]}`).join(', ')}`);
    record.push(['containment hook program', hookProgram], ...homes.map((home): [string, string] => [`${homeName(home)} program`, HOME_PROGRAM[home]]));
    console.log(`Launcher ${launcher.address}`);
    for (const [i, { unlockGoal, unlockDeadline, unlockBy, quoteMint, home }] of tokens.entries()) {
        console.log(
            `Token ${i + 1}: homed on a ${homeName(home)} market, quoted in ${quoteMint === 'new' ? 'a fresh SPL Token mint' : quoteMint}, unlock goal ${unlockGoal} quote-mint base units, unlock deadline ${new Date(Number(unlockDeadline) * 1000).toISOString()} (${unlockDeadline})${unlockBy ? `, unlocked by the ${unlockBy}` : ', left contained'}`,
        );
    }
    await checkCluster('contained tokens launch only on devnet or a local validator');
    if (cluster.local) {
        step('0. Funding the launcher on the local validator');
        await fundLocally(launcher.address, LOCAL_FUNDING);
    }

    step('1. Checking the programs');
    for (const [name, program] of [['containment hook', hookProgram], ...homes.map((home) => [homeName(home), HOME_PROGRAM[home]] as const)] as const) {
        const deployed = await pipeline.inspectProgram(rpc, program, { hashExecutable: false });
        if (!deployed.deployed) fail(`the ${name} is not deployed at ${program}. Deploy it first (docs/toolchain.md).`);
        info(`${name}: deployed (${deployed.loader} loader), upgrade authority ${deployed.upgradeAuthority ?? 'none'}`);
    }
    for (const home of homes) {
        if (!(await account(await pipeline.strategyPda(HOME_PROGRAM[home])))) {
            fail(`the ${homeName(home)} is not registered with the router on this cluster; register it first (its demo does, docs/toolchain.md)`);
        }
        info(`the ${homeName(home)} is registered with the router`);
    }
    // Each token's quote mint: the address it was given, or the fresh mint of `--quote-mint new`.
    const newQuoteMint = tokens.some(({ quoteMint }) => quoteMint === 'new') ? await generateKeyPairSigner() : undefined;
    const quoteOf = tokens.map(({ quoteMint }) => (quoteMint === 'new' ? newQuoteMint!.address : address(quoteMint)));
    if (newQuoteMint) info(`--quote-mint new: a fresh SPL Token mint ${newQuoteMint.address} with ${NEW_QUOTE_MINT.decimals} decimals, created before the first launch`);
    // The buy is sized in whole units of each token's quote mint; a mint's decimals are its byte 44.
    const quotes = new Map<Address, { buy: bigint; buySpend: bigint; quoteHolder: Address }>();
    for (const quoteMint of new Set(quoteOf)) {
        let decimals: number = NEW_QUOTE_MINT.decimals;
        if (quoteMint !== newQuoteMint?.address) {
            const quote = await account(quoteMint);
            if (quote?.owner !== TOKEN_PROGRAM_ADDRESS) fail(`the quote mint ${quoteMint} is not an SPL Token mint on this cluster`);
            decimals = quote.data[44]!;
        }
        if (pipelineCheck && decimals < CONFORMANCE_MIN_QUOTE_DECIMALS) {
            fail(`the quote mint ${quoteMint} has ${decimals} decimals: --pipeline-check's trade sizes, CONFORMANCE_AMOUNTS, need a quote mint of at least ${CONFORMANCE_MIN_QUOTE_DECIMALS}, whose real reserve after the launch's buy covers a sell of the largest`);
        }
        const buy = TRADES.buyUnits * 10n ** BigInt(decimals);
        const [quoteHolder] = await findAssociatedTokenPda({ owner: launcher.address, mint: quoteMint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
        quotes.set(quoteMint, { buy, buySpend: pipeline.maxTotalSpend(buy, 0) ?? fail('the buy overflows'), quoteHolder });
    }
    // A buy wall home trades smaller buys than a tax home's whole unit (BUY_WALL_HOME).
    const quoteFor = (i: number) => {
        const quote = { quoteMint: quoteOf[i]!, ...quotes.get(quoteOf[i]!)! };
        if (tokens[i]!.home !== 'buy-wall') return quote;
        const buy = BUY_WALL_HOME.buyLamports;
        return { ...quote, buy, buySpend: pipeline.maxTotalSpend(buy, 0) ?? fail('the buy overflows') };
    };
    // The fee or tax each home takes on a buy, and on a buy and a sell together, in basis points:
    // a tax home's buy and sell taxes; a buy wall home's fee, the same rate both ways.
    const buyBps = (home: Home) => BigInt(home === 'tax' ? HOME_MARKET.buyTaxBps : BUY_WALL_HOME.feeBps);
    const roundBps = (home: Home) => BigInt(home === 'tax' ? HOME_MARKET.buyTaxBps + HOME_MARKET.sellTaxBps : 2 * BUY_WALL_HOME.feeBps);
    // By the goal, the rounds of trades each token takes, counting only each round's buy tax
    // (on a buy wall home its buy fee), and what they may cost: both taxes (both fees) and
    // Pipeline's fees on each round's buy. What the launch's own buy and sell may collect, both
    // taxes (both fees) on the whole buy: a goal at or below it could be reached before step 11
    // shows the unlock refused below the goal, or before the deadline unlocks it, so either
    // `--unlock` refuses it before anything is sent.
    const goalRounds = tokens.map(({ unlockGoal, unlockBy, home }, i) => {
        const { buy } = quoteFor(i);
        const buyTax = (buy * buyBps(home)) / 10_000n;
        const launchTax = (buy * roundBps(home)) / 10_000n;
        if (unlockBy === 'goal') {
            if (buyTax === 0n) fail(`a buy of ${buy} base units of the quote mint pays no ${home === 'tax' ? 'tax' : 'fee'}, so --unlock goal could never reach the goal; use --unlock deadline`);
            if (unlockGoal <= launchTax) {
                fail(`token ${i + 1}: --unlock goal needs a goal above what the launch's own buy and sell may collect, ${launchTax}, so the unlock is first shown refused below it, not ${unlockGoal}`);
            }
            const rounds = Number((unlockGoal + buyTax - 1n) / buyTax);
            if (rounds > UNLOCKING.maxGoalRounds) {
                fail(`token ${i + 1}: --goal ${unlockGoal} would take about ${rounds} rounds of trades of ${buy} to collect, more than the ${UNLOCKING.maxGoalRounds} --unlock goal makes; give a smaller goal or use --unlock deadline`);
            }
            return rounds;
        }
        if (unlockBy === 'deadline') {
            if (unlockGoal <= launchTax) {
                fail(`token ${i + 1}: --unlock deadline needs a goal the launch's own buy and sell cannot reach, above ${launchTax}, not ${unlockGoal}`);
            }
        }
        return 0;
    });
    const roundsCost = goalRounds.map((rounds, i) => (BigInt(rounds) * quoteFor(i).buySpend * (roundBps(tokens[i]!.home) + UNLOCKING.roundMarginBps)) / 10_000n);
    for (const [i, rounds] of goalRounds.entries()) {
        if (rounds > 0) info(`token ${i + 1}, --unlock goal: at most ${rounds} rounds of a buy of ${quoteFor(i).buy} and a sell back, costing about ${roundsCost[i]} of the quote mint`);
    }
    // Everything the launches spend is checked before anything is sent: a binding and a seed
    // cannot be undone, so a launch that ran out halfway would leave a market untraded.
    const quoteNeeded = new Map<Address, bigint>();
    for (const [i] of tokens.entries()) {
        const { quoteMint, buySpend } = quoteFor(i);
        quoteNeeded.set(quoteMint, (quoteNeeded.get(quoteMint) ?? 0n) + buySpend + roundsCost[i]!);
    }
    // A buy wall home's seed is wrapped SOL that stays in the market (BUY_WALL_HOME).
    let solNeeded = tokens.reduce(
        (sum, { unlockBy, home }) => sum + MAX_CREATOR_LAMPORTS + RENT_AND_FEES + (unlockBy ? UNLOCKING.unlockerLamports : 0n) + (home === 'buy-wall' ? BUY_WALL_HOME.seedLamports : 0n),
        newQuoteMint ? RENT_AND_FEES : 0n,
    );
    for (const [quoteMint, needed] of quoteNeeded) {
        if (quoteMint === WRAPPED_SOL) {
            solNeeded += needed;
        } else if (quoteMint === newQuoteMint?.address) {
            if (needed > NEW_QUOTE_MINT.supply) fail(`the trades need ${needed} of the fresh quote mint, more than the ${NEW_QUOTE_MINT.supply} the launcher is minted`);
        } else {
            const { quoteHolder } = quotes.get(quoteMint)!;
            const held = (await account(quoteHolder)) ? await tokenBalance(quoteHolder) : 0n;
            if (held < needed) fail(`the launcher's ${quoteMint} account ${quoteHolder} holds ${held}, but the trades need ${needed} with Pipeline's fee`);
        }
    }
    const { value: solHeld } = await rpc.getBalance(launcher.address, { commitment: 'confirmed' }).send();
    if (solHeld < solNeeded) fail(`the launcher holds ${Number(solHeld) / 1e9} SOL, but the launch needs ${Number(solNeeded) / 1e9}`);
    info(`the launcher holds ${Number(solHeld) / 1e9} SOL of the ${Number(solNeeded) / 1e9} the launch needs`);
    // Each home's market creation and actions are built from its strategy's metadata.json, as
    // Aviary builds them.
    const metadataOf = (home: Home) => {
        const parsed = pipeline.parseStrategyMetadata(
            JSON.parse(readFileSync(new URL(home === 'tax' ? '../../tax-amm/metadata.json' : '../../buy-wall-amm/metadata.json', import.meta.url), 'utf8')),
        );
        if (!parsed.ok || !parsed.value.init) fail(`the ${homeName(home)}'s metadata.json has no valid \`init\` form`);
        return { metadata: parsed.value, init: parsed.value.init };
    };
    // Every token's terms are checked before anything is sent, and each token's again just
    // before its own launch, since the tokens launch one after another and its deadline may
    // have come closer meanwhile.
    const startTime = await clusterTime();
    for (const [i, terms] of tokens.entries()) checkTerms(i, terms, startTime);

    if (newQuoteMint) {
        step('Creating the fresh quote mint of --quote-mint new');
        const { quoteHolder } = quotes.get(newQuoteMint.address)!;
        await send(
            'create the quote mint, mint the launcher its supply and revoke its mint authority',
            launcher,
            [
                getCreateAccountInstruction({
                    payer: launcher,
                    newAccount: newQuoteMint,
                    lamports: await rpc.getMinimumBalanceForRentExemption(BigInt(SPL_MINT_SIZE)).send(),
                    space: SPL_MINT_SIZE,
                    programAddress: TOKEN_PROGRAM_ADDRESS,
                }),
                getInitializeMint2Instruction({ mint: newQuoteMint.address, decimals: NEW_QUOTE_MINT.decimals, mintAuthority: launcher.address, freezeAuthority: null }),
                await getCreateAssociatedTokenIdempotentInstructionAsync({ payer: launcher, owner: launcher.address, mint: newQuoteMint.address }),
                getMintToInstruction({ mint: newQuoteMint.address, token: quoteHolder, mintAuthority: launcher, amount: NEW_QUOTE_MINT.supply }),
                getSetAuthorityInstruction(
                    { owned: newQuoteMint.address, owner: launcher, authorityType: AuthorityType.MintTokens, newAuthority: null },
                    { programAddress: TOKEN_PROGRAM_ADDRESS },
                ),
            ],
            [newQuoteMint],
        );
        record.push(['quote mint (--quote-mint new)', newQuoteMint.address]);
        info(`the launcher holds ${NEW_QUOTE_MINT.supply} of it in ${quoteHolder}`);
    }

    for (const [i, terms] of tokens.entries()) {
        if (i > 0) checkTerms(i, terms, await clusterTime());
        stepPrefix = tokens.length > 1 ? `Token ${i + 1}, ` : '';
        if (tokens.length > 1) {
            record.push([`token ${i + 1}`, `quoted in ${quoteOf[i]}, goal ${terms.unlockGoal}, deadline ${terms.unlockDeadline}${terms.unlockBy ? `, unlocked by the ${terms.unlockBy}` : ', left contained'}`]);
        }
        await launchToken(launcher, terms, { ...quoteFor(i), ...metadataOf(terms.home), goalRounds: goalRounds[i]! });
    }

    stepPrefix = '';
    step(`Done on ${cluster.url}`);
    const width = Math.max(...record.map(([label]) => label.length));
    for (const [label, value] of record) info(`${label.padEnd(width)}  ${value}`);
    writeRecord('done');
}

/**
 * Stops the launch, before anything is sent for the token, if its terms would leave an
 * unbound mint behind or its unlock could not be shown: the hook enforces the terms, and the
 * longest deadline is the hook's own constant, read from its IDL through the client.
 */
function checkTerms(i: number, { unlockGoal, unlockDeadline, unlockBy }: Terms, now: bigint) {
    const which = tokens.length > 1 ? `token ${i + 1}: ` : '';
    const earlier = i > 0 ? ' (the tokens before it launched first; launch it first or give it a later deadline)' : '';
    if (unlockGoal === 0n) fail(`${which}--goal must be above zero`);
    if (unlockDeadline <= now) {
        fail(`${which}--deadline must be later than the cluster's time, ${new Date(Number(now) * 1000).toISOString()}${earlier}`);
    }
    if (unlockDeadline > now + MAX_UNLOCK_DEADLINE_SECS) {
        fail(`${which}--deadline may be at most ${MAX_UNLOCK_DEADLINE_SECS} seconds after the binding (MAX_UNLOCK_DEADLINE_SECS), ${new Date(Number(now + MAX_UNLOCK_DEADLINE_SECS) * 1000).toISOString()} at the cluster's time now`);
    }
    if (unlockBy === 'deadline') {
        const lead = unlockDeadline - now;
        if (lead < UNLOCKING.minDeadlineLeadSecs || lead > UNLOCKING.maxDeadlineWaitSecs) {
            fail(`${which}--unlock deadline needs a deadline ${UNLOCKING.minDeadlineLeadSecs} to ${UNLOCKING.maxDeadlineWaitSecs} seconds away when its launch starts, so the launch finishes before it and the wait stays short, not ${lead}${earlier}`);
        }
    }
}

/** What a token's launch is given, worked out once before anything is sent: its quote mint and its buy, and what every launch shares. */
type Shared = {
    quoteMint: Address;
    buy: bigint;
    buySpend: bigint;
    quoteHolder: Address;
    init: NonNullable<pipeline.StrategyMetadata['init']>;
    metadata: pipeline.StrategyMetadata;
    goalRounds: number;
};

/** Steps 2 to 14 for one token, on its home: a tax market, or a buy wall market. */
async function launchToken(
    launcher: KeyPairSigner,
    { unlockGoal, unlockDeadline, unlockBy, home }: Terms,
    { quoteMint, buy, buySpend, quoteHolder, init, metadata, goalRounds }: Shared,
) {
    const hookProgram = CONTAINMENT_HOOK_PROGRAM_ADDRESS;
    const strategy = HOME_PROGRAM[home];
    const onBuyWall = home === 'buy-wall';
    const conformanceAmounts = onBuyWall ? null : CONFORMANCE_AMOUNTS;

    step('2. Computing every address the launch will use, before sending anything');
    const mintKey = await generateKeyPairSigner();
    const mint = mintKey.address;
    const [unlock] = await findUnlockPda({ mint });
    const [config] = await findConfigPda({ mint });
    const [validation] = await findExtraAccountMetasPda({ mint });
    const [holder] = await findAssociatedTokenPda({ owner: launcher.address, mint, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS });
    const marketStateKey = await generateKeyPairSigner();
    const marketState = marketStateKey.address;
    const market = await pipeline.marketPda(strategy, marketState);
    const mints = [
        { mint, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS },
        { mint: quoteMint, tokenProgram: TOKEN_PROGRAM_ADDRESS },
    ];
    const feeAccounts = await Promise.all(mints.map(({ mint, tokenProgram }) => pipeline.feeAccountPda(market, mint, tokenProgram)));
    const vaults = onBuyWall
        ? [(await findTokenVaultPda({ marketState, tokenMint: mint }))[0], (await findSolVaultPda({ marketState, wsolMint: quoteMint }))[0]]
        : [(await findVault0Pda({ marketState, mint0: mint }))[0], (await findVault1Pda({ marketState, mint1: quoteMint }))[0]];
    // A buy wall home's reward share goes to the market's own stake pool (HOOK-71).
    const [stakePool] = await findStakePoolPda({ marketState });
    const [stakeVault] = await findStakeVaultPda({ marketState });
    const computed: [string, Address][] = [
        ['contained mint', mint],
        ['unlock PDA', unlock],
        ['config', config],
        ['validation account', validation],
        ['launcher token account', holder],
        ['router market', market],
        ['market state', marketState],
        ['vault, contained', vaults[CONTAINED_INDEX]!],
        ['vault, quote', vaults[QUOTE_INDEX]!],
        ['fee account, contained', feeAccounts[CONTAINED_INDEX]!],
        ['fee account, quote', feeAccounts[QUOTE_INDEX]!],
        ...(onBuyWall ? ([['stake pool', stakePool], ['stake vault', stakeVault]] as [string, Address][]) : []),
    ];
    const { value: existing } = await rpc
        .getMultipleAccounts(computed.map(([, address]) => address), { encoding: 'base64', commitment: 'confirmed' })
        .send();
    for (const [i, [label, address]] of computed.entries()) {
        if (existing[i]) fail(`the ${label} ${address} exists before the launch`);
        info(`${label.padEnd(23)} ${address}`);
    }

    step('3. Creating the mint with the hook, and minting the supply');
    const rent = await rpc.getMinimumBalanceForRentExemption(BigInt(HOOKED_MINT_SIZE)).send();
    await send(
        'create the mint and mint the supply',
        launcher,
        [
            getCreateAccountInstruction({
                payer: launcher,
                newAccount: mintKey,
                lamports: rent,
                space: HOOKED_MINT_SIZE,
                programAddress: TOKEN_2022_PROGRAM_ADDRESS,
            }),
            initializeTransferHook(mint, unlock, hookProgram),
            getInitializeMint2Instruction(
                { mint, decimals: TOKEN.decimals, mintAuthority: launcher.address, freezeAuthority: null },
                { programAddress: TOKEN_2022_PROGRAM_ADDRESS },
            ),
            await getCreateAssociatedTokenIdempotentInstructionAsync({
                payer: launcher,
                owner: launcher.address,
                mint,
                tokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
            }),
            getMintToInstruction(
                { mint, token: holder, mintAuthority: launcher, amount: TOKEN.supply },
                { programAddress: TOKEN_2022_PROGRAM_ADDRESS },
            ),
        ],
        [mintKey],
    );

    step(`4. Creating the ${onBuyWall ? 'buy wall' : 'tax'} home market with its fee accounts, and binding it`);
    const recipients: Address[] = [launcher.address];
    while (recipients.length < HOME_MARKET.shares.length) recipients.push(DEFAULT_ADDRESS);
    let args: Record<string, number | bigint | Address>;
    if (onBuyWall) {
        args = {
            fee_bps: BUY_WALL_HOME.feeBps,
            wall_split_bps: BUY_WALL_HOME.wallSplitBps,
            fee_recipient: launcher.address,
            reward_share_bps: BUY_WALL_HOME.rewardShareBps,
            rewards_recipient: stakePool,
            cap_floor_bps: BUY_WALL_HOME.capFloorBps,
            cap_decay_bps: BUY_WALL_HOME.capDecayBps,
            seeder: launcher.address,
        };
    } else {
        args = {
            tax_side: QUOTE_INDEX,
            buy_tax_bps: HOME_MARKET.buyTaxBps,
            sell_tax_bps: HOME_MARKET.sellTaxBps,
            buy_tax_min_bps: HOME_MARKET.buyTaxRangeBps[0],
            buy_tax_max_bps: HOME_MARKET.buyTaxRangeBps[1],
            sell_tax_min_bps: HOME_MARKET.sellTaxRangeBps[0],
            sell_tax_max_bps: HOME_MARKET.sellTaxRangeBps[1],
            tax_authority: launcher.address,
            seeder: launcher.address,
            burn_share_bps: HOME_MARKET.burnShareBps,
            virtual_side: QUOTE_INDEX,
            virtual_reserve: HOME_MARKET.virtualReserve,
        };
        recipients.forEach((recipient, i) => (args[`recipient_${i}`] = recipient));
        HOME_MARKET.shares.forEach((share, i) => (args[`share_${i}`] = share));
    }
    const { instruction: createMarket, resolved } = await pipeline.buildCreateMarketFromMetadata({
        init,
        strategyProgram: strategy,
        creator: launcher.address,
        marketState,
        args,
        inputs: onBuyWall ? { token_mint: mint } : { mint_0: mint, mint_1: quoteMint },
        tokenPrograms: Object.fromEntries(mints.map(({ mint, tokenProgram }) => [mint, tokenProgram])),
        maxCreatorLamports: MAX_CREATOR_LAMPORTS,
        rpc,
    });
    if (resolved.market !== market) fail('the SDK resolved a different market');
    // `init` names the vaults; they must be the program's own PDAs computed in step 2.
    for (const vault of vaults) {
        if (!resolved.strategyAccounts.some((meta) => meta.address === vault)) fail(`the metadata's init resolved other vaults than ${vaults.join(' and ')}`);
    }
    const initFeeAccounts = await Promise.all(
        mints.map(({ mint, tokenProgram }) => pipeline.initFeeAccount({ payer: launcher.address, market, mint, tokenProgram })),
    );
    const bind = await getBindInstructionAsync({
        mintAuthority: launcher,
        payer: launcher,
        mint,
        market,
        marketState,
        // The market's other mint, whose hook and authorities `bind` checks (HOOK-52).
        quoteMint,
        unlockGoal,
        unlockDeadline,
    });
    const creation = [createMarket, ...initFeeAccounts];
    // Measured with one blockhash, which does not change a message's size.
    const blockhash = await latestBlockhash();
    const together = message(launcher, [...creation, bind], [marketStateKey], blockhash);
    const size = getTransactionMessageSize(together);
    const limit = getTransactionMessageSizeLimit(together);
    const alone = getTransactionMessageSize(message(launcher, creation, [marketStateKey], blockhash));
    // With an address lookup table holding every account that does not sign, which would
    // cost a transaction of its own to create and a slot to wait before it can be used.
    const lookup = [...new Set([...creation, bind].flatMap((ix) => [ix.programAddress, ...(ix.accounts ?? []).map((a) => a.address)]))]
        .filter((key) => ![launcher.address, marketStateKey.address].includes(key));
    const withTable = getTransactionMessageSize(
        compressTransactionMessageUsingAddressLookupTables(together, { [DEFAULT_ADDRESS]: lookup }),
    );
    info(`the market's creation is ${alone} bytes; with bind, ${size} of the ${limit} a transaction may hold, ${withTable} with a lookup table`);
    if (size <= limit) {
        record.push(['bind in the creation transaction', `yes: ${size} of ${limit} bytes`]);
        await send('create_market + init_fee_account x2 + bind', launcher, [...creation, bind], [marketStateKey]);
    } else {
        record.push(['bind in the creation transaction', `no: ${size} of ${limit} bytes (${withTable} with a lookup table), so bind went in the next one`]);
        info('bind does not fit, so it goes in the next transaction, before the seed');
        await send('create_market + init_fee_account x2', launcher, creation, [marketStateKey]);
        try {
            await send('bind', launcher, [bind]);
        } catch (error) {
            // A bind whose confirmation timed out may still have landed: the config says.
            if (await account(config)) {
                info(`bind landed after all: the config ${config} exists`);
            } else {
                const why = error instanceof Error ? error.message : String(error);
                fail(`${why}\n   The market ${market} exists and the mint ${mint} is not bound: send bind again with valid terms.`);
            }
        }
    }
    record.push(
        ['home', `a ${onBuyWall ? 'buy wall' : 'tax'} AMM market`],
        ['mint', mint],
        ['market', market],
        ['market state', marketState],
        ["the token's vault", vaults[CONTAINED_INDEX]!],
        ["the token's fee account", feeAccounts[CONTAINED_INDEX]!],
        ["the quote mint's fee account", feeAccounts[QUOTE_INDEX]!],
        ['config', config],
        ['validation account', validation],
        ['unlock PDA (hook authority)', unlock],
        ...(onBuyWall ? ([['stake pool (rewards recipient)', stakePool]] as [string, string][]) : []),
    );

    step('5. Checking the mint and reading the binding back');
    const mintAccount = await account(mint);
    const decoded = mintAccount && pipeline.decodeMint(mint, TOKEN_2022_PROGRAM_ADDRESS, mintAccount.data);
    if (!decoded) fail(`no mint at ${mint}`);
    if (decoded.extensionTypes.join() !== '14') fail(`the mint carries extensions ${decoded.extensionTypes.join(', ')}, not only the transfer hook`);
    if (decoded.extensions.transferHook?.programId !== hookProgram || decoded.extensions.transferHook.authority !== unlock) {
        fail(`the mint's transfer hook is ${JSON.stringify(decoded.extensions.transferHook)}`);
    }
    if (decoded.freezeAuthority !== null || decoded.mintAuthority !== launcher.address) {
        fail(`the mint's freeze authority is ${decoded.freezeAuthority} and its mint authority ${decoded.mintAuthority}`);
    }
    if (decoded.supply !== TOKEN.supply) fail(`the supply is ${decoded.supply}, not ${TOKEN.supply}`);
    info(`mint: Token-2022, only the transfer hook extension (program ${hookProgram}, authority the unlock PDA), no freeze authority, supply ${decoded.supply}`);
    // Both strategies' seeds refuse a mint that keeps a mint authority (TAX-16, POOL4-48), and
    // `bind`, which needed it, is done. On a tax home it is revoked here; on a buy wall home in
    // the seed's own transaction (step 6), so a refused seed reverts it and the launcher can
    // still mend the launch (finding C005 of #374).
    const revoke = getSetAuthorityInstruction(
        { owned: mint, owner: launcher, authorityType: AuthorityType.MintTokens, newAuthority: null },
        { programAddress: TOKEN_2022_PROGRAM_ADDRESS },
    );
    const checkRevoked = async () => {
        const revoked = pipeline.decodeMint(mint, TOKEN_2022_PROGRAM_ADDRESS, (await account(mint))!.data);
        if (revoked?.mintAuthority !== null) fail(`the mint authority is still ${revoked?.mintAuthority}`);
        info('mint authority revoked: nobody can mint more of the token');
        info(`trust flags: ${revoked.flags.join(', ')}`);
    };
    if (!onBuyWall) {
        await send('revoke the mint authority', launcher, [revoke]);
        await checkRevoked();
    }

    const validationAccount = await account(validation);
    if (validationAccount?.owner !== hookProgram) fail(`the validation account ${validation} is not the hook's`);
    const { data: bound } = await fetchConfig(rpc, config, { commitment: 'confirmed' });
    const expected = {
        mint,
        market,
        marketState,
        vault: vaults[CONTAINED_INDEX]!,
        feeAccount: feeAccounts[CONTAINED_INDEX]!,
        quoteMint,
        unlockGoal,
        unlockDeadline,
    };
    const readBack = {
        mint: bound.mint,
        market: bound.market,
        marketState: bound.marketState,
        vault: bound.vault,
        feeAccount: bound.feeAccount,
        quoteMint: bound.quoteMint,
        unlockGoal: bound.unlockGoal,
        unlockDeadline: bound.unlockDeadline,
    };
    for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
        if (String(expected[key]) !== String(readBack[key])) fail(`the config's ${key} is ${readBack[key]}, but ${expected[key]} was expected`);
        info(`${key.padEnd(14)} ${readBack[key]}`);
    }
    if (bound.unlockedAt.__option !== 'None') fail('the config says the token is already unlocked');
    info(`bound at ${new Date(Number(bound.boundAt) * 1000).toISOString()}; not unlocked`);
    record.push(['config read back', 'market, market state, vault, fee account, quote mint, goal and deadline as expected']);

    // Every hooked transfer of the token from here on carries the hook accounts, resolved
    // from the validation account just read.
    const hookAccounts: HookAccountsFor = (source, destination, owner) =>
        resolveExtraAccountMetasForExecute({ rpc, transferHookProgramAddress: hookProgram, source, mint, destination, owner, amount: 0n });
    const view: ContainedView = {
        market,
        strategyProgram: strategy,
        marketState,
        mints: mints.map(({ mint }) => mint),
        vaults,
        tokenPrograms: mints.map(({ tokenProgram }) => tokenProgram),
        supportsExactOut: false,
        containedIndex: CONTAINED_INDEX,
    };

    const seedAction = findAction(metadata, 'seed') ?? fail('metadata.json has no seed action');
    const seedTail = await hookAccounts(holder, vaults[CONTAINED_INDEX]!, launcher.address);
    if (onBuyWall) {
        step("6. Revoking the mint authority and seeding the buy wall home through the metadata's seed action, with the hook accounts, in one transaction");
        const seedLamports = BUY_WALL_HOME.seedLamports;
        await send(`wrap ${Number(seedLamports) / 1e9} SOL for the seed`, launcher, [
            await getCreateAssociatedTokenIdempotentInstructionAsync({ payer: launcher, owner: launcher.address, mint: WRAPPED_SOL }),
            getTransferSolInstruction({ source: launcher, destination: quoteHolder, amount: seedLamports }),
            getSyncNativeInstruction({ account: quoteHolder }),
        ]);
        const seed = await buildActionInstruction({ action: seedAction, market: view, wallet: launcher.address, args: { token_amount: TOKEN.supply, sol_amount: seedLamports } });
        await send('revoke the mint authority + seed', launcher, [revoke, { ...seed, accounts: [...(seed.accounts ?? []), ...seedTail] }]);
        await checkRevoked();
        const { data: seeded } = await fetchMarketState(rpc, marketState, { commitment: 'confirmed' });
        if (seeded.status !== BUY_WALL_STATUS_OPEN) fail(`the market state's status is ${seeded.status} after the seed, not open`);
        if ((await tokenBalance(vaults[CONTAINED_INDEX]!)) !== TOKEN.supply || (await tokenBalance(vaults[QUOTE_INDEX]!)) !== seedLamports) {
            fail('the vaults do not hold the seed');
        }
        info(`the token's vault holds the whole supply, ${TOKEN.supply}, the SOL vault ${seedLamports} lamports, and the market is open`);
        info(`hook accounts: ${seedTail.map((meta) => meta.address).join(', ')}`);
        record.push(['seeded', `${TOKEN.supply} of the token and ${seedLamports} lamports into the vaults, through the hook, the mint authority revoked in the same transaction`]);
        // The stake pool its reward share goes to, opened by anyone; no token moves.
        const openStaking = await buildActionInstruction({ action: findAction(metadata, 'open_staking') ?? fail('metadata.json has no open_staking action'), market: view, wallet: launcher.address, args: {} });
        await send('open_staking', launcher, [openStaking]);
        if ((await account(stakePool))?.owner !== BUY_WALL_AMM_PROGRAM_ADDRESS) fail(`no stake pool at ${stakePool} after open_staking`);
        info(`the market's stake pool ${stakePool} is open and is its rewards recipient`);
        record.push(['stake pool opened', stakePool]);
    } else {
        step("6. Seeding the home market through the metadata's seed action, with the hook accounts");
        const seed = await buildActionInstruction({
            action: seedAction,
            market: view,
            wallet: launcher.address,
            args: {
                amount_0: HOME_MARKET.seed[0],
                amount_1: HOME_MARKET.seed[1],
                // The hash of the terms step 4 created the market with (TAX-59).
                expected_terms: termsArg(
                    termsHash([mints[0]!.mint, mints[1]!.mint], {
                        taxSide: QUOTE_INDEX,
                        buyTaxBps: HOME_MARKET.buyTaxBps,
                        sellTaxBps: HOME_MARKET.sellTaxBps,
                        buyTaxMinBps: HOME_MARKET.buyTaxRangeBps[0],
                        buyTaxMaxBps: HOME_MARKET.buyTaxRangeBps[1],
                        sellTaxMinBps: HOME_MARKET.sellTaxRangeBps[0],
                        sellTaxMaxBps: HOME_MARKET.sellTaxRangeBps[1],
                        taxAuthority: launcher.address,
                        seeder: launcher.address,
                        recipients,
                        shares: [...HOME_MARKET.shares],
                        burnShareBps: HOME_MARKET.burnShareBps,
                        virtualSide: QUOTE_INDEX,
                        virtualReserve: HOME_MARKET.virtualReserve,
                    }),
                ),
            },
        });
        await send('seed', launcher, [{ ...seed, accounts: [...(seed.accounts ?? []), ...seedTail] }]);
        const { data: seeded } = await fetchTaxMarket(rpc, marketState, { commitment: 'confirmed' });
        if (seeded.status !== MarketStatus.Open || show(seeded.reserves) !== show(HOME_MARKET.seed)) {
            fail(`the market state's status is ${seeded.status} and its reserves ${show(seeded.reserves)} after the seed`);
        }
        if ((await tokenBalance(vaults[CONTAINED_INDEX]!)) !== HOME_MARKET.seed[CONTAINED_INDEX]) fail("the token's vault does not hold the seed");
        info(`the token's vault holds the seed, ${HOME_MARKET.seed[CONTAINED_INDEX]}, and the market is open`);
        info(`hook accounts: ${seedTail.map((meta) => meta.address).join(', ')}`);
        record.push(['seeded', `${HOME_MARKET.seed[CONTAINED_INDEX]} of the token into its vault, through the hook`]);
    }
    // Nothing collected yet; the deadline is what could have passed, if it was very close.
    const unlockInstruction = await getUnlockInstructionAsync({ mint, marketState });
    if ((await clusterTime()) >= unlockDeadline) fail('the deadline passed before the unlock could be shown refused; give a later --deadline');
    await expectRefused('unlock before the goal or the deadline', launcher, unlockInstruction, ['UnlockNotDue', CONTAINMENT_HOOK_ERROR__UNLOCK_NOT_DUE]);
    record.push(['unlock before either', 'refused by the hook with UnlockNotDue']);

    step('7. Buying the token through the router with the SDK');
    if (quoteMint === WRAPPED_SOL) {
        // Wrap the buy and Pipeline's fee on it.
        const wrap = buySpend;
        await send(`wrap ${Number(wrap) / 1e9} SOL`, launcher, [
            await getCreateAssociatedTokenIdempotentInstructionAsync({ payer: launcher, owner: launcher.address, mint: WRAPPED_SOL }),
            getTransferSolInstruction({ source: launcher, destination: quoteHolder, amount: wrap }),
            getSyncNativeInstruction({ account: quoteHolder }),
        ]);
    }
    const bought = await trade(launcher, view, QUOTE_INDEX, CONTAINED_INDEX, buy, holder, quoteHolder, hookAccounts);
    record.push(['buy', `${buy} of the quote mint bought ${bought.received} of the token, its quote; Execute ${bought.hookUnits.join(' and ')} CU`]);

    // Half of it on a tax home; all but TRADES.buyWallKeptUnits on a buy wall home.
    const sellAmount = onBuyWall ? bought.received - TRADES.buyWallKeptUnits : bought.received / 2n;
    const kept = bought.received - sellAmount;
    step(onBuyWall ? `8. Selling all of it back the same way but ${TRADES.buyWallKeptUnits}` : '8. Selling half of it back the same way');
    // Since Pipeline 0.3 the sell pays Pipeline's fee in the market's fee mint when that is
    // its output (wrapped SOL), and in the token otherwise.
    const sellFeeIndex = (await routerFeeSide(market, quoteMint)) === 'output' ? QUOTE_INDEX : CONTAINED_INDEX;
    const feeIn = sellFeeIndex === CONTAINED_INDEX ? 'the token' : 'the quote mint';
    const feeBefore = await tokenBalance(feeAccounts[sellFeeIndex]!);
    const sold = await trade(launcher, view, CONTAINED_INDEX, QUOTE_INDEX, sellAmount, holder, quoteHolder, hookAccounts);
    const feeAfter = await tokenBalance(feeAccounts[sellFeeIndex]!);
    if (sold.pipelineFee === 0n || feeAfter - feeBefore !== sold.pipelineFee) {
        fail(`the fee account for ${feeIn} grew by ${feeAfter - feeBefore}, but the sell paid Pipeline ${sold.pipelineFee}`);
    }
    info(`Pipeline's fee of ${sold.pipelineFee}, in ${feeIn}, went into its fee account${sellFeeIndex === CONTAINED_INDEX ? ' through the hook' : ''}`);
    record.push(['sell', `${sellAmount} of the token sold, ${sold.received} kept; fee ${sold.pipelineFee} in ${feeIn} into its fee account; Execute ${sold.hookUnits.join(' and ')} CU`]);

    // The sell's fee account: the token's, swept through the hook with its accounts, or, on a
    // home market quoted in wrapped SOL, the quote mint's, which has no hook; the token's fee
    // account then stays empty (Pipeline 0.3).
    const sweepsToken = sellFeeIndex === CONTAINED_INDEX;
    step(`9. Sweeping Pipeline's fee to its treasury with sweep_fees${sweepsToken ? ', with the hook accounts' : ''}`);
    const routerConfig = await account(await pipeline.configPda());
    const treasuryOwner = (routerConfig && pipeline.decodeConfig(routerConfig.data)?.treasuryOwner) ?? fail("the router's config cannot be read");
    const feeMint = sweepsToken ? mint : quoteMint;
    const feeTokenProgram = sweepsToken ? TOKEN_2022_PROGRAM_ADDRESS : TOKEN_PROGRAM_ADDRESS;
    const treasury = await pipeline.associatedTokenAddress(treasuryOwner, feeMint, feeTokenProgram);
    await send("create the treasury's token account", launcher, [
        await getCreateAssociatedTokenIdempotentInstructionAsync({ payer: launcher, owner: treasuryOwner, mint: feeMint, tokenProgram: feeTokenProgram }),
    ]);
    const owed = await tokenBalance(feeAccounts[sellFeeIndex]!);
    const treasuryBefore = await tokenBalance(treasury);
    const sweepTail = sweepsToken ? await hookAccounts(feeAccounts[CONTAINED_INDEX]!, treasury, await pipeline.feeAuthorityPda(market)) : [];
    const sweep = await pipeline.sweepFees({ market, mint: feeMint, tokenProgram: feeTokenProgram, treasuryOwner, hookAccounts: sweepTail });
    await send('sweep_fees', launcher, [sweep]);
    const swept = (await tokenBalance(treasury)) - treasuryBefore;
    if ((await tokenBalance(feeAccounts[sellFeeIndex]!)) !== 0n || swept !== owed) {
        fail(`sweep_fees moved ${swept} of the ${owed} the fee account held`);
    }
    if (!sweepsToken && (await tokenBalance(feeAccounts[CONTAINED_INDEX]!)) !== 0n) {
        fail("the token's fee account holds tokens, though every fee on this market is taken in the quote mint");
    }
    info(`sweep_fees moved all ${owed} of ${feeIn} from the fee account to the treasury owner ${treasuryOwner}${sweepsToken ? ', through the hook' : "; the token's fee account stays empty"}`);
    record.push(['swept', `${owed} of ${feeIn} from the fee account to Pipeline's treasury${sweepsToken ? ', through the hook' : ''}`]);

    step('10. Showing the hook refusing what containment refuses');
    const stranger = (await generateKeyPairSigner()).address;
    const [strangerAccount] = await findAssociatedTokenPda({ owner: stranger, mint, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS });
    await send("create another wallet's token account", launcher, [
        await getCreateAssociatedTokenIdempotentInstructionAsync({ payer: launcher, owner: stranger, mint, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS }),
    ]);
    const walletToWallet = getTransferCheckedInstruction(
        { source: holder, mint, destination: strangerAccount, authority: launcher, amount: 1_000_000n, decimals: TOKEN.decimals },
        { programAddress: TOKEN_2022_PROGRAM_ADDRESS },
    );
    const transferTail = await hookAccounts(holder, strangerAccount, launcher.address);
    await sendRefused('a wallet-to-wallet transfer_checked', launcher, {
        ...walletToWallet,
        accounts: [...walletToWallet.accounts, ...transferTail],
    });
    const integrator = (await generateKeyPairSigner()).address;
    const [integratorAccount] = await findAssociatedTokenPda({ owner: integrator, mint, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS });
    await send("create an integrator's token account", launcher, [
        await getCreateAssociatedTokenIdempotentInstructionAsync({ payer: launcher, owner: integrator, mint, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS }),
    ]);
    const sellWithFee = await swapInstruction(launcher, view, CONTAINED_INDEX, QUOTE_INDEX, kept / 2n, holder, quoteHolder, hookAccounts, {
        integratorFeeAccount: integratorAccount,
        integratorFeeBps: TRADES.integratorFeeBps,
        minAmountOut: 0n,
    });
    await expectRefused(`a sell with an integrator fee of ${TRADES.integratorFeeBps} basis points`, launcher, sellWithFee.instruction);
    record.push(['refused by the hook', 'a wallet-to-wallet transfer_checked, on chain, and a sell with an integrator fee above zero, in simulation']);
    if (onBuyWall) {
        // Staking waits for the unlock (HOOK-60): the stake vault is neither account the allow
        // rule admits, so the hook refuses the stake's transfer into it.
        const stake = await buildActionInstruction({ action: findAction(metadata, 'stake') ?? fail('metadata.json has no stake action'), market: view, wallet: launcher.address, args: { amount: TRADES.stakeUnits } });
        const stakeTail = await hookAccounts(holder, stakeVault, launcher.address);
        await sendRefused(`a stake of ${TRADES.stakeUnits} of the token`, launcher, { ...stake, accounts: [...(stake.accounts ?? []), ...stakeTail] });
        record.push(['refused by the hook', `a stake of ${TRADES.stakeUnits} of the token into the stake vault, on chain`]);
    }

    step("10a. Checking the home market with Pipeline's pipeline-check while the token is contained");
    // The evidence that the checker's known failures are the hook's refusal (R2T-10).
    const hookRefusalShown = pipelineCheck ? await showHookRefusal(launcher, view, quoteHolder, hookAccounts) : false;
    await checkConformance(market, 'contained', conformanceAmounts, hookRefusalShown);

    if (unlockBy) {
        // The home market's counter the hook unlocks by: a tax market's tax collected, a buy
        // wall market's fees collected (home.ts).
        const counted = onBuyWall ? 'fees collected' : 'tax collected';
        const taxCollected = async () => {
            const state = await account(marketState);
            return (state ? goalCounter(state.owner, state.data)?.collected : undefined) ?? fail(`the home market state ${marketState} cannot be read as the hook reads it`);
        };
        if (unlockBy === 'goal') {
            step(`11. Trading until the home market has collected the goal in ${onBuyWall ? 'fees' : 'tax'}`);
            const below = await taxCollected();
            if (below >= unlockGoal) fail(`the launch's own trades collected ${below}, already the goal ${unlockGoal}, so the unlock could not be shown refused below it; give a larger --goal`);
            if ((await clusterTime()) >= unlockDeadline) fail('the deadline passed before the unlock could be shown refused below the goal');
            await sendRefused(`unlock with ${below} of the goal ${unlockGoal} collected`, launcher, unlockInstruction, ['UnlockNotDue', CONTAINMENT_HOOK_ERROR__UNLOCK_NOT_DUE]);
            for (let round = 1; (await taxCollected()) < unlockGoal; round++) {
                if (round > goalRounds) fail(`the home market collected ${await taxCollected()} of the goal ${unlockGoal} in ${goalRounds} rounds`);
                if ((await clusterTime()) >= unlockDeadline) fail('the deadline passed while trading, so the unlock would not show the goal');
                if (quoteMint === WRAPPED_SOL) {
                    const held = await tokenBalance(quoteHolder);
                    if (held < buySpend) {
                        await send(`wrap ${buySpend - held} lamports`, launcher, [
                            getTransferSolInstruction({ source: launcher, destination: quoteHolder, amount: buySpend - held }),
                            getSyncNativeInstruction({ account: quoteHolder }),
                        ]);
                    }
                }
                const roundBuy = await trade(launcher, view, QUOTE_INDEX, CONTAINED_INDEX, buy, holder, quoteHolder, hookAccounts);
                await trade(launcher, view, CONTAINED_INDEX, QUOTE_INDEX, roundBuy.received, holder, quoteHolder, hookAccounts);
                info(`round ${round}: ${counted} ${await taxCollected()} of the goal ${unlockGoal}`);
            }
            if ((await clusterTime()) >= unlockDeadline) fail('the deadline passed while trading, so the unlock would not show the goal');
        } else {
            step('11. Waiting for the deadline');
            for (let time = await clusterTime(); time < unlockDeadline; time = await clusterTime()) {
                info(`the cluster's clock is ${new Date(Number(time) * 1000).toISOString()}, ${unlockDeadline - time} s before the deadline`);
                await sleep(Number(unlockDeadline - time > 10n ? 10_000n : (unlockDeadline - time) * 1000n));
            }
            if ((await taxCollected()) >= unlockGoal) fail('the home market has collected the goal, so the unlock would not show the deadline');
        }
        const collected = await taxCollected();
        info(`${counted} ${collected} of the goal ${unlockGoal}; the cluster's clock ${new Date(Number(await clusterTime()) * 1000).toISOString()}, the deadline ${new Date(Number(unlockDeadline) * 1000).toISOString()}`);

        step(`12. Unlocking by the ${unlockBy}, from a wallet with no tie to the token`);
        const unlocker = await generateKeyPairSigner();
        await send('fund a fresh wallet for its transaction fee', launcher, [
            getTransferSolInstruction({ source: launcher, destination: unlocker.address, amount: UNLOCKING.unlockerLamports }),
        ]);
        // A block can carry a clock a little behind the latest confirmed block's time: retry
        // a refusal for not being due, a few seconds at most, before sending it.
        for (let attempt = 0; ; attempt++) {
            const { err, logs } = await simulate(unlocker, unlockInstruction);
            if (!err) break;
            if (attempt >= 10 || !refusedByTheHook(logs, 'UnlockNotDue', CONTAINMENT_HOOK_ERROR__UNLOCK_NOT_DUE)) fail(`unlock fails in simulation: ${show(err)}\n${logs.join('\n')}`);
            await sleep(1_000);
        }
        const unlockSignature = await send('unlock', unlocker, [unlockInstruction]);
        const unlockLogs = (await landedTransaction('unlock', unlockSignature)).meta?.logMessages ?? [];
        const reason = unlockBy === 'goal' ? 'Program log: Unlocked by the goal' : 'Program log: Unlocked by the deadline';
        if (!unlockLogs.some((line) => line.startsWith(reason))) fail(`the unlock's logs do not say "${reason}":\n${unlockLogs.join('\n')}`);
        const [unlockUnits] = hookCompute(unlockLogs);
        info(`${unlockLogs.find((line) => line.startsWith(reason))!.slice('Program log: '.length)}; unlock took ${unlockUnits} CU`);
        const unlockedMint = await account(mint);
        const freed = unlockedMint && pipeline.decodeMint(mint, TOKEN_2022_PROGRAM_ADDRESS, unlockedMint.data);
        if (!freed) fail(`no mint at ${mint}`);
        if (freed.extensions.transferHook?.programId !== null || freed.extensions.transferHook.authority !== null) {
            fail(`after the unlock the mint's transfer hook is ${JSON.stringify(freed.extensions.transferHook)}`);
        }
        info(`mint: the transfer hook extension stays, with its program and its authority both unset; trust flags: ${freed.flags.join(', ') || 'none'}`);
        const { data: unlocked } = await fetchConfig(rpc, config, { commitment: 'confirmed' });
        if (unlocked.unlockedAt.__option !== 'Some') fail('the config does not record the unlock');
        const readAgain = { ...unlocked, unlockedAt: bound.unlockedAt };
        if (show(readAgain) !== show(bound)) fail(`the unlock changed more of the config than its unlock time: ${show(unlocked)}`);
        info(`config: unlocked at ${new Date(Number(unlocked.unlockedAt.value) * 1000).toISOString()}, and nothing else in it changed`);
        await expectRefused('a second unlock', launcher, unlockInstruction, ['AlreadyUnlocked', CONTAINMENT_HOOK_ERROR__ALREADY_UNLOCKED]);
        record.push(
            ['unlocked', `by the ${unlockBy}, by ${unlocker.address}, with ${collected} of the goal ${unlockGoal} collected; ${unlockUnits} CU`],
            ['mint after the unlock', 'transfer hook program and hook authority both unset'],
            ['a second unlock', 'refused by the hook with AlreadyUnlocked'],
        );

        step('13. Sending and trading the token without hook accounts');
        const before = await tokenBalance(strangerAccount);
        await send('a wallet-to-wallet transfer_checked without hook accounts', launcher, [walletToWallet]);
        if ((await tokenBalance(strangerAccount)) - before !== 1_000_000n) fail("the transfer did not reach the other wallet's account");
        info("1,000,000 of the token reached the other wallet's account");
        const noHookAccounts: HookAccountsFor = async () => [];
        const freeBuy = await trade(launcher, view, QUOTE_INDEX, CONTAINED_INDEX, buy / 10n, holder, quoteHolder, noHookAccounts, false);
        const freeSell = await trade(launcher, view, CONTAINED_INDEX, QUOTE_INDEX, freeBuy.received, holder, quoteHolder, noHookAccounts, false);
        record.push(
            ['transfer after the unlock', '1,000,000 of the token from the launcher to another wallet, without hook accounts'],
            ['swaps after the unlock', `a buy of ${buy / 10n} and a sell of ${freeBuy.received} (for ${freeSell.received}), without hook accounts; the hook never ran`],
        );

        step("14. Checking the home market with Pipeline's pipeline-check after the unlock");
        await checkConformance(market, 'unlocked', conformanceAmounts);
    }
}

main().catch((error) => {
    console.error(error instanceof Stopped ? `\nStopped: ${error.message}` : error);
    try {
        writeRecord(`stopped: ${error instanceof Error ? error.message : String(error)}`);
    } catch (writeError) {
        console.error(`The record could not be written to ${recordPath}: ${writeError}`);
    }
    process.exit(1);
});
