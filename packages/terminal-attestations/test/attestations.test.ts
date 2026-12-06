// Canary's attestations on the Solana Attestation Service's deployed bytes (fixtures/sas/sas.so,
// fetched from devnet and checked against its pin by scripts/fetch-sas.ts), in LiteSVM: the setup,
// the first write and each rewrite, who may write, a strategy upgrade, and the reader.
import { encodeAccount, getMarketCodec, PIPELINE_PROGRAM_ADDRESS } from "@pipeline-sol/sdk";
import {
  address,
  appendTransactionMessageInstructions,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressDecoder,
  getAddressEncoder,
  lamports,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { FailedTransactionMetadata, LiteSVM } from "litesvm";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { ATTESTATIONS, attestationAddress, attestationInstructions, decodeAttestation, encodeAttestation, refusalText, verifyAttestation, type AccountReader, type MarketAttestation } from "../src";
import { authorizeInstruction, setupInstructions } from "../src/setup";

const SAS_SO = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/sas/sas.so");
const UPGRADEABLE_LOADER = address("BPFLoaderUpgradeab1e11111111111111111111111");
const NOW = 1_765_000_000n;
const SOL = 1_000_000_000n;

let svm: LiteSVM;
let operator: KeyPairSigner;
let attester: KeyPairSigner;

async function send(payer: KeyPairSigner, instructions: Instruction[]) {
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(payer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: svm.latestBlockhash(), lastValidBlockHeight: 1_000_000n }, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
  const result = svm.sendTransaction(await signTransactionMessageWithSigners(message));
  svm.expireBlockhash();
  return result;
}

async function ok(payer: KeyPairSigner, instructions: Instruction[]) {
  const result = await send(payer, instructions);
  if (result instanceof FailedTransactionMetadata) throw new Error(`the transaction failed: ${result.err()}\n${result.meta().logs().join("\n")}`);
  return result;
}

const reader: AccountReader = async (a) => {
  const account = svm.getAccount(a);
  return account.exists ? { owner: account.programAddress, data: Uint8Array.from(account.data) } : null;
};

/** A strategy program with ProgramData holding `code`, and a Pipeline market of it. */
async function strategyWithMarket(code: Uint8Array): Promise<{ strategy: Address; market: Address; sha256: string }> {
  const strategy = (await generateKeyPairSigner()).address;
  const programData = (await generateKeyPairSigner()).address;
  const market = (await generateKeyPairSigner()).address;
  setProgram(strategy, programData, code, 400_000_000n);
  const any = (await generateKeyPairSigner()).address;
  svm.setAccount({
    address: market,
    programAddress: PIPELINE_PROGRAM_ADDRESS,
    executable: false,
    lamports: lamports(SOL),
    space: 0n,
    data: encodeAccount("Market", getMarketCodec(), {
      strategyProgram: strategy,
      marketState: any,
      mintCount: 2,
      mints: [any, any, any, any],
      vaults: [any, any, any, any],
      supportsExactOut: false,
      createdBy: any,
      createdAt: 0n,
      bump: 255,
      feeAuthorityBump: 255,
      feeMintIndex: 255,
    }),
  });
  return { strategy, market, sha256: await sha256Hex(code) };
}

function setProgram(strategy: Address, programData: Address, code: Uint8Array, slot: bigint) {
  const program = new Uint8Array(36);
  program[0] = 2;
  program.set(getAddressEncoder().encode(programData), 4);
  // Not executable here, or LiteSVM would load these few bytes as a program; the reader reads only the owner and the data.
  svm.setAccount({ address: strategy, programAddress: UPGRADEABLE_LOADER, executable: false, lamports: lamports(SOL), space: 0n, data: program });
  // Trailing zero bytes, as a ProgramData account sized for upgrades holds: the hash leaves them out.
  const data = new Uint8Array(45 + code.length + 64);
  data[0] = 3;
  new DataView(data.buffer).setBigUint64(4, slot, true);
  data.set(code, 45);
  svm.setAccount({ address: programData, programAddress: UPGRADEABLE_LOADER, executable: false, lamports: lamports(SOL), space: 0n, data });
}

const sha256Hex = async (bytes: Uint8Array) => Buffer.from(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))).toString("hex");

function results(market: Address, strategy: Address, sha256: string, over: Partial<MarketAttestation> = {}): MarketAttestation {
  return {
    market,
    strategy,
    strategyDeploySlot: 525_467_612n,
    strategySha256: sha256,
    routerDeploySlot: 526_051_785n,
    routerSha256: "97e6d7d25815764e6fdc23e8296651d13365e969b1571e84bb95324c2fe51aa9",
    slot: 530_200_000n,
    runAt: NOW - 60n,
    harness: "canary/0.5.2",
    results: [
      { check: "readable", outcome: "pass" },
      { check: "exit_sizes", outcome: "warn" },
      { check: "cost", outcome: "fail" },
      { check: "token_authorities", outcome: "not run" },
      { check: "custom_instructions", outcome: "noted" },
    ],
    couldNotSellBack: true,
    ...over,
  };
}

