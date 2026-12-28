"use client";

// The Launch tab on a curve market's page (#274; docs/spec/pipescope-launches.md): the curve's raise
// against its threshold (or its tokens sold against those for sale), its deadline and the time left, its
// stages each with when it was reached, and as it stands the market it graduated into, or its refund rate
// and how to claim. Set plainly as Aviary's reading of the curve's account, from the page's one launch
// read (./LaunchLive); where the launch cannot be read, it says why and shows no figure.
import Link from "next/link";
import { useEffect, useState } from "react";
import type { Market, MarketLaunch } from "terminal-api/contract";
import { LAUNCH_PANEL, LAUNCH_SOURCES, STAGE_LABEL, STRANDED_LABEL, STRANDED_LAUNCH_SOURCES, saysStranded, timeLeft } from "@/content/launches";
import { formatDate, formatInteger, formatPercentPpm, formatTokenAmount } from "@/format";
import { ROUTES } from "@/routes";
import { FactList, FactPart } from "../facts/Facts";
import { MintLabel, mintLabelOf } from "../MintLabel";
import { PanelFrame, type Loaded } from "../Panel";
import { Price } from "../Price";
import { ShortAddress } from "../ShortAddress";
import { LaunchCurve } from "./LaunchCurve";
import { useLaunch } from "./LaunchLive";
import { ProgressBar } from "./LaunchChip";
import styles from "./Launch.module.css";

