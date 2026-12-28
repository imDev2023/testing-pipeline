// The instructions demo/ubc-refunds.ts builds (#457) against Pipeline UBC 1.5's published layout, which
// keeps 1.4's (pipeline-ubc 9182bd2, README "Launching", "Refunds" and "Custom actions"; programs/bonding-curve/src/lib.rs,
// `InitMarket`, `FundCurve`, `CancelLaunch` and `Redeem`). Its devnet runs check the same against the
// program itself. `pnpm --filter terminal-e2e test`.
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AccountRole, generateKeyPairSigner, getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import { EXAMPLE_POOL, UBC, WSOL } from "../demo/ubc-launch.ts";
import { cancelInstruction, existingLaunchInstruction, fundInstruction, redeemInstruction } from "../demo/ubc-refunds.ts";

const some = async () => (await generateKeyPairSigner()).address;
const discriminator = (name: string) => [...createHash("sha256").update(`global:${name}`).digest().subarray(0, 8)];
const encode = (a: Address) => getAddressEncoder().encode(a);

describe("the UBC refund and cancel demo's instructions (UBC 1.5, as 1.4)", () => {
  it("launches an existing token at the curve its whole init data names, with its leftover recipient first", async () => {
    const creator = await generateKeyPairSigner();
    const mint = await some();
    const { instruction, initData, curve } = await existingLaunchInstruction(creator, mint, { thresholdLamports: 30_000_000n, deadlineSeconds: 60n });
    assert.equal(initData[0], 1, "Launch::ExistingMint");
    assert.deepEqual([...initData.subarray(1, 33)], [...encode(creator.address)]);
    const [expected] = await getProgramDerivedAddress({ programAddress: UBC, seeds: ["curve", encode(mint), encode(WSOL), createHash("sha256").update(initData).digest()] });
    assert.equal(curve, expected);
    const accounts = instruction.accounts!;
    const setup = accounts.slice(accounts.findIndex((a) => a.address === mint));
    assert.equal(setup.length, 9);
    assert.equal(setup[0]!.role, AccountRole.WRITABLE, "an existing mint does not sign");
    assert.equal(setup[7]!.address, EXAMPLE_POOL);
  });

  it("sends fund_curve, cancel_launch and redeem their accounts in the program's order", async () => {
    const signer = await generateKeyPairSigner();
    const [curve, token, tokenVault, quoteVault, mine, destination, program, quoteProgram] = await Promise.all(Array.from({ length: 8 }, some));
    const at = { curve: curve!, token: token!, quote: WSOL, tokenVault: tokenVault!, quoteVault: quoteVault! };

    const fund = fundInstruction(signer, at, { from: mine!, tokenProgram: program!, amount: 5n });
    assert.deepEqual([...fund.data!], [...discriminator("fund_curve"), 5, 0, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual(fund.accounts!.map((a) => a.address), [signer.address, curve, token, mine, tokenVault, program]);

    const cancel = cancelInstruction(signer, at, { destination: destination!, tokenProgram: program! });
    assert.deepEqual([...cancel.data!], discriminator("cancel_launch"));
    assert.deepEqual(cancel.accounts!.map((a) => a.address), [signer.address, curve, token, tokenVault, destination, program]);

    const redeem = redeemInstruction(signer, at, { from: mine!, destination: destination!, tokenProgram: program!, quoteProgram: quoteProgram!, amount: 7n });
    assert.deepEqual([...redeem.data!], [...discriminator("redeem"), 7, 0, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual(redeem.accounts!.map((a) => a.address), [signer.address, curve, token, WSOL, tokenVault, quoteVault, mine, destination, program, quoteProgram]);
  });
});