async function write(signer: KeyPairSigner, a: MarketAttestation) {
  const identity = (await setupInstructions(operator, [])).identity;
  const { address: at } = await attestationAddress(identity, a);
  const built = await attestationInstructions({ identity, signer, attestation: a, exists: svm.getAccount(at).exists, now: NOW });
  return { ...built, result: await send(signer, built.instructions) };
}

beforeEach(async () => {
  svm = new LiteSVM();
  svm.addProgramFromFile(ATTESTATIONS.program, SAS_SO);
  const clock = svm.getClock();
  clock.unixTimestamp = NOW;
  svm.setClock(clock);
  operator = await generateKeyPairSigner();
  attester = await generateKeyPairSigner();
  svm.airdrop(operator.address, lamports(10n * SOL));
  svm.airdrop(attester.address, lamports(10n * SOL));
  await ok(operator, (await setupInstructions(operator, [attester.address])).instructions);
});

describe("the attestation's data", () => {
  it("reads back exactly what was written, null router versions included", async () => {
    const { market, strategy, sha256 } = await strategyWithMarket(new Uint8Array([1, 2, 3]));
    const routerless = results(market, strategy, sha256, { routerDeploySlot: null, routerSha256: null, couldNotSellBack: false, results: [] });
    // A router whose hash was recorded without its slot, and the other way round.
    const slotless = results(market, strategy, sha256, { routerDeploySlot: null });
    const hashless = results(market, strategy, sha256, { routerSha256: null });
    for (const a of [results(market, strategy, sha256), routerless, slotless, hashless]) {
      expect(decodeAttestation(encodeAttestation(a))).toEqual(a);
    }
  });

  it("refuses an outcome Canary does not have", async () => {
    const { market, strategy, sha256 } = await strategyWithMarket(new Uint8Array([1]));
    expect(() => encodeAttestation(results(market, strategy, sha256, { results: [{ check: "readable", outcome: "maybe" as never }] }))).toThrow(/none of/);
  });
});

describe("writing an attestation", () => {
  it("creates it the first time, at the address the market and the version give, paid by the attester", async () => {
    const { market, strategy, sha256 } = await strategyWithMarket(new Uint8Array([7, 7, 7]));
    const before = svm.getBalance(attester.address)!;
    const { address: at, instructions, result } = await write(attester, results(market, strategy, sha256));
    expect(result).not.toBeInstanceOf(FailedTransactionMetadata);
    expect(instructions).toHaveLength(1);
    const account = svm.getAccount(at);
    expect(account.exists && account.programAddress).toBe(ATTESTATIONS.program);
    const rent = account.exists ? account.lamports : 0n;
    expect(before - svm.getBalance(attester.address)!).toBe(rent + 5_000n);
  });

  it("rewrites it after a later run in one transaction, closing and creating, and the rewrite costs only the fee", async () => {
    const { market, strategy, sha256 } = await strategyWithMarket(new Uint8Array([7, 7, 7]));
    await write(attester, results(market, strategy, sha256));
    const before = svm.getBalance(attester.address)!;
    const later = results(market, strategy, sha256, { slot: 530_300_000n, runAt: NOW, couldNotSellBack: false });
    later.results = later.results.map((r) => ({ ...r, outcome: "pass" }));
    const { address: at, instructions, result } = await write(attester, later);
    expect(result).not.toBeInstanceOf(FailedTransactionMetadata);
    expect(instructions).toHaveLength(2);
    expect(before - svm.getBalance(attester.address)!).toBe(5_000n);
    const verified = await verifyAttestation(reader, { authority: operator.address, market, now: NOW });
    expect(verified.address).toBe(at);
    expect(verified.attestation).toEqual(later);
  });

  it("moves only the difference in rent when a rewrite holds more or fewer checks", async () => {
    const { market, strategy, sha256 } = await strategyWithMarket(new Uint8Array([7, 7, 7]));
    const { address: at } = await write(attester, results(market, strategy, sha256));
    const rentOf = () => {
      const account = svm.getAccount(at);
      return account.exists ? account.lamports : 0n;
    };
    const [rent, before] = [rentOf(), svm.getBalance(attester.address)!];
    await write(attester, results(market, strategy, sha256, { results: [{ check: "readable", outcome: "fail" }] }));
    expect(rentOf()).toBeLessThan(rent);
    expect(before - svm.getBalance(attester.address)!).toBe(5_000n + rentOf() - rent);
  });

  it("refuses a signer the credential does not authorize, and the operator can authorize another", async () => {
    const { market, strategy, sha256 } = await strategyWithMarket(new Uint8Array([9]));
    const stranger = await generateKeyPairSigner();
    svm.airdrop(stranger.address, lamports(SOL));
    const { address: at, result } = await write(stranger, results(market, strategy, sha256));
    expect(result).toBeInstanceOf(FailedTransactionMetadata);
    expect(svm.getAccount(at).exists).toBe(false);

    await ok(operator, [await authorizeInstruction(operator, [stranger.address])]);
    expect((await write(stranger, results(market, strategy, sha256))).result).not.toBeInstanceOf(FailedTransactionMetadata);
    // The attester, no longer authorized, can neither write nor close what the new signer wrote.
    expect((await write(attester, results(market, strategy, sha256))).result).toBeInstanceOf(FailedTransactionMetadata);
  });

  it("refuses a run whose attestation would already have expired", async () => {
    const { market, strategy, sha256 } = await strategyWithMarket(new Uint8Array([9]));
    await expect(write(attester, results(market, strategy, sha256, { runAt: NOW - BigInt(ATTESTATIONS.validitySeconds) }))).rejects.toThrow(/older than/);
  });

  it("gives a strategy upgrade a new attestation and leaves the old one saying which version it covered", async () => {
    const { market, strategy, sha256 } = await strategyWithMarket(new Uint8Array([1, 1]));
    const old = results(market, strategy, sha256);
    const { address: oldAt } = await write(attester, old);
    // The upgrade: new code in the strategy's ProgramData.
    const upgraded = new Uint8Array([2, 2, 2]);
    const programData = programDataOf(svm.getAccount(strategy));
    setProgram(strategy, programData, upgraded, 530_250_000n);
    const newSha = await sha256Hex(upgraded);
    const fresh = results(market, strategy, newSha, { strategyDeploySlot: 530_250_000n });
    const { address: newAt, instructions } = await write(attester, fresh);
    expect(instructions).toHaveLength(1);
    expect(newAt).not.toBe(oldAt);

    const current = await verifyAttestation(reader, { authority: operator.address, market, now: NOW });
    expect(current).toMatchObject({ verified: true, current: true, address: newAt, attestation: fresh });
    const before = await verifyAttestation(reader, { authority: operator.address, market, strategySha256: sha256, now: NOW });
    expect(before).toMatchObject({ verified: true, current: false, address: oldAt, attestation: old });
    expect(before.attestation?.strategyDeploySlot).toBe(525_467_612n);
  });
});

