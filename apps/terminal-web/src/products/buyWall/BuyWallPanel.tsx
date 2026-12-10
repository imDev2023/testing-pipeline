"use client";

// The buy wall AMM's panel on its markets' pages (docs/spec/pool4-for-solana.md, Aviary's panel; #57):
// the price and the buy wall, the inventory cap, the tokens retired, owed and burned, the fee with its
// whole split and ledgers, and the market's parameters and recipients, every value read from the
// market state at one slot through the API's one-slot read (PIPESCOPE-146), never from vault balances
// or events, which count retired tokens, the wall, idle SOL and unpaid fees as liquidity. It reads
// the state through terminal-api's reading of the buy wall AMM, which the explainer's facts use too.
import { clockTime, FLOOR_CRAWL_BPS, isContainedMint, readBuyWall, readBuyWallState, readStaking, mintSupply, percentOf, priceNumber, type BuyWallReading, type BuyWallState, type StakingReading } from "terminal-api/products/buy-wall";
import { STREAM_SECONDS } from "buy-wall-amm-scripts/client/constants/buyWallAmm.ts";
import { getBase64Encoder } from "@solana/kit";
import type { ReactNode } from "react";
import { WRAPPED_SOL } from "terminal-api/config";
import type { Market, MarketMint, MarketRead } from "terminal-api/contract";
import { ShortAddress } from "@/components/Address";
import { FactList, FactPart } from "@/components/facts/Facts";
import facts from "@/components/facts/Facts.module.css";
import { TokenAmount } from "@/components/MarketsTable";
import { MintLabel } from "@/components/MintLabel";
import { SolAmount } from "@/components/SolAmount";
import { PanelFrame } from "@/components/Panel";
import { BRAND } from "@/brand";
import { formatDate, formatInteger, formatTokenAmount } from "@/format";
import { Price as PriceText } from "@/components/Price";
import { useWallet } from "@/components/wallet/WalletProvider";
import { useBuyWallRead } from "./useBuyWallRead";
import styles from "./BuyWall.module.css";

const base64 = getBase64Encoder();
/** An account's data as the one-slot read gives it, base64, as bytes. */
export const bytesOf = (data: string) => new Uint8Array(base64.encode(data));
const share = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 3 });
/** A share as a percentage, to three significant figures: 0.1349 is "13.5%". */
const percent = (fraction: number) => `${share.format(fraction * 100)}%`;
/** Basis points as a percentage. */
const bps = (value: bigint | number) => percent(Number(value) / 10_000);

export function BuyWallPanel({ market }: { market: Market }) {
  const { state, retry } = useBuyWallRead(market);
  const { account } = useWallet();
  return (
    <PanelFrame title="Buy wall AMM" what="the market's state" state={state} retry={retry}>
      {(read) => <BuyWallPanelBody market={market} read={read} wallet={account?.address ?? null} />}
    </PanelFrame>
  );
}

/** What the panel and the forms say when the read cannot be decoded. */
export const UNREADABLE = `${BRAND.name} could not read this market as a buy wall market: its state, its token's mint, the chain's clock or its stake pool's address is missing or not what it should be.`;

/**
 * A decoded read of a buy wall market: its state, its token's supply and decimals, the chain's time at the
 * read's slot, its staking, and whether its token is contained, whose hook refuses every stake and the
 * reward stream into the stake vault until its unlock (docs/spec/containment-hook.md; `HOOK-60`, #376).
 */
export type DecodedRead = { state: BuyWallState; mint: { supply: bigint; decimals: number }; now: bigint; staking: StakingReading; contained: boolean };

/**
 * The decoded read, or null when any part is missing: the market state, the token's mint, the Clock
 * and the stake pool's account (which may not exist), then the viewer's stake position and associated
 * token account for the token when the read was made for a wallet (./useBuyWallRead), all at one slot.
 */
export function decodedRead(read: MarketRead & { viewer?: string | null }): DecodedRead | null {
  const [stateAccount, mintAccount, clockAccount, poolAccount, positionAccount, ataAccount] = read.accounts;
  const state = stateAccount?.data ? readBuyWallState(bytesOf(stateAccount.data)) : null;
  const mint = mintAccount?.data ? mintSupply(bytesOf(mintAccount.data)) : null;
  const now = clockAccount?.data ? clockTime(bytesOf(clockAccount.data)) : null;
  if (!state || !mint || now === null || !poolAccount) return null;
  const data = (account: { data: string | null } | undefined) => (account?.data ? bytesOf(account.data) : null);
  const ata = ataAccount ? { address: ataAccount.address, owner: ataAccount.owner ?? "", data: data(ataAccount) } : null;
  const position = positionAccount ? { data: data(positionAccount), wallet: read.viewer ?? undefined, ata } : null;
  const staking = readStaking({ state, pool: { address: poolAccount.address, data: data(poolAccount) }, position, now });
  return { state, mint, now, staking, contained: isContainedMint(bytesOf(mintAccount!.data!)) };
}

