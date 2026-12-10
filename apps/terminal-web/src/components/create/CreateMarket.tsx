"use client";

// Create market (docs/spec/pipescope-screens.md, Create market): "Choose a strategy", every registered
// strategy by name and short address with how many markets it has and who can upgrade it, one with a
// create form opening it and one without saying why; the create form, built like an action form, with
// each mint entered by address and its facts beneath; then simulate, review and sign; and a link to the
// new market's page once Aviary has read it. When no strategy has valid metadata, the page says so
// above the list.
import { generateKeyPairSigner, getTransactionDecoder, getTransactionEncoder, partiallySignTransaction, type KeyPairSigner } from "@solana/kit";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { PreparedMarket, StrategiesList, StrategyForms, type Form, type Strategy } from "terminal-api/contract";
import { getFromApi, postToApi } from "@/api";
import { BRAND } from "@/brand";
import { CLUSTER } from "@/config";
import { formatInteger, formatTokenAmount } from "@/format";
import { guideAnchor, STRATEGY_GUIDE_TEXT } from "@/content/strategyGuide";
import { PRODUCT_PANELS } from "@/products/registry";
import { METADATA_EARNINGS } from "@/earnings/MetadataEarnings";
import { NewMarket } from "./NewMarket";
import { ROUTES } from "@/routes";
import { PanelFrame, useLoad } from "../Panel";
import { holdInView } from "../ScrollWhenTargeted";
import { StrategyTile } from "../strategy/StrategyTile";
import { ShortAddress } from "../ShortAddress";
import { StrategyCard } from "../strategy/StrategyCard";
import { StrategyName } from "../StrategyName";
import { AuthorText } from "../Voice";
import { useWallet } from "../wallet/WalletProvider";
import { SaidBehind, UNAVAILABLE_WHY } from "../forms/Actions";
import { AccountsTable } from "../forms/AccountsTable";
import { CheckLine } from "../forms/CheckLine";
import { FormFields } from "../forms/FormFields";
import forms from "../forms/Forms.module.css";
import { TransactionReview } from "../forms/TransactionReview";
import { useFormFields } from "../forms/useFormFields";
import { useReview } from "../forms/useReview";
import styles from "./Create.module.css";

/** Why a strategy offers no create form, from its listed metadata status, or null when its forms may hold one. */
function noCreateForm(strategy: Strategy): string | null {
  if (strategy.metadata.status !== "valid") return `No create form: its metadata is unavailable (${UNAVAILABLE_WHY[`metadata-${strategy.metadata.status}`]}).`;
  return strategy.create_form ? null : "No create form: its metadata describes none.";
}

export function CreateMarket() {
  const params = useSearchParams();
  const router = useRouter();
  const chosen = params.get("strategy");
  const load = useCallback((signal: AbortSignal) => getFromApi("/v1/strategies", StrategiesList, { signal }), []);
  const { state, retry } = useLoad(load);
  const choose = (program: string) => router.replace(ROUTES.createWith(program), { scroll: false });

  return (
    <>
      <PanelFrame title="Choose a strategy" what="the registered strategies" state={state} retry={retry}>
        {({ strategies }) => <StrategyChooser strategies={strategies} chosen={chosen} onChoose={choose} />}
      </PanelFrame>
      {chosen && state.status === "loaded" && <Chosen key={chosen} strategy={state.data.strategies.find((s) => s.program === chosen && s.create_form)} />}
    </>
  );
}

/**
 * "Choose a strategy": every registered strategy by name and short address, how many markets it has and
 * who can upgrade it and a link to its section in the guide to choosing a strategy (#266); one whose
 * metadata may hold a create form offers to open it, one without says why; above the list, the link to
 * that guide, and when no strategy has valid metadata, the line saying so.
 */
