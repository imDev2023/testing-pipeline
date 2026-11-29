"use client";

// The Counterflow panel on a Counterflow market's page (#235; docs/spec/pipescope-counterflow.md), between
// the trades and the explanation (PIPESCOPE-147): the market's roles, read from the market; X's price
// from the pool, never its vaults, with the seed price and BEAR's; BEAR outstanding and the shorting
// capacity left, which Pipeline's own listing shows as zero liquidity, since BEAR's vault is always
// empty; which directions take a fixed output; and on a pool with rent, the rent a day, when it stops
// and what the connected wallet's BEAR stands for. Set plainly as Aviary's own reading of the pool, at
// one slot, from the page's one Counterflow read (./live).
import type { ReactNode } from "react";
import type { CounterflowMarket, Fraction } from "terminal-api/counterflow";
import type { Market } from "terminal-api/contract";
import { formatAmount, formatDate, formatInteger, formatTokenAmount } from "@/format";
import { Price } from "@/components/Price";
import { FactList, FactPart } from "@/components/facts/Facts";
import { MintLabel, mintLabelOf } from "@/components/MintLabel";
import { PanelFrame, type Loaded } from "@/components/Panel";
import { useCounterflow } from "./live";
import { bpsPercent, daysOf, fractionDigits, fractionNumber, percentOf, plainMintName } from "./view";
import styles from "./Counterflow.module.css";

export function CounterflowPanel({ market }: { market: Market }) {
  const live = useCounterflow();
  const state: Loaded<CounterflowMarket> = live?.state ?? { status: "failed", message: "This page has no Counterflow read." };
  return (
    <PanelFrame title="Counterflow" what="this market's pool" state={state} retry={live?.retry ?? (() => undefined)}>
      {(view) => <CounterflowPanelBody market={market} view={view} connected={live?.trader !== null && live?.trader !== undefined} />}
    </PanelFrame>
  );
}

/** A price as the panel writes it, four significant figures, with the exact fraction's first eight beside it for checking. */
function PriceText({ price, unit }: { price: Fraction; unit: ReactNode }) {
  return (
    <span data-exact={fractionDigits(price, 8)}>
      <Price value={fractionNumber(price)} /> {unit}
    </span>
  );
}

/** An amount in atoms as the panel writes it, with the atoms beside it for checking. */
function AtomsText({ atoms, decimals, unit }: { atoms: string; decimals: number; unit: ReactNode }) {
  return (
    <span data-raw={atoms}>
      {formatTokenAmount(BigInt(atoms), decimals)} {unit}
    </span>
  );
}

export function CounterflowPanelBody({ market, view, connected }: { market: Market; view: CounterflowMarket; connected: boolean }) {
  const label = (mint: string) => <MintLabel {...mintLabelOf(market, mint)} />;
  const [quote, x, bear] = [view.roles.quote, view.roles.x, view.roles.bear];
  const per = (unit: string) => (
    <>
      {label(quote)} per {plainMintName(market, unit)}
    </>
  );
  if (view.unknown) {
    return (
      <div className={styles.panel}>
        <p className={styles.note} role="note">
          {view.unknown} Aviary neither prices nor trades a pool it does not know, as Counterflow&apos;s guide asks.
        </p>
      </div>
    );
  }
  const rent = view.rent;
  const shortsClosed = view.regime === "capacity";
  return (
    <div className={styles.panel}>
      <p className={styles.note} data-slot={view.slot} data-clock={view.clock}>
        Read from the pool at slot {formatInteger(view.slot)}, {formatDate(new Date(view.clock * 1000))}. Counterflow is a third party&apos;s strategy; Aviary reads its pool as Counterflow&apos;s terminal guide says.
      </p>

      <FactPart title="Roles">
        <FactList
          label="Roles"
          facts={[
            { name: "QUOTE, mint 0", value: label(quote) },
            { name: "X, mint 1", value: label(x) },
            {
              name: "BEAR, mint 2",
              value: (
                <>
                  {label(bear)}
                  <span className={styles.sub}>Shorts X: the pool mints it when bought and burns it when sold. Its price moves the other way to X&apos;s, with no oracle, liquidation or funding.</span>
                </>
              ),
            },
          ]}
        />
      </FactPart>

      <FactPart title="Prices">
        <FactList
          label="Prices"
          facts={[
            {
              name: "X's price",
              value: (
                <>
                  <PriceText price={view.x_price} unit={per(x)} />
                  <span className={styles.sub}>From the pool&apos;s own reserves, never its vaults, which overstate it while BEAR is outstanding.</span>
                </>
              ),
            },
            { name: "X's seed price", value: <PriceText price={view.seed_price} unit={per(x)} /> },
            {
              name: shortsClosed ? "The next BEAR sold" : "BEAR's price",
              value: (
                <>
                  <PriceText price={view.bear_price} unit={per(bear)} />
                  <span className={styles.sub}>
                    {shortsClosed
                      ? "Shorts have reached the pool's limit, so BEAR no longer tracks X: later sellers get more per BEAR than earlier ones."
                      : rent
                        ? "What one whole BEAR stands for now, at the tracking price; a sale pays less, after its own price impact and the pool's fee."
                        : "The seed price squared over X's price, while BEAR tracks X; a sale pays less, after its own price impact and the pool's fee."}
                  </span>
                </>
              ),
            },
          ]}
        />
      </FactPart>

      <FactPart title="Shorts">
        <FactList
          label="Shorts"
          facts={[
            {
              name: "BEAR outstanding",
              value: (
                <>
                  <AtomsText atoms={view.bear_outstanding} decimals={view.decimals.bear} unit={label(bear)} />
                  <span className={styles.sub}>BEAR&apos;s vault is always empty, so listings show it with no liquidity; it still trades, minted and burned by the pool.</span>
                </>
              ),
            },
            {
              name: "Capacity left",
              value: shortsClosed ? (
                <span data-raw="0">None: shorts are closed after a large fall in X. They reopen when X rises or holders sell BEAR. Selling BEAR still works.</span>
              ) : view.capacity_left === "0" ? (
                <span data-raw="0">None: the short book is at the mint cap until holders sell BEAR.</span>
              ) : (
                <>
                  <AtomsText atoms={view.capacity_left} decimals={view.decimals.quote} unit={label(quote)} />
                  <span className={styles.sub}>
                    The most a Short can put into the pool now; with Pipeline&apos;s fee on top, at most <span data-raw={view.capacity_left_typed}>{formatTokenAmount(BigInt(view.capacity_left_typed), view.decimals.quote)}</span> {label(quote)} leaves
                    the wallet.
                  </span>
                </>
              ),
            },
            {
              name: "Load",
              value: (
                <>
                  {percentOf(view.load)} of the pool
                  <span className={styles.sub}>
                    New shorts stop at the mint cap, {bpsPercent(view.kappa_bps)}; past the limit, {bpsPercent(view.r_max_bps)}, BEAR stops tracking X.
                  </span>
                </>
              ),
            },
            { name: "Pool fee", value: <>{bpsPercent(view.fee_bps)} of the QUOTE side of every trade, already inside each quote</> },
            {
              name: "Fixed outputs",
              value:
                view.exact_out.length > 0 ? (
                  <>
                    {view.exact_out.map((d) => `${plainMintName(market, d.input)} to ${plainMintName(market, d.output)}`).join(", ")}
                    <span className={styles.sub}>The trade box offers a fixed output in these directions only; every other takes a fixed input.</span>
                  </>
                ) : view.supports_exact_out ? (
                  "None: this pool takes fixed inputs only."
                ) : (
                  "None: this market was created before Counterflow took fixed outputs, and takes fixed inputs only for good."
                ),
            },
          ]}
        />
      </FactPart>

      {rent && <RentPart market={market} view={view} rent={rent} connected={connected} />}
    </div>
  );
}

