// The buy wall AMM's panel on the market page (docs/spec/pool4-for-solana.md, Aviary's panel; #57):
// everything the spec lists, per market, read from the market state at one slot through the API's
// one-slot read, never from vault balances; registered for the buy wall AMM's program only.
import { renderToStaticMarkup } from "react-dom/server";
import type { MarketRead } from "terminal-api/contract";
import { describe, expect, it } from "vitest";
import { getMarketStateDecoder, getMarketStateEncoder } from "buy-wall-amm-scripts/client/accounts/marketState.ts";
import { readBuyWallState, rewardBudgetLeft } from "terminal-api/products/buy-wall";
import { BuyWallPanelBody } from "@/products/buyWall/BuyWallPanel";
import { PRODUCT_PANELS } from "@/products/registry";
import { buyWallReadAccounts } from "@/products/buyWall/useBuyWallRead";
import { ATA_TAKER, BUY_WALL, DEMO, DEMO_TIME, demoMarket, demoRead, readAt, STAKER_B, STAKER_B_ATA, STAKING, stakingMarket, stakingRead, statePrice, withStatePrices } from "./fixtures/buyWall";
import { withContainedMint } from "./fixtures/buyWall";

/** The panel's text, its tags dropped and its spaces folded. */
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/\s+/g, " ").replace(/ ([,.;:])/g, "$1");
const render = (read: MarketRead = demoRead) => textOf(renderToStaticMarkup(<BuyWallPanelBody market={demoMarket} read={read} wallet={null} />));
/** The staking demo market's panel for the connected `wallet`, from a read made for `viewer`. */
const renderStaking = (viewer: "a" | "b" | null, wallet: string | null = viewer === "b" ? STAKER_B : null) => {
  const html = renderToStaticMarkup(<BuyWallPanelBody market={stakingMarket} read={stakingRead(viewer)} wallet={wallet} />);
  return textOf(html.slice(html.indexOf(">Staking<")));
};

/** The staking part of the staking demo market's panel from `read`, no wallet connected. */
const renderStakingRead = (read: MarketRead) => {
  const html = renderToStaticMarkup(<BuyWallPanelBody market={stakingMarket} read={read} wallet={null} />);
  return textOf(html.slice(html.indexOf(">Staking<")));
};
/** `read` with its stake pool's account missing, as before the pool opened. */
const withoutPool = <R extends MarketRead>(read: R): R => ({ ...read, accounts: read.accounts.map((a, i) => (i === 3 ? { ...a, exists: false, owner: null, lamports: null, executable: null, size: null, data: null } : a)) });
/** `read` with some of its market state's fields replaced, through the generated client. */
function withState<R extends MarketRead>(read: R, fields: { rewardsRecipient?: string; capDecayPerDay?: bigint; rewardsOwed?: bigint; retiredRewardable?: bigint; capFallUnmatched?: bigint }): R {
  const decoded = getMarketStateDecoder().decode(Buffer.from(read.accounts[0]!.data!, "base64"));
  const u64 = (value: bigint) => Uint8Array.from({ length: 8 }, (_, i) => Number((value >> BigInt(8 * i)) & 0xffn));
  const { rewardsRecipient, ...amounts } = fields;
  const encoded = getMarketStateEncoder().encode({ ...decoded, ...(rewardsRecipient ? { rewardsRecipient: rewardsRecipient as typeof decoded.rewardsRecipient } : {}), ...Object.fromEntries(Object.entries(amounts).map(([k, v]) => [k, u64(v)])) });
  return { ...read, accounts: [{ ...read.accounts[0]!, data: Buffer.from(encoded).toString("base64") }, ...read.accounts.slice(1)] };
}

