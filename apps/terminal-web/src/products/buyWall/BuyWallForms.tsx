"use client";

// The buy wall AMM's own forms, under Actions after the strategy's metadata forms (docs/spec/pool4-for-solana.md,
// Aviary's panel; docs/spec/keeper-runner.md, How Aviary shows it; #57):
//
// - each keeper job due on the market, by the due rules the keeper runner itself uses
//   (`GET /v1/markets/{market}/keeper`, from packages/keeper-jobs), as a button that prepares the
//   job's metadata action for the viewer's own wallet, simulates it and leads to the same review as
//   every transaction in Aviary, with what it would move and the runner's last attempt at it;
// - the handover of each recipient role, offered only to the wallet holding that role, and to the
//   rewards recipient the handover to the market's stake pool, for good (#327, POOL4-67).
//
// Staking's own forms, `open_staking`, `stake`, `claim` and `unstake`, stay the strategy's metadata
// forms under Actions, every account computed from the market and the wallet; this module says which
// of them the market closes now.
//
// The forms are filled from the market's state, the panel's own read (./useBuyWallRead), so nobody
// types a recipient's wallet: a payout names the wallet the market or the program names.
import Link from "next/link";
import { generateKeyPairSigner, getTransactionDecoder, getTransactionEncoder, isAddress, partiallySignTransaction, type KeyPairSigner } from "@solana/kit";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { STREAM_SECONDS } from "buy-wall-amm-scripts/client/constants/buyWallAmm.ts";
import { MarketKeeper, PreparedAction, PreparedStakingPayout, type Market, type MarketRead } from "terminal-api/contract";
import { readBuyWall, type BuyWallReading } from "terminal-api/products/buy-wall";
import { getFromApi, postToApi } from "@/api";
import { ShortAddress } from "@/components/Address";
import forms from "@/components/forms/Forms.module.css";
import { TransactionReview } from "@/components/forms/TransactionReview";
import { useReview } from "@/components/forms/useReview";
import { PanelFrame, useLoad, type Loaded } from "@/components/Panel";
import { useWallet } from "@/components/wallet/WalletProvider";
import { BRAND } from "@/brand";
import type { MintInfo } from "@/formValues";
import { formatAge, formatDate, formatTokenAmount, shortAddress } from "@/format";
import { formatSol, outcomeText, waitingReason } from "@/keeperText";
import { ROUTES } from "@/routes";
import { parseAmount, writeAmount } from "@/trade";
import type { ClosedForms } from "../registry";
import { CONTAINED_STAKING, decodedRead, UNREADABLE } from "./BuyWallPanel";
import { refreshBuyWall, tokenOf, useBuyWallState, type BuyWallRead } from "./useBuyWallRead";
import styles from "./BuyWall.module.css";

type Due = MarketKeeper["due"][number];

/**
 * The strategy's metadata forms these forms fill in (PIPESCOPE-162), which Actions then leaves out: the
 * four keeper jobs and both handovers, so a handover is offered only to the wallet holding the role
 * and nobody types a payout's wallet. The seed's form stays, for a market created elsewhere.
 */
export const BUY_WALL_FORMS = ["place_wall", "settle", "pay_rewards", "stream_rewards", "sweep_fees", "set_fee_recipient", "set_rewards_recipient"] as const;
/** The wallets a payout pays: the market's recipients, and the program's designer and suite wallets. */
export type PayoutWallets = { fee: string | null; rewards: string | null; designer: string | null; suite: string };
type FormValues = { args: Record<string, string>; inputs: Record<string, string> };

/**
 * A due job's form as the strategy's metadata action takes it (programs/buy-wall-amm/metadata.json):
 * `pay_rewards` names the rewards recipient, `sweep_fees` its slot and that slot's wallet. Null for a
 * job no wallet can be paid by yet (slot 1 while the designer share has no wallet).
 */
export function jobFormValues(unit: Pick<Due, "job" | "slot">, wallets: PayoutWallets): FormValues | null {
  switch (unit.job) {
    case "pay_rewards":
      return wallets.rewards ? { args: {}, inputs: { rewards_recipient: wallets.rewards } } : null;
    case "sweep_fees": {
      const wallet = unit.slot === 0 ? wallets.fee : unit.slot === 1 ? wallets.designer : wallets.suite;
      return wallet ? { args: { slot: String(unit.slot) }, inputs: { recipient: wallet } } : null;
    }
    default:
      return { args: {}, inputs: {} };
  }
}