/**
 * The panel's content from a read of the market at one slot (./useBuyWallRead); `wallet` is the
 * connected wallet, whose stake the read holds once it was made for it (`viewer`).
 */
export function BuyWallPanelBody({ market, read, wallet }: { market: Market; read: MarketRead & { viewer?: string | null }; wallet: string | null }) {
  const decoded = decodedRead(read);
  if (!decoded) return <p role="alert">{UNREADABLE}</p>;
  const { state, mint, now, staking, contained } = decoded;
  const reading = readBuyWall(state, { supply: mint.supply, now });
  const token = market.mints.find((m) => m.mint === state.tokenMint) ?? { mint: state.tokenMint, symbol: null, token: null, decimals: mint.decimals };
  return (
    <>
      <p className={facts.note}>
        Read from the market&apos;s state at slot {formatInteger(read.slot)}, not from its vaults: retired tokens, the wall, idle SOL and unpaid fees sit in the vaults too. The buy wall AMM is a port of IMD&apos;s Pool4 design.
      </p>
      <div className={styles.parts}>
        <WallPart reading={reading} token={token} decimals={mint.decimals} />
        <CapPart reading={reading} state={state} token={token} decimals={mint.decimals} />
        <TokensPart reading={reading} token={token} decimals={mint.decimals} />
        <FeePart reading={reading} />
        <ParametersPart reading={reading} state={state} token={token} decimals={mint.decimals} />
        <StakingPart staking={staking} contained={contained} token={token} decimals={mint.decimals} wallet={wallet} viewer={read.viewer ?? null} />
      </div>
    </>
  );
}

type Token = Pick<MarketMint, "mint" | "symbol" | "token">;
const Tokens = ({ raw, token, decimals }: { raw: bigint; token: Token; decimals: number }) => <TokenAmount raw={String(raw)} decimals={decimals} mint={token.mint} symbol={token.symbol} token={token.token} />;
const Sol = ({ raw }: { raw: bigint }) => <SolAmount lamports={raw} />;
const Price = ({ sqrt, decimals }: { sqrt: bigint; decimals: number }) => (
  <>
    <PriceText value={priceNumber(sqrt, decimals)} /> <MintLabel mint={WRAPPED_SOL} symbol="SOL" token={null} />
  </>
);
const Sub = ({ children }: { children: ReactNode }) => <span className={facts.sub}>{children}</span>;

function WallPart({ reading, token, decimals }: { reading: BuyWallReading; token: Token; decimals: number }) {
  const { wall } = reading;
  return (
    <FactPart title="Price and the buy wall">
      <FactList
        facts={[
          // Which price it is (#243, PIPESCOPE-195): the curve's at the slot read, unlike the head's, the last trade's.
          { name: "Price now", value: <><Price sqrt={reading.price} decimals={decimals} /> <Sub>per token at this slot, where the next trade starts; a quote moves along the curve from here for its size</Sub></> },
          wall.placed
            ? { name: "Wall's top", value: <><Price sqrt={wall.top} decimals={decimals} /> <Sub>the highest price the placed wall buys at, set when it was placed</Sub></> }
            : { name: "Buy wall", value: "Not placed yet" },
          wall.placed && { name: "In the wall", value: <Sol raw={wall.sol} /> },
          wall.placed && { name: "Bought since placed", value: <><Tokens raw={wall.bought} token={token} decimals={decimals} />, for <Sol raw={wall.spent} /></> },
          { name: "Wall's floor", value: <><Price sqrt={wall.floor} decimals={decimals} /> <FloorWords reading={reading} decimals={decimals} /></> },
          { name: "Idle SOL", value: <><Sol raw={wall.idle} /> <Sub>waiting to be placed as the wall</Sub></> },
        ]}
      />
    </FactPart>
  );
}

