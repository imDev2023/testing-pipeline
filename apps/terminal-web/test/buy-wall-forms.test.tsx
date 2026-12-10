// The buy wall AMM's own forms under Actions (docs/spec/pool4-for-solana.md, Aviary's panel; #57):
// each keeper job that is due, by the keeper runner's own rules, as a button that prepares and
// simulates it for the viewer's wallet, with the runner's last attempt at it; and the recipients'
// handover forms, offered only to the wallet holding each role.
import { renderToStaticMarkup } from "react-dom/server";
import type { MarketKeeper } from "terminal-api/contract";
import { describe, expect, it } from "vitest";
import { getMarketStateDecoder, getMarketStateEncoder } from "buy-wall-amm-scripts/client/accounts/marketState.ts";
import { WalletProvider } from "@/components/wallet/WalletProvider";
import { buyWallClosedForms, BuyWallFormsBody, jobFormValues } from "@/products/buyWall/BuyWallForms";
import { PRODUCT_PANELS } from "@/products/registry";
import { withContainedMint } from "./fixtures/buyWall";
import { ATA_TAKER, DEMO_STAKE_POOL, demoMarket, demoRead, STAKER_A, STAKER_B, STAKING, stakingMarket, stakingRead } from "./fixtures/buyWall";

const FEE_RECIPIENT = "4Q3DcWHTGaN6d6vVdTUxW4KEsD5iZky5wtgxNzf3bUzu";
const REWARDS_RECIPIENT = "7GDwQsJpPZTR6CwgPZkuHQakhziAs1xRoYzdrmQyibjd";
const SOMEONE = "E69PqdUigwXRBdCBR5LfkACb9f342QsRK8oRGGdtJnAW";
const NOW = new Date("2026-11-24T12:00:00Z");

/** The staking demo market as it was before its pool opened: the rewards recipient already the stake pool, the pool's account missing. */
const stakingWithoutPool = () => {
  const read = stakingRead(null);
  const pool = read.accounts[3]!;
  return { ...read, accounts: [...read.accounts.slice(0, 3), { ...pool, exists: false, owner: null, lamports: null, executable: null, size: null, data: null }] };
};

const keeper = (due: MarketKeeper["due"]): MarketKeeper => ({ market: demoMarket.address, product: "buy-wall-amm", slot: 525_833_600, due, records: { ok: true, error: null } });
const unit = (over: Partial<MarketKeeper["due"][number]>): MarketKeeper["due"][number] => ({ job: "settle", key: "settle", slot: null, owed: null, last: null, due_since: null, ...over });
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/\s+/g, " ").replace(/ ([,.;:])/g, "$1");
const render = (k: MarketKeeper, wallet: string | null = null) =>
  textOf(
    renderToStaticMarkup(
      <WalletProvider chain="solana:devnet">
        <BuyWallFormsBody market={demoMarket} read={demoRead} keeper={{ status: "loaded", data: k }} wallet={wallet} now={NOW} />
      </WalletProvider>,
    ),
  );

const renderStaking = (k: MarketKeeper, wallet: string | null) =>
  textOf(
    renderToStaticMarkup(
      <WalletProvider chain="solana:devnet">
        <BuyWallFormsBody market={stakingMarket} read={stakingRead(wallet === STAKER_B ? "b" : null)} keeper={{ status: "loaded", data: k }} wallet={wallet} now={NOW} />
      </WalletProvider>,
    ),
  );