const NOT_STAKED = "Your wallet has nothing staked on this market.";
/** The title of this module's claim and unstake into another account than the associated token account (#363). */
const ELSEWHERE = "Claim or unstake into another account";
/** The keys of its two reviews among the forms being used, each kept on screen until its own review is left. */
const ELSEWHERE_CLAIM = "claim:elsewhere";
const ELSEWHERE_UNSTAKE = "unstake:elsewhere";
const NOT_OPEN = "Staking is not open on this market yet: Open staking first, which anyone may do.";

/**
 * The buy wall AMM's metadata forms a market closes (#250, PIPESCOPE-204): the seed, once the market
 * is seeded, since the program seeds a market once (docs/spec/pool4-for-solana.md, `seed`); Open
 * staking before the seed, on a market with no reward share, once its stake pool is open, and while its
 * rewards recipient is not the stake pool or it has no reward budget left (#363); Stake,
 * Claim and Unstake while it is not; and Claim and Unstake for the connected `wallet` while it has
 * nothing staked (#327). Not known (null) while the market is read, or while the read is not yet the
 * connected wallet's, so no form shows a pass before it is; nothing when the read fails or cannot be decoded.
 */
export function buyWallClosedForms(read: Loaded<BuyWallRead | MarketRead>, wallet: string | null): ClosedForms | null {
  if (read.status === "loading") return null;
  const decoded = read.status === "loaded" ? decodedRead(read.data) : null;
  if (!decoded) return {};
  const viewer = read.status === "loaded" && "viewer" in read.data ? read.data.viewer : null;
  // The wallet's own closures only from a read made for it: one made for another wallet (or none) closes
  // only what holds for every wallet, so Actions keeps its forms while the wallet's read is on its way.
  const own = wallet !== null && viewer === wallet;
  const { state, staking } = decoded;
  const closed: Record<string, string> = {};
  if (state.status === 2) closed.seed = `This market was seeded on ${formatDate(new Date(Number(state.seedTime) * 1000))} by ${shortAddress(state.seeder)}, and a buy wall market is seeded only once.`;
  if (staking.open) closed.open_staking = `Staking is open on this market already: its stake pool is ${shortAddress(staking.pool)}.`;
  else if (!staking.hasShare) closed.open_staking = "This market has no reward share, so it has nothing to stream to stakers and staking cannot open.";
  else if (state.status !== 2) closed.open_staking = "Staking opens once the market is seeded.";
  // Staking opens only where it will be fed (POOL4-62, release 0.2.1): the program refuses a market whose
  // rewards recipient is not its stake pool (`RewardsNotStaked`) or that can earn no more reward share (`NoRewardBudget`).
  else if (!staking.rewardsRecipient) closed.open_staking = "This market has no rewards recipient, so its reward share can never stream to stakers and staking cannot open.";
  else if (!staking.streams)
    closed.open_staking = `Staking opens only on a market whose reward share streams to its stakers: its rewards recipient, ${shortAddress(staking.rewardsRecipient)}, has not handed its role to the stake pool, so nothing would ever feed it.`;
  else if (staking.budgetLeft === 0n) closed.open_staking = "This market can earn no more reward share: its cap no longer falls and nothing is owed or pending, so a stake pool would never be fed.";
  // A contained token's hook refuses every stake until its unlock, so nothing can be staked, claimed or unstaked before it (HOOK-60, #376).
  if (decoded.contained) for (const form of ["stake", "claim", "unstake"]) closed[form] = CONTAINED_STAKING;
  else if (!staking.open) for (const form of ["stake", "claim", "unstake"]) closed[form] = NOT_OPEN;
  else if (own && staking.wallet && staking.wallet.staked === 0n) closed.claim = closed.unstake = NOT_STAKED;
  // The metadata forms pay the associated token account, which the program refuses once it belongs to
  // another wallet (`RecipientAccountNotTheirs`): this module's own forms pay another account (#363).
  else if (own && staking.wallet?.ataTaken)
    closed.claim = closed.unstake = `Your associated token account for the token, ${shortAddress(staking.wallet.ataTaken.ata)}, belongs to another wallet, ${shortAddress(staking.wallet.ataTaken.by)}, which the program refuses to pay: claim or unstake into another account you own below, under ${ELSEWHERE}.`;
  return closed;
}

