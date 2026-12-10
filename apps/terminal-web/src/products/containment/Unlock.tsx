"use client";

// The Unlock button on the containment panel (docs/spec/containment-hook.md, "Unlock" and "In
// Aviary"; #76): shown to anyone once the unlock is due, it sends the hook's `unlock` from the
// connected wallet, which pays only the network fee. Like every transaction Aviary builds it is
// prepared and simulated for that wallet first, then signed; once it lands, the panel reads the token
// again and the page's facts follow.
import { useCallback, useEffect, useId, useState } from "react";
import { PreparedUnlock } from "terminal-api/containment";
import { Balances, type Market } from "terminal-api/contract";
import { getFromApi, postToApi } from "@/api";
import { formatTokenAmount } from "@/format";
import { parseAmount, writeAmount } from "@/trade";
import { hashOf } from "../buyWall/BuyWallForms";
import forms from "@/components/forms/Forms.module.css";
import { TransactionReview } from "@/components/forms/TransactionReview";
import { useReview } from "@/components/forms/useReview";
import { useWallet } from "@/components/wallet/WalletProvider";
import styles from "./Containment.module.css";

/** `onReviewing` hears when a review opens and when it is left, so the panel keeps it on screen after its unlock lands. */
export function Unlock({ market, mint, onUnlocked, onReviewing }: { market: Market; mint: string; onUnlocked: () => void; onReviewing?: (open: boolean) => void }) {
  const { account, openMenu } = useWallet();
  const trader = account?.address ?? null;
  const [open, setOpen] = useState(false);
  const prepare = useCallback(() => postToApi("/v1/containment/unlock/prepare", { mint, trader }, PreparedUnlock), [mint, trader]);
  const { review, start, handlers } = useReview({ prepare, about: { market: market.address, strategy: market.strategy }, version: 0, trader, onConfirmed: onUnlocked });
  const mintOf = (address: string) => market.mints.find((m) => m.mint === address) ?? null;

  if (!open || !review) {
    return (
      <div className={styles.unlockActions}>
        {account ? (
          <button
            type="button"
            aria-label="Unlock this token"
            onClick={() => {
              setOpen(true);
              onReviewing?.(true);
              start();
            }}
          >
            Unlock
          </button>
        ) : (
          <button type="button" aria-label="Connect wallet to unlock" onClick={openMenu}>
            Connect wallet
          </button>
        )}
        <span className={forms.note}>Sent from your wallet, which pays only the network fee.</span>
      </div>
    );
  }
  return (
    <TransactionReview
      title="Review: unlock this token"
      building="Building the unlock and simulating it, exactly as it would be signed."
      review={review}
      mintOf={mintOf}
      {...handlers}
      onBack={() => {
        handlers.onBack();
        setOpen(false);
        onReviewing?.(false);
      }}
    />
  );
}

/**
 * The unlock and a stake in one transaction (docs/spec/containment-hook.md, "What moves while contained";
 * C002 of #374, #376), offered to any holder on a buy wall home market with a reward share once the
 * unlock is due: the reward share kept while the token was contained streams over the stream's week from
 * the first stake after the unlock, so staking in the unlock's own transaction joins it from the start
 * rather than racing whoever stakes first. The amount starts as the wallet's whole balance of the token.
 */
export function UnlockAndStake({ market, mint, decimals, onUnlocked, onReviewing }: { market: Market; mint: string; decimals: number | null; onUnlocked: () => void; onReviewing?: (open: boolean) => void }) {
  const { account, openMenu } = useWallet();
  const trader = account?.address ?? null;
  const id = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState<string | null>(null);
  const [balance, setBalance] = useState<{ trader: string; amount: bigint } | null>(null);
  // The wallet's balance of the token, which the amount starts as until the holder types another.
  useEffect(() => {
    if (!trader) return;
    const controller = new AbortController();
    getFromApi(`/v1/traders/${trader}/balances?mints=${mint}`, Balances, { signal: controller.signal }).then(
      (answer) => setBalance({ trader, amount: BigInt(answer.balances.find((b) => b.mint === mint)?.amount ?? "0") }),
      () => {},
    );
    return () => controller.abort();
  }, [trader, mint]);
  const held = balance && balance.trader === trader ? balance.amount : null;
  const places = decimals ?? 0;
  const text = typed ?? (held !== null && held > 0n ? writeAmount(held, places) : "");
  const parsed = parseAmount(text, places);
  const problem = parsed.kind === "empty" ? "Enter the tokens to stake." : parsed.kind === "invalid" ? parsed.reason : held !== null && parsed.value > held ? `That is more than your wallet holds, ${formatTokenAmount(held, places)}.` : null;
  const stake = parsed.kind === "amount" ? String(parsed.value) : "";
  const prepare = useCallback(() => postToApi("/v1/containment/unlock/prepare", { mint, trader, stake }, PreparedUnlock), [mint, trader, stake]);
  const { review, start, handlers } = useReview({ prepare, about: { market: market.address, strategy: market.strategy }, version: hashOf(stake), trader, onConfirmed: onUnlocked });
  const mintOf = (address: string) => market.mints.find((m) => m.mint === address) ?? null;

  if (open && review) {
    return (
      <TransactionReview
        title="Review: unlock this token and stake"
        building="Building the unlock and the stake and simulating them, exactly as they would be signed."
        review={review}
        mintOf={mintOf}
        {...handlers}
        onBack={() => {
          handlers.onBack();
          setOpen(false);
          onReviewing?.(false);
        }}
      />
    );
  }
  return (
    <div className={styles.unlockStake}>
      <p>
        <strong className={styles.label}>Unlock and stake</strong>: the reward share kept while the token was contained streams to stakers from the first stake after the unlock, so staking in the unlock&apos;s own transaction joins it from the start.
      </p>
      {account && (
        <div className={forms.field}>
          <label htmlFor={`${id}-amount`} className={forms.fieldLabel}>
            Tokens to stake
          </label>
          <div className={forms.control}>
            <input id={`${id}-amount`} type="text" inputMode="decimal" value={text} onChange={(e) => setTyped(e.target.value)} spellCheck={false} autoComplete="off" aria-invalid={problem ? true : undefined} aria-describedby={problem ? `${id}-problem` : undefined} />
          </div>
          {problem && (
            <span id={`${id}-problem`} className={forms.reason}>
              {problem}
            </span>
          )}
        </div>
      )}
      <div className={styles.unlockActions}>
        {account ? (
          <button
            type="button"
            aria-label="Unlock this token and stake"
            disabled={problem !== null}
            onClick={() => {
              setOpen(true);
              onReviewing?.(true);
              start();
            }}
          >
            Unlock and stake
          </button>
        ) : (
          <button type="button" aria-label="Connect wallet to unlock and stake" onClick={openMenu}>
            Connect wallet
          </button>
        )}
        <span className={forms.note}>One transaction from your wallet: the unlock, opening staking if nobody has, then your stake. No lockup: claim or unstake at any time.</span>
      </div>
    </div>
  );
}