describe("the buy wall AMM's panel", () => {
  it("is registered for the buy wall AMM's program, with its panel and its forms", () => {
    expect(PRODUCT_PANELS[BUY_WALL]?.Panel).toBeDefined();
    expect(PRODUCT_PANELS[BUY_WALL]?.Forms).toBeDefined();
  });

  it("says where it read the market, and credits IMD's Pool4 design", () => {
    expect(render()).toContain(`Read from the market's state at slot ${DEMO.slot.toLocaleString("en-US")}`);
    expect(render()).toContain("a port of IMD's Pool4 design");
  });

  it("shows the price, the wall's top, its SOL and what it has bought since placed, and its floor", () => {
    const text = render();
    // Which price it is (#243): the curve's now, where a quote starts, unlike the head's last trade.
    expect(text).toContain("Price now 0.0₅8903 SOL per token at this slot, where the next trade starts; a quote moves along the curve from here for its size");
    expect(text).toContain("Wall's top 0.0₅8903 SOL the highest price the placed wall buys at, set when it was placed");
    expect(text).toContain("In the wall 1.782 SOL");
    expect(text).toContain("Bought since placed 0 9qTA...mbd7, for 0 SOL");
    expect(text).toContain("Wall's floor 0.0₅8903 SOL a limit for the next placement, not the placed wall: the wall is placed again no higher than this floor, nor than the lowest price since its last placement, 0.0₅8903 SOL; the floor rises about 4% a day toward the price");
    expect(text).toContain("Idle SOL 0 SOL waiting to be placed as the wall");
  });

  it("says why the floor can stand above the wall's top: it has risen since the wall was placed (#250)", () => {
    // Devnet's demo market on 2026-11-29 (slot 527,423,409): the wall placed at the lowest close since
    // the placement before, 0.0₅8903, and the floor crawled up since to 0.0₅8949, toward the reference.
    const top = statePrice(demoRead, "wallTop");
    const read = withStatePrices(demoRead, { floor: (top * 1_002_600n) / 1_000_000n, lowSincePlacement: top });
    const text = render(read);
    expect(text).toContain("Wall's top 0.0₅8903 SOL the highest price the placed wall buys at, set when it was placed");
    expect(text).toContain(
      "Wall's floor 0.0₅8949 SOL a limit for the next placement, not the placed wall: the wall is placed again no higher than this floor, nor than the lowest price since its last placement, 0.0₅8903 SOL; the floor rises about 4% a day toward the price, and has risen above the wall's top since the wall was placed",
    );
    expect(text).not.toContain("the wall is placed no higher;");
  });

  it("says the first placement, never 'again', on a market whose wall was never placed (code review)", () => {
    const data = Buffer.from(demoRead.accounts[0]!.data!, "base64");
    // No wall: its liquidity (u128 at 415) is 0.
    data.fill(0, 415, 431);
    const text = render({ ...demoRead, accounts: [{ ...demoRead.accounts[0]!, data: data.toString("base64") }, ...demoRead.accounts.slice(1)] });
    expect(text).toContain("Buy wall Not placed yet");
    expect(text).toContain("Wall's floor 0.0₅8903 SOL a limit for the first placement: the wall is placed no higher than this floor, nor than the lowest price since the seed, 0.0₅8903 SOL; the floor rises about 4% a day toward the price");
    expect(text).not.toContain("placed again");
  });

  it("writes every amount and price of SOL with SOL's mark, as the rest of the page does (#243)", () => {
    const html = renderToStaticMarkup(<BuyWallPanelBody market={demoMarket} read={demoRead} wallet={null} />);
    const wall = html.slice(html.indexOf("Price and the buy wall"), html.indexOf("Inventory cap"));
    // Price now, the wall's top, in the wall, bought for, the floor with the lowest price since the placement, and idle SOL.
    expect(wall.match(/title="So11111111111111111111111111111111111111112"/g)).toHaveLength(7);
  });

  it("shows the cap against what the curve holds, the cap floor, the cap decay and the allowance built up", () => {
    const text = render();
    expect(text).toContain("Inventory cap 864,300 9qTA...mbd7");
    expect(text).toContain("The curve holds 864,300 9qTA...mbd7, 100% of the cap");
    expect(text).toContain("Cap floor 200,000 9qTA...mbd7, 20% of the 1M seeded");
    expect(text).toContain("Cap decay 200,000 9qTA...mbd7 a day, 20% of the seeded");
    expect(text).toContain("Allowance built up 51,480 9qTA...mbd7");
  });

  it("shows the allowance as it has built up by the chain's clock, read at the same slot, at most one day's", () => {
    expect(render(readAt(DEMO_TIME + 3_600n))).toContain("Allowance built up 59,810 9qTA...mbd7");
    expect(render(readAt(DEMO_TIME + 864_000n))).toContain("Allowance built up 200,000 9qTA...mbd7, a full day's");
  });

  it("shows retired tokens, rewards owed and the tokens burned as a share of the supply", () => {
    const text = render();
    expect(text).toContain("Retired 0 9qTA...mbd7");
    expect(text).toContain("Rewards owed 0 9qTA...mbd7");
    expect(text).toContain("Burned 175,400 9qTA...mbd7, 13.5% of the supply before these burns");
  });

  it("shows the fee and its whole split, each fee ledger, and that the designer share has no wallet yet", () => {
    const text = render();
    expect(text).toContain("Fee 1% of each swap, in SOL");
    expect(text).toContain("Designer share 10% of the fee (0.1% of each swap), for IMD and Adam");
    expect(text).toContain("Suite share 10% of the fee (0.1% of each swap)");
    expect(text).toContain("The market's part 80% of the fee: 50% to the buy wall (0.4% of each swap) and 50% to the fee recipient (0.4% of each swap)");
    expect(text).toContain("Owed to the fee recipient 0 SOL");
    expect(text).toContain("Owed to the designer share 0.01251 SOL No wallet yet: it waits in the market until the program names one");
    expect(text).toContain("Owed to the suite share 0 SOL");
  });

  it("shows the parameters and both recipients", () => {
    const text = render();
    expect(text).toContain("Reward share 15% of the trimmed tokens the cap's fall matched");
    expect(text).toContain("Seeded 1M 9qTA...mbd7 by 9rYt...ywCt on 20 Nov 2026, 04:13 UTC");
    expect(text).toContain("Fee recipient 4Q3D...bUzu");
    expect(text).toContain("Rewards recipient 7GDw...ibjd");
  });

  it("says when the read cannot be decoded: no buy wall market state, or no clock", () => {
    const broken = { ...demoRead, accounts: [{ ...demoRead.accounts[0]!, data: Buffer.alloc(1024).toString("base64") }, ...demoRead.accounts.slice(1)] };
    expect(render(broken)).toContain("Aviary could not read this market as a buy wall market");
    expect(render({ ...demoRead, accounts: demoRead.accounts.slice(0, 2) })).toContain("could not read this market as a buy wall market");
  });

  it("shows the stake pool for a market that streams to stakers, brought up to the clock read at the same slot (#327)", () => {
    const text = renderStaking("b");
    expect(text).toContain("Reward share goes to Stakers, through the market's stake pool HdNV...GvrC, for good: no key signs for it");
    expect(text).toContain("Staked 3,000 zBXv...59TG in 1 position");
    expect(text).toContain("Left to stream 217.6 zBXv...59TG until 15 Dec 2026, 04:08 UTC");
    expect(text).toContain("Rate now 31.42 zBXv...59TG a day");
    expect(text).toContain("Streamed in 220 zBXv...59TG since staking opened");
    expect(text).toContain("Claimed by stakers 0.009544 zBXv...59TG");
  });

  it("shows the connected wallet's stake and what it can claim now, as Claim would pay it at the read's clock", () => {
    const text = renderStaking("b");
    expect(text).toContain("Your stake 3,000 zBXv...59TG");
    expect(text).toContain("You can claim now 2.393 zBXv...59TG brought up to the chain's clock at this slot, as Claim would pay it");
    expect(text).not.toContain("You can claim now 0 ");
    // A wallet with no position, one not yet read, and none connected.
    expect(renderStaking("a", "FzCqktFJ7JR7uHohemEHFNt3Rxb24ofvcTh83Pj8Z4Mh")).toContain("Your stake None: your wallet has nothing staked here");
    expect(renderStaking("a", STAKER_B)).toContain("Your stake Reading your wallet's stake…");
    expect(renderStaking(null)).toContain("Your stake Connect a wallet to see your stake and what it can claim");
  });

  it("reads the viewer's associated token account for the token with the rest, at the same slot (#363)", async () => {
    const pool = stakingRead(null).accounts[3]!.address;
    expect(await buyWallReadAccounts(stakingMarket, null)).toEqual([STAKING.token_mint.address, "SysvarC1ock11111111111111111111111111111111", pool]);
    expect(await buyWallReadAccounts(stakingMarket, STAKER_B)).toEqual([STAKING.token_mint.address, "SysvarC1ock11111111111111111111111111111111", pool, STAKING.position_b.address, STAKER_B_ATA]);
  });

  it("tells a staker whose associated token account belongs to another wallet that Claim cannot pay it, and where to claim instead (R2-02 of #326, #363)", () => {
    const html = renderToStaticMarkup(<BuyWallPanelBody market={stakingMarket} read={stakingRead("b", { ataOwner: ATA_TAKER })} wallet={STAKER_B} />);
    const text = textOf(html.slice(html.indexOf(">Staking<")));
    expect(text).toContain(
      "Your stake 3,000 zBXv...59TG your associated token account for the token, 9j2P...GMRp, belongs to another wallet, 9YFm...6XWy, so the program will not pay into it: claim or unstake into another account of the token you own, under Actions",
    );
    expect(renderStaking("b")).not.toContain("belongs to another wallet");
  });

  it("says stake, claim and unstake are under Actions, with no lockup", () => {
    const html = renderToStaticMarkup(<BuyWallPanelBody market={stakingMarket} read={stakingRead(null)} wallet={null} />);
    expect(textOf(html)).toContain("Each arrival streams to stakers over 7 days, shared by stake for the time it is held. No lockup: stake, claim or unstake any amount at any time, under Actions.");
    expect(html).toContain('href="#actions"');
  });

  it("says a market's reward share goes to a wallet, and that its staking is not open yet", () => {
    const text = render().slice(render().indexOf("Staking"));
    expect(text).toContain("Reward share goes to A wallet, 7GDw...ibjd, not stakers: the rewards recipient may hand its role to the market's stake pool, for good");
    // Release 0.2.1 opens staking only once the reward share streams to stakers (RewardsNotStaked, #363).
    expect(text).toContain("Stake pool Not open: staking opens once the rewards recipient hands its role to the stake pool, and then anyone may open it under Actions, paying its rent");
    expect(text).not.toContain("Left to stream");
  });

  it("says staking opens at the unlock while the token is contained, the reward share waiting in the market for the first stakers (HOOK-60, #376)", () => {
    const text = renderStakingRead(withContainedMint(withoutPool(stakingRead(null))));
    expect(text).toContain("Staking opens at the unlock: this token is contained, and its transfer hook refuses every stake until then. The reward share waits in the market as rewards owed and streams to the first stakers after the unlock.");
    expect(text).not.toContain("anyone may open it under Actions");
    // Once unlocked, the hook cleared, the panel is as on any market.
    expect(renderStakingRead(withContainedMint(withoutPool(stakingRead(null)), { cleared: true }))).not.toContain("Staking opens at the unlock");
  });

  it("says the stake pool is not open yet on a market that streams to it and has budget left, and that its rewards wait (#363)", () => {
    const text = renderStakingRead(withoutPool(stakingRead(null)));
    expect(text).toContain("Stake pool Not open yet: anyone may open it under Actions, paying its rent the reward share waits in the market until then");
  });

  it("says staking cannot open on a market that can earn no more reward share (NoRewardBudget, #363)", () => {
    const text = renderStakingRead(withState(withoutPool(stakingRead(null)), { capDecayPerDay: 0n, rewardsOwed: 0n, retiredRewardable: 0n, capFallUnmatched: 0n }));
    expect(text).toContain("Stake pool Cannot open: the market can earn no more reward share, its cap no longer falling and nothing owed or pending, so nothing would ever feed it");
    expect(text).not.toContain("anyone may open it");
  });

  it("shows the market's reward budget left beside the rate, so a week's rate is not read as a lasting yield (POOL4-67, #363)", () => {
    const text = renderStaking("b");
    // The demo market's budget, worked out as the program's reward_budget_left works it out: 41,560 whole tokens.
    expect(rewardBudgetLeft(readBuyWallState(Buffer.from(stakingRead(null).accounts[0]!.data!, "base64"))!) / 1_000_000n).toBe(41_560n);
    expect(text).toContain("Rate now 31.42 zBXv...59TG a day Reward budget left 41,560 zBXv...59TG all the reward share this market can still stream, at most: once it has streamed, nothing more arrives and the rate falls to 0");
  });

  it("labels a pool release 0.2.0 opened on a market with no rewards recipient as never fed (R2-05 of #326, code review)", () => {
    const text = renderStakingRead(withState(stakingRead(null), { rewardsRecipient: "11111111111111111111111111111111" }));
    expect(text).toContain("Reward share goes to Nobody: the market has no rewards recipient, so its reward share can never stream to stakers");
    expect(text).toContain("Stake pool Open, but never fed: it was opened, which release 0.2.0 allowed, on a market with no rewards recipient, so it earns its stakers nothing");
    expect(text).not.toContain("Reward budget left");
  });

  it("labels a pool opened while the reward share went to a wallet as not fed (R2-05 of #326, #363)", () => {
    const text = renderStakingRead(withState(stakingRead(null), { rewardsRecipient: "9YFmgs2QU75h3PGDgTqgbeTufTforkmNS1S3hNuG6XWy" }));
    expect(text).toContain("Stake pool Open, but not fed: it was opened while the reward share went to a wallet, which release 0.2.0 allowed, and earns its stakers nothing until the rewards recipient hands its role to it");
    expect(text).toContain("Staked 3,000 zBXv...59TG in 1 position");
    expect(text).not.toContain("Reward budget left");
  });

  it("says a market with no reward share has nothing to stake for", () => {
    const data = Buffer.from(demoRead.accounts[0]!.data!, "base64");
    // reward_share_bps, a u16 at 289.
    data.fill(0, 289, 291);
    const text = render({ ...demoRead, accounts: [{ ...demoRead.accounts[0]!, data: data.toString("base64") }, ...demoRead.accounts.slice(1)] });
    expect(text).toContain("Staking None: this market has no reward share, so it has nothing to stream to stakers");
  });

  it("says a market with no rewards recipient can never stream its reward share (code review)", () => {
    const data = Buffer.from(demoRead.accounts[0]!.data!, "base64");
    // rewards_recipient, a pubkey at 323.
    data.fill(0, 323, 355);
    const text = render({ ...demoRead, accounts: [{ ...demoRead.accounts[0]!, data: data.toString("base64") }, ...demoRead.accounts.slice(1)] });
    expect(text).toContain("Reward share goes to Nobody: the market has no rewards recipient, so its reward share can never stream to stakers");
    expect(text).not.toContain("may hand its role to the market's stake pool");
  });

  it("calls what the last staker left in an ended stream rounding dust, not a paused stream (code review)", () => {
    const read = stakingRead(null);
    const pool = Buffer.from(read.accounts[3]!.data!, "base64");
    // Nothing staked (u64 at 107), 3 units unreleased (u64 at 115), and the end (i64 at 123) before the last update (i64 at 131).
    pool.writeBigUInt64LE(0n, 107);
    pool.writeBigUInt64LE(3n, 115);
    pool.writeBigInt64LE(pool.readBigInt64LE(131) - 1n, 123);
    const html = renderToStaticMarkup(<BuyWallPanelBody market={stakingMarket} read={{ ...read, accounts: [...read.accounts.slice(0, 3), { ...read.accounts[3]!, data: pool.toString("base64") }] }} wallet={null} />);
    const text = textOf(html.slice(html.indexOf(">Staking<")));
    // Only release 0.2.0 left this; 0.2.1's next stake streams it over a week (#363).
    expect(text).toContain("Left to stream 0.000003 zBXv...59TG left over from rounding by release 0.2.0: the next stake streams it over 7 days");
    expect(text).not.toContain("paused");
    expect(text).not.toContain("Rate now");
  });
});