/** Which forms the market closes for the connected wallet, from the read the panel and these forms share. */
export function useBuyWallClosedForms(market: Market): ClosedForms | null {
  const { state } = useBuyWallState(market);
  const { account } = useWallet();
  const wallet = account?.address ?? null;
  return useMemo(() => buyWallClosedForms(state, wallet), [state, wallet]);
}

const walletsOf = (reading: BuyWallReading): PayoutWallets => ({ fee: reading.recipients.fee, rewards: reading.recipients.rewards, designer: reading.fee.designerWallet, suite: reading.fee.suiteWallet });

export function BuyWallForms({ market }: { market: Market }) {
  const { account } = useWallet();
  const { state, retry } = useBuyWallState(market);
  // The due jobs are asked again with each read of the market, so the buttons follow the panel.
  const slot = state.status === "loaded" ? state.data.slot : null;
  const load = useCallback((signal: AbortSignal) => getFromApi(`/v1/markets/${encodeURIComponent(market.address)}/keeper`, MarketKeeper, { signal }), [market.address, slot]); // eslint-disable-line react-hooks/exhaustive-deps
  const { state: keeper } = useLoad(load);
  return (
    <PanelFrame title="Buy wall AMM: keeper jobs and roles" what="the market's state" state={state} retry={retry}>
      {(read) => <BuyWallFormsBody market={market} read={read} keeper={keeper} wallet={account?.address ?? null} now={new Date()} />}
    </PanelFrame>
  );
}

