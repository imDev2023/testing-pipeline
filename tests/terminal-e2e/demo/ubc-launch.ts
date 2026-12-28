// Pipeline UBC launches on devnet for Aviary's launch progress (#274; docs/spec/pipescope-launches.md):
// a new token launched on MetalLegBob's universal bonding curve, bought through Pipeline's router, and
// graduated into Pipeline's example constant-product pool, every transaction built from UBC's published
// source at the version devnet runs (pipeline-ubc 9182bd2, version 1.5, live since slot 537,795,951;
// README "Launching", "Graduating") and Pipeline's TypeScript SDK, as a terminal would. Since 1.3 a launch
// names its graduation target and the target's router registration, and the curve asks the target's
// `pipeline_check_seed` whether it would take the seed; `graduate` takes a count of market-info accounts.
// Since 1.4 `graduate` also takes the address of the router's record of the new market, and a launch is
// refused when its least pool is too small for the price check (`PoolTooSmallForPriceCheck`: under
// 20,000,000 / `price_tolerance_bps` raw units on either side, 200,000 at this script's 1%) or its target
// is either mint's transfer-hook program (`TargetIsTransferHook`). 1.5 keeps every instruction's accounts
// and arguments, counts two transfer fees in the least pool and never lets it be under 20,000 raw units,
// and starts the curve account with its layout's version, which `curveFields` reads both layouts by.
// Aviary itself never sends `graduate`: it has no form for UBC, whose metadata is unreachable; this script
// plays the launcher, a buyer and the keeper who graduates.
//
//   node tests/terminal-e2e/demo/ubc-launch.ts create [--threshold 0.05] [--deadline 0] [--symbol AVLP]
//        [--target <strategy program> --seed-data <hex>]    # another graduation target; default the example pool
//        [--lookup-table <address>[,<address>...]]    # sends through address lookup tables, which a tax AMM target's seed data needs
//        [--skip-preflight]    # sends a launch the target refuses anyway, so its failure lands on chain with a signature
//   node tests/terminal-e2e/demo/ubc-launch.ts buy --market <address> --sol 0.01    # on the curve, or in the market it graduated into
//   node tests/terminal-e2e/demo/ubc-launch.ts sell --market <address> --tokens <base units>
//   node tests/terminal-e2e/demo/ubc-launch.ts complete --market <address>
//   node tests/terminal-e2e/demo/ubc-launch.ts graduate --market <address> [--target <the tax AMM, the buy wall AMM or the lending AMM>] [--lookup-table <address>[,<address>...]]
//   node tests/terminal-e2e/demo/ubc-launch.ts lookup-table --target <the lending AMM>    # a frozen table of the target's fixed graduation accounts, which its graduation needs
//
// The key is ~/.config/testing-pipeline/devnet/<--key, launch-demo>.json, funded with devnet-airdrop;
// RPC_URL is devnet's, from the project's .env. Each signature is printed, and `create` prints the market.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  createMarket,
  decodeMarket,
  feeSideOf,
  initFeeAccount,
  keptAfterOutputFee,
  marketPda,
  marketViewFromMarket,
  quoteStrategy,
  registerExistingMarket,
  resolveAccounts,
  strategyPda,
  swap,
  TradeMode,
} from "@pipeline-sol/sdk";
import { getTransferSolInstruction } from "@solana-program/system";
import { findAssociatedTokenPda, getCreateAssociatedTokenIdempotentInstruction, getSyncNativeInstruction, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compressTransactionMessageUsingAddressLookupTables,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressDecoder,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getProgramDerivedAddress,
  getSignatureFromTransaction,
  getU16Encoder,
  getU32Encoder,
  getU64Encoder,
  getUtf8Encoder,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type AccountMeta,
  type AccountSignerMeta,
  type Address,
  type ReadonlyUint8Array,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";

export const UBC = address("ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb");
/** Pipeline's example constant-product pool, UBC's default graduation target. */
export const EXAMPLE_POOL = address("yRptCdde1du1JYR2DcNFtLC1fkp5Asd6rE3XSvZoUFx");
export const WSOL = address("So11111111111111111111111111111111111111112");
export const ATA_PROGRAM = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM_PROGRAM = address("11111111111111111111111111111111");
const COMPUTE_BUDGET = address("ComputeBudget111111111111111111111111111111");
/** The example pool's own seed data: its fee in basis points, as the earlier graduations into it used. */
const EXAMPLE_POOL_FEE_BPS = 30;
const DECIMALS = 6;
const LAMPORTS = 1_000_000_000;

const encoder = getAddressEncoder();
const u16 = (n: number) => getU16Encoder().encode(n);
const u32 = (n: number) => getU32Encoder().encode(n);
const u64 = (n: bigint) => getU64Encoder().encode(n);
const i64 = (n: bigint) => getU64Encoder().encode(BigInt.asUintN(64, n));
const str = (s: string) => {
  const bytes = getUtf8Encoder().encode(s);
  return [u32(bytes.length), bytes];
};
const concat = (parts: ArrayLike<number>[]) => Uint8Array.from(parts.flatMap((p) => Array.from(p)));

export type Rpc = ReturnType<typeof createSolanaRpc>;

/** The addresses an address lookup table holds: its 56-byte header, then 32 bytes each. */
async function lookupTableAddresses(rpc: Rpc, table: Address): Promise<Address[]> {
  const account = (await rpc.getAccountInfo(table, { encoding: "base64", commitment: "confirmed" }).send()).value;
  if (!account) throw new Error(`no address lookup table at ${table}`);
  const data = new Uint8Array(getBase64Encoder().encode(account.data[0]));
  const decoder = getAddressDecoder();
  return Array.from({ length: (data.length - 56) / 32 }, (_, i) => decoder.decode(data.subarray(56 + 32 * i, 88 + 32 * i)));
}

/** One address lookup table, several, or none. */
export type LookupTables = Address | readonly Address[] | undefined;

/**
 * Signs and sends `instructions` with `signer` paying, and resolves once confirmed, or throws with the program's error.
 * With `lookupTables`, every account one of them holds that does not sign is sent by its index there, as a launch whose
 * seed data is long needs (a tax AMM target's is 224 bytes), and a graduation into the lending AMM, whose seed takes ten
 * accounts of its own.
 */
export async function send(rpc: Rpc, signer: KeyPairSigner, instructions: Instruction[], computeUnits = 400_000, lookupTables?: LookupTables, skipPreflight = false): Promise<string> {
  const limit: Instruction = { programAddress: COMPUTE_BUDGET, accounts: [], data: concat([[2], u32(computeUnits)]) };
  const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  const listed = lookupTables === undefined ? [] : typeof lookupTables === "string" ? [lookupTables] : lookupTables;
  const tables = Object.fromEntries(await Promise.all(listed.map(async (table) => [table, await lookupTableAddresses(rpc, table)] as const)));
  const signed = await signTransactionMessageWithSigners(
    pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(signer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstructions([limit, ...instructions], m),
      (m) => compressTransactionMessageUsingAddressLookupTables(m, tables),
    ),
  );
  const signature = getSignatureFromTransaction(signed);
  await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64", preflightCommitment: "confirmed", skipPreflight }).send();
  for (let attempt = 0; ; attempt++) {
    const { value } = await rpc.getSignatureStatuses([signature]).send();
    if (value[0]?.err) throw new Error(`${signature} failed: ${JSON.stringify(value[0].err, (_, v: unknown) => (typeof v === "bigint" ? Number(v) : v))}`);
    if (value[0]?.confirmationStatus === "confirmed" || value[0]?.confirmationStatus === "finalized") return signature;
    if (attempt > 90) throw new Error(`${signature} did not confirm`);
    await new Promise((done) => setTimeout(done, 1_000));
  }
}

/** UBC's curve for a new token: `["curve", mint]`. */
export async function curveOf(mint: Address): Promise<Address> {
  const [curve] = await getProgramDerivedAddress({ programAddress: UBC, seeds: [getUtf8Encoder().encode("curve"), encoder.encode(mint)] });
  return curve;
}

/**
 * A launch's terms. `target` is the registered strategy it graduates into and `seedData` that
 * strategy's `SeedRequest.data`, which the curve offers the target's `pipeline_check_seed` at launch
 * and its `pipeline_seed_liquidity` at graduation; by default Pipeline's example pool at a 0.3% fee.
 * `launchFee` is the optional anti-sniper fee, falling to 0 over its slots; by default none.
 */
export type LaunchParams = { thresholdLamports: bigint; deadlineSeconds: bigint; symbol: string; target?: Address; seedData?: ArrayLike<number>; launchFee?: { bps: number; slots: bigint } };

/** The supply every launch here declares: 1 billion tokens of 6 decimals. */
export const TOTAL_SUPPLY = 1_000_000_000n * 10n ** BigInt(DECIMALS);

/** UBC's `InitParams` after its `launch`, in Borsh order (README, "Launching"), with the default split and everything paid to `creator`. */
export const launchTerms = (creator: Address, { thresholdLamports, deadlineSeconds, target = EXAMPLE_POOL, seedData = u16(EXAMPLE_POOL_FEE_BPS), launchFee = { bps: 0, slots: 0n } }: Omit<LaunchParams, "symbol">) =>
  concat([
    u64(TOTAL_SUPPLY), // total_supply
    u16(7_931), // sold_bps
    u16(2_069), // pool_bps
    u64(thresholdLamports),
    u16(50), // curve_fee_bps
    encoder.encode(creator), // fee_recipient
    encoder.encode(creator), // allocation_owner
    i64(0n), // vest_seconds
    u16(launchFee.bps), // launch_fee_bps
    u64(launchFee.slots), // launch_fee_slots
    u64(0n), // trading_delay_slots
    i64(deadlineSeconds),
    encoder.encode(target),
    u32(seedData.length),
    seedData, // target_seed_data
    [0], // LpPolicy::Locked
    u64(0n), // graduation_reward
    u16(100), // price_tolerance_bps
  ]);

/**
 * The router's `create_market` that launches a new Token-2022 token, `mint`, on UBC, quoted in SOL,
 * with the default split (79.31% sold, 20.69% seeded, no creator allocation), raising
 * `thresholdLamports` before it completes, with an optional deadline, graduating into the example pool.
 */
export async function launchInstruction(creator: KeyPairSigner, mint: KeyPairSigner, { symbol, target = EXAMPLE_POOL, ...params }: LaunchParams) {
  const curve = await curveOf(mint.address);
  const [tokenVault] = await findAssociatedTokenPda({ owner: curve, mint: mint.address, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS });
  const [quoteVault] = await findAssociatedTokenPda({ owner: curve, mint: WSOL, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  // UBC's `InitParams`, in Borsh order (README, "Launching").
  const initData = concat([
    [0], // Launch::NewMint
    [DECIMALS],
    ...str(`Aviary launch ${symbol}`),
    ...str(symbol),
    ...str(""),
    [0], // metadata_authority: None, frozen
    launchTerms(creator.address, { target, ...params }),
  ]);
  const mintMeta: AccountSignerMeta = { address: mint.address, role: AccountRole.WRITABLE_SIGNER, signer: mint };
  const strategyAccounts: AccountMeta[] = [
    mintMeta,
    { address: WSOL, role: AccountRole.READONLY },
    { address: tokenVault, role: AccountRole.WRITABLE },
    { address: quoteVault, role: AccountRole.WRITABLE },
    { address: TOKEN_2022_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    { address: TOKEN_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    { address: ATA_PROGRAM, role: AccountRole.READONLY },
    // Since UBC 1.3 the launch checks its target: a registered strategy whose `pipeline_check_seed`
    // accepts the seed data. Neither the example pool's check nor the tax AMM's reads accounts of
    // its own, so none follow.
    { address: target, role: AccountRole.READONLY },
    { address: await strategyPda(target), role: AccountRole.READONLY },
  ];
  const create = await createMarket({ creator: creator.address, strategyProgram: UBC, marketState: curve, initData, maxCreatorLamports: BigInt(LAMPORTS) / 10n, strategyAccounts });
  // The creator signs the router's instruction as a plain account; attach the signer so it is signed.
  return { instruction: withSigner(create, creator), curve, market: await marketPda(UBC, curve) };
}

/** Launches a new token (`launchInstruction`), then makes both its mints sellable. Resolves with the market. */
export async function createLaunch(rpc: Rpc, signer: KeyPairSigner, params: LaunchParams, lookupTable?: LookupTables, skipPreflight = false) {
  const mint = await generateKeyPairSigner();
  const { instruction, curve, market } = await launchInstruction(signer, mint, params);
  const created = await send(rpc, signer, [instruction], undefined, lookupTable, skipPreflight);
  const fees = await send(rpc, signer, [
    withSigner(await initFeeAccount({ payer: signer.address, market, mint: mint.address, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS }), signer),
    withSigner(await initFeeAccount({ payer: signer.address, market, mint: WSOL, tokenProgram: TOKEN_PROGRAM_ADDRESS }), signer),
  ]);
  return { market, curve, mint: mint.address, signatures: { created, fees } };
}

/** An instruction with `signer` attached to every account of its address, so the transaction signs for it. */
export function withSigner(ix: Instruction, signer: KeyPairSigner): Instruction {
  return { ...ix, accounts: ix.accounts?.map((a) => (a.address === signer.address ? ({ address: a.address, role: a.role, signer } as AccountSignerMeta) : a)) };
}

/** The router's market account, decoded, with its view for quotes. */
export async function readMarket(rpc: Rpc, market: Address) {
  const account = (await rpc.getAccountInfo(market, { encoding: "base64", commitment: "confirmed" }).send()).value;
  if (!account) throw new Error(`no market at ${market}`);
  const decoded = decodeMarket(new Uint8Array(getBase64Encoder().encode(account.data[0])));
  if (!decoded) throw new Error(`${market} is not a Pipeline market`);
  const tokenPrograms = decoded.mints.slice(0, decoded.mintCount).map((m) => (m === WSOL ? TOKEN_PROGRAM_ADDRESS : TOKEN_2022_PROGRAM_ADDRESS));
  return { decoded, view: marketViewFromMarket(market, decoded, tokenPrograms) };
}

/** Buys the token with `lamports` of SOL through Pipeline's router, wrapping the SOL first: on its curve, or in the market it graduated into. */
export async function buy(rpc: Rpc, signer: KeyPairSigner, market: Address, lamports: bigint): Promise<string> {
  const { decoded, view } = await readMarket(rpc, market);
  const [token, quote] = [view.mints[0]!, view.mints[1]!];
  const [traderInput] = await findAssociatedTokenPda({ owner: signer.address, mint: quote, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const [traderOutput] = await findAssociatedTokenPda({ owner: signer.address, mint: token, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS });
  const trade = { mode: TradeMode.ExactIn, inputIndex: 1, outputIndex: 0, amount: lamports, trader: signer.address, extra: new Uint8Array() };
  const strategyAccounts = await resolveAccounts(rpc, view, trade, signer.address);
  const accounts = {
    trader: signer.address,
    strategyProgram: decoded.strategyProgram,
    marketState: view.marketState,
    traderInput,
    traderOutput,
    inputVault: view.vaults[1]!,
    inputMint: quote,
    outputMint: token,
    inputTokenProgram: TOKEN_PROGRAM_ADDRESS,
    outputTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
    strategyAccounts,
  };
  const side = feeSideOf(decoded, token);
  const ix = await swap(accounts, { mode: TradeMode.ExactIn, amountIn: lamports, amountOut: 0n, minAmountOut: 1n, integratorFeeBps: 0, extra: new Uint8Array() }, side);
  // Wrapping a little over the amount covers Pipeline's fee on the input.
  const wrap = lamports + lamports / 100n + 10_000n;
  return send(rpc, signer, [
    getCreateAssociatedTokenIdempotentInstruction({ payer: signer, ata: traderInput, owner: signer.address, mint: quote }),
    getTransferSolInstruction({ source: signer, destination: traderInput, amount: wrap }),
    getSyncNativeInstruction({ account: traderInput }),
    getCreateAssociatedTokenIdempotentInstruction({ payer: signer, ata: traderOutput, owner: signer.address, mint: token, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS }),
    withSigner(ix, signer),
  ]);
}

/**
 * Sells `tokens` of the token for SOL through Pipeline's router, on its curve or in the market it graduated into, with the
 * strategy's own quote as the least it accepts. Resolves with the signature, the strategy's quote and the wrapped SOL received, which is the quote less Pipeline's fee when the fee is taken in SOL.
 */
export async function sell(rpc: Rpc, signer: KeyPairSigner, market: Address, tokens: bigint): Promise<{ signature: string; quoted: bigint; received: bigint }> {
  const { decoded, view } = await readMarket(rpc, market);
  const [token, quote] = [view.mints[0]!, view.mints[1]!];
  const [traderInput] = await findAssociatedTokenPda({ owner: signer.address, mint: token, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS });
  const [traderOutput] = await findAssociatedTokenPda({ owner: signer.address, mint: quote, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const trade = { mode: TradeMode.ExactIn, inputIndex: 0, outputIndex: 1, amount: tokens, trader: signer.address, extra: new Uint8Array() };
  const strategyAccounts = await resolveAccounts(rpc, view, trade, signer.address);
  const quoted = (await quoteStrategy(rpc, view, trade, strategyAccounts, signer.address)).quote.amountOut;
  // The router takes Pipeline's fee from the output when it is the fee mint, and checks the minimum against what is kept.
  const side = feeSideOf(decoded, quote);
  const least = side === "output" ? keptAfterOutputFee(quoted) : quoted;
  const accounts = {
    trader: signer.address,
    strategyProgram: decoded.strategyProgram,
    marketState: view.marketState,
    traderInput,
    traderOutput,
    inputVault: view.vaults[0]!,
    inputMint: token,
    outputMint: quote,
    inputTokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
    outputTokenProgram: TOKEN_PROGRAM_ADDRESS,
    strategyAccounts,
  };
  const ix = await swap(accounts, { mode: TradeMode.ExactIn, amountIn: tokens, amountOut: 0n, minAmountOut: least, integratorFeeBps: 0, extra: new Uint8Array() }, side);
  const balance = async () => {
    const { value } = await rpc.getTokenAccountBalance(traderOutput, { commitment: "confirmed" }).send().catch(() => ({ value: { amount: "0" } }));
    return BigInt(value.amount);
  };
  const before = await balance();
  const signature = await send(rpc, signer, [
    getCreateAssociatedTokenIdempotentInstruction({ payer: signer, ata: traderOutput, owner: signer.address, mint: quote }),
    withSigner(ix, signer),
  ]);
  return { signature, quoted, received: (await balance()) - before };
}

/**
 * The layouts of UBC's curve account, by what it starts with (`CURVE_DISCRIMINATOR`): 1.2's, which 1.3
 * and 1.4 kept and 1.5 refuses, and 1.5's, `sha256("account:CurveV1_5")[..8]` then its layout's version,
 * 1, which puts every field one byte later.
 */
const CURVE_LAYOUTS = [
  { layout: "1.5", prefix: "6db86992e2d454bb01" },
  { layout: "1.4", prefix: "ed3f031d1f694923" },
] as const;

/** What the demo reads of a curve account (`Curve`, at its offsets in pipeline-ubc 9182bd2, and one byte earlier in 1.4's layout). */
export function curveFields(data: Uint8Array) {
  const hex = Buffer.from(data.subarray(0, 9)).toString("hex");
  const known = CURVE_LAYOUTS.find((l) => hex.startsWith(l.prefix));
  if (!known) throw new Error(`the account starts ${hex}: not a Pipeline UBC curve this script knows`);
  const o = known.prefix.length / 2 - 8;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const at64 = (offset: number) => view.getBigUint64(o + offset, true);
  // The fields after `target_seed_data` follow its length.
  const after = 538 + view.getUint32(o + 534, true);
  return {
    layout: known.layout,
    status: data[o + 8]!,
    threshold: at64(298),
    sold: at64(306),
    raised: at64(314),
    creatorFees: at64(330),
    launchFees: at64(338),
    refund: { quote: at64(after + 162), tokens: at64(after + 170), redeemed: at64(after + 178) },
    /** The market state it graduated into, the default address before it graduates. */
    graduatedMarketState: getAddressDecoder().decode(data.subarray(o + after + 130, o + after + 162)),
  };
}

/** What the curve still has to raise, from its account. */
export async function leftToRaise(rpc: Rpc, curve: Address): Promise<bigint> {
  const account = (await rpc.getAccountInfo(curve, { encoding: "base64", commitment: "confirmed" }).send()).value!;
  const { threshold, raised } = curveFields(new Uint8Array(getBase64Encoder().encode(account.data[0])));
  return threshold - raised;
}

/** Completes the curve with one buy of a little more than it has left to raise: the last buy is filled up to the threshold and the rest refunded. */
export async function complete(rpc: Rpc, signer: KeyPairSigner, market: Address): Promise<string> {
  const { view } = await readMarket(rpc, market);
  const left = await leftToRaise(rpc, view.marketState);
  return buy(rpc, signer, market, left + left / 10n + 1_000_000n);
}

/**
 * Graduates a complete curve into the example pool (README, "Graduating"), then records the new market
 * with the router and makes both its mints sellable, in one transaction as UBC's README says fits.
 */
export async function graduate(rpc: Rpc, signer: KeyPairSigner, market: Address, target: GraduationTarget = EXAMPLE_POOL_TARGET, lookupTable?: LookupTables): Promise<{ signature: string; graduatedMarket: Address }> {
  const { view } = await readMarket(rpc, market);
  const { instructions, graduatedMarket } = await graduateInstructions(
    signer,
    { curve: view.marketState, token: view.mints[0]!, quote: view.mints[1]!, tokenVault: view.vaults[0]!, quoteVault: view.vaults[1]! },
    target,
  );
  return { signature: await send(rpc, signer, instructions, 600_000, lookupTable), graduatedMarket };
}

/** A launch's curve, its mints and the curve's vaults, as its router market lists them. */
export type LaunchAccounts = { curve: Address; token: Address; quote: Address; tokenVault: Address; quoteVault: Address };

const seedPda = async (seeds: ReadonlyUint8Array[], program: Address) => (await getProgramDerivedAddress({ programAddress: program, seeds }))[0];
const utf8 = (text: string) => getUtf8Encoder().encode(text);

/**
 * What a graduation passes a target, whose metadata describes it: the new market state, derived from
 * UBC's seed authority and the two mints; the target's own seed accounts after Pipeline's fixed ones, with
 * the vault each mint is seeded into; and the accounts a quote on the new market resolves after the router's
 * ten fixed ones, given the output vault.
 */
export type GraduationTarget = {
  program: Address;
  marketState(seeder: Address, token: Address, quote: Address): Promise<Address>;
  seedAccounts(state: Address, token: Address, quote: Address, lpRecipient: Address): Promise<{ accounts: AccountMeta[]; tokenVault: Address; quoteVault: Address }>;
  resolved(state: Address, outputVault: Address): Promise<Address[]>;
  /** Accounts every graduation into the target shares, for a lookup table of its own (`lookup-table`), when one is needed. */
  fixedAccounts?(): Promise<Address[]>;
};

/** Pipeline's example pool at a 0.3% fee: its pool at `["seeded", seeder, mint_a, mint_b, fee]`, vaults its associated token accounts. */
export const EXAMPLE_POOL_TARGET: GraduationTarget = {
  program: EXAMPLE_POOL,
  marketState: (seeder, token, quote) => seedPda([utf8("seeded"), encoder.encode(seeder), encoder.encode(token), encoder.encode(quote), u16(EXAMPLE_POOL_FEE_BPS)], EXAMPLE_POOL),
  async seedAccounts(state, token, quote) {
    const [tokenVault] = await findAssociatedTokenPda({ owner: state, mint: token, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS });
    const [quoteVault] = await findAssociatedTokenPda({ owner: state, mint: quote, tokenProgram: TOKEN_PROGRAM_ADDRESS });
    // Its two vaults and the associated token program.
    const accounts = [{ address: tokenVault, role: AccountRole.WRITABLE }, { address: quoteVault, role: AccountRole.WRITABLE }, { address: ATA_PROGRAM, role: AccountRole.READONLY }];
    return { accounts, tokenVault, quoteVault };
  },
  resolved: async (_state, outputVault) => [outputVault],
};

/**
 * A target of ours seeded as the tax AMM and the buy wall AMM both seed (their metadata's `seed_liquidity`
 * forms): its market at `["seeded", seeder, mint_0, mint_1]`, the vault authority `["authority", state]` and the
 * vaults `["vault", state, mint]`, which the market state itself owns; a quote resolves the output vault and
 * the vault authority.
 */
function seededTarget(program: Address): GraduationTarget {
  return {
    program,
    marketState: (seeder, token, quote) => seedPda([utf8("seeded"), encoder.encode(seeder), encoder.encode(token), encoder.encode(quote)], program),
    async seedAccounts(state, token, quote) {
      const authority = await seedPda([utf8("authority"), encoder.encode(state)], program);
      const tokenVault = await seedPda([utf8("vault"), encoder.encode(state), encoder.encode(token)], program);
      const quoteVault = await seedPda([utf8("vault"), encoder.encode(state), encoder.encode(quote)], program);
      const accounts = [{ address: authority, role: AccountRole.READONLY }, { address: tokenVault, role: AccountRole.WRITABLE }, { address: quoteVault, role: AccountRole.WRITABLE }];
      return { accounts, tokenVault, quoteVault };
    },
    resolved: async (state, outputVault) => [outputVault, await seedPda([utf8("authority"), encoder.encode(state)], program)],
  };
}

/** The tax AMM (programs/tax-amm, docs/spec/tax-amm.md, "Addresses"). */
export const TAX_AMM = address("J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t");
export const TAX_AMM_TARGET: GraduationTarget = seededTarget(TAX_AMM);

/** The buy wall AMM (programs/buy-wall-amm, docs/spec/pool4-for-solana.md, "Addresses"); the token first, wrapped SOL the quote. */
export const BUY_WALL_AMM = address("BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6");
export const BUY_WALL_TARGET: GraduationTarget = seededTarget(BUY_WALL_AMM);

/**
 * The lending AMM (programs/lending-amm, docs/spec/lending-pool.md, "Addresses" and "Seeding"; its metadata's
 * `seed_liquidity` form), lending the quote, wrapped SOL, at `LENDING_AMM_FEE_BPS`: its market at `["seeded", seeder,
 * token, wrapped SOL, fee]`, which itself owns its vaults `["vault", state, mint]` and cToken account `["ctoken", state]`;
 * the vault authority `["authority", state]` mints the shares, to UBC's LP recipient's associated token account for the
 * LP mint `["lp_mint", state]`; the WSOL reserve and its collateral mint from `deployments/kamino-devnet.json`. A quote
 * resolves the output vault, the vault authority and the reserve. The launch's seed data is `LENDING_AMM_SEED_DATA`.
 */
export const LENDING_AMM = address("Ewbh5n8pSFuq1ebQkLajDEFjXbX44m3ngPxznfjH1KtG");
export const LENDING_AMM_FEE_BPS = 30;
/** `InitParams { lent_index: 1, lp_fee_bps: 30 }`, Borsh: the token first and wrapped SOL, lent, second. */
export const LENDING_AMM_SEED_DATA = "011e00";
const KAMINO_DEVNET = JSON.parse(readFileSync(fileURLToPath(new URL("../../../deployments/kamino-devnet.json", import.meta.url)), "utf8")) as {
  reserves: { wsol: { address: string; collateralMint: string } };
};
export const LENDING_TARGET: GraduationTarget = {
  program: LENDING_AMM,
  marketState: (seeder, token, quote) => seedPda([utf8("seeded"), encoder.encode(seeder), encoder.encode(token), encoder.encode(quote), u16(LENDING_AMM_FEE_BPS)], LENDING_AMM),
  async seedAccounts(state, token, quote, lpRecipient) {
    const pda = (...seeds: ReadonlyUint8Array[]) => seedPda([...seeds], LENDING_AMM);
    const authority = await pda(utf8("authority"), encoder.encode(state));
    const tokenVault = await pda(utf8("vault"), encoder.encode(state), encoder.encode(token));
    const quoteVault = await pda(utf8("vault"), encoder.encode(state), encoder.encode(quote));
    const lpMint = await pda(utf8("lp_mint"), encoder.encode(state));
    const [recipientShares] = await findAssociatedTokenPda({ owner: lpRecipient, mint: lpMint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
    const w = (a: Address): AccountMeta => ({ address: a, role: AccountRole.WRITABLE });
    const ro = (a: Address): AccountMeta => ({ address: a, role: AccountRole.READONLY });
    // In the order its `pipeline_seed_liquidity` takes them after Pipeline's fixed seed accounts.
    const accounts = [
      ro(authority),
      w(tokenVault),
      w(quoteVault),
      ro(address(KAMINO_DEVNET.reserves.wsol.collateralMint)),
      w(await pda(utf8("ctoken"), encoder.encode(state))),
      w(lpMint),
      ro(TOKEN_PROGRAM_ADDRESS),
      w(recipientShares),
      ro(ATA_PROGRAM),
      ro(address(KAMINO_DEVNET.reserves.wsol.address)),
    ];
    return { accounts, tokenVault, quoteVault };
  },
  resolved: async (state, outputVault) => [outputVault, await seedPda([utf8("authority"), encoder.encode(state)], LENDING_AMM), address(KAMINO_DEVNET.reserves.wsol.address)],
  // Its graduation is about 1,290 bytes with Aviary's devnet table, so it needs these besides.
  fixedAccounts: async () => [
    LENDING_AMM,
    address(KAMINO_DEVNET.reserves.wsol.address),
    address(KAMINO_DEVNET.reserves.wsol.collateralMint),
    TOKEN_PROGRAM_ADDRESS,
    TOKEN_2022_PROGRAM_ADDRESS,
    SYSTEM_PROGRAM,
    WSOL,
    await strategyPda(LENDING_AMM),
    await strategyPda(UBC),
  ],
};

const LOOKUP_TABLE_PROGRAM = address("AddressLookupTab1e1111111111111111111111111");

/**
 * Makes a frozen address lookup table holding `addresses`, paid for by `signer`, its authority until the freeze, as
 * `apps/terminal-api/scripts/lookup-table.ts` makes Aviary's: create, extend, freeze (the lookup table program's
 * instructions, a u32 tag and then the fields). The table's address.
 */
export async function makeLookupTable(rpc: Rpc, signer: KeyPairSigner, addresses: readonly Address[]): Promise<Address> {
  const recentSlot = await rpc.getSlot({ commitment: "finalized" }).send();
  const [table, bump] = await getProgramDerivedAddress({ programAddress: LOOKUP_TABLE_PROGRAM, seeds: [encoder.encode(signer.address), u64(recentSlot)] });
  const accounts = (writable: boolean): AccountMeta[] => [
    { address: table, role: AccountRole.WRITABLE },
    { address: signer.address, role: AccountRole.READONLY_SIGNER },
    ...(writable ? [{ address: signer.address, role: AccountRole.WRITABLE_SIGNER }, { address: SYSTEM_PROGRAM, role: AccountRole.READONLY }] : []),
  ];
  const withSigners = (ix: Instruction): Instruction => ({ ...ix, accounts: ix.accounts!.map((a) => (a.address === signer.address ? { ...a, signer } : a)) as AccountMeta[] });
  const create: Instruction = { programAddress: LOOKUP_TABLE_PROGRAM, accounts: accounts(true), data: concat([u32(0), u64(recentSlot), [bump]]) };
  const extend: Instruction = { programAddress: LOOKUP_TABLE_PROGRAM, accounts: accounts(true), data: concat([u32(2), u64(BigInt(addresses.length)), ...addresses.map((a) => encoder.encode(a))]) };
  const freeze: Instruction = { programAddress: LOOKUP_TABLE_PROGRAM, accounts: accounts(false), data: u32(1) };
  for (const ix of [create, extend, freeze]) await send(rpc, signer, [withSigners(ix)]);
  const held = await lookupTableAddresses(rpc, table);
  if (held.join() !== addresses.join()) throw new Error(`${table} does not hold what was sent`);
  return table;
}

/** `graduate`'s transaction: the caller's reward account, UBC's `graduate`, then the router's `register_existing_market` and both fee accounts. */
export async function graduateInstructions(
  signer: KeyPairSigner,
  { curve, token, quote, tokenVault, quoteVault }: LaunchAccounts,
  target: GraduationTarget = EXAMPLE_POOL_TARGET,
): Promise<{ instructions: Instruction[]; graduatedMarket: Address }> {
  const pda = (seeds: ReadonlyUint8Array[]) => seedPda(seeds, UBC);
  const seedAuthority = await pda([utf8("seed"), encoder.encode(curve)]);
  const rentPayer = await pda([utf8("rent"), encoder.encode(curve)]);
  const lpRecipient = await pda([utf8("lp"), encoder.encode(curve)]);
  const [tokenEscrow] = await findAssociatedTokenPda({ owner: seedAuthority, mint: token, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS });
  const [quoteEscrow] = await findAssociatedTokenPda({ owner: seedAuthority, mint: quote, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const [rewardAccount] = await findAssociatedTokenPda({ owner: signer.address, mint: quote, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  // The target's new market, the token first.
  const newState = await target.marketState(seedAuthority, token, quote);
  const newMarket = await marketPda(target.program, newState);
  const seeded = await target.seedAccounts(newState, token, quote, lpRecipient);
  const ro = (a: Address): AccountMeta => ({ address: a, role: AccountRole.READONLY });
  const w = (a: Address): AccountMeta => ({ address: a, role: AccountRole.WRITABLE });
  // The fixed trade accounts of a quote on the new market (the trader's may be placeholders), then what the target resolves.
  const probe = async (inputVault: Address, inputMint: Address, outputMint: Address, inputProgram: Address, outputProgram: Address, outputVault: Address) =>
    [newMarket, newState, signer.address, signer.address, signer.address, inputVault, inputMint, outputMint, inputProgram, outputProgram, ...(await target.resolved(newState, outputVault))].map(ro);
  const buyProbe = await probe(seeded.quoteVault, quote, token, TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS, seeded.tokenVault);
  const sellProbe = await probe(seeded.tokenVault, token, quote, TOKEN_2022_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS, seeded.quoteVault);
  const caller: AccountSignerMeta = { address: signer.address, role: AccountRole.WRITABLE_SIGNER, signer };
  const graduateIx: Instruction = {
    programAddress: UBC,
    // `max_rent_lamports`, then the counts of hook accounts (none), each probe's quote accounts, and
    // (since UBC 1.3) the accounts the target's `pipeline_market_info` reads after its state (none for either).
    data: concat([[0x2d, 0xeb, 0xe1, 0xb5, 0x11, 0xda, 0x40, 0x82], u64(50_000_000n), [0, buyProbe.length, sellProbe.length, 0]]),
    accounts: [
      caller,
      w(curve),
      w(token),
      ro(quote),
      w(tokenVault),
      w(quoteVault),
      ro(TOKEN_2022_PROGRAM_ADDRESS),
      ro(TOKEN_PROGRAM_ADDRESS),
      ro(seedAuthority),
      w(tokenEscrow),
      w(quoteEscrow),
      w(rentPayer),
      ro(lpRecipient),
      w(rewardAccount),
      ro(target.program),
      ro(await strategyPda(target.program)),
      w(newState),
      ro(ATA_PROGRAM),
      ro(SYSTEM_PROGRAM),
      // Since UBC 1.4, the router's record of the new market, which must not exist yet: a market
      // state recorded before could never be registered again.
      ro(newMarket),
      // The target's own seed accounts.
      ...seeded.accounts,
      ...buyProbe,
      ...sellProbe,
    ],
  };
  const register = withSigner(await registerExistingMarket({ payer: signer.address, strategyProgram: target.program, marketState: newState }), signer);
  const feeToken = withSigner(await initFeeAccount({ payer: signer.address, market: newMarket, mint: token, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS }), signer);
  const feeQuote = withSigner(await initFeeAccount({ payer: signer.address, market: newMarket, mint: quote, tokenProgram: TOKEN_PROGRAM_ADDRESS }), signer);
  return {
    instructions: [getCreateAssociatedTokenIdempotentInstruction({ payer: signer, ata: rewardAccount, owner: signer.address, mint: quote }), graduateIx, register, feeToken, feeQuote],
    graduatedMarket: newMarket,
  };
}

/** The demo's key, ~/.config/testing-pipeline/devnet/<name>.json. */
export async function demoKey(name = "launch-demo"): Promise<KeyPairSigner> {
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error("the key names a key file in ~/.config/testing-pipeline/devnet/, such as launch-demo");
  return createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(`${homedir()}/.config/testing-pipeline/devnet/${name}.json`, "utf8")) as number[]));
}

/** Quotes a buy of `lamports` on the curve, through its own `pipeline_quote`, for a check before sending. */
export async function quoteBuy(rpc: Rpc, payer: Address, market: Address, lamports: bigint): Promise<bigint> {
  const { view } = await readMarket(rpc, market);
  const trade = { mode: TradeMode.ExactIn, inputIndex: 1, outputIndex: 0, amount: lamports, trader: payer, extra: new Uint8Array() };
  const accounts = await resolveAccounts(rpc, view, trade, payer);
  return (await quoteStrategy(rpc, view, trade, accounts, payer)).quote.amountOut;
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      key: { type: "string", default: "launch-demo" },
      market: { type: "string" },
      sol: { type: "string", default: "0.01" },
      threshold: { type: "string", default: "0.05" },
      deadline: { type: "string", default: "0" },
      symbol: { type: "string", default: "AVLP" },
      target: { type: "string" },
      "seed-data": { type: "string" },
      "lookup-table": { type: "string" },
      "skip-preflight": { type: "boolean", default: false },
      tokens: { type: "string" },
    },
  });
  const rpcUrl = process.env.RPC_URL;
  if (!rpcUrl) throw new Error("RPC_URL is not set: run with the project's .env loaded.");
  const rpc = createSolanaRpc(rpcUrl);
  const signer = await demoKey(values.key);
  const lamports = (sol: string) => BigInt(Math.round(Number(sol) * LAMPORTS));
  const market = () => {
    if (!values.market) throw new Error("--market names the launch's market");
    return address(values.market);
  };
  const tables = () => values["lookup-table"]?.split(",").map((table) => address(table.trim()));
  switch (positionals[0]) {
    case "create": {
      // `--target <program> --seed-data <hex>` launches into another registered strategy; `graduate`
      // knows the example pool's, the tax AMM's, the buy wall AMM's and the lending AMM's accounts.
      if (Boolean(values.target) !== Boolean(values["seed-data"])) throw new Error("--target and --seed-data go together");
      const target = values.target ? { target: address(values.target), seedData: Uint8Array.from(Buffer.from(values["seed-data"]!, "hex")) } : {};
      const made = await createLaunch(rpc, signer, { thresholdLamports: lamports(values.threshold), deadlineSeconds: BigInt(values.deadline), symbol: values.symbol, ...target }, tables(), values["skip-preflight"]);
      console.log(JSON.stringify(made, null, 2));
      break;
    }
    case "buy":
      console.log(await buy(rpc, signer, market(), lamports(values.sol)));
      break;
    case "sell":
      if (!values.tokens) throw new Error("--tokens names how many base units of the token to sell");
      console.log(JSON.stringify(await sell(rpc, signer, market(), BigInt(values.tokens)), (_, v: unknown) => (typeof v === "bigint" ? v.toString() : v), 2));
      break;
    case "complete":
      console.log(await complete(rpc, signer, market()));
      break;
    case "graduate": {
      // The launch's target: the example pool, or with `--target` the tax AMM, the buy wall AMM or the lending AMM, the others this script knows.
      const targets = [EXAMPLE_POOL_TARGET, TAX_AMM_TARGET, BUY_WALL_TARGET, LENDING_TARGET];
      const target = values.target ? targets.find((t) => t.program === values.target) : EXAMPLE_POOL_TARGET;
      if (!target) throw new Error(`graduate knows the accounts of ${targets.map((t) => t.program).join(" and ")} only`);
      console.log(JSON.stringify(await graduate(rpc, signer, market(), target, tables()), null, 2));
      break;
    }
    case "lookup-table": {
      // A frozen table of the target's fixed graduation accounts, for `graduate --lookup-table` beside Aviary's.
      const target = [LENDING_TARGET].find((t) => t.program === values.target);
      if (!target?.fixedAccounts) throw new Error("lookup-table knows the lending AMM's fixed accounts only: pass --target with its address");
      console.log(JSON.stringify({ lookupTable: await makeLookupTable(rpc, signer, await target.fixedAccounts()) }, null, 2));
      break;
    }
    default:
      throw new Error("create, buy, sell, complete, graduate or lookup-table");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
