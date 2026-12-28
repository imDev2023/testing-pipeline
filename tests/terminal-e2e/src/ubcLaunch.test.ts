// The UBC launch demo's instructions (demo/ubc-launch.ts, #412, #456, #471) against Pipeline UBC 1.5's
// published layout (pipeline-ubc 9182bd2, README "Launching" and "Graduating"; programs/bonding-curve/src/lib.rs,
// `InitMarket` and `Graduate`, unchanged since 1.4), which devnet runs since slot 537,795,951. The demo's devnet and local runs
// check the same against the program itself. `pnpm --filter terminal-e2e test`.
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { marketPda, strategyPda } from "@pipeline-sol/sdk";
import { AccountRole, address, generateKeyPairSigner, getAddressEncoder, getProgramDerivedAddress, type Address } from "@solana/kit";
import { BUY_WALL_TARGET, curveFields, EXAMPLE_POOL, EXAMPLE_POOL_TARGET, graduateInstructions, launchInstruction, LENDING_TARGET, TAX_AMM_TARGET, UBC } from "../demo/ubc-launch.ts";

describe("the UBC launch demo's instructions (UBC 1.5, as 1.4)", () => {
  it("passes the graduation target and its router registration as the launch's last two setup accounts, read-only", async () => {
    const creator = await generateKeyPairSigner();
    const mint = await generateKeyPairSigner();
    const { instruction } = await launchInstruction(creator, mint, { thresholdLamports: 50_000_000n, deadlineSeconds: 0n, symbol: "AVLP" });
    const accounts = instruction.accounts!;
    // The curve's setup accounts follow the router's own: they start at the mint, which signs.
    const setup = accounts.slice(accounts.findIndex((a) => a.address === mint.address));
    assert.equal(setup.length, 9, "UBC's InitMarket lists nine setup accounts after the router's four");
    assert.deepEqual(
      setup.slice(7).map((a) => [a.address, a.role]),
      [
        [EXAMPLE_POOL, AccountRole.READONLY],
        [await strategyPda(EXAMPLE_POOL), AccountRole.READONLY],
      ],
    );
  });

  it("launches into another registered strategy with its own seed data, for its pipeline_check_seed (#409)", async () => {
    const creator = await generateKeyPairSigner();
    const mint = await generateKeyPairSigner();
    const target = address("J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t");
    const seedData = Uint8Array.from({ length: 224 }, (_, i) => i);
    const { instruction } = await launchInstruction(creator, mint, { thresholdLamports: 50_000_000n, deadlineSeconds: 0n, symbol: "AVLP", target, seedData });
    const accounts = instruction.accounts!;
    const setup = accounts.slice(accounts.findIndex((a) => a.address === mint.address));
    assert.deepEqual(
      setup.slice(7).map((a) => [a.address, a.role]),
      [
        [target, AccountRole.READONLY],
        [await strategyPda(target), AccountRole.READONLY],
      ],
    );
    // UBC's InitParams name the target, then its seed data: a u32 length, then the bytes.
    const data = Buffer.from(instruction.data!);
    const at = data.indexOf(Buffer.from(getAddressEncoder().encode(target)));
    assert.ok(at > 0, "the target is in the launch's InitParams");
    assert.equal(data.readUInt32LE(at + 32), seedData.length);
    assert.deepEqual([...data.subarray(at + 36, at + 36 + seedData.length)], [...seedData]);
  });

  it("sends graduate's five arguments, the hook, probe and market-info counts accounting for every account after the 20 fixed and the example pool's 3 seed accounts", async () => {
    const caller = await generateKeyPairSigner();
    const mint = await generateKeyPairSigner();
    const { curve } = await launchInstruction(caller, mint, { thresholdLamports: 30_000_000n, deadlineSeconds: 0n, symbol: "AVLP" });
    const { instructions } = await graduateInstructions(caller, {
      curve,
      token: mint.address,
      quote: address("So11111111111111111111111111111111111111112"),
      tokenVault: (await generateKeyPairSigner()).address,
      quoteVault: (await generateKeyPairSigner()).address,
    });
    const graduate = instructions.find((ix) => ix.programAddress === UBC)!;
    const data = graduate.data!;
    // Anchor's discriminator, then `max_rent_lamports: u64`, `hook_accounts`, `buy_quote_accounts`,
    // `sell_quote_accounts` and, since 1.3, `market_info_accounts`, each a u8.
    assert.equal(data.length, 8 + 8 + 4);
    const [hooks, buys, sells, infos] = [data[16]!, data[17]!, data[18]!, data[19]!];
    assert.equal(hooks, 0, "the demo's token has no transfer hook");
    assert.equal(infos, 0, "the example pool's market info reads only its state");
    assert.equal(graduate.accounts!.length, 20 + 3 + buys + sells + infos);
  });

  for (const target of [EXAMPLE_POOL_TARGET, TAX_AMM_TARGET, BUY_WALL_TARGET, LENDING_TARGET]) {
    it(`passes graduate the router's record of the new market, read-only, between the system program and the seed accounts of ${target.program} (#456)`, async () => {
      const caller = await generateKeyPairSigner();
      const mint = await generateKeyPairSigner();
      const { curve } = await launchInstruction(caller, mint, { thresholdLamports: 30_000_000n, deadlineSeconds: 0n, symbol: "AVLP" });
      const quote = address("So11111111111111111111111111111111111111112");
      const { instructions, graduatedMarket } = await graduateInstructions(
        caller,
        { curve, token: mint.address, quote, tokenVault: (await generateKeyPairSigner()).address, quoteVault: (await generateKeyPairSigner()).address },
        target,
      );
      const accounts = instructions.find((ix) => ix.programAddress === UBC)!.accounts!;
      const newState = accounts[16]!.address;
      // UBC 1.4's `Graduate` ends with `system_program`, then `new_market_record`: the router's
      // `["market", target, new market state]`, refused with `WrongAccount` (6002) when it is anything else.
      assert.equal(accounts[18]!.address, "11111111111111111111111111111111");
      assert.deepEqual([accounts[19]!.address, accounts[19]!.role], [await marketPda(target.program, newState), AccountRole.READONLY]);
      assert.equal(graduatedMarket, accounts[19]!.address);
      const encode = (a: Address) => getAddressEncoder().encode(a);
      const [seeder] = await getProgramDerivedAddress({ programAddress: UBC, seeds: ["seed", encode(curve)] });
      const [lpRecipient] = await getProgramDerivedAddress({ programAddress: UBC, seeds: ["lp", encode(curve)] });
      assert.equal(newState, await target.marketState(seeder, mint.address, quote));
      const seeded = await target.seedAccounts(newState, mint.address, quote, lpRecipient);
      assert.deepEqual(accounts.slice(20, 20 + seeded.accounts.length), seeded.accounts);
    });
  }
});