/** The ProgramData address a program account names. */
function programDataOf(account: ReturnType<LiteSVM["getAccount"]>): Address {
  if (!account.exists) throw new Error("no program");
  return getAddressDecoder().decode(Uint8Array.from(account.data.slice(4, 36)));
}

describe("verifying an attestation from the chain alone", () => {
  it("verifies a written attestation, with its signer, expiry and outcomes", async () => {
    const { market, strategy, sha256 } = await strategyWithMarket(new Uint8Array([4, 5, 6]));
    const a = results(market, strategy, sha256);
    await write(attester, a);
    const verified = await verifyAttestation(reader, { authority: operator.address, market, now: NOW });
    expect(verified).toMatchObject({ verified: true, problems: [], strategy, strategySha256: sha256, current: true, signer: attester.address, expired: false, attestation: a });
    expect(verified.expiry).toBe(a.runAt + BigInt(ATTESTATIONS.validitySeconds));
    // Past its expiry it still verifies, and says it expired.
    expect(await verifyAttestation(reader, { authority: operator.address, market, now: verified.expiry! })).toMatchObject({ verified: true, expired: true });
  });

  it("finds nothing for a market never attested, and nothing under another operator's credential", async () => {
    const { market, strategy, sha256 } = await strategyWithMarket(new Uint8Array([4]));
    expect((await verifyAttestation(reader, { authority: operator.address, market, now: NOW })).problems).toEqual([expect.stringMatching(/no attestation exists/)]);
    await write(attester, results(market, strategy, sha256));
    const other = await generateKeyPairSigner();
    expect((await verifyAttestation(reader, { authority: other.address, market, now: NOW })).problems).toEqual([expect.stringMatching(/credential .* does not exist/)]);
  });

  it("stops verifying an attestation once the operator removes its signer", async () => {
    const { market, strategy, sha256 } = await strategyWithMarket(new Uint8Array([4]));
    await write(attester, results(market, strategy, sha256));
    await ok(operator, [await authorizeInstruction(operator, [])]);
    const verified = await verifyAttestation(reader, { authority: operator.address, market, now: NOW });
    expect(verified.verified).toBe(false);
    expect(verified.problems).toEqual([expect.stringMatching(/not an authorized signer/)]);
  });

  it("refuses an account that is not a Pipeline market", async () => {
    expect((await verifyAttestation(reader, { authority: operator.address, market: attester.address, now: NOW })).problems).toEqual([expect.stringMatching(/not a Pipeline market/)]);
  });
});

describe("an RPC's refusal", () => {
  it("says its cause and the last log lines, not only that the simulation failed", () => {
    const refused = Object.assign(new Error("Transaction simulation failed", { cause: new Error("Transaction results in an account (1) with insufficient funds for rent") }), {
      context: { logs: ["Program 22zo invoke [1]", "Program 11111111111111111111111111111111 invoke [2]", "Transfer: insufficient lamports 1100000, need 5609760"] },
    });
    expect(refusalText(refused)).toBe(
      "Transaction simulation failed; Transaction results in an account (1) with insufficient funds for rent; logs: Program 11111111111111111111111111111111 invoke [2] | Transfer: insufficient lamports 1100000, need 5609760",
    );
    expect(refusalText("no answer")).toBe("no answer");
  });
});
