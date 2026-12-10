"use client";

// The buy wall AMM's panel on its markets' pages (docs/spec/pool4-for-solana.md, Aviary's panel; #57):
// the price and the buy wall, the token limit (the inventory cap), the tokens waiting to burn, owed and
// burned, the fee with its whole split and ledgers, and what was set at creation, in a trader's words
// with the AMM's terms in tips (#399, POOL4-73), every value read from the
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
import { Tip } from "@/components/Tip";
import { BRAND } from "@/brand";
import { formatDate, formatInteger, formatPrice, formatTokenAmount } from "@/format";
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
 * How a buy wall market works, in a trader's words, above its figures (#399), and the one place the panel
 * names Pool4's designers, saying who they are (docs/spec/pool4-for-solana.md, Aviary's panel; POOL4-73).
 */
export const INTRO = "When a sell leaves this market holding more tokens than its limit, the extra is cut out without moving the price: the tokens cut are burned, but for a reward share, and the SOL cut with them becomes a buy wall that buys the token below the price. A port of Pool4, which IMD and Adam designed for Uniswap on Ethereum.";

/**
 * A term of the buy wall AMM behind its plain words (#399, POOL4-73): what it holds, marked as having a
 * tip, which names the term and says it in full on hover, on focus and on a tap.
 */
const Term = ({ children, tip }: { children: string; tip: string }) => (
  <Tip className={styles.term} tip={tip}>
    {children}
  </Tip>
);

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
        {INTRO}{" "}
        <Term tip="From the market's own state, not its vaults: tokens waiting to burn, the wall, SOL waiting to join it and unpaid fees sit in the vaults too.">{`Read at slot ${formatInteger(read.slot)}`}</Term>.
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

/** A fact whose plain name stands for a term, which its tip names and says in full (#399, POOL4-73). */
const termed = (name: string, tip: string, value: ReactNode) => ({ name, label: <Term tip={tip}>{name}</Term>, value });

function WallPart({ reading, token, decimals }: { reading: BuyWallReading; token: Token; decimals: number }) {
  const { wall } = reading;
  return (
    <FactPart title="Price and the buy wall">
      <FactList
        facts={[
          // Which price it is (#243, PIPESCOPE-195): the curve's at the slot read, unlike the head's, the last trade's.
          { name: "Price now", value: <><Price sqrt={reading.price} decimals={decimals} /> <Sub>per token at this slot, where the next trade starts; a quote moves along the curve from here for its size</Sub></> },
          wall.placed
            ? termed("Wall buys at", "The wall's top: the highest price the placed wall buys at, set when it was placed.", <><Price sqrt={wall.top} decimals={decimals} /> or less</>)
            : { name: "Buy wall", value: "Not placed yet" },
          wall.placed && { name: "In the wall", value: <Sol raw={wall.sol} /> },
          wall.placed && { name: "Bought since placed", value: <><Tokens raw={wall.bought} token={token} decimals={decimals} />, for <Sol raw={wall.spent} /></> },
          wall.placed
            ? termed("Next wall at most", "The wall's floor: a limit for the next placement of the wall, not for the wall already placed. A keeper job places the wall again once enough SOL waits.", <FloorValue reading={reading} decimals={decimals} />)
            : termed("First wall at most", "The wall's floor: a limit for the first placement of the wall. A keeper job places it once enough SOL waits.", <FloorValue reading={reading} decimals={decimals} />),
          termed("Waiting for the wall", "Idle SOL: the SOL from cuts and the wall's part of the fee, placed as the wall by a keeper job once enough has built up.", <Sol raw={wall.idle} />),
        ]}
      />
    </FactPart>
  );
}

/**
 * How high the next wall may go (#250, POOL4-60): the wall's floor, a limit on the next placement, never on
 * the wall already placed. The program places a wall no higher than the floor nor the lowest close since
 * the placement before ("`place_wall`" step 5), and the floor then keeps crawling toward the price, so a
 * floor above the wall's top is the market's real state, not a fault, and the words say so.
 */
