// What the runner has spent today, per market and in all (docs/spec/keeper-runner.md,
// "Spending caps"). It is never stored: whenever the runner starts, and when a UTC day begins,
// it is rebuilt from the keeper wallet's own transactions since 00:00 UTC, so a restart can
// never reset a cap. That holds because the keeper wallet is used by the runner alone.
//
// A transaction's spend is what left the wallet: its balance change, and at least the fee, so
// a transaction that brings lamports back (unwrapping tips) still counts its fee and never
// counts net of tips. A send is counted with the same function once it lands, so the spend
// the runner tracks and the spend a restart rebuilds are the same sum.
//
// A job's landed "try again in a later slot" refusal, as the buy wall AMM's wall placement
// refused with `SwapThisSlot` when a swap reaches the slot first, counts in the day's total but towards no
// market's cap, both when it lands and when the spend is rebuilt (`chargedAccounts`): a market
// swapped in every slot could otherwise use up its own cap with the runner's retries and keep
// its wall from being placed (finding C018 of #374, answer 2a).

import { setTimeout as sleep } from 'node:timers/promises';

import type { Address, Signature } from '@solana/kit';
import { products as allProducts, type AnyKeeperProduct } from 'keeper-jobs';

import { ChainError, type Chain, type LandedTransaction } from './chain.ts';

const DAY_MS = 86_400_000;

/** 00:00 UTC of the day `ms` falls in. */
export const dayStart = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;
export const utcDay = (ms: number) => new Date(dayStart(ms)).toISOString().slice(0, 10);

/** What a landed transaction cost the keeper wallet: nothing unless it paid the fee. */
export function spendOf(transaction: LandedTransaction, keeper: Address): bigint {
    if (transaction.feePayer !== keeper) return 0n;
    const out = transaction.payerLamportsBefore - transaction.payerLamportsAfter;
    return out > transaction.fee ? out : transaction.fee;
}

/**
 * The accounts a landed transaction's spend is put to a market by: its account keys, or none
 * when it is a job's "try again in a later slot" refusal, raised by the job's own program
 * (SUITE-62), which counts in the day's total but towards no market's cap.
 */
export function chargedAccounts(transaction: LandedTransaction, products: readonly AnyKeeperProduct[]): readonly Address[] {
    const { failed, customError, failedInstruction, refusedBy } = transaction;
    if (!failed || customError === null || failedInstruction === null) return transaction.accountKeys;
    const instruction = transaction.instructions[failedInstruction];
    const product = products.find((candidate) => candidate.programAddress === instruction?.programAddress);
    if (!instruction || !product || refusedBy !== product.programAddress) return transaction.accountKeys;
    const job = product.jobs.find((candidate) => candidate.discriminator.every((byte: number, i: number) => instruction.data[i] === byte));
    return job?.refusals.laterSlot.includes(customError) ? [] : transaction.accountKeys;
}

/**
 * Today's spend. Each transaction keeps its accounts, so it is put to its market (the first of
 * its accounts that is a known market) whenever asked: a market found after the rebuild, as
 * when discovery failed at start, still gets its share and a restart never resets its cap.
 */
export class Spend {
    readonly day: string;
    private readonly isMarket: (address: Address) => boolean;
    private readonly entries: { accounts: readonly Address[]; amount: bigint }[] = [];

    constructor(day: string, isMarket: (address: Address) => boolean) {
        this.day = day;
        this.isMarket = isMarket;
    }

    add(accounts: readonly Address[], amount: bigint) {
        this.entries.push({ accounts, amount });
    }

    get total(): bigint {
        return this.entries.reduce((sum, entry) => sum + entry.amount, 0n);
    }

    /** What was spent today on `market`. */
    of(market: Address): bigint {
        return this.entries.reduce((sum, entry) => (entry.accounts.find(this.isMarket) === market ? sum + entry.amount : sum), 0n);
    }

    byMarket(): Map<Address, bigint> {
        const found = new Map<Address, bigint>();
        for (const { accounts, amount } of this.entries) {
            const market = accounts.find(this.isMarket);
            if (market !== undefined) found.set(market, (found.get(market) ?? 0n) + amount);
        }
        return found;
    }

    toJSON() {
        return { day: this.day, total: this.total, byMarket: Object.fromEntries(this.byMarket()) };
    }
}

/** A landed transaction, asking again while the node has its signature but not yet its details. */
export async function landed(chain: Chain, signature: Signature): Promise<LandedTransaction> {
    for (let attempt = 0; attempt < 20; attempt++) {
        try {
            const transaction = await chain.transaction(signature);
            if (transaction !== null) return transaction;
        } catch (error) {
            // A passing transport error: ask again, until the attempts run out.
            if (!(error instanceof ChainError)) throw error;
        }
        await sleep(500);
    }
    throw new ChainError(`the node has no details of ${signature} after 10 s`);
}

/**
 * Today's spend, from the keeper wallet's transactions since 00:00 UTC of `nowMs`, and every
 * transaction it landed in the last `lookBackMs` too (yesterday's among them when the day is
 * younger), from which the runner learns when each job last ran.
 */
export async function rebuildSpend(
    chain: Chain,
    keeper: Address,
    nowMs: number,
    isMarket: (address: Address) => boolean,
    lookBackMs = 0,
    products: readonly AnyKeeperProduct[] = allProducts,
): Promise<{ spend: Spend; transactions: LandedTransaction[] }> {
    const spend = new Spend(utcDay(nowMs), isMarket);
    const today = dayStart(nowMs) / 1000;
    const since = Math.min(today, Math.floor((nowMs - lookBackMs) / 1000));
    const transactions: LandedTransaction[] = [];
    for (const signature of await chain.signaturesSince(keeper, since)) {
        // A missing transaction would undercount, so a rebuild that cannot read one fails.
        const transaction = await landed(chain, signature);
        if (transaction.blockTime !== null && transaction.blockTime < since) continue;
        transactions.push(transaction);
        if (transaction.blockTime === null || transaction.blockTime >= today) spend.add(chargedAccounts(transaction, products), spendOf(transaction, keeper));
    }
    return { spend, transactions };
}
