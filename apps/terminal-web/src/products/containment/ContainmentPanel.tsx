"use client";

// The containment panel on a contained token's home market page (docs/spec/containment-hook.md, "In
// Aviary"; #76, #376), above the tax or buy wall panel: that the token is contained, with the rule in
// one line, and whether its home market is open yet (C012 of #374); the tax or fees collected against
// the unlock goal, as a number and a bar; the unlock deadline and the time left; the Unlock button once
// the unlock is due; who receives the tax and whether that can change, since a sole recipient can reach
// the goal for a fraction of its cost (`HOOK-49`), or on a buy wall home the fee recipient, the fee and
// split nothing can change and what forcing the unlock costs it and anyone else (`HOOK-61`), with the
// reward share waiting for stakers (`HOOK-71`); the supply held outside the pool (`HOOK-50`); weak terms
// (H049); what containment cannot see (`HOOK-48`); a mint's group extensions (`HOOK-11`); and once
// unlocked, when, by which of the two and, by the goal, how many swaps booked it (C040). The hook is not a strategy,
// so the panel is Aviary's own, read through `GET /v1/markets/{market}/containment` at one slot, set
// plainly in the theme's colours with no green or red, and read again as the chain moves.
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { MarketContainment, type ContainedMint } from "terminal-api/containment";
import type { Market, MarketMint } from "terminal-api/contract";
import { getFromApi } from "@/api";
import { CONTAINMENT_AFTER_UNLOCK, CONTAINMENT_REFRESH_MS } from "@/config";
import { formatDate, formatInteger } from "@/format";
import { FactList, FactPart } from "@/components/facts/Facts";
import { FACTS_STALE_EVENT } from "@/components/facts/MarketFacts";
import { TokenAmount } from "@/components/MarketsTable";
import { MintLabel } from "@/components/MintLabel";
import { PanelFrame, type Loaded } from "@/components/Panel";
import { ShortAddress } from "@/components/ShortAddress";
import { aboutSlots } from "../taxAmm/TaxPanel";
import { STREAM_SECONDS } from "buy-wall-amm-scripts/client/constants/buyWallAmm.ts";
import { Unlock, UnlockAndStake } from "./Unlock";
import { useLiveContainment } from "./live";
import { CONTAINED_RULE, deadlineWait, goalShare, newlyUnlocked, showsUnlocked, timeLeft } from "./view";
import styles from "./Containment.module.css";

export type ContainmentRead = { ok: true; value: MarketContainment } | { ok: false; message: string };

const percent = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;
const words = (name: string) => name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
const listed = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/**
 * The panel, from the page's own read and then its own: read again every `CONTAINMENT_REFRESH_MS`, as
 * the deadline passes and after an unlock lands. A market with no contained token shows nothing, nor
 * does one whose reads failed before any showed it a home market, as most tax markets never are. Each
 * read goes to the trade box's rule, and one that sees a token unlock has the facts and the page read
 * again.
 */
export function ContainmentPanel({ market, initial }: { market: Market; initial: ContainmentRead }) {
  const router = useRouter();
  const live = useLiveContainment();
  const [state, setState] = useState<Loaded<MarketContainment>>(initial.ok ? { status: "loaded", data: initial.value } : { status: "failed", message: initial.message });
  const asked = useRef(0);
  const last = useRef<MarketContainment | null>(initial.ok ? initial.value : null);
  const [home, setHome] = useState(initial.ok && initial.value.contained.length > 0);
  const publish = live?.publish;
  const load = useCallback((): Promise<MarketContainment | null> => {
    const mine = ++asked.current;
    return getFromApi(`/v1/markets/${encodeURIComponent(market.address)}/containment`, MarketContainment).then(
      (data) => {
        if (mine !== asked.current) return null;
        const before = last.current;
        last.current = data;
        if (data.contained.length) setHome(true);
        setState({ status: "loaded", data });
        publish?.(data);
        // The API reads an unlocked mint again before it answers, so the facts panel's trust flags follow now.
        if (newlyUnlocked(before, data)) {
          window.dispatchEvent(new Event(FACTS_STALE_EVENT));
          router.refresh();
        }
        return data;
      },
      // A failed reading again keeps what is shown; only a panel with nothing to show shows the failure.
      (e: unknown) => {
        if (mine === asked.current) setState((now) => (now.status === "loaded" ? now : { status: "failed", message: e instanceof Error ? e.message : String(e) }));
        return null;
      },
    );
  }, [market.address, publish, router]);

  // When the page's own read failed, the panel tries once more on its own before it shows the failure's Try again.
  const retried = useRef(initial.ok);
  useEffect(() => {
    if (retried.current) return;
    retried.current = true;
    void load();
  }, [load]);

  const shown = state.status === "loaded" ? state.data : null;
  const contained = shown?.contained.some((m) => m.status === "contained") ?? false;
  useEffect(() => {
    if (!contained) return;
    const every = setInterval(() => void load(), CONTAINMENT_REFRESH_MS);
    return () => clearInterval(every);
  }, [contained, load]);
  // Read again a second after the earliest deadline still ahead, so the Unlock button appears when it falls due.
  const wait = shown ? deadlineWait(shown) : null;
  useEffect(() => {
    if (wait === null) return;
    const timer = setTimeout(() => void load(), wait);
    return () => clearTimeout(timer);
  }, [wait, load]);

  // Once an unlock confirms, read again until the read shows it, since the API's RPC can be a slot or two behind.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const unlocked = useCallback(
    async (mint: string) => {
      for (let i = 0; i < CONTAINMENT_AFTER_UNLOCK.times && mounted.current; i++) {
        if (showsUnlocked(await load(), mint)) return;
        await new Promise((done) => setTimeout(done, CONTAINMENT_AFTER_UNLOCK.everyMs));
      }
    },
    [load],
  );

  if (shown && shown.contained.length === 0) return null;
  if (state.status === "failed" && !home) return null;
  return (
    <PanelFrame title="Containment" what="whether this market's token is contained" state={state} retry={() => void load()}>
      {(read) => read.contained.map((entry) => <ContainmentPanelBody key={entry.mint} market={market} read={read} entry={entry} onUnlocked={() => void unlocked(entry.mint)} />)}
    </PanelFrame>
  );
}