describe("the UBC launch demo's reading of a curve account (UBC 1.5, #471)", () => {
  const recorded = (file: string, market: string) => {
    const fixtures = JSON.parse(readFileSync(new URL(`../../../packages/terminal-indexer/test/fixtures/${file}.json`, import.meta.url), "utf8")) as { markets: Record<string, { data: string }> };
    return Uint8Array.from(Buffer.from(fixtures.markets[market]!.data, "base64"));
  };

  it("takes 1.5's layout from its prefix, every field one byte past 1.4's, as devnet's curve records them", () => {
    // Refunding since its first redemption, which fixed 0.0792 SOL over every token it sold.
    const curve = curveFields(recorded("launch-states-1.5", "3gsnv1uZhdqwn6m9EAPrx7TujdBNaNFQTQVNoLv5kgGb"));
    assert.deepEqual(curve, {
      layout: "1.5",
      status: 4,
      threshold: 200_000_000n,
      sold: 487_537_688_442_210n,
      raised: 79_200_000n,
      creatorFees: curve.creatorFees,
      launchFees: curve.launchFees,
      graduatedMarketState: "11111111111111111111111111111111",
      refund: { quote: 79_200_000n, tokens: 487_537_688_442_210n, redeemed: 487_537_688_442_210n },
    });
  });

  it("reads the market state a 1.5 curve graduated into, after its seed data", () => {
    // Graduated on 27 Dec 2026 into the market 7GbcHk6w..., whose state the router's address is derived from.
    const curve = curveFields(recorded("launch-states-1.5", "BKhpjME9LjvexgwNg3BQj3HRxGrxBCDBrJd3ZYTrtpxR"));
    assert.equal(curve.status, 3);
    assert.match(curve.graduatedMarketState, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    assert.notEqual(curve.graduatedMarketState, "11111111111111111111111111111111");
  });

  it("still reads 1.4's layout, which 1.5 refuses, at its own offsets", () => {
    const curve = curveFields(recorded("launch-states", "89abfmksRM6SGH58Ffp2CJTQgMgFRyeRY53KHQduXpHS"));
    assert.equal(curve.layout, "1.4");
    assert.deepEqual([curve.status, curve.threshold, curve.raised], [4, 200_000_000n, 79_200_000n]);
  });

  it("refuses an account of neither layout, rather than reading a guess", () => {
    const data = recorded("launch-states-1.5", "3gsnv1uZhdqwn6m9EAPrx7TujdBNaNFQTQVNoLv5kgGb");
    data[8] = 2;
    assert.throws(() => curveFields(data), /not a Pipeline UBC curve this script knows/);
  });
});
