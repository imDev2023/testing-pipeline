"use client";

import { useCallback, useMemo } from "react";
import { PreparedAction, type Form, type Market } from "terminal-api/contract";
import { postToApi } from "@/api";
import type { MintInfo } from "@/formValues";
import { AuthorText } from "../Voice";
import { useWallet } from "../wallet/WalletProvider";
import { AccountsTable } from "./AccountsTable";
import { callsOf, CheckLine } from "./CheckLine";
import { Outcome } from "./Outcome";
import { FormFields } from "./FormFields";
import styles from "./Forms.module.css";
import { TransactionReview } from "./TransactionReview";
import { useFormFields } from "./useFormFields";
import { useReview } from "./useReview";

/**
 * One custom action's form (docs/spec/pipescope-screens.md, Explanation, actions and facts): its
 * heading, the author's label with "calls `<instruction>`" beside it; then the result line, the line
 * about signing outside the router, the fields, every account it touches, and "Simulate this action",
 * which leads to the same review as a swap. A form the market says cannot run now, such as a seed on a
 * market already seeded, says why in place of the result line, with nothing to fill in, sign or
 * simulate, so it never looks ready; what it would touch stays, for a builder (#250, PIPESCOPE-204).
 */
export function ActionForm({
  form,
  market,
  deploySlot,
  open,
  closed = null,
  onConfirmed,
}: {
  form: Form;
  market: Market;
  deploySlot: number | null;
  open: boolean;
  closed?: string | null;
  /** Once its transaction confirms: the product reads the market again, so its panel and which forms it closes follow (#250). */
  onConfirmed?: () => void;
}) {
  const { account, openMenu } = useWallet();
  const trader = account?.address ?? null;
  const mints: MintInfo[] = useMemo(() => market.mints.map((m) => ({ mint: m.mint, symbol: m.symbol, token: m.token, decimals: m.decimals })), [market.mints]);
  const fields = useFormFields(form, mints);
  const { request } = fields;
  const prepare = useCallback(() => postToApi("/v1/actions/prepare", { market: market.address, action: form.name, ...request!, trader }, PreparedAction), [market.address, form.name, request, trader]);
  const { review, start, handlers } = useReview({ prepare, about: { market: market.address, strategy: market.strategy }, version: fields.version, trader, onConfirmed });
  const mintOf = (mint: string) => mints.find((m) => m.mint === mint) ?? Object.values(fields.context.inputs).find((m) => m?.mint === mint) ?? null;
  // A review under way stays until it is left, though the market closes the form meanwhile: often its own
  // transaction does (an unstake of everything closes Unstake, #327), and its confirmation must not vanish.
  const shut = review ? null : closed;

  return (
    <details className={styles.form} open={open}>
      <summary data-chevron="">
        <h3 className={styles.formTitle}>{form.label ? <AuthorText>{form.label}</AuthorText> : <code>{form.name}</code>}</h3>{" "}
        <span className={styles.calls}>
          calls <code>{callsOf(form)}</code>
        </span>
      </summary>
      <div className={styles.body}>
        {shut !== null ? (
          <p className={styles.result}>
            <Outcome outcome="closed" />
            <span>Not on this market: {shut}</span>
          </p>
        ) : (
          <CheckLine form={form} program={market.strategy} deploySlot={deploySlot} />
        )}
        {shut === null && <p className={styles.line}>You sign this directly on the strategy. The router&apos;s swap protections (a minimum received, nothing taken beyond what you signed) do not apply to it.</p>}
        {form.description && (
          <p className={styles.line}>
            <AuthorText>{form.description}</AuthorText>
          </p>
        )}
        {shut === null && <FormFields form={form} fields={fields} wallet={trader} />}
        <AccountsTable form={form} context={fields.context} />
        {shut !== null ? null : review ? (
          <TransactionReview title="Review this action" building="Building this action and simulating it, exactly as it would be signed." review={review} mintOf={mintOf} {...handlers} />
        ) : (
          <div className={styles.actions}>
            {account ? (
              <button type="button" className={styles.simulate} disabled={!request} onClick={start} aria-describedby={request ? undefined : `${form.name}-missing`}>
                Simulate this action
              </button>
            ) : (
              <button type="button" className={styles.simulate} onClick={openMenu}>
                Connect wallet
              </button>
            )}
            {account && fields.missing && (
              <span id={`${form.name}-missing`} className={styles.note}>
                {fields.missing}
              </span>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