/**
 * What the wall's floor is for (#250, POOL4-60): a limit on the next placement, never on the wall
 * already placed. The program places a wall no higher than the floor nor the lowest close since the
 * placement before ("`place_wall`" step 5), and the floor then keeps crawling toward the price, so a
 * floor above the wall's top is the market's real state, not a fault, and the words say so.
 */
function FloorWords({ reading, decimals }: { reading: BuyWallReading; decimals: number }) {
  const { wall } = reading;
  // Before the first placement the seed counts as one: the lowest price since it caps that placement.
  const low = wall.lowSincePlacement !== null && (
    <>
      , nor than the lowest price since {wall.placed ? "its last placement" : "the seed"}, <Price sqrt={wall.lowSincePlacement} decimals={decimals} />
    </>
  );
  return (
    <Sub>
      {wall.placed ? "a limit for the next placement, not the placed wall: the wall is placed again no higher than this floor" : "a limit for the first placement: the wall is placed no higher than this floor"}
      {low}; the floor rises about {percentOf(FLOOR_CRAWL_BPS)} a day toward the price{wall.placed && wall.floor > wall.top ? ", and has risen above the wall's top since the wall was placed" : ""}
    </Sub>
  );
}

function CapPart({ reading, state, token, decimals }: { reading: BuyWallReading; state: BuyWallState; token: Token; decimals: number }) {
  const { cap } = reading;
  const full = cap.decayPerDay > 0n && cap.allowance >= cap.decayPerDay;
  return (
    <FactPart title="Inventory cap">
      <FactList
        facts={[
          { name: "Inventory cap", value: <><Tokens raw={cap.cap} token={token} decimals={decimals} /> <Sub>the most the curve may hold after a sell; above it, a sell is trimmed</Sub></> },
          { name: "The curve holds", value: <><Tokens raw={cap.held} token={token} decimals={decimals} />, {cap.cap > 0n ? percent(Number(cap.held) / Number(cap.cap)) : "0%"} of the cap</> },
          { name: "Cap floor", value: <><Tokens raw={cap.floor} token={token} decimals={decimals} />, {bps(state.capFloorBps)} of the {formatTokenAmount(state.seededTokens, decimals)} seeded</> },
          {
            name: "Cap decay",
            value:
              cap.decayPerDay === 0n ? (
                "None: buys never lower the cap"
              ) : (
                <><Tokens raw={cap.decayPerDay} token={token} decimals={decimals} /> a day, {bps(state.capDecayBps)} of the seeded</>
              ),
          },
          cap.decayPerDay > 0n && { name: "Allowance built up", value: <><Tokens raw={cap.allowance} token={token} decimals={decimals} />{full ? ", a full day's" : ""} <Sub>how far the next buys may lower the cap</Sub></> },
        ]}
      />
    </FactPart>
  );
}

function TokensPart({ reading, token, decimals }: { reading: BuyWallReading; token: Token; decimals: number }) {
  const { tokens } = reading;
  return (
    <FactPart title="Retired, owed and burned">
      <FactList
        facts={[
          { name: "Retired", value: <><Tokens raw={tokens.retired} token={token} decimals={decimals} /> <Sub>trimmed or bought by the wall, waiting to be settled: burned, but for the reward share</Sub></> },
          { name: "Rewards owed", value: <><Tokens raw={tokens.rewardsOwed} token={token} decimals={decimals} /> <Sub>to the rewards recipient</Sub></> },
          { name: "Burned", value: <><Tokens raw={tokens.burned} token={token} decimals={decimals} />, {percent(tokens.burnedPpm / 1_000_000)} of the supply before these burns</> },
        ]}
      />
    </FactPart>
  );
}