/** The page's clock in Unix seconds, ticking each second, so a deadline counts down between reads. */
function useNow(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function LaunchPanel({ market }: { market: Market }) {
  const live = useLaunch();
  const now = useNow();
  const state: Loaded<MarketLaunch> = live?.state ?? { status: "failed", message: "This page has no launch read." };
  return (
    <PanelFrame title={LAUNCH_PANEL.title} what={LAUNCH_PANEL.what} state={state} retry={live?.retry ?? (() => undefined)}>
      {(read) => <LaunchBody market={market} read={read} now={now} />}
    </PanelFrame>
  );
}

type Figures = NonNullable<MarketLaunch["launch"]>;
const seconds = (iso: string | null) => (iso === null ? null : Date.parse(iso) / 1000);

/** A moment and the time left until it from `now`, or that it has passed. */
function Due({ at, now }: { at: string; now: number }) {
  const left = seconds(at)! - now;
  return (
    <span data-at={at}>
      {formatDate(new Date(at))}, {left > 0 ? LAUNCH_PANEL.left(timeLeft(left)) : LAUNCH_PANEL.passed}
    </span>
  );
}

/** The stages in order, each with when it was reached; a refunding launch's path ends in its refund. */
function stagesOf(l: Figures): { name: string; at: string | null; reached: boolean }[] {
  const reached = (at: string | null, done: boolean) => ({ at, reached: done });
  const graduated = l.stage === "graduated";
  if (l.kind === "sells-out") {
    const [curve, pool, trading] = LAUNCH_PANEL.steps.sellsOut;
    return [
      { name: curve!, ...reached(l.opened_at, true) },
      { name: pool!, ...reached(l.graduated_at, graduated) },
      { name: trading!, ...reached(l.trading_since, l.trading_since !== null) },
    ];
  }
  const [curve, threshold, grad, trading] = LAUNCH_PANEL.steps.ubc;
  const steps = [
    { name: curve!, ...reached(l.opened_at, l.stage !== "awaiting-funds") },
    { name: threshold!, ...reached(l.completed_at, l.completed_at !== null) },
  ];
  // A refund starts at the close of a complete curve's 3 days to graduate, or else at its deadline (terminal-indexer's `refundsFrom`).
  if (l.stage === "refunding") return [...steps.filter((s) => s.reached), { name: LAUNCH_PANEL.steps.refunding, at: l.completed_at !== null ? l.graduation_closes_at : l.deadline_at, reached: true }];
  return [...steps, { name: grad!, ...reached(l.graduated_at, graduated) }, { name: trading!, ...reached(l.trading_since, l.trading_since !== null) }];
}

export function LaunchBody({ market, read, now }: { market: Market; read: MarketLaunch; now: number }) {
  const source = (read.launch?.stranded ? STRANDED_LAUNCH_SOURCES : LAUNCH_SOURCES)[read.strategy];
  const sourceNote = source && (
    <p className={styles.note}>
      {LAUNCH_PANEL.source}{" "}
      <a href={source.href} target="_blank" rel="noreferrer">
        {source.label}
      </a>
      {"."}
    </p>
  );
  if (!read.launch) {
    return (
      <div className={styles.panel}>
        <p className={styles.state} role="note">
          {LAUNCH_PANEL.unreadable[read.unreadable ?? "missing"]}
        </p>
        {sourceNote}
      </div>
    );
  }
  const l = read.launch;
  const decimals = (mint: string) => market.mints.find((m) => m.mint === mint)?.decimals ?? null;
  const label = (mint: string) => <MintLabel {...mintLabelOf(market, mint)} />;
  const amount = (raw: string, mint: string) => {
    const d = decimals(mint);
    return (
      <span data-raw={raw}>
        {d === null ? formatInteger(BigInt(raw)) : formatTokenAmount(BigInt(raw), d)} {label(mint)}
      </span>
    );
  };
  const ubc = l.kind === "ubc";
  const unit = ubc ? l.quote_mint : l.token_mint;
  // A curve its program no longer reads stays as its account last recorded it, and nothing moves it on (#471).
  const stranded = saysStranded(l);
  const lead = stranded
    ? LAUNCH_PANEL.stranded
    : l.stage === "graduated"
      ? ubc
        ? LAUNCH_PANEL.ubcGraduated
        : LAUNCH_PANEL.sellsOutGraduated
      : l.stage === "refunding"
        ? LAUNCH_PANEL.refunding
        : l.stage === "threshold-reached"
          ? LAUNCH_PANEL.thresholdReached
          : l.stage === "awaiting-funds"
            ? LAUNCH_PANEL.awaitingFunds
            : ubc
              ? LAUNCH_PANEL.onCurveUbc
              : LAUNCH_PANEL.onCurveSellsOut;
  const readNote = (
    <p className={styles.note} data-slot={read.read_slot ?? ""}>
      {LAUNCH_PANEL.read(read.read_slot === null ? "unknown" : formatInteger(read.read_slot))}
    </p>
  );
  // A cancelled launch raised nothing and never will, so it has no progress, curve, stages or refund to show (#457).
  if (l.stage === "cancelled") {
    return (
      <div className={styles.panel} data-stage={l.stage}>
        <p className={styles.state}>
          <strong className={styles.label}>{STAGE_LABEL[l.stage]}</strong> {LAUNCH_PANEL.cancelled}
        </p>
        {readNote}
        {sourceNote}
      </div>
    );
  }
  const refund = l.refund;
  const quoteDecimals = decimals(l.quote_mint);
  const tokenDecimals = decimals(l.token_mint);
  const rate =
    refund && quoteDecimals !== null && tokenDecimals !== null && BigInt(refund.tokens) > 0n ? Number(refund.quote) / 10 ** quoteDecimals / (Number(refund.tokens) / 10 ** tokenDecimals) : null;

  return (
    <div className={styles.panel} data-stage={l.stage}>
      <p className={styles.state}>
        <strong className={styles.label}>{stranded ? STRANDED_LABEL : STAGE_LABEL[l.stage]}</strong> {lead}
      </p>
      {l.stranded && l.stage === "graduated" && <p className={styles.note}>{LAUNCH_PANEL.strandedGraduated}</p>}

      <div className={styles.progress}>
        <span className={styles.progressHead}>
          <span>{ubc ? LAUNCH_PANEL.raisedOf : LAUNCH_PANEL.soldOf}</span>
          <span className={styles.figure}>{formatPercentPpm(l.progress_ppm)}</span>
        </span>
        <ProgressBar ppm={l.progress_ppm} label={ubc ? LAUNCH_PANEL.raisedOf : LAUNCH_PANEL.soldOf} />
        <span className={styles.figures}>
          {amount(l.progress, unit)} of {amount(l.target, unit)}
        </span>
      </div>

      <LaunchCurve market={market} launch={l} />

      <FactList
        label={LAUNCH_PANEL.title}
        facts={[
          !ubc && { name: LAUNCH_PANEL.raised, value: amount(l.raised, l.quote_mint) },
          ubc &&
            !stranded &&
            l.stage !== "graduated" &&
            l.stage !== "refunding" &&
            l.completed_at === null && {
              name: LAUNCH_PANEL.deadline,
              // A curve of an existing token not funded yet knows its deadline only as a span from when it opens.
              value: l.deadline_at ? <Due at={l.deadline_at} now={now} /> : l.deadline_seconds ? LAUNCH_PANEL.deadlineFromOpening(timeLeft(l.deadline_seconds)) : LAUNCH_PANEL.noDeadline,
            },
          !stranded && l.stage === "threshold-reached" && l.graduation_closes_at !== null && { name: LAUNCH_PANEL.graduateBy, value: <Due at={l.graduation_closes_at} now={now} /> },
          ubc && l.graduated_market !== null && {
            name: LAUNCH_PANEL.graduatedInto,
            value: (
              <Link href={ROUTES.market(l.graduated_market)} prefetch={false}>
                market <ShortAddress address={l.graduated_market} />
              </Link>
            ),
          },
          !ubc && l.stage === "graduated" && { name: LAUNCH_PANEL.becamePool, value: l.graduated_at === null ? LAUNCH_PANEL.whenUnknown : formatDate(new Date(l.graduated_at)) },
          refund && rate !== null && {
            name: LAUNCH_PANEL.refundRate,
            value: (
              <span className={styles.stack}>
                <span data-quote={refund.quote} data-tokens={refund.tokens}>
                  <Price value={rate} /> {label(l.quote_mint)} per token
                </span>
                <span className={styles.sub}>{refund.fixed ? LAUNCH_PANEL.refundFixed : l.status === "complete" ? LAUNCH_PANEL.refundAtWindow : LAUNCH_PANEL.refundAtDeadline}</span>
              </span>
            ),
          },
          refund && refund.fixed && { name: LAUNCH_PANEL.redeemed, value: <span>{formatTokenAmount(BigInt(refund.redeemed), tokenDecimals ?? 0)} of {amount(refund.tokens, l.token_mint)}</span> },
        ]}
      />

      {refund && <p className={styles.state}>{stranded ? LAUNCH_PANEL.strandedRefund : LAUNCH_PANEL.howToClaim}</p>}

      {!stranded && (
        <FactPart title={LAUNCH_PANEL.timeline}>
          <ol className={styles.steps}>
            {stagesOf(l).map((s) => (
              <li key={s.name} className={styles.step} data-step={s.name} data-reached={s.reached}>
                <span className={styles.dot} aria-hidden="true" />
                <span className={styles.stepName}>{s.name}</span>
                <span className={styles.stepWhen}>{s.reached ? (s.at ? formatDate(new Date(s.at)) : LAUNCH_PANEL.whenUnknown) : LAUNCH_PANEL.stepNotReached}</span>
              </li>
            ))}
          </ol>
        </FactPart>
      )}

      {readNote}
      {sourceNote}
    </div>
  );
}