function RentPart({ market, view, rent, connected }: { market: Market; view: CounterflowMarket; rent: NonNullable<CounterflowMarket["rent"]>; connected: boolean }) {
  const label = (mint: string) => <MintLabel {...mintLabelOf(market, mint)} />;
  const left: Fraction = { numerator: rent.units_per_atom.numerator, denominator: String(BigInt(rent.units_per_atom.denominator) * BigInt(rent.starting_units_per_atom)) };
  const holding = rent.holding;
  return (
    <FactPart title="Rent">
      <FactList
        label="Rent"
        facts={[
          {
            name: "Rent a day",
            value: (
              <>
                <span data-exact={fractionDigits(rent.per_day, 8)}>{percentOf(rent.per_day)}</span> of what each BEAR stands for
                <span className={styles.sub}>Taken by dilution every second, whichever way X moves, and owed to the pool&apos;s fee recipient.</span>
              </>
            ),
          },
          {
            name: "Rent stops",
            value: rent.stopped ? (
              "Stopped: each BEAR stands for its floor and stays there while any BEAR is outstanding."
            ) : rent.stops_at !== null ? (
              <time dateTime={new Date(rent.stops_at * 1000).toISOString()} data-unix={rent.stops_at}>
                {formatDate(new Date(rent.stops_at * 1000))}
              </time>
            ) : (
              <>{daysOf(rent.stops_after_first_short ?? 0)} after the first Short into this market, which has not happened yet</>
            ),
          },
          {
            name: "One BEAR now",
            value: (
              <>
                <span data-exact={fractionDigits(left, 8)}>{percentOf(left)}</span> of what it stood for at the start
                <span className={styles.sub}>The balance does not shrink; what it stands for does.</span>
              </>
            ),
          },
          connected && {
            name: "Your BEAR",
            value: holding ? (
              <>
                <span data-units={holding.units} data-value={holding.value_quote}>
                  Stands for {formatAmount(fractionNumber({ numerator: holding.starting_atoms.numerator, denominator: String(BigInt(holding.starting_atoms.denominator) * 10n ** BigInt(view.decimals.bear)) }))}{" "}
                  {label(view.roles.bear)} at the starting rate, worth about {formatTokenAmount(BigInt(holding.value_quote), view.decimals.quote)} {label(view.roles.quote)} at the tracking price
                </span>
                <span className={styles.sub}>
                  Your balance is <span data-raw={holding.atoms}>{formatTokenAmount(BigInt(holding.atoms), view.decimals.bear)}</span> {label(view.roles.bear)}; a sale pays less than this, after its price impact and the pool&apos;s fee.
                </span>
              </>
            ) : (
              "None held."
            ),
          },
        ]}
      />
    </FactPart>
  );
}