function FeePart({ reading }: { reading: BuyWallReading }) {
  const { fee } = reading;
  const fraction = Number(fee.bps) / 10_000;
  const marketShare = 1 - (fee.designerBps + fee.suiteBps) / 10_000;
  const wall = Number(fee.wallSplitBps) / 10_000;
  const ofSwap = (part: number) => `${percent(fraction * part)} of each swap`;
  return (
    <FactPart title="The fee">
      <FactList
        facts={[
          { name: "Fee", value: <>{bps(fee.bps)} of each swap, in SOL <Sub>on top of Pipeline&apos;s own fee; fixed for good at creation</Sub></> },
          { name: "Designer share", value: <>{bps(fee.designerBps)} of the fee ({ofSwap(fee.designerBps / 10_000)}), for IMD and Adam</> },
          { name: "Suite share", value: <>{bps(fee.suiteBps)} of the fee ({ofSwap(fee.suiteBps / 10_000)}), for the suite&apos;s treasury</> },
          {
            name: "The market's part",
            value: (
              <>
                {percent(marketShare)} of the fee: {percent(wall)} to the buy wall ({ofSwap(marketShare * wall)}) and {percent(1 - wall)} to the fee recipient ({ofSwap(marketShare * (1 - wall))})
              </>
            ),
          },
          { name: "Owed to the fee recipient", value: <Sol raw={fee.ledgers.recipient} /> },
          {
            name: "Owed to the designer share",
            value: (
              <>
                <Sol raw={fee.ledgers.designer} />{" "}
                {fee.designerWallet ? (
                  <Sub>
                    paid to <ShortAddress address={fee.designerWallet} />
                  </Sub>
                ) : (
                  <Sub>No wallet yet: it waits in the market until the program names one</Sub>
                )}
              </>
            ),
          },
          {
            name: "Owed to the suite share",
            value: (
              <>
                <Sol raw={fee.ledgers.suite} />{" "}
                <Sub>
                  paid to <ShortAddress address={fee.suiteWallet} />
                </Sub>
              </>
            ),
          },
        ]}
      />
    </FactPart>
  );
}

function ParametersPart({ reading, state, token, decimals }: { reading: BuyWallReading; state: BuyWallState; token: Token; decimals: number }) {
  const { recipients } = reading;
  return (
    <FactPart title="Parameters and recipients">
      <FactList
        facts={[
          { name: "Reward share", value: state.rewardShareBps === 0n ? "None" : <>{bps(state.rewardShareBps)} of the trimmed tokens the cap&apos;s fall matched</> },
          { name: "Buy wall split", value: <>{bps(state.wallSplitBps)} of the market&apos;s part of the fee</> },
          {
            name: "Seeded",
            value:
              state.status === 2 ? (
                <>
                  <Tokens raw={state.seededTokens} token={token} decimals={decimals} /> by <ShortAddress address={state.seeder} /> on {formatDate(new Date(Number(state.seedTime) * 1000))}
                </>
              ) : (
                <>
                  Not yet: only <ShortAddress address={state.seeder} /> may seed it
                </>
              ),
          },
          { name: "Fee recipient", value: recipients.fee ? <ShortAddress address={recipients.fee} /> : "None: the buy wall takes the market's whole part" },
          { name: "Rewards recipient", value: recipients.rewards ? <ShortAddress address={recipients.rewards} /> : "None: no reward share" },
        ]}
      />
      <p className={facts.note}>None of these can change, but each recipient may hand its own role to another wallet.</p>
    </FactPart>
  );
}

const DAYS = Number(STREAM_SECONDS / 86_400n);
/** Why nothing can be staked on a contained token's home market until its unlock (`HOOK-60`, #376): the panel's line and the closed stake forms' reason. */
export const CONTAINED_STAKING = "Staking opens at the unlock: this token is contained, and its transfer hook refuses every stake until then.";

/**
 * The market's staking (docs/spec/pool4-for-solana.md, In Aviary; POOL4-67; #327): who its reward share
 * goes to, the stake pool's figures brought up to the clock read at the same slot, and the connected
 * wallet's stake and what Claim would pay it now. Its forms are the strategy's own, under Actions.
 */