function FloorValue({ reading, decimals }: { reading: BuyWallReading; decimals: number }) {
  const { wall } = reading;
  // Before the first placement the seed counts as one: the lowest price since it caps that placement.
  const low = wall.lowSincePlacement !== null && (
    <>
      and no higher than the lowest price since {wall.placed ? "the wall was placed" : "the seed"}, <Price sqrt={wall.lowSincePlacement} decimals={decimals} />;{" "}
    </>
  );
  // Said only when the figures shown differ: a floor above the top by less than they show reads as the same price (#399).
  const above = wall.placed && wall.floor > wall.top && formatPrice(priceNumber(wall.floor, decimals)) !== formatPrice(priceNumber(wall.top, decimals));
  return (
    <>
      <Price sqrt={wall.floor} decimals={decimals} />{" "}
      <Sub>
        {low}this limit rises about {percentOf(FLOOR_CRAWL_BPS)} a day toward the price{above ? ", which has taken it above where the wall buys" : ""}
      </Sub>
    </>
  );
}

function CapPart({ reading, state, token, decimals }: { reading: BuyWallReading; state: BuyWallState; token: Token; decimals: number }) {
  const { cap } = reading;
  const full = cap.decayPerDay > 0n && cap.allowance >= cap.decayPerDay;
  return (
    <FactPart title="The token limit">
      <FactList
        facts={[
          termed("Limit now", "The inventory cap: the most tokens the curve may hold after a sell; a sell above it is trimmed, which never moves the price.", <><Tokens raw={cap.cap} token={token} decimals={decimals} /> <Sub>after a sell, anything above it is cut out</Sub></>),
          termed("Held for sale", "What the curve holds: the tokens buyers can buy from the market now.", <><Tokens raw={cap.held} token={token} decimals={decimals} />, {cap.cap > 0n ? percent(Number(cap.held) / Number(cap.cap)) : "0%"} of the limit</>),
          termed("Lowest limit", "The cap floor: fixed when the market was created.", <><Tokens raw={cap.floor} token={token} decimals={decimals} />, {bps(state.capFloorBps)} of the {formatTokenAmount(state.seededTokens, decimals)} seeded</>),
          termed(
            "Falls at most",
            "The cap decay: buys lower the limit by what they take out, but by no more than this a day.",
            cap.decayPerDay === 0n ? "Never: buys never lower the limit" : <><Tokens raw={cap.decayPerDay} token={token} decimals={decimals} /> a day, {bps(state.capDecayBps)} of the seeded, as buys take tokens out</>,
          ),
          cap.decayPerDay > 0n && termed("Can fall now", "The allowance built up: how far the next buys may lower the limit, building up with time to at most a day's fall.", <><Tokens raw={cap.allowance} token={token} decimals={decimals} />{full ? ", a full day's," : ""} with the next buys</>),
        ]}
      />
    </FactPart>
  );
}

function TokensPart({ reading, token, decimals }: { reading: BuyWallReading; token: Token; decimals: number }) {
  const { tokens } = reading;
  return (
    <FactPart title="Burns and rewards">
      <FactList
        facts={[
          termed("Waiting to burn", "Retired tokens: a keeper job settles them, burning them and keeping the reward share owed.", <><Tokens raw={tokens.retired} token={token} decimals={decimals} /> <Sub>cut out after sells or bought by the wall; burned, but for the reward share</Sub></>),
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
          { name: "Designer share", value: <>{bps(fee.designerBps)} of the fee ({ofSwap(fee.designerBps / 10_000)}), for Pool4&apos;s designers</> },
          { name: "Suite share", value: <>{bps(fee.suiteBps)} of the fee ({ofSwap(fee.suiteBps / 10_000)}), for {BRAND.name}&apos;s treasury</> },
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
    <FactPart title="Set at creation">
      <FactList
        facts={[
          state.rewardShareBps === 0n
            ? { name: "Reward share", value: "None" }
            : termed("Reward share", `Paid only on cut tokens that the limit's own fall matched, so the rewards never pass ${bps(state.rewardShareBps)} of how far the limit falls.`, <>{bps(state.rewardShareBps)} of the tokens cut as the limit falls, paid instead of burned</>),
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
