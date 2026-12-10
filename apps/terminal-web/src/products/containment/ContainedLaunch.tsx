"use client";

// A contained token launched from the buy wall create form (docs/spec/containment-hook.md, "In Aviary";
// #376): for a mint hooked to the containment hook, not yet bound, whose mint authority is the connected
// wallet, the form asks for an unlock goal in SOL and a deadline of at most 90 days, neither pre-filled,
// as the launch script takes them, and sends the launch in the script's two transactions, each prepared
// and simulated before the wallet opens: the market's creation with its fee accounts and `bind`, then
// the mint authority's revocation and the seed with the hook's accounts (C005 of #374).
import { getTransactionDecoder, getTransactionEncoder, partiallySignTransaction, type KeyPairSigner } from "@solana/kit";
import { useCallback, useEffect, useId, useState } from "react";
import { CONTAINMENT } from "terminal-api/config";
import { ContainableMint, PreparedContainedMarket, PreparedContainedSeed } from "terminal-api/containment";
import { getFromApi, postToApi } from "@/api";
import { NewMarket } from "@/components/create/NewMarket";
import forms from "@/components/forms/Forms.module.css";
import { TransactionReview } from "@/components/forms/TransactionReview";
import { useReview } from "@/components/forms/useReview";
import { useWallet } from "@/components/wallet/WalletProvider";
import type { MintInfo } from "@/formValues";
import { formatDate } from "@/format";
import { hashOf } from "../buyWall/BuyWallForms";
import { CONTAINED_RULE, deadlineReading, goalReading, MAX_DEADLINE_DAYS, timeLeft } from "./view";
import styles from "./Containment.module.css";

/** The API's reading of whether `mint` can be contained, asked once its facts show the containment hook (`wanted`); null until it answers. */
export function useContainableMint(mint: string, wanted: boolean): { found: ContainableMint | null; failed: string | null } {
  const [held, setHeld] = useState<{ mint: string; found: ContainableMint | null; failed: string | null } | null>(null);
  useEffect(() => {
    if (!wanted || !mint) return;
    const controller = new AbortController();
    getFromApi(`/v1/containment/mints/${encodeURIComponent(mint)}`, ContainableMint, { signal: controller.signal }).then(
      (found) => setHeld({ mint, found, failed: null }),
      (e: unknown) => !controller.signal.aborted && setHeld({ mint, found: null, failed: e instanceof Error ? e.message : String(e) }),
    );
    return () => controller.abort();
  }, [mint, wanted]);
  return held && held.mint === mint ? { found: held.found, failed: held.failed } : { found: null, failed: null };
}

/** The containment's two terms as typed, and as read. */
export type ContainTerms = { goal: string; deadline: string };

/**
 * The unlock goal and deadline, neither pre-filled (docs/spec/containment-hook.md, "Unlock goal" and
 * "Unlock deadline"), with a warning on terms so small the containment means little (H049, `HOOK-53`):
 * a goal under a tenth of the SOL the seed puts in the pool, or a deadline under a week away.
 */