export function ContainmentPanelBody({ market, read, entry, onUnlocked }: { market: Market; read: MarketContainment; entry: ContainedMint; onUnlocked: () => void }) {
  const mintOf = (address: string): MarketMint | null => market.mints.find((m) => m.mint === address) ?? null;
  const token = mintOf(entry.mint);
  const quote = mintOf(entry.quote_mint);
  const amount = (raw: string, mint: MarketMint | null, address: string) => (
    <span data-raw={raw}>
      <TokenAmount raw={raw} decimals={mint?.decimals ?? null} mint={address} symbol={mint?.symbol ?? null} token={mint?.token ?? null} />
    </span>
  );
  const share = goalShare(entry);
  const deadline = new Date(entry.deadline * 1000);
  const isContained = entry.status === "contained";
  const onBuyWall = entry.home === "buy_wall";
  const counted = onBuyWall ? "Fees collected" : "Tax collected";
  const [reviewing, setReviewing] = useState(false);

  return (
    <div className={styles.panel}>
      {isContained ? (
        <>
          <p className={styles.state}>
            <strong className={styles.label}>Contained</strong> {CONTAINED_RULE}
          </p>
          {entry.open === false && (
            <p className={styles.state}>
              <strong className={styles.label}>Not open yet</strong> Its home market has not been seeded, so nobody can buy or sell it there, and holders can move it only into the market&apos;s vault until the market opens or the deadline unlocks it.
            </p>
          )}
        </>
      ) : (
        <p className={styles.state}>
          <strong className={styles.label}>Unlocked</strong> on {formatDate(new Date(entry.unlocked_at! * 1000))}
          {entry.unlocked_by === "goal" ? (
            entry.booked ? (
              <>
                , by reaching its goal, booked by {plural(entry.booked.swaps, "swap")} from {plural(entry.booked.traders, "trader")}: anyone can pay {onBuyWall ? "the fees that reach" : "the tax that reaches"} a goal, an insider included.
              </>
            ) : (
              ", by reaching its goal."
            )
          ) : entry.unlocked_by === "deadline" ? (
            ", by its deadline."
          ) : (
            "; whether by its goal or its deadline could not be read."
          )}{" "}
          It is now an ordinary Token-2022 token, tradable anywhere that accepts it: its transfer hook is cleared, so no transfer calls it again.
        </p>
      )}

      <FactPart title={isContained ? "The unlock" : "The unlock's terms"}>
        <FactList
          facts={[
            {
              name: counted,
              value:
                entry.collected === null ? (
                  <>Not read: the market&apos;s state cannot be read as the {onBuyWall ? "buy wall AMM" : "tax AMM"}&apos;s, so only the deadline can unlock it.</>
                ) : (
                  <span className={styles.goal}>
                    <span>
                      {amount(entry.collected, quote, entry.quote_mint)} of the goal of {amount(entry.goal, quote, entry.quote_mint)}, {shareWords(entry.collected, share)}
                    </span>
                    <span className={styles.track} role="progressbar" aria-label={`${counted} against the goal`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={share ?? 0}>
                      <span className={styles.fill} style={{ width: `${share ?? 0}%` }} />
                    </span>
                  </span>
                ),
            },
            {
              name: "Unlock deadline",
              value: (
                <>
                  <time dateTime={deadline.toISOString()}>{formatDate(deadline)}</time>
                  {isContained && <>, {timeLeft(entry.deadline, read.chain_time)}</>}
                </>
              ),
            },
          ]}
        />
        {/* The review stays open once its unlock lands, with its confirmation, though the token is no longer due. */}
        {((isContained && entry.due) || reviewing) && (
          <div className={styles.due}>
            {isContained && entry.due && (
              <p>
                The unlock is due: {entry.due === "goal" ? "the goal is reached." : "the deadline has passed."} Anyone may send the unlock from their own wallet; it frees the token for good.
              </p>
            )}
            <Unlock market={market} mint={entry.mint} onUnlocked={onUnlocked} onReviewing={setReviewing} />
            {isContained && entry.due && entry.buy_wall && entry.buy_wall.reward_share_bps > 0 && <UnlockAndStake market={market} mint={entry.mint} decimals={token?.decimals ?? null} onUnlocked={onUnlocked} onReviewing={setReviewing} />}
          </div>
        )}
      </FactPart>

      {isContained && entry.tax && (
        <FactPart title="Who could reach the goal cheaply">
          <FactList
            facts={[
              {
                name: "Tax goes to",
                value: (
                  <span className={styles.recipients}>
                    {entry.tax.recipients.map((r, i) => (
                      // A wallet may hold two recipient slots, so each line is keyed by its slot.
                      <span key={i}>
                        <ShortAddress address={r.wallet} />
                        {r.launcher ? ", the launcher" : ""}, {percent(r.of_tax_bps)}
                        {i === 0 ? " of every tax" : ""};{" "}
                      </span>
                    ))}
                    {entry.tax.burn_of_tax_bps > 0 && <span>burned, {percent(entry.tax.burn_of_tax_bps)}; </span>}
                    <span>the suite share, {percent(entry.tax.suite_of_tax_bps)}</span>
                  </span>
                ),
              },
              {
                name: "Tax authority",
                value:
                  entry.tax.authority.kind === "address" ? (
                    <>
                      <ShortAddress address={entry.tax.authority.address} />
                      {entry.tax.authority.launcher ? ", the launcher" : ""}: may change the rates inside their ranges and the tax recipients, or renounce.
                    </>
                  ) : entry.tax.authority.kind === "renounced" ? (
                    "Renounced: the rates and the tax recipients can never change again."
                  ) : (
                    "None: the rates and the tax recipients never change."
                  ),
              },
              entry.tax.pending && {
                name: "Changing",
                value: (
                  <>
                    To {percent(entry.tax.pending.buy_bps)} buy and {percent(entry.tax.pending.sell_bps)} sell from slot {formatInteger(entry.tax.pending.from_slot)}, in {aboutSlots(BigInt(entry.tax.pending.from_slot - read.slot))}.
                  </>
                ),
              },
            ]}
          />
          <p className={styles.note}>Whoever receives the tax gets most of it back, so they can reach the goal for a fraction of what it costs anyone else. The goal holds the token against others, not against them.</p>
        </FactPart>
      )}

      {isContained && entry.buy_wall && <BuyWallHome buyWall={entry.buy_wall} open={entry.open !== false} amount={(raw) => amount(raw, token, entry.mint)} />}

      {/* Before its seed nobody can sell into the pool, which holds nothing yet: the Not open yet line says so. */}
      {isContained && entry.open !== false && entry.supply && (
        <FactPart title="Supply">
          <FactList
            facts={[
              {
                name: "Outside the pool",
                value: (
                  <>
                    {amount(entry.supply.outside, token, entry.mint)}, {supplyShare(entry.supply.outside, entry.supply.total)} of the supply. Its holders can sell it into the {amount(entry.supply.quote_in_pool, quote, entry.quote_mint)} buyers paid
                    into the pool.
                  </>
                ),
              },
            ]}
          />
        </FactPart>
      )}

      {isContained && (entry.weak.goal || entry.weak.deadline) && (
        <div className={styles.warning} role="note">
          <strong className={styles.label}>Weak terms</strong>
          {entry.weak.goal &&
            (onBuyWall ? (
              <p>The goal is under {percent(read.weak_terms.goal_of_quote_reserve_bps)} of the SOL in the market&apos;s pool, so forcing the unlock costs others little.</p>
            ) : (
              <p>
                The goal is under {percent(read.weak_terms.goal_of_quote_reserve_bps)} of the market&apos;s reserve of {quote ? <MintLabel mint={quote.mint} symbol={quote.symbol} token={quote.token} /> : "its quote mint"}, virtual reserve included, so forcing the unlock costs others little.
              </p>
            ))}
          {entry.weak.deadline && <p>{deadlineWords(entry, Math.round(read.weak_terms.deadline_min_seconds / 86_400))}</p>}
        </div>
      )}

      {(isContained || entry.group_extensions.length > 0) && (
      <ul className={styles.notes}>
        {isContained && <li>Containment watches token movements, not who controls a key: a program or smart wallet holding the token can change hands without a transfer.</li>}
        {entry.group_extensions.length > 0 && (
          <li>
            This mint carries Token-2022&apos;s {listed(entry.group_extensions.map(words))} {entry.group_extensions.length === 1 ? "extension" : "extensions"}, so after its unlock some venues may still not accept it.
          </li>
        )}
      </ul>
      )}

      <p className={styles.note}>
        Read from the chain at slot {formatInteger(read.slot)}. {token ? <MintLabel mint={token.mint} symbol={token.symbol} token={token.token} /> : "The token"} {isContained ? "is" : "was"} bound to this market by Aviary&apos;s containment hook.
      </p>
    </div>
  );
}

const plural = (n: number, unit: string) => `${formatInteger(n)} ${unit}${n === 1 ? "" : "s"}`;
const STREAM_DAYS = Number(STREAM_SECONDS / 86_400n);

/** A weak deadline in words, measured from the later of the binding and the seed (C054 of #374), or from now while the market has not opened. */
function deadlineWords(entry: ContainedMint, days: number): string {
  if (entry.open === false) return `The deadline is less than ${days} days away, and the market has not opened yet.`;
  return entry.seeded_at === null ? `The deadline is less than ${days} days after the token was bound.` : `The deadline is less than ${days} days after the market opened.`;
}

/**
 * A buy wall home market's part (`HOOK-61`, `HOOK-62`, `HOOK-71`): who receives the fee, the fee and the
 * wall split, which nothing can change after creation, what booking the goal costs the fee recipient and
 * anyone else, and the reward share kept for the stakers it streams to once the token unlocks.
 */
function BuyWallHome({ buyWall, open, amount }: { open: boolean; buyWall: NonNullable<ContainedMint["buy_wall"]>; amount: (raw: string) => React.ReactNode }) {
  const cost = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;
  return (
    <FactPart title="Who could reach the goal cheaply">
      <FactList
        facts={[
          {
            name: "Fee goes to",
            value: (
              <>
                {buyWall.fee_recipient ? (
                  <>
                    <ShortAddress address={buyWall.fee_recipient.wallet} />
                    {buyWall.fee_recipient.launcher ? ", the launcher," : ""} as fee recipient
                  </>
                ) : (
                  "No fee recipient"
                )}
                : {percent(buyWall.fee_bps)} of every swap, in SOL; {percent(buyWall.wall_split_bps)} of the market&apos;s part to the buy wall. Neither the fee nor the split can ever change.
              </>
            ),
          },
          {
            name: "Forcing the unlock",
            value: (
              <>
                Forcing the unlock costs the fee recipient {cost(buyWall.force_cost.fee_recipient_bps)} of the goal and anyone else {cost(buyWall.force_cost.anyone_bps)}, washing trades from their own capital.
              </>
            ),
          },
          // Before its seed the market has no cap and no budget, so the reward share's figures would read 0 of 0.
          open && buyWall.reward_share_bps > 0 && {
            name: "Reward share",
            value: (
              <>
                {amount(buyWall.rewards_owed)} kept in the market so far for the stake pool&apos;s stakers, of a reward budget left of {amount(buyWall.reward_budget_left)}. Staking opens at the unlock, and the backlog streams to the first stakers after it over {STREAM_DAYS} days.
              </>
            ),
          },
        ]}
      />
      <p className={styles.note}>The fee recipient gets its part of every fee back, so it can reach the goal for less than anyone else. The goal holds the token against others, not against it.</p>
    </FactPart>
  );
}

/** The goal's share collected in words: "54.6%", and "under 0.1%" for some tax but less than a tenth of a percent. */
const shareWords = (collected: string, share: number | null) => (share === 0 && BigInt(collected) > 0n ? "under 0.1%" : `${share}%`);

/** A part of the supply in percent, to at most two decimal places: "20%", and "under 0.01%" for some but less than a hundredth of a percent. */
function supplyShare(part: string, total: string): string {
  const whole = BigInt(total);
  if (whole === 0n) return "0%";
  const hundredths = (BigInt(part) * 10_000n) / whole;
  return hundredths === 0n && BigInt(part) > 0n ? "under 0.01%" : `${Number(hundredths) / 100}%`;
}
