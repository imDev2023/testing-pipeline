"use client";

// Counterflow's part of a market's facts (#235; docs/spec/pipescope-counterflow.md), beside what Canary
// saw: the risks its terminal guide asks a terminal to show, briefly and without softening, and its
// trust flags explained rather than hidden. BEAR's `mint-authority` flag is on every Counterflow market,
// because the pool must mint BEAR when it is bought: the panel says so, and checks that the authority
// is the market's pool, a program-derived address only Counterflow's program can sign for.
import type { Market } from "terminal-api/contract";
import { FactList, FactPart } from "@/components/facts/Facts";
import { ShortAddress } from "@/components/ShortAddress";
import { COUNTERFLOW_RENT_RISKS, COUNTERFLOW_RISKS, COUNTERFLOW_UPGRADE_AUTHORITY } from "./content";
import { useCounterflow } from "./live";
import styles from "./Counterflow.module.css";

export function CounterflowFacts({ market }: { market: Market }) {
  const live = useCounterflow();
  const view = live?.state.status === "loaded" ? live.state.data : null;
  const x = market.mints[1];
  const flags = (mint: Market["mints"][number] | undefined) => mint?.flags ?? [];
  return (
    <>
      <FactPart title="Counterflow's risks">
        <ul className={styles.list} aria-label="Counterflow's risks">
          {COUNTERFLOW_RISKS.map((risk) => (
            <li key={risk}>{risk}</li>
          ))}
          {view?.rent_pool && COUNTERFLOW_RENT_RISKS.map((risk) => <li key={risk}>On this pool with rent: {risk}</li>)}
        </ul>
        <p className={styles.note}>From Counterflow&apos;s own guide for terminals, a third party&apos;s account of its program.</p>
      </FactPart>
      <FactPart title="Counterflow's trust flags">
        <FactList
          label="Counterflow's trust flags"
          facts={[
            {
              name: "mint-authority, on BEAR",
              value: (
                <>
                  {view === null ? (
                    "The pool account is BEAR's mint authority on every Counterflow market."
                  ) : view.bear_authority_is_pool ? (
                    <>
                      Checked: BEAR&apos;s mint authority is this market&apos;s pool, <ShortAddress address={view.pool} />.
                    </>
                  ) : (
                    <>
                      BEAR&apos;s mint authority is {view.bear_mint_authority ? <ShortAddress address={view.bear_mint_authority} /> : "unset"}, which is not this market&apos;s pool, <ShortAddress address={view.pool} />: Counterflow&apos;s program never sets it so.
                    </>
                  )}
                  <span className={styles.sub}>The pool must mint BEAR when it is bought. It is a program-derived address: nobody holds a key for it, and only Counterflow&apos;s program can sign for it.</span>
                </>
              ),
            },
            {
              name: "upgradeable",
              value: (
                <>
                  Counterflow&apos;s program can be upgraded by one wallet, <ShortAddress address={COUNTERFLOW_UPGRADE_AUTHORITY} />
                  <span className={styles.sub}>With the flag above, an upgrade could change how BEAR is minted.</span>
                </>
              ),
            },
            flags(x).includes("token-2022") && {
              name: "token-2022, on X",
              value: "X is a Token-2022 mint; Counterflow takes only one with token metadata and no freeze authority, which adds no other flag.",
            },
          ]}
        />
      </FactPart>
    </>
  );
}