export function ContainTermsFields({ terms, onChange, seedSol, now }: { terms: ContainTerms; onChange: (terms: ContainTerms) => void; seedSol: bigint | null; now: number }) {
  const id = useId();
  const goal = goalReading(terms.goal);
  const deadline = deadlineReading(terms.deadline, now);
  const { goalOfQuoteReserveBps, deadlineMinSeconds } = CONTAINMENT.weakTerms;
  const weakGoal = goal.kind === "ok" && seedSol !== null && goal.lamports * 10_000n < seedSol * BigInt(goalOfQuoteReserveBps);
  const weakDeadline = deadline.kind === "ok" && deadline.seconds - now < deadlineMinSeconds;
  return (
    <section className={styles.contain} aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`} className={forms.subheading}>
        Containment
      </h3>
      <p className={forms.line}>
        This token&apos;s transfer hook is Aviary&apos;s containment hook, so this market becomes its home market, bound to it before its seed. {CONTAINED_RULE} It unlocks for good once the market has collected the goal in fees, or at the deadline, whichever comes first; neither can change after.
      </p>
      <p className={forms.note}>
        The launch takes two transactions, each simulated before your wallet opens: the market&apos;s creation and the binding, then your mint authority&apos;s revocation and the seed. Your wallet must be the seeder; on a contained token&apos;s market the reward share goes to the market&apos;s own stake pool, filled in above, and staking opens at the unlock.
      </p>
      <div className={forms.field}>
        <label htmlFor={`${id}-goal`} className={forms.fieldLabel}>
          Unlock goal, in SOL of fees collected
        </label>
        <div className={forms.control}>
          <input id={`${id}-goal`} type="text" inputMode="decimal" autoComplete="off" spellCheck={false} value={terms.goal} onChange={(e) => onChange({ ...terms, goal: e.target.value })} aria-invalid={goal.kind === "invalid" || undefined} />
        </div>
        {goal.kind === "invalid" && (
          <p className={forms.reason} role="alert">
            {goal.reason}
          </p>
        )}
      </div>
      <div className={forms.field}>
        <label htmlFor={`${id}-deadline`} className={forms.fieldLabel}>
          Unlock deadline, at most {MAX_DEADLINE_DAYS} days away
        </label>
        <div className={forms.control}>
          <input id={`${id}-deadline`} type="datetime-local" value={terms.deadline} onChange={(e) => onChange({ ...terms, deadline: e.target.value })} aria-invalid={deadline.kind === "invalid" || undefined} />
        </div>
        {deadline.kind === "ok" && (
          <p className={forms.note}>
            {formatDate(new Date(deadline.seconds * 1000))}, {timeLeft(deadline.seconds, now)}, in your own time zone as typed.
          </p>
        )}
        {deadline.kind === "invalid" && (
          <p className={forms.reason} role="alert">
            {deadline.reason}
          </p>
        )}
      </div>
      {(weakGoal || weakDeadline) && (
        <div className={styles.warning} role="note">
          <strong className={styles.label}>Weak terms</strong>
          {weakGoal && <p>The goal is under {goalOfQuoteReserveBps / 100}% of the SOL the seed puts in the pool, so forcing the unlock would cost others little.</p>}
          {weakDeadline && <p>The deadline is less than {Math.round(deadlineMinSeconds / 86_400)} days away.</p>}
        </div>
      )}
    </section>
  );
}

/** What the create form hands the launch: its two requests, the new market state's keypair, and the terms as read. */
export type ContainedLaunchInput = {
  strategy: string;
  create: { args: Record<string, string | boolean>; inputs: Record<string, string> } | null;
  seed: { action: string; args: Record<string, string | boolean>; inputs: Record<string, string> } | null;
  state: KeyPairSigner | null;
  terms: ContainTerms;
  now: number;
  /** Why the launch cannot be simulated yet, in a sentence; null once everything is filled in. */
  missing: string | null;
  mintOf: (mint: string) => MintInfo | null;
};

/**
 * The two steps: the market's creation with `bind`, then, once it confirms, the revocation and the seed
 * on the market it created, which stays on screen until it is seeded; then a link to the new market.
 */
export function ContainedLaunch({ strategy, create, seed, state, terms, now, missing, mintOf }: ContainedLaunchInput) {
  const { account, openMenu } = useWallet();
  const trader = account?.address ?? null;
  const [bound, setBound] = useState<string | null>(null);
  const [seeded, setSeeded] = useState(false);
  const goal = goalReading(terms.goal);
  const deadline = deadlineReading(terms.deadline, now);
  const termsMissing = goal.kind !== "ok" ? goal.reason : deadline.kind !== "ok" ? deadline.reason : null;
  const blocked = missing ?? termsMissing ?? (state ? null : "Making the new market's address…");

  const prepareBind = useCallback(
    () =>
      postToApi(
        "/v1/containment/bind/prepare",
        { strategy, ...create!, market_state: state!.address, trader, unlock_goal: goal.kind === "ok" ? String(goal.lamports) : "0", unlock_deadline: deadline.kind === "ok" ? deadline.seconds : 0 },
        PreparedContainedMarket,
      ),
    [strategy, create, state, trader, goal, deadline],
  );
  const presign = useCallback(
    async (bytes: Uint8Array) => {
      if (!state) return bytes;
      const signed = await partiallySignTransaction([state.keyPair], getTransactionDecoder().decode(bytes));
      return new Uint8Array(getTransactionEncoder().encode(signed));
    },
    [state],
  );
  const step1 = useReview({
    prepare: prepareBind,
    about: { strategy },
    version: hashOf(`${JSON.stringify(create)}:${terms.goal}:${terms.deadline}:${state?.address ?? ""}`),
    trader,
    onConfirmed: (prepared) => setBound(prepared.market),
  });

  const prepareSeed = useCallback(() => postToApi("/v1/containment/seed/prepare", { market: bound, trader, seed }, PreparedContainedSeed), [bound, trader, seed]);
  const step2 = useReview({ prepare: prepareSeed, about: { market: bound ?? undefined, strategy }, version: hashOf(`${bound}:${JSON.stringify(seed)}`), trader, onConfirmed: () => setSeeded(true) });

  const step1Review = step1.review ? (
    <TransactionReview
      title="Review step 1 of 2: create the market and bind the token"
      building="Building the new market with its fee accounts and the binding, and simulating them, exactly as they would be signed."
      review={step1.review}
      mintOf={mintOf}
      presign={presign}
      {...step1.handlers}
    />
  ) : null;

  if (bound) {
    // Step 1's confirmation, with its link to the explorer, stays above step 2.
    return (
      <>
        {step1Review}
        <section className={styles.contain} aria-label="Step 2 of 2: revoke the mint authority and seed">
        <h3 className={forms.subheading}>Step 2 of 2: revoke the mint authority and seed</h3>
        <p className={forms.line}>
          The market is created and its token bound to it. Now your wallet revokes its mint authority, so nobody can ever mint more, and seeds the market, in one transaction: if the seed is refused, the revocation is too, and you can mend the launch.
        </p>
        {step2.review ? (
          <TransactionReview
            title="Review step 2 of 2: revoke and seed"
            building="Building the revocation and the seed and simulating them, exactly as they would be signed."
            review={step2.review}
            mintOf={mintOf}
            confirmed={() => (seeded ? <NewMarket market={bound} /> : null)}
            {...step2.handlers}
          />
        ) : (
          <div className={forms.actions}>
            {account ? (
              <button type="button" className={forms.simulate} disabled={!seed} onClick={step2.start}>
                Simulate revoking the mint authority and seeding
              </button>
            ) : (
              <button type="button" className={forms.simulate} onClick={openMenu}>
                Connect wallet
              </button>
            )}
            {!seed && <span className={forms.note}>Fill in the seed above.</span>}
          </div>
        )}
        </section>
      </>
    );
  }

  return step1Review ?? (
    <div className={forms.actions}>
      {account ? (
        <button type="button" className={forms.simulate} disabled={blocked !== null} onClick={step1.start}>
          Simulate step 1 of 2: create the market and bind the token
        </button>
      ) : (
        <button type="button" className={forms.simulate} onClick={openMenu}>
          Connect wallet
        </button>
      )}
      {account && blocked && <span className={forms.note}>{blocked}</span>}
    </div>
  );
}