describe("the buy wall AMM's keeper jobs", () => {
  it("shows each job that is due as a button, saying what it would move and the keeper runner's last attempt", () => {
    const text = render(
      keeper([
        unit({ job: "place_wall", key: "place_wall", owed: "12000000" }),
        unit({ job: "settle", key: "settle", owed: "5000000", last: { at: "2026-11-24T11:00:00.000Z", outcome: "parked", signature: null, error: "custom program error: 0x1771", cap: null }, due_since: "2026-11-24T10:00:00.000Z" }),
        unit({ job: "pay_rewards", key: "pay_rewards", owed: "750000" }),
        unit({ job: "sweep_fees", key: "sweep_fees:0", slot: 0, owed: "4000000", last: { at: "2026-11-23T12:00:00.000Z", outcome: "sent", signature: "5sweep", error: null, cap: null } }),
        unit({ job: "sweep_fees", key: "sweep_fees:2", slot: 2, owed: "1000000" }),
      ]),
    );
    // In the panel's words (#399): what waits for the wall and what waits to burn.
    expect(text).toContain("Place the buy wall 0.012 SOL waiting for the wall or spent by it, to place again");
    expect(text).toContain("Settle the tokens waiting to burn 5 9qTA...mbd7 waiting to burn: the reward share is kept, the rest burned");
    expect(text).not.toMatch(/retired|idle SOL/);
    expect(text).toContain("Aviary's keeper runner, 1h ago: parked after its last retry: custom program error: 0x1771. Due since 2h ago.");
    expect(text).toContain("Pay the rewards 0.75 9qTA...mbd7 to 7GDw...ibjd");
    expect(text).toContain("Sweep the fee recipient's share 0.004 SOL to 4Q3D...bUzu");
    expect(text).toContain("Aviary's keeper runner, 1d ago: sent.");
    expect(text).toContain("Sweep the suite share 0.001 SOL to CbqE...9VZF");
    expect(text.match(/Aviary's keeper runner has not tried it yet\./g)).toHaveLength(3);
    // Each one a button; anyone may press it, so it asks for a wallet first.
    expect(text.match(/Connect wallet/g)).toHaveLength(5);
    expect(text).toContain("Anyone may run them, and Aviary's keeper runner does");
    expect(text).not.toContain("sweep_fees");
  });

  it("links to the keeper page", () => {
    const html = renderToStaticMarkup(
      <WalletProvider chain="solana:devnet">
        <BuyWallFormsBody market={demoMarket} read={demoRead} keeper={{ status: "loaded", data: keeper([]) }} wallet={null} now={NOW} />
      </WalletProvider>,
    );
    expect(html).toContain('href="/keeper"');
  });

  it("says when no job is due", () => {
    expect(render(keeper([]))).toContain("No keeper job is due on this market now.");
  });

  it("says when the keeper runner's records could not be read, keeping the buttons", () => {
    const k = { ...keeper([unit({ owed: "5" })]), records: { ok: false, error: "the database did not answer" } };
    expect(render(k)).toContain("The keeper runner's records could not be read: the database did not answer.");
    expect(render(k)).toContain("Settle the tokens waiting to burn");
  });

  it("fills each job's form as the strategy's metadata action takes it, from the market's state", () => {
    const recipients = { fee: FEE_RECIPIENT, rewards: REWARDS_RECIPIENT, designer: null, suite: "CbqE9TtDJf67xFnXybBrzV6Tg4Mw71hX2VhWcm4R9VZF" } as const;
    expect(jobFormValues(unit({ job: "place_wall", key: "place_wall" }), recipients)).toEqual({ args: {}, inputs: {} });
    expect(jobFormValues(unit({ job: "settle" }), recipients)).toEqual({ args: {}, inputs: {} });
    expect(jobFormValues(unit({ job: "pay_rewards", key: "pay_rewards" }), recipients)).toEqual({ args: {}, inputs: { rewards_recipient: REWARDS_RECIPIENT } });
    expect(jobFormValues(unit({ job: "sweep_fees", key: "sweep_fees:0", slot: 0 }), recipients)).toEqual({ args: { slot: "0" }, inputs: { recipient: FEE_RECIPIENT } });
    expect(jobFormValues(unit({ job: "sweep_fees", key: "sweep_fees:2", slot: 2 }), recipients)).toEqual({ args: { slot: "2" }, inputs: { recipient: recipients.suite } });
    expect(jobFormValues(unit({ job: "sweep_fees", key: "sweep_fees:1", slot: 1 }), recipients)).toBeNull();
  });
});

describe("the forms a seeded buy wall market closes (#250)", () => {
  it("closes the seed on a seeded market, saying when and by whom, and nothing on one not seeded yet", () => {
    expect(buyWallClosedForms({ status: "loaded", data: demoRead }, null)).toMatchObject({ seed: "This market was seeded on 20 Nov 2026, 04:13 UTC by 9rYt...ywCt, and a buy wall market is seeded only once." });
    const data = Buffer.from(demoRead.accounts[0]!.data!, "base64");
    data[9] = 1;
    expect(buyWallClosedForms({ status: "loaded", data: { ...demoRead, accounts: [{ ...demoRead.accounts[0]!, data: data.toString("base64") }, ...demoRead.accounts.slice(1)] } }, null)).toEqual({
      open_staking: "Staking opens once the market is seeded.",
      stake: "Staking is not open on this market yet: Open staking first, which anyone may do.",
      claim: "Staking is not open on this market yet: Open staking first, which anyone may do.",
      unstake: "Staking is not open on this market yet: Open staking first, which anyone may do.",
    });
  });

  it("is not known while the market is being read, so no form shows a pass before it is; a read that fails closes nothing", () => {
    expect(buyWallClosedForms({ status: "loading" }, null)).toBeNull();
    expect(buyWallClosedForms({ status: "failed", message: "429" }, null)).toEqual({});
  });
});

describe("the recipients' handover forms", () => {
  it("stand in for the strategy's metadata forms of the jobs and the handovers, which Actions then leaves out, keeping the seed's", () => {
    const place = PRODUCT_PANELS["BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6"]!;
    expect([...(place.replaces ?? [])].sort()).toEqual(["pay_rewards", "place_wall", "set_fee_recipient", "set_rewards_recipient", "settle", "stream_rewards", "sweep_fees"]);
    expect(place.replaces).not.toContain("seed");
    // Staking's own forms stay the strategy's, every account computed from the market and the wallet (#327, POOL4-67).
    for (const form of ["open_staking", "stake", "claim", "unstake"]) expect(place.replaces).not.toContain(form);
  });

  it("offers each role's handover only to the wallet holding it", () => {
    const none = render(keeper([]), SOMEONE);
    expect(none).not.toContain("Hand over the fee recipient role");
    expect(none).not.toContain("Hand over the rewards recipient role");
    const fee = render(keeper([]), FEE_RECIPIENT);
    expect(fee).toContain("Hand over the fee recipient role");
    expect(fee).not.toContain("Hand over the rewards recipient role");
    expect(fee).toContain("Your wallet is this market's fee recipient");
    const rewards = render(keeper([]), REWARDS_RECIPIENT);
    expect(rewards).toContain("Hand over the rewards recipient role");
    expect(rewards).not.toContain("Hand over the fee recipient role");
  });

  it("offers no handover with no wallet connected", () => {
    const text = render(keeper([]), null);
    expect(text).not.toContain("Hand over the");
  });

  it("offers the rewards recipient the handover to the stake pool, worded as for good (#327)", () => {
    const text = render(keeper([]), REWARDS_RECIPIENT);
    expect(text).toContain("Stream the reward share to stakers");
    expect(text).toContain(
      "Your wallet is this market's rewards recipient, and its reward share comes to you. You can hand the role to the market's stake pool instead, so the reward share streams to everyone who stakes the token, with what the market owes you in rewards now. This is for good: no key signs for the stake pool, so nobody, you included, can ever hand the role back or on.",
    );
    expect(text).toContain("Staking is not open on this market yet: the rewards wait in the market until anyone opens it under Actions.");
    // Nothing to type: the stake pool is computed from the market, and the button signs with the connected wallet (none in a static render).
    expect(text).toContain("The stake pool: 2Sj1...V2Lx Connect wallet");
  });

  it("offers no handover on a market that already streams to its stakers, nor to any other wallet", () => {
    expect(renderStaking(keeper([]), STAKER_B)).not.toContain("Stream the reward share to stakers");
    expect(render(keeper([]), FEE_RECIPIENT)).not.toContain("Stream the reward share to stakers");
  });
});

describe("staking's keeper job and forms (#327)", () => {
  it("shows stream_rewards as a keeper job button, saying what it moves into the stake pool", () => {
    const text = renderStaking(keeper([unit({ job: "stream_rewards", key: "stream_rewards", owed: "2500000" })]), null);
    expect(text).toContain("Stream the rewards to stakers 2.5 zBXv...59TG into the stake pool, streaming to stakers over 7 days with what has not streamed yet");
    expect(text).toContain("Connect wallet");
    expect(jobFormValues(unit({ job: "stream_rewards", key: "stream_rewards" }), { fee: null, rewards: STAKING.stake_pool.address, designer: null, suite: "CbqE9TtDJf67xFnXybBrzV6Tg4Mw71hX2VhWcm4R9VZF" })).toEqual({ args: {}, inputs: {} });
  });

  it("closes stake, claim and unstake while the token is contained, whose hook refuses every stake until the unlock (HOOK-60, #376)", () => {
    const closed = buyWallClosedForms({ status: "loaded", data: withContainedMint(stakingRead(null)) }, null)!;
    for (const form of ["stake", "claim", "unstake"]) expect(closed[form]).toBe("Staking opens at the unlock: this token is contained, and its transfer hook refuses every stake until then.");
    expect(buyWallClosedForms({ status: "loaded", data: withContainedMint(stakingRead(null), { cleared: true }) }, null)!.stake).toBeUndefined();
    // Another program's live hook is not containment.
    expect(buyWallClosedForms({ status: "loaded", data: withContainedMint(stakingRead(null), { hook: SOMEONE }) }, null)!.stake).toBeUndefined();
  });

  it("closes Open staking once the pool is open, and stake, claim and unstake while it is not", () => {
    const open = buyWallClosedForms({ status: "loaded", data: stakingRead(null) }, null)!;
    expect(open.open_staking).toBe(`Staking is open on this market already: its stake pool is ${STAKING.stake_pool.address.slice(0, 4)}...${STAKING.stake_pool.address.slice(-4)}.`);
    for (const form of ["stake", "claim", "unstake"]) expect(open[form]).toBeUndefined();
    const notOpen = buyWallClosedForms({ status: "loaded", data: stakingWithoutPool() }, null)!;
    expect(notOpen.open_staking).toBeUndefined();
    for (const form of ["stake", "claim", "unstake"]) expect(notOpen[form]).toBe("Staking is not open on this market yet: Open staking first, which anyone may do.");
    expect(DEMO_STAKE_POOL).not.toBe(STAKING.stake_pool.address);
  });

  it("closes Claim and Unstake for a connected wallet with nothing staked, once the read is its own", () => {
    const none = buyWallClosedForms({ status: "loaded", data: stakingRead("a") }, STAKER_A)!;
    expect(none.claim).toBe("Your wallet has nothing staked on this market.");
    expect(none.unstake).toBe("Your wallet has nothing staked on this market.");
    expect(none.stake).toBeUndefined();
    const staked = buyWallClosedForms({ status: "loaded", data: stakingRead("b") }, STAKER_B)!;
    expect(staked.claim).toBeUndefined();
    expect(staked.unstake).toBeUndefined();
    // The read made for another wallet says nothing of this one's stake: only what holds for every wallet, so
    // Actions keeps its forms (and what was typed in them) while the new wallet's read is on its way (code review).
    const switched = buyWallClosedForms({ status: "loaded", data: stakingRead("a") }, STAKER_B)!;
    expect(switched.open_staking).toMatch(/^Staking is open on this market already/);
    expect(switched.claim).toBeUndefined();
    expect(switched.unstake).toBeUndefined();
    // Nor does it once the wallet has disconnected.
    expect(buyWallClosedForms({ status: "loaded", data: stakingRead("a") }, null)!.claim).toBeUndefined();
  });

  it("closes Claim and Unstake for a staker whose associated token account belongs to another wallet, pointing to the forms that pay another account (#363)", () => {
    const taken = buyWallClosedForms({ status: "loaded", data: stakingRead("b", { ataOwner: ATA_TAKER }) }, STAKER_B)!;
    const reason = "Your associated token account for the token, 9j2P...GMRp, belongs to another wallet, 9YFm...6XWy, which the program refuses to pay: claim or unstake into another account you own below, under Claim or unstake into another account.";
    expect(taken.claim).toBe(reason);
    expect(taken.unstake).toBe(reason);
    expect(taken.stake).toBeUndefined();
  });

  it("offers such a staker Claim and Unstake into another account of the token it owns, and nobody else (R2-02 of #326, #363)", () => {
    const render = (ataOwner: string) =>
      textOf(
        renderToStaticMarkup(
          <WalletProvider chain="solana:devnet">
            <BuyWallFormsBody market={stakingMarket} read={stakingRead("b", { ataOwner })} keeper={{ status: "loaded", data: keeper([]) }} wallet={STAKER_B} now={NOW} />
          </WalletProvider>,
        ),
      );
    const text = render(ATA_TAKER);
    expect(text).toContain("Claim or unstake into another account");
    expect(text).toContain(
      "Your associated token account for the token, 9j2P...GMRp, belongs to another wallet, 9YFm...6XWy, so the program will not pay into it. These pay another account of the token your wallet owns instead, or, if it owns none, a new one made at a fresh address in the same transaction, which your wallet pays the rent of.",
    );
    expect(text).toContain("Tokens to unstake");
    expect(render(STAKER_B)).not.toContain("Claim or unstake into another account");
  });

  it("closes Open staking while the rewards recipient is a wallet, which the program refuses (RewardsNotStaked, #363)", () => {
    expect(buyWallClosedForms({ status: "loaded", data: demoRead }, null)!.open_staking).toBe(
      "Staking opens only on a market whose reward share streams to its stakers: its rewards recipient, 7GDw...ibjd, has not handed its role to the stake pool, so nothing would ever feed it.",
    );
  });

  it("closes Open staking on a market that can earn no more reward share (NoRewardBudget, #363)", () => {
    const read = stakingWithoutPool();
    const decoded = getMarketStateDecoder().decode(Buffer.from(read.accounts[0]!.data!, "base64"));
    const zero = new Uint8Array(8);
    const spent = Buffer.from(getMarketStateEncoder().encode({ ...decoded, capDecayPerDay: zero, rewardsOwed: zero, retiredRewardable: zero, capFallUnmatched: zero })).toString("base64");
    expect(buyWallClosedForms({ status: "loaded", data: { ...read, accounts: [{ ...read.accounts[0]!, data: spent }, ...read.accounts.slice(1)] } }, null)!.open_staking).toBe(
      "This market can earn no more reward share: its cap no longer falls and nothing is owed or pending, so a stake pool would never be fed.",
    );
  });

  it("closes Open staking on a market with no reward share", () => {
    const data = Buffer.from(demoRead.accounts[0]!.data!, "base64");
    data.fill(0, 289, 291);
    const read = { ...demoRead, accounts: [{ ...demoRead.accounts[0]!, data: data.toString("base64") }, ...demoRead.accounts.slice(1)] };
    expect(buyWallClosedForms({ status: "loaded", data: read }, null)!.open_staking).toBe("This market has no reward share, so it has nothing to stream to stakers and staking cannot open.");
  });
});