function StakingPart({ staking, contained, token, decimals, wallet, viewer }: { staking: StakingReading; contained: boolean; token: Token; decimals: number; wallet: string | null; viewer: string | null }) {
  const amount = (raw: bigint) => <Tokens raw={raw} token={token} decimals={decimals} />;
  if (!staking.hasShare) {
    return (
      <FactPart title="Staking">
        <FactList facts={[{ name: "Staking", value: "None: this market has no reward share, so it has nothing to stream to stakers" }]} />
      </FactPart>
    );
  }
  const goesTo = !staking.rewardsRecipient ? (
    "Nobody: the market has no rewards recipient, so its reward share can never stream to stakers"
  ) : staking.streams ? (
    <>
      Stakers, through the market&apos;s stake pool <ShortAddress address={staking.pool} />, for good: no key signs for it
    </>
  ) : (
    <>
      A wallet, <ShortAddress address={staking.rewardsRecipient} />, not stakers: the rewards recipient may hand its role to the market&apos;s stake pool, for good
    </>
  );
  const yours =
    wallet === null ? (
      "Connect a wallet to see your stake and what it can claim"
    ) : viewer !== wallet || !staking.wallet ? (
      "Reading your wallet's stake…"
    ) : staking.wallet.staked === 0n ? (
      "None: your wallet has nothing staked here"
    ) : staking.wallet.ataTaken ? (
      <>
        {amount(staking.wallet.staked)}{" "}
        <Sub>
          your associated token account for the token, <ShortAddress address={staking.wallet.ataTaken.ata} />, belongs to another wallet, <ShortAddress address={staking.wallet.ataTaken.by} />, so the program will not pay into it: claim or unstake into another account of the token you own, under <a href="#actions">Actions</a>
        </Sub>
      </>
    ) : (
      amount(staking.wallet.staked)
    );
  // Whether the stake pool can open, and whether an open one is fed (POOL4-62; release 0.2.1 opens only a
  // pool its market will feed, and R2-05 of #326 asks that a pool 0.2.0 opened unfed be labelled so).
  // While the token is contained nothing can be staked and the stream waits (HOOK-60): the pool's state matters only from the unlock.
  const pool = contained ? (
    <>{CONTAINED_STAKING} The reward share waits in the market as rewards owed and streams to the first stakers after the unlock.</>
  ) : staking.open ? (
    staking.streams ? null : !staking.rewardsRecipient ? (
      "Open, but never fed: it was opened, which release 0.2.0 allowed, on a market with no rewards recipient, so it earns its stakers nothing"
    ) : (
      "Open, but not fed: it was opened while the reward share went to a wallet, which release 0.2.0 allowed, and earns its stakers nothing until the rewards recipient hands its role to it"
    )
  ) : !staking.rewardsRecipient ? null : !staking.streams ? (
    "Not open: staking opens once the rewards recipient hands its role to the stake pool, and then anyone may open it under Actions, paying its rent"
  ) : staking.budgetLeft === 0n ? (
    "Cannot open: the market can earn no more reward share, its cap no longer falling and nothing owed or pending, so nothing would ever feed it"
  ) : (
    <>
      Not open yet: anyone may open it under Actions, paying its rent<Sub>the reward share waits in the market until then</Sub>
    </>
  );
  const mine = wallet !== null && viewer === wallet && staking.wallet && staking.wallet.staked > 0n ? staking.wallet : null;
  return (
    <FactPart title="Staking">
      <FactList
        facts={[
          { name: "Reward share goes to", value: goesTo },
          pool && { name: "Stake pool", value: pool },
          staking.open && { name: "Staked", value: <>{amount(staking.staked)} in {formatInteger(Number(staking.positions))} {staking.positions === 1n ? "position" : "positions"}</> },
          staking.open && {
            name: "Left to stream",
            value:
              staking.leftToStream === 0n ? (
                "Nothing: everything that arrived has streamed"
              ) : staking.leftover ? (
                <>{amount(staking.leftToStream)} <Sub>left over from rounding by release 0.2.0: the next stake streams it over {DAYS} days</Sub></>
              ) : staking.paused ? (
                <>{amount(staking.leftToStream)} <Sub>paused while nothing is staked: the stream&apos;s end moves later</Sub></>
              ) : (
                <>{amount(staking.leftToStream)} until {formatDate(new Date(Number(staking.streamEnd) * 1000))}</>
              ),
          },
          staking.open && staking.leftToStream > 0n && !staking.paused && !staking.leftover && { name: "Rate now", value: <>{amount(staking.perDay)} a day</> },
          // Beside the rate (POOL4-67, S044 of #326): the stream ends when the budget is spent, so a week's rate is no lasting yield.
          staking.open && staking.streams && {
            name: "Reward budget left",
            value: (
              <>
                {amount(staking.budgetLeft)} <Sub>all the reward share this market can still stream, at most: once it has streamed, nothing more arrives and the rate falls to 0</Sub>
              </>
            ),
          },
          staking.open && { name: "Streamed in", value: <>{amount(staking.streamedIn)} since staking opened</> },
          staking.open && { name: "Claimed by stakers", value: amount(staking.claimed) },
          staking.open && { name: "Your stake", value: yours },
          mine && { name: "You can claim now", value: <>{amount(mine.claimable)} <Sub>brought up to the chain&apos;s clock at this slot, as Claim would pay it</Sub></> },
        ]}
      />
      <p className={facts.note}>
        Each arrival streams to stakers over {DAYS} days, shared by stake for the time it is held. No lockup: {contained ? "once the token unlocks, " : ""}stake, claim or unstake any amount at any time, under <a href="#actions">Actions</a>.
      </p>
    </FactPart>
  );
}