/** The forms from a read of the market and its due jobs; `wallet` is the connected wallet's address. */
export function BuyWallFormsBody({ market, read, keeper, wallet, now }: { market: Market; read: MarketRead & { viewer?: string | null }; keeper: Loaded<MarketKeeper>; wallet: string | null; now: Date }) {
  // A job pressed here stays on screen until its review is left, so its confirmation and link are
  // not lost when the next read of the market finds it done; a handover likewise, after the role has moved.
  const [pressed, setPressed] = useState<Record<string, Due>>({});
  const [handing, setHanding] = useState<Record<string, true>>({});
  const decoded = decodedRead(read);
  if (!decoded) return <p role="alert">{UNREADABLE}</p>;
  const { state, mint, staking } = decoded;
  const own = wallet !== null && "viewer" in read && read.viewer === wallet;
  const reading = readBuyWall(state, { supply: mint.supply, now: decoded.now });
  const wallets = walletsOf(reading);
  const token = market.mints.find((m) => m.mint === tokenOf(market));
  const tokens = (raw: string) => `${formatTokenAmount(BigInt(raw), mint.decimals)}`;
  const tokenLabel = token ? <TokenName market={market} /> : <ShortAddress address={state.tokenMint} />;
  const due = keeper.status === "loaded" ? keeper.data.due : [];
  const shown = [...due, ...Object.values(pressed).filter((p) => !due.some((d) => d.key === p.key))];
  // A handover is offered only to the wallet holding the role.
  const roles = (
    [
      { action: "set_fee_recipient", role: "fee recipient", holds: wallet !== null && wallet === wallets.fee },
      { action: "set_rewards_recipient", role: "rewards recipient", holds: wallet !== null && wallet === wallets.rewards },
    ] as const
  ).filter((r) => wallet && (r.holds || handing[r.action]));
  const handingOf = (action: string) => ({
    onStart: () => setHanding((now) => ({ ...now, [action]: true })),
    onLeave: () =>
      setHanding((now) => {
        const { [action]: _left, ...rest } = now;
        return rest;
      }),
  });

  return (
    <div className={styles.forms}>
      <section className={styles.group} aria-labelledby={`${market.address}-keeper`}>
        <h3 id={`${market.address}-keeper`} className={forms.subheading}>
          Keeper jobs due
        </h3>
        <p className={forms.note}>
          Anyone may run them, and {BRAND.name}&apos;s keeper runner does, from its own wallet; each is simulated for yours before you sign. <Link href={ROUTES.keeper}>The keeper page</Link> shows what the runner is doing.
        </p>
        {keeper.status === "loading" && <p className={forms.note}>Reading which jobs are due…</p>}
        {keeper.status === "failed" && <p role="alert">Could not read which keeper jobs are due. {keeper.message}</p>}
        {keeper.status === "loaded" && (
          <>
            {!keeper.data.records.ok && <p className={forms.note}>The keeper runner&apos;s records could not be read: {keeper.data.records.error}.</p>}
            {shown.length === 0 ? (
              <p>No keeper job is due on this market now.</p>
            ) : (
              <ul className={styles.jobs}>
                {shown.map((unit) => {
                  const values = jobFormValues(unit, wallets);
                  return (
                    <li key={unit.key} className={styles.job}>
                      <JobLine id={`${market.address}-${unit.key}`} unit={unit} wallets={wallets} tokens={tokens} tokenLabel={tokenLabel} now={now} />
                      {values ? (
                        <ActionButton
                          market={market}
                          action={unit.job}
                          values={values}
                          label="Simulate this job"
                          describedBy={`${market.address}-${unit.key}`}
                          onStart={() => setPressed((now) => ({ ...now, [unit.key]: unit }))}
                          onLeave={() =>
                            setPressed((now) => {
                              const { [unit.key]: _left, ...rest } = now;
                              return rest;
                            })
                          }
                        />
                      ) : (
                        <p className={forms.note}>It waits: there is no wallet to pay yet.</p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </section>
      {roles.map(({ action, role, holds }) => (
        <Handover key={action} market={market} action={action} role={role} current={wallet!} holds={holds} {...handingOf(action)} />
      ))}
      {/* Kept, once pressed, until its review is left: an unstake of everything closes the position it is offered for. */}
      {wallet && (handing[ELSEWHERE_CLAIM] || handing[ELSEWHERE_UNSTAKE] || (own && staking.open && staking.wallet?.ataTaken && staking.wallet.staked > 0n)) ? (
        <PayElsewhere market={market} staked={staking.wallet?.staked ?? 0n} taken={staking.wallet?.ataTaken ?? null} decimals={mint.decimals} claim={handingOf(ELSEWHERE_CLAIM)} unstake={handingOf(ELSEWHERE_UNSTAKE)} unstaking={Boolean(handing[ELSEWHERE_UNSTAKE])} />
      ) : null}
      {/* Kept, once pressed, until its review is left: the handover itself makes the market stream (code review). */}
      {wallet && (handing[TO_STAKE_POOL] || (staking.hasShare && !staking.streams && wallet === wallets.rewards)) ? (
        <StakePoolHandover market={market} pool={staking.pool} open={staking.open} holds={wallet === wallets.rewards} {...handingOf(TO_STAKE_POOL)} />
      ) : null}
    </div>
  );
}

const TITLES: Record<string, string> = { place_wall: "Place the buy wall", settle: "Settle the tokens waiting to burn", pay_rewards: "Pay the rewards", stream_rewards: "Stream the rewards to stakers" };
const STREAM_DAYS = Number(STREAM_SECONDS / 86_400n);
const SLOT_TITLES = ["Sweep the fee recipient's share", "Sweep the designer share", "Sweep the suite share"];

function TokenName({ market }: { market: Market }) {
  const token = market.mints.find((m) => m.mint === tokenOf(market))!;
  return token.symbol ?? token.token?.symbol ?? token.token?.name ? <>{token.symbol ?? token.token?.symbol ?? token.token?.name}</> : <ShortAddress address={token.mint} />;
}

/** The keeper runner's last attempt at a job, in words: "parked after its last retry: ...". */
function attempt(last: NonNullable<Due["last"]>): string {
  const said = last.outcome === "held" || last.outcome === "parked" ? waitingReason(last) : `${outcomeText(last)}${last.error ? `: ${last.error}` : ""}`;
  return said.charAt(0).toLowerCase() + said.slice(1);
}

/** What a due job is, what it would move, and the keeper runner's last attempt at it. */
function JobLine({ id, unit, wallets, tokens, tokenLabel, now }: { id: string; unit: Due; wallets: PayoutWallets; tokens: (raw: string) => string; tokenLabel: React.ReactNode; now: Date }) {
  const owed = unit.owed ?? "0";
  const title = unit.job === "sweep_fees" ? (SLOT_TITLES[unit.slot ?? -1] ?? `Sweep fee slot ${unit.slot}`) : (TITLES[unit.job] ?? unit.job);
  const slotWallet = unit.slot === 0 ? wallets.fee : unit.slot === 1 ? wallets.designer : wallets.suite;
  const what =
    unit.job === "place_wall" ? (
      <>{formatSol(Number(owed))} waiting for the wall or spent by it, to place again</>
    ) : unit.job === "settle" ? (
      <>
        {tokens(owed)} {tokenLabel} waiting to burn: the reward share is kept, the rest burned
      </>
    ) : unit.job === "pay_rewards" ? (
      <>
        {tokens(owed)} {tokenLabel} to {wallets.rewards ? <ShortAddress address={wallets.rewards} /> : "nobody yet"}
      </>
    ) : unit.job === "stream_rewards" ? (
      <>
        {tokens(owed)} {tokenLabel} into the stake pool, streaming to stakers over {STREAM_DAYS} days with what has not streamed yet
      </>
    ) : unit.job === "sweep_fees" ? (
      <>
        {formatSol(Number(owed))} to {slotWallet ? <ShortAddress address={slotWallet} /> : "no wallet yet"}
      </>
    ) : null;
  const last = unit.last;
  return (
    <div className={styles.jobText}>
      <h4 id={id} className={forms.subheading}>
        {title}
      </h4>
      {what && <p className={forms.line}>{what}</p>}
      <p className={forms.note}>
        {last ? `${BRAND.name}'s keeper runner, ${formatAge(new Date(last.at), now)}: ${attempt(last)}.` : `${BRAND.name}'s keeper runner has not tried it yet.`}
        {unit.due_since && <> Due since {formatAge(new Date(unit.due_since), now)}.</>}
      </p>
    </div>
  );
}

/** A custom action of the market's strategy, filled in, as a button that prepares and simulates it for the connected wallet and leads to its review. */
function ActionButton({ market, action, values, label, describedBy, disabled = false, onStart, onLeave }: { market: Market; action: string; values: FormValues; label: string; describedBy?: string; disabled?: boolean; onStart?: () => void; onLeave?: () => void }) {
  const { account, openMenu } = useWallet();
  const trader = account?.address ?? null;
  const mints: MintInfo[] = useMemo(() => market.mints.map((m) => ({ mint: m.mint, symbol: m.symbol, token: m.token, decimals: m.decimals })), [market.mints]);
  const version = JSON.stringify(values);
  const prepare = useCallback(() => postToApi("/v1/actions/prepare", { market: market.address, action, ...values, trader }, PreparedAction), [market.address, action, values, trader]);
  const { review, start, handlers } = useReview({ prepare, about: { market: market.address, strategy: market.strategy }, version: hashOf(version), trader, onConfirmed: () => refreshBuyWall(market.address) });
  const mintOf = (mint: string) => mints.find((m) => m.mint === mint) ?? null;
  const leave = () => {
    handlers.onBack();
    onLeave?.();
  };
  if (review) return <TransactionReview title="Review this action" building="Building it and simulating it, exactly as it would be signed." review={review} mintOf={mintOf} {...handlers} onBack={leave} />;
  return (
    <div className={forms.actions}>
      {account ? (
        <button
          type="button"
          className={forms.simulate}
          disabled={disabled}
          aria-describedby={describedBy}
          onClick={() => {
            onStart?.();
            start();
          }}
        >
          {label}
        </button>
      ) : (
        <button type="button" className={forms.simulate} onClick={openMenu}>
          Connect wallet
        </button>
      )}
    </div>
  );
}

/** A form's values as the number `useReview` leaves a review on when it changes. */
export function hashOf(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return hash;
}

/** The key of the rewards recipient's handover to the stake pool among the handovers being made. */
const TO_STAKE_POOL = "set_rewards_recipient:stake_pool";

/**
 * The rewards recipient's handover to the market's stake pool (docs/spec/pool4-for-solana.md, Where the
 * rewards come from; POOL4-62, POOL4-67): the reward share streams to stakers from then on, for good,
 * since no key signs for the stake pool. Nothing to type: the pool is computed from the market.
 */
function StakePoolHandover({ market, pool, open, holds, onStart, onLeave }: { market: Market; pool: string; open: boolean; holds: boolean; onStart: () => void; onLeave: () => void }) {
  const id = useId();
  return (
    <section className={styles.group} aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className={forms.subheading}>
        Stream the reward share to stakers
      </h3>
      <p className={forms.line}>
        {holds
          ? "Your wallet is this market's rewards recipient, and its reward share comes to you. You can hand the role to the market's stake pool instead, so the reward share streams to everyone who stakes the token, with what the market owes you in rewards now. This is for good: no key signs for the stake pool, so nobody, you included, can ever hand the role back or on."
          : "The role has gone to the market's stake pool, for good: the reward share streams to stakers from now on."}
      </p>
      {!open && <p className={forms.note}>Staking is not open on this market yet: the rewards wait in the market until anyone opens it under Actions.</p>}
      <p className={forms.note}>
        The stake pool: <ShortAddress address={pool} />
      </p>
      <ActionButton market={market} action="set_rewards_recipient" values={{ args: { new: pool }, inputs: {} }} label="Simulate the handover to the stake pool" onStart={onStart} onLeave={onLeave} />
    </section>
  );
}

/** The handover of a recipient role, for the wallet holding it: the new wallet, then simulate and review. */
function Handover({ market, action, role, current, holds, onStart, onLeave }: { market: Market; action: "set_fee_recipient" | "set_rewards_recipient"; role: string; current: string; holds: boolean; onStart: () => void; onLeave: () => void }) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const next = typed.trim();
  const problem = !next ? "Enter the wallet to hand the role to." : !isAddress(next) ? "This is not a Solana address." : next === current ? "That is your wallet, which already holds the role." : null;
  return (
    <section className={styles.group} aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className={forms.subheading}>
        Hand over the {role} role
      </h3>
      <p className={forms.line}>
        {holds
          ? `Your wallet is this market's ${role}. You can hand the role, and everything it is owed, to another wallet in one step; nobody else can, and it cannot be undone except by the new holder. Check the address: a mistyped wallet keeps the role for good.`
          : `The role has left your wallet for ${shortAddress(next)}.`}
      </p>
      {holds && (
        <div className={forms.field}>
          <label htmlFor={`${id}-new`} className={forms.fieldLabel}>
            New {role}
          </label>
          <div className={forms.control}>
            <input id={`${id}-new`} type="text" value={typed} onChange={(e) => setTyped(e.target.value)} spellCheck={false} autoComplete="off" aria-invalid={next && problem ? true : undefined} aria-describedby={`${id}-problem`} />
          </div>
          {next && problem && (
            <span id={`${id}-problem`} className={forms.reason}>
              {problem}
            </span>
          )}
        </div>
      )}
      <ActionButton market={market} action={action} values={{ args: { new: next }, inputs: {} }} label="Simulate the handover" disabled={problem !== null} onStart={onStart} onLeave={onLeave} />
    </section>
  );
}

/**
 * Claim and unstake into another account of the token than the staker's associated token account,
 * which belongs to another wallet (docs/spec/pool4-for-solana.md, In Aviary; POOL4-64, POOL4-67; R2-02
 * of #326; #363): `POST /v1/buy-wall/staking/prepare` pays the wallet's own account of the token holding
 * the most, or, when it owns none, a new one at a fresh address made in the page for each review, never
 * sent anywhere, which signs only when the transaction creates that account.
 */
type Lifecycle = { onStart: () => void; onLeave: () => void };
function PayElsewhere({ market, staked, taken, decimals, claim, unstake, unstaking }: { market: Market; staked: bigint; taken: { ata: string; by: string } | null; decimals: number; claim: Lifecycle; unstake: Lifecycle; unstaking: boolean }) {
  const id = useId();
  const [typed, setTyped] = useState(() => writeAmount(staked, decimals));
  const parsed = parseAmount(typed, decimals);
  const problem =
    parsed.kind === "empty" ? (typed.trim() ? "Unstake more than 0." : "Enter the tokens to unstake.") : parsed.kind === "invalid" ? parsed.reason : parsed.value > staked ? `That is more than your stake, ${formatTokenAmount(staked, decimals)}.` : null;
  const amount = parsed.kind === "amount" ? String(parsed.value) : "";
  const unstakeArgs = useMemo(() => ({ amount }), [amount]);
  return (
    <section className={styles.group} aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className={forms.subheading}>
        {ELSEWHERE}
      </h3>
      {taken && (
        <p className={forms.line}>
          Your associated token account for the token, <ShortAddress address={taken.ata} />, belongs to another wallet, <ShortAddress address={taken.by} />, so the program will not pay into it. These pay another account of the token your wallet owns instead, or, if it owns none, a new one made at a fresh address in the same transaction, which your wallet pays the rent of.
        </p>
      )}
      <p className={forms.note}>The review names the account each pays before you sign. Your stake is {formatTokenAmount(staked, decimals)} tokens.</p>
      <PayoutButton market={market} action="claim" args={NO_ARGS} label="Simulate claiming into another account" {...claim} />
      <div className={forms.field}>
        <label htmlFor={`${id}-amount`} className={forms.fieldLabel}>
          Tokens to unstake
        </label>
        <div className={forms.control}>
          {/* Read-only while its review is open: an edit would leave the review behind for other values. */}
          <input id={`${id}-amount`} type="text" inputMode="decimal" value={typed} readOnly={unstaking} onChange={(e) => setTyped(e.target.value)} spellCheck={false} autoComplete="off" aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${id}-problem` : undefined} />
        </div>
        {problem && (
          <span id={`${id}-problem`} className={forms.reason}>
            {problem}
          </span>
        )}
      </div>
      <PayoutButton market={market} action="unstake" args={unstakeArgs} label="Simulate unstaking into another account" disabled={problem !== null} {...unstake} />
    </section>
  );
}

const NO_ARGS: Record<string, string> = {};

/** One of `PayElsewhere`'s actions as a button that prepares and simulates it for the connected wallet, then its review, naming the account it pays. */
function PayoutButton({ market, action, args, label, disabled = false, onStart, onLeave }: { market: Market; action: "claim" | "unstake"; args: Record<string, string>; label: string; disabled?: boolean; onStart: () => void; onLeave: () => void }) {
  const { account, openMenu } = useWallet();
  const trader = account?.address ?? null;
  const fresh = useRef<KeyPairSigner | null>(null);
  const mints: MintInfo[] = useMemo(() => market.mints.map((m) => ({ mint: m.mint, symbol: m.symbol, token: m.token, decimals: m.decimals })), [market.mints]);
  const prepare = useCallback(async () => {
    fresh.current = await generateKeyPairSigner();
    return postToApi("/v1/buy-wall/staking/prepare", { market: market.address, action, args, trader, new_account: fresh.current.address }, PreparedStakingPayout);
  }, [market.address, action, args, trader]);
  const { review, start, handlers } = useReview({ prepare, about: { market: market.address, strategy: market.strategy }, version: hashOf(`${action}:${JSON.stringify(args)}`), trader, onConfirmed: () => refreshBuyWall(market.address) });
  // The fresh account's keypair signs only a transaction that creates it.
  const presign = useCallback(
    async (bytes: Uint8Array) => {
      const ready = review && "prepared" in review ? review.prepared : null;
      if (!fresh.current || !ready?.payout.created) return bytes;
      const signed = await partiallySignTransaction([fresh.current.keyPair], getTransactionDecoder().decode(bytes));
      return new Uint8Array(getTransactionEncoder().encode(signed));
    },
    [review],
  );
  const mintOf = (mint: string) => mints.find((m) => m.mint === mint) ?? null;
  // However its review ends (left, or dropped because the wallet changed), the section is told, so it is kept no longer than the review.
  const started = useRef(false);
  useEffect(() => {
    if (review) started.current = true;
    else if (started.current) {
      started.current = false;
      onLeave();
    }
  }, [review, onLeave]);
  if (review) {
    const prepared = "prepared" in review ? review.prepared : null;
    return (
      <>
        {prepared && (
          <p className={forms.note}>
            {prepared.payout.created ? "Pays a new account of the token, made in this transaction at " : "Pays your account of the token "}
            <ShortAddress address={prepared.payout.account} />
            {prepared.payout.created ? ", owned by your wallet, which pays its rent." : "."}
          </p>
        )}
        <TransactionReview title="Review this action" building="Building it and simulating it, exactly as it would be signed." review={review} mintOf={mintOf} presign={presign} {...handlers} />
      </>
    );
  }
  return (
    <div className={forms.actions}>
      {account ? (
        <button
          type="button"
          className={forms.simulate}
          disabled={disabled}
          onClick={() => {
            onStart();
            start();
          }}
        >
          {label}
        </button>
      ) : (
        <button type="button" className={forms.simulate} onClick={openMenu}>
          Connect wallet
        </button>
      )}
    </div>
  );
}
