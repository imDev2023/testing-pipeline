// Pipeline UBC launches that never graduate, on devnet, for Aviary's launch progress (#457;
// docs/spec/pipescope-launches.md): an existing token's launch cancelled before it opened, and curves
// whose refund is fixed by their first redemption. Beside ./ubc-launch.ts, whose launches and buys these
// are, every transaction built from UBC's published source at the version devnet runs (pipeline-ubc
// aa953c9, version 1.4, live since slot 534,732,388; README "Cancelling a launch that hasn't opened",
// "Refunds"). Aviary sends none of these: UBC's metadata is unreachable, so it has no forms for it.
//
//   node tests/terminal-e2e/demo/ubc-refunds.ts create-existing [--threshold 0.03] [--deadline 0]    # a new SPL token with its supply minted and its mint authority gone, launched and half funded
//   node tests/terminal-e2e/demo/ubc-refunds.ts cancel --market <address>    # as its leftover recipient
//   node tests/terminal-e2e/demo/ubc-refunds.ts create [--threshold 0.05] [--deadline 120] [--launch-fee-bps 3000] [--launch-fee-slots 100000] [--symbol AVREF]
//   node tests/terminal-e2e/demo/ubc-refunds.ts gift --market <address> --sol 0.002    # wrapped SOL into the curve's quote vault
//   node tests/terminal-e2e/demo/ubc-refunds.ts redeem --market <address> [--tokens <base units>]    # default every token the key holds
//   node tests/terminal-e2e/demo/ubc-refunds.ts claim-fees --market <address>    # as its fee recipient; takes what is not the refund's
//   node tests/terminal-e2e/demo/ubc-refunds.ts state --market <address>    # the curve's own record of its refund, and its quote vault
//
// The key and RPC_URL are ubc-launch.ts's.
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createMarket, marketPda, strategyPda } from "@pipeline-sol/sdk";
import { getCreateAccountInstruction, getTransferSolInstruction } from "@solana-program/system";
import {
  AuthorityType,
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getInitializeMint2Instruction,
  getMintSize,
  getMintToInstruction,
  getSetAuthorityInstruction,
  getSyncNativeInstruction,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { AccountRole, address, createSolanaRpc, generateKeyPairSigner, getAddressEncoder, getBase64Encoder, getProgramDerivedAddress, getU64Encoder, type AccountMeta, type AccountSignerMeta, type Address, type Instruction, type KeyPairSigner } from "@solana/kit";
import { ATA_PROGRAM, createLaunch, demoKey, EXAMPLE_POOL, launchTerms, readMarket, send, TOTAL_SUPPLY, UBC, withSigner, WSOL, type LaunchAccounts, type LaunchParams, type Rpc } from "./ubc-launch.ts";

const encoder = getAddressEncoder();
const u64 = (n: bigint) => getU64Encoder().encode(n);
const ro = (a: Address): AccountMeta => ({ address: a, role: AccountRole.READONLY });
const w = (a: Address): AccountMeta => ({ address: a, role: AccountRole.WRITABLE });
const signs = (signer: KeyPairSigner): AccountSignerMeta => ({ address: signer.address, role: AccountRole.READONLY_SIGNER, signer });
/** An Anchor instruction's first eight bytes, then its arguments. */
const call = (name: string, ...args: ArrayLike<number>[]) => Uint8Array.from([...createHash("sha256").update(`global:${name}`).digest().subarray(0, 8), ...args.flatMap((a) => Array.from(a))]);

/** The router's `create_market` that launches `mint`, an SPL token that exists, on UBC, `creator` its leftover recipient; its curve's address commits to the whole init data. */
export async function existingLaunchInstruction(creator: KeyPairSigner, mint: Address, { target = EXAMPLE_POOL, ...params }: Omit<LaunchParams, "symbol">) {
  // Launch::ExistingMint { leftover_recipient }, then the rest of `InitParams`.
  const initData = Uint8Array.from([1, ...encoder.encode(creator.address), ...launchTerms(creator.address, { target, ...params })]);
  const [curve] = await getProgramDerivedAddress({ programAddress: UBC, seeds: ["curve", encoder.encode(mint), encoder.encode(WSOL), createHash("sha256").update(initData).digest()] });
  const [tokenVault] = await findAssociatedTokenPda({ owner: curve, mint, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const [quoteVault] = await findAssociatedTokenPda({ owner: curve, mint: WSOL, tokenProgram: TOKEN_PROGRAM_ADDRESS });
  const strategyAccounts = [w(mint), ro(WSOL), w(tokenVault), w(quoteVault), ro(TOKEN_PROGRAM_ADDRESS), ro(TOKEN_PROGRAM_ADDRESS), ro(ATA_PROGRAM), ro(target), ro(await strategyPda(target))];
  const create = await createMarket({ creator: creator.address, strategyProgram: UBC, marketState: curve, initData, maxCreatorLamports: 100_000_000n, strategyAccounts });
  return { instruction: withSigner(create, creator), initData, curve, tokenVault, quoteVault, market: await marketPda(UBC, curve) };
}

/** `fund_curve`: deposits `amount` of an existing token into its curve, which opens once it holds the whole supply. */
export const fundInstruction = (funder: KeyPairSigner, at: LaunchAccounts, { from, tokenProgram, amount }: { from: Address; tokenProgram: Address; amount: bigint }): Instruction => ({
  programAddress: UBC,
  accounts: [signs(funder), w(at.curve), ro(at.token), w(from), w(at.tokenVault), ro(tokenProgram)],
  data: call("fund_curve", u64(amount)),
});

/** `cancel_launch` (since UBC 1.4): the leftover recipient takes every deposit of a launch that has not opened, and the curve is cancelled for good. */
export const cancelInstruction = (recipient: KeyPairSigner, at: LaunchAccounts, { destination, tokenProgram }: { destination: Address; tokenProgram: Address }): Instruction => ({
  programAddress: UBC,
  accounts: [signs(recipient), w(at.curve), ro(at.token), w(at.tokenVault), w(destination), ro(tokenProgram)],
  data: call("cancel_launch"),
});

/** `redeem`: hands `amount` tokens back to a refunding curve for its one rate, which the first redemption fixes. */
export const redeemInstruction = (
  holder: KeyPairSigner,
  at: LaunchAccounts,
  { from, destination, tokenProgram, quoteProgram, amount }: { from: Address; destination: Address; tokenProgram: Address; quoteProgram: Address; amount: bigint },
): Instruction => ({
  programAddress: UBC,
  accounts: [signs(holder), w(at.curve), ro(at.token), ro(at.quote), w(at.tokenVault), w(at.quoteVault), w(from), w(destination), ro(tokenProgram), ro(quoteProgram)],
  data: call("redeem", u64(amount)),
});

/** `claim_creator_fees`: pays the fee recipient its curve fees and, since 1.4, a curve's launch fees and gifts once its deadline has passed. */
const claimFeesInstruction = (recipient: KeyPairSigner, at: LaunchAccounts, destination: Address): Instruction => ({
  programAddress: UBC,
  accounts: [signs(recipient), w(at.curve), ro(at.quote), w(at.quoteVault), w(destination), ro(TOKEN_PROGRAM_ADDRESS)],
  data: call("claim_creator_fees"),
});

/** A launch's accounts, as its router market lists them. */
async function launchAccounts(rpc: Rpc, market: Address): Promise<LaunchAccounts> {
  const { view } = await readMarket(rpc, market);
  return { curve: view.marketState, token: view.mints[0]!, quote: view.mints[1]!, tokenVault: view.vaults[0]!, quoteVault: view.vaults[1]! };
}

const ataOf = async (owner: Address, mint: Address, tokenProgram: Address) => (await findAssociatedTokenPda({ owner, mint, tokenProgram }))[0];

/** Makes an SPL token with its whole supply in the signer's account and no authority, launches it, and deposits half of it, so it waits for the rest. */
export async function createExisting(rpc: Rpc, signer: KeyPairSigner, params: Omit<LaunchParams, "symbol">) {
  const mint = await generateKeyPairSigner();
  const space = BigInt(getMintSize());
  const mine = await ataOf(signer.address, mint.address, TOKEN_PROGRAM_ADDRESS);
  const token = await send(rpc, signer, [
    getCreateAccountInstruction({ payer: signer, newAccount: mint, lamports: await rpc.getMinimumBalanceForRentExemption(space).send(), space, programAddress: TOKEN_PROGRAM_ADDRESS }),
    getInitializeMint2Instruction({ mint: mint.address, decimals: 6, mintAuthority: signer.address, freezeAuthority: null }),
    getCreateAssociatedTokenIdempotentInstruction({ payer: signer, ata: mine, owner: signer.address, mint: mint.address }),
    getMintToInstruction({ mint: mint.address, token: mine, mintAuthority: signer, amount: TOTAL_SUPPLY }),
    getSetAuthorityInstruction({ owned: mint.address, owner: signer, authorityType: AuthorityType.MintTokens, newAuthority: null }),
  ]);
  const { instruction, curve, tokenVault, quoteVault, market } = await existingLaunchInstruction(signer, mint.address, params);
  const created = await send(rpc, signer, [instruction]);
  const at = { curve, token: mint.address, quote: WSOL, tokenVault, quoteVault };
  const funded = await send(rpc, signer, [fundInstruction(signer, at, { from: mine, tokenProgram: TOKEN_PROGRAM_ADDRESS, amount: TOTAL_SUPPLY / 2n })]);
  return { market, curve, mint: mint.address, signatures: { token, created, funded } };
}

/** Cancels an existing token's launch as its leftover recipient, its deposits going back to the signer's own account. */
export async function cancel(rpc: Rpc, signer: KeyPairSigner, market: Address): Promise<string> {
  const at = await launchAccounts(rpc, market);
  return send(rpc, signer, [cancelInstruction(signer, at, { destination: await ataOf(signer.address, at.token, TOKEN_PROGRAM_ADDRESS), tokenProgram: TOKEN_PROGRAM_ADDRESS })]);
}

/** Sends `lamports` of wrapped SOL to a curve's quote vault, as anyone can: a plain transfer, then a sync. */
export async function gift(rpc: Rpc, signer: KeyPairSigner, market: Address, lamports: bigint): Promise<string> {
  const { quoteVault } = await launchAccounts(rpc, market);
  return send(rpc, signer, [getTransferSolInstruction({ source: signer, destination: quoteVault, amount: lamports }), getSyncNativeInstruction({ account: quoteVault })]);
}

/** Redeems `tokens` of a new token's refunding launch, or every one the signer holds, for wrapped SOL; resolves with the signature and what it paid. */
export async function redeem(rpc: Rpc, signer: KeyPairSigner, market: Address, tokens?: bigint): Promise<{ signature: string; redeemed: bigint; paid: bigint }> {
  const at = await launchAccounts(rpc, market);
  const from = await ataOf(signer.address, at.token, TOKEN_2022_PROGRAM_ADDRESS);
  const destination = await ataOf(signer.address, at.quote, TOKEN_PROGRAM_ADDRESS);
  const balance = async (account: Address) => BigInt((await rpc.getTokenAccountBalance(account, { commitment: "confirmed" }).send().catch(() => null))?.value.amount ?? "0");
  const amount = tokens ?? (await balance(from));
  const before = await balance(destination);
  const signature = await send(rpc, signer, [
    getCreateAssociatedTokenIdempotentInstruction({ payer: signer, ata: destination, owner: signer.address, mint: at.quote }),
    redeemInstruction(signer, at, { from, destination, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS, quoteProgram: TOKEN_PROGRAM_ADDRESS, amount }),
  ]);
  return { signature, redeemed: amount, paid: (await balance(destination)) - before };
}

/** Claims a curve's fees as its fee recipient. */
export async function claimFees(rpc: Rpc, signer: KeyPairSigner, market: Address): Promise<string> {
  const at = await launchAccounts(rpc, market);
  const destination = await ataOf(signer.address, at.quote, TOKEN_PROGRAM_ADDRESS);
  return send(rpc, signer, [getCreateAssociatedTokenIdempotentInstruction({ payer: signer, ata: destination, owner: signer.address, mint: at.quote }), claimFeesInstruction(signer, at, destination)]);
}

/** What the curve's account says of its raise, fees and refund (`Curve`, at its offsets in pipeline-ubc aa953c9), and what its quote vault holds. */
export async function refundState(rpc: Rpc, market: Address) {
  const at = await launchAccounts(rpc, market);
  const { value } = await rpc.getMultipleAccounts([at.curve, at.quoteVault], { encoding: "base64", commitment: "confirmed" }).send();
  const [curve, vault] = value.map((a) => new Uint8Array(getBase64Encoder().encode(a!.data[0])));
  const view = new DataView(curve!.buffer, curve!.byteOffset);
  const after = 538 + view.getUint32(534, true);
  const at64 = (offset: number) => view.getBigUint64(offset, true);
  return {
    status: curve![8]!,
    sold: at64(306),
    raised: at64(314),
    creatorFees: at64(330),
    launchFees: at64(338),
    refund: { quote: at64(after + 162), tokens: at64(after + 170), redeemed: at64(after + 178) },
    quoteVault: new DataView(vault!.buffer, vault!.byteOffset).getBigUint64(64, true),
  };
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      key: { type: "string", default: "launch-demo" },
      market: { type: "string" },
      sol: { type: "string", default: "0.002" },
      threshold: { type: "string" },
      deadline: { type: "string" },
      symbol: { type: "string", default: "AVREF" },
      "launch-fee-bps": { type: "string", default: "3000" },
      "launch-fee-slots": { type: "string", default: "100000" },
      tokens: { type: "string" },
    },
  });
  const rpcUrl = process.env.RPC_URL;
  if (!rpcUrl) throw new Error("RPC_URL is not set: run with the project's .env loaded.");
  const rpc = createSolanaRpc(rpcUrl);
  const signer = await demoKey(values.key);
  const lamports = (sol: string) => BigInt(Math.round(Number(sol) * 1_000_000_000));
  const market = () => {
    if (!values.market) throw new Error("--market names the launch's market");
    return address(values.market);
  };
  const show = (value: unknown) => console.log(JSON.stringify(value, (_, v: unknown) => (typeof v === "bigint" ? v.toString() : v), 2));
  switch (positionals[0]) {
    case "create-existing":
      return show(await createExisting(rpc, signer, { thresholdLamports: lamports(values.threshold ?? "0.03"), deadlineSeconds: BigInt(values.deadline ?? "0") }));
    case "cancel":
      return show(await cancel(rpc, signer, market()));
    case "create":
      return show(
        await createLaunch(rpc, signer, {
          thresholdLamports: lamports(values.threshold ?? "0.05"),
          deadlineSeconds: BigInt(values.deadline ?? "120"),
          symbol: values.symbol,
          launchFee: { bps: Number(values["launch-fee-bps"]), slots: BigInt(values["launch-fee-slots"]) },
        }),
      );
    case "gift":
      return show(await gift(rpc, signer, market(), lamports(values.sol)));
    case "redeem":
      return show(await redeem(rpc, signer, market(), values.tokens ? BigInt(values.tokens) : undefined));
    case "claim-fees":
      return show(await claimFees(rpc, signer, market()));
    case "state":
      return show(await refundState(rpc, market()));
    default:
      throw new Error("create-existing, cancel, create, gift, redeem, claim-fees or state");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