export function StrategyChooser({ strategies, chosen, onChoose }: { strategies: Strategy[]; chosen: string | null; onChoose: (program: string) => void }) {
  return (
    <>
      {!strategies.some((s) => s.metadata.status === "valid") && (
        <p className={styles.notice}>No strategy on {CLUSTER} has valid metadata today, so none offers a create form here. Their markets were created from their authors&apos; own tools.</p>
      )}
      <p className={styles.notice}>
        {STRATEGY_GUIDE_TEXT.links.chooserLead} <Link href={ROUTES.strategyGuide}>{STRATEGY_GUIDE_TEXT.links.chooser}</Link> {STRATEGY_GUIDE_TEXT.links.chooserTail}
      </p>
      <ul className={styles.choices}>
        {strategies.map((strategy) => {
          const why = noCreateForm(strategy);
          return (
            <li key={strategy.program} className={styles.choice} data-chosen={chosen === strategy.program || undefined}>
              <span className={styles.lead}>
                <StrategyTile program={strategy.program} name={strategy.name} size="small" />
                <span className={styles.who}>
                  <StrategyName program={strategy.program} name={strategy.name} metadata={strategy.metadata.status} />
                  <span className={styles.meta}>
                    {formatInteger(strategy.market_count)} {strategy.market_count === 1 ? "market" : "markets"};{" "}
                    {strategy.upgrade_authority ? (
                      <>
                        upgradeable by <ShortAddress address={strategy.upgrade_authority} />
                      </>
                    ) : strategy.flags.includes("frozen") ? (
                      "frozen: nobody can upgrade it"
                    ) : (
                      "who can upgrade it is not read yet"
                    )}
                  </span>
                  <Link className={styles.compare} href={ROUTES.strategyGuideSection(guideAnchor(strategy.program))}>
                    {STRATEGY_GUIDE_TEXT.links.section}
                  </Link>
                </span>
              </span>
              {why ? (
                <span className={styles.why}>{why}</span>
              ) : (
                <button type="button" aria-pressed={chosen === strategy.program} onClick={() => onChoose(strategy.program)}>
                  {chosen === strategy.program ? "Its create form is below" : "Open its create form"}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/**
 * The chosen strategy's card, then its create form (#234): a visitor reads what they are about to create
 * first. Choosing a strategy brings its create form into view, with the card just above it, and moves the
 * focus to it (#401: the chooser's button said the form was below without taking the reader there); it
 * jumps rather than glides, since a long smooth scroll stops short on phones, and holds the form there while
 * it loads (holdInView). Keyed by the strategy, so each choice does so again.
 */
function Chosen({ strategy }: { strategy: Strategy | undefined }) {
  const form = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = form.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    return holdInView(el);
  }, []);
  if (!strategy) return null;
  return (
    <>
      <StrategyCard program={strategy.program} facts={strategy} />
      <section ref={form} className={styles.chosen} tabIndex={-1} aria-label={`Create a market with ${strategy.name ?? strategy.program}`} data-chosen-form="">
        <NoTokenYet />
        <CreateFormPanel program={strategy.program} />
      </section>
    </>
  );
}

/** The way on for a creator with no token yet (#401): every form takes mints that exist, and the guide's create step says how to make one. */
export function NoTokenYet() {
  return (
    <p className={styles.noToken}>
      Every create form takes tokens that already exist, and {BRAND.name} makes none. No token yet? <Link href={ROUTES.guideStep("create")}>The guide says how to make one on devnet.</Link>
    </p>
  );
}

function CreateFormPanel({ program }: { program: string }) {
  // One of our products builds its own create form, with what its markets need in the same transaction (PIPESCOPE-147).
  const Product = PRODUCT_PANELS[program]?.Create;
  if (Product) return <Product program={program} />;
  return <MetadataCreateFormPanel program={program} />;
}

function MetadataCreateFormPanel({ program }: { program: string }) {
  const load = useCallback((signal: AbortSignal) => getFromApi(`/v1/strategies/${program}/forms`, StrategyForms, { signal }), [program]);
  const { state, retry } = useLoad(load);
  return (
    <PanelFrame title="The create form" what="its create form" state={state} retry={retry}>
      {(view) =>
        view.init ? (
          <CreateForm form={view.init} view={view} />
        ) : (
          <div className={forms.unavailable}>
            <p>{view.unavailable && view.unavailable !== "actions-invalid" ? `No create form: its metadata is unavailable (${UNAVAILABLE_WHY[view.unavailable]}).` : "No create form: its metadata describes none."}</p>
            <SaidBehind forms={view} />
          </div>
        )
      }
    </PanelFrame>
  );
}

function CreateForm({ form, view }: { form: Form; view: StrategyForms }) {
  const { account, openMenu } = useWallet();
  const trader = account?.address ?? null;
  const fields = useFormFields(form, NO_MINTS);
  const { request } = fields;
  // What its fee settings earn, for a strategy not ours whose fees Aviary works out (#306).
  const Earnings = METADATA_EARNINGS[view.program];
  // A new market state's keypair, made in the page for each review and never sent anywhere (PIPESCOPE-144).
  const state = useRef<KeyPairSigner | null>(null);
  const prepare = useCallback(async () => {
    state.current = form.market_state === "new_keypair" ? await generateKeyPairSigner() : null;
    return postToApi("/v1/markets/prepare", { strategy: view.program, ...request!, ...(state.current ? { market_state: state.current.address } : {}), trader }, PreparedMarket);
  }, [form.market_state, view.program, request, trader]);
  const presign = useCallback(async (bytes: Uint8Array) => {
    if (!state.current) return bytes;
    const signed = await partiallySignTransaction([state.current.keyPair], getTransactionDecoder().decode(bytes));
    return new Uint8Array(getTransactionEncoder().encode(signed));
  }, []);
  const [created, setCreated] = useState<string | null>(null);
  const { review, start, handlers } = useReview({ prepare, about: { strategy: view.program }, version: fields.version, trader, onConfirmed: (prepared) => setCreated(prepared.market) });
  const mintOf = (mint: string) => Object.values(fields.context.inputs).find((m) => m?.mint === mint) ?? null;

  return (
    <div className={styles.form}>
      <CheckLine form={form} program={view.program} deploySlot={view.deploy_slot} via="router" />
      <p className={forms.line}>You sign it in your own wallet. The market is made through Pipeline&apos;s router, which calls the strategy&apos;s own create instruction with what you fill in below.</p>
      {form.description && (
        <p className={forms.line}>
          <AuthorText>{form.description}</AuthorText>
        </p>
      )}
      <FormFields form={form} fields={fields} wallet={trader} />
      {Earnings && <Earnings program={view.program} fields={fields} />}
      <AccountsTable form={form} context={fields.context} />
      {review ? (
        <TransactionReview
          title="Review the new market"
          building="Building the new market and simulating it, exactly as it would be signed."
          review={review}
          mintOf={mintOf}
          presign={presign}
          confirmed={() => (created ? <NewMarket market={created} /> : null)}
          {...handlers}
        />
      ) : (
        <div className={forms.actions}>
          {account ? (
            <button type="button" className={forms.simulate} disabled={!request} onClick={start}>
              Simulate creating the market
            </button>
          ) : (
            <button type="button" className={forms.simulate} onClick={openMenu}>
              Connect wallet
            </button>
          )}
          {account && fields.missing && <span className={forms.note}>{fields.missing}</span>}
        </div>
      )}
      {review?.status === "ready" && (
        <p className={forms.note}>
          The router lets the strategy&apos;s setup take at most {formatTokenAmount(BigInt(review.prepared.max_creator_lamports), SOL_DECIMALS)} SOL from your wallet; the simulation above shows what it takes.
        </p>
      )}
    </div>
  );
}

const NO_MINTS: never[] = [];
const SOL_DECIMALS = 9;
