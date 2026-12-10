"use client";

// The trade box (docs/spec/pipescope-screens.md, Trade box, The amount typed, Review and sign;
// docs/spec/pipescope.md, Trading and How the fee is shown before signing; #263, the approved
// mock-up's compact box). From top to bottom: Buy and Sell, the market's base mint each way; what the
// trader pays, fees included, with their balance and "Use it all"; Switch the two sides; what they
// receive, expected, with the minimum after slippage; the slippage they accept; what the swap costs,
// its fees in one line and the breakdown folded under it until wanted; the button; and the closing
// line. Asking to swap opens the review, which builds and simulates the swap exactly as it
// would be signed, shows what signing would change in the wallet, and only then turns on "Sign in
// wallet". After the wallet signs and sends, the API reads the trade back (the fast path) and it
// joins Trades. Every rate shown is the API's; every number the box uses is the screens' config's.
// When Canary saw a buyer who could not sell back, that fact sits on canary yellow above the button,
// which stays off until the trader ticks "I have read this", asked on every visit and stored nowhere;
// a market that refuses every trade by its own rules says so at the top (#125). Before a buy of a
// contained token, the containment panel's one-line rule sits above them (#76). Where the market's
// strategy takes a fixed output in this direction (a Counterflow pool's, #235, PIPESCOPE-185), the
// trader may fix what they receive instead, and pay at most the quote plus their slippage; a quote
// priced at one second of the clock says which, and is built with the least slippage it needs.
// A trade link (#130, PIPESCOPE-54) opens the box with its mints and amount filled in, read once from
// the page's address (src/tradeLink.ts), and the box then quotes it as if the trader had typed it.
import { useSignAndSendTransaction } from "@solana/react";
import type { UiWalletAccount } from "@wallet-standard/react";
import { getBase58Decoder, getBase64Encoder } from "@solana/kit";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Balances, Fees, PreparedSwap, Quote, TradeReport, type Failure, type Market, type Trade } from "terminal-api/contract";
import { ApiFailure, getFromApi, postToApi } from "@/api";
import { BRAND } from "@/brand";
import { DEFAULT_SLIPPAGE_PERCENT, EXPLORER, PREPARED_TRANSACTION_MAX_AGE_MS, QUOTE_PAUSE_MS, SLIPPAGE_CHOICES_PERCENT } from "@/config";
import { maximumSpend, pricedAtWords, slippageFloorReason } from "@/trade";
import { readTradeLink } from "@/tradeLink";
import { formatInteger, formatTokenAmount, shortAddress } from "@/format";
import { reviewHeading, simulationPassed, tradeBoxClosing } from "@/review";
import { walletAmounts } from "terminal-api/amounts";
import { formatBps, parseAmount, parseSlippage, tradeButton, balanceToUse, writeAmount } from "@/trade";
import { LogTail } from "../LogTail";
import { MintLabel, mintLabelOf } from "../MintLabel";
import { SolAmount } from "../SolAmount";
import { TokenAvatar } from "../TokenAvatar";
import { useTradeRules } from "@/products/tradeRules";
import { useMarketOwnFee } from "@/products/marketFee";
import { feeFigure, feeTotal, type FeeTotal } from "@/feeTotal";
import type { MarketContainment } from "terminal-api/containment";
import { containedRuleFor } from "@/products/containment/view";
import { ExitNotice, RefusesLine, type CanaryRead } from "../canary/MarketCanary";
import { useWallet, type SolanaChain } from "../wallet/WalletProvider";
import styles from "./TradeBox.module.css";

const WSOL = "So11111111111111111111111111111111111111112";

type QuoteState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; quote: Quote }
  | { status: "refused"; failure: Failure; logs: readonly string[] }
  | { status: "failed"; message: string };

type Review =
  | { status: "building"; rebuilt: boolean }
  | { status: "ready"; prepared: PreparedSwap; at: number; rebuilt: boolean; walletNote: string | null }
  | { status: "failed"; prepared: PreparedSwap }
  | { status: "error"; message: string }
  | { status: "signing"; prepared: PreparedSwap; at: number }
  | { status: "sent"; prepared: PreparedSwap; signature: string }
  | { status: "confirmed"; prepared: PreparedSwap; signature: string; slot: number; trade: Trade | null }
  | { status: "unsettled"; prepared: PreparedSwap; signature: string; message: string; failure: Failure | null };

const failureOf = (e: unknown) => (e instanceof ApiFailure ? e.message : "Something went wrong on this page.");
/** A decoded sentence continued after a colon: "No quote: the strategy refused it: ...". */
const continued = (sentence: string) => (/^(The|It|Your|This|That|Shorting|Shorts|Too|Enter|Trading|Not) /.test(sentence) ? sentence[0]!.toLowerCase() + sentence.slice(1) : sentence);

export function TradeBox({ market, canary, containment = null, onTraded }: { market: Market; canary: CanaryRead; containment?: MarketContainment | null; onTraded: (trades: Trade[]) => void }) {
  const ids = useId();
  // The exit-test notice's sentences, and its tick: kept in this page's memory only, so every visit asks again.
  const notice = canary.ok ? canary.value.could_not_sell_back.map((n) => n.sentence) : [];
  const [noticeRead, setNoticeRead] = useState(false);
  const { account, chain, openMenu } = useWallet();
  const mintOf = useCallback((address: string) => market.mints.find((m) => m.mint === address)!, [market.mints]);
  const decimalsOf = (address: string) => mintOf(address).decimals;

  const rules = useTradeRules();
  // The box opens paying the quote mint and receiving the base mint, or as a trade link in the page's address fills it.
  const params = useSearchParams();
  const [start] = useState(() => readTradeLink(params, market));
  const [pay, setPay] = useState(start.pay);
  const [receive, setReceive] = useState(start.receive);
  // What the amount typed fixes: what is paid, or, where the strategy takes it in this direction, what arrives.
  const [fixChosen, setFixChosen] = useState<"pay" | "receive">("pay");
  const exactOutOffered = rules?.exactOut(pay, receive) ?? false;
  const exactOut = exactOutOffered && fixChosen === "receive";
  // The amount typed, with the side it was typed for: one typed as what is paid is never read as what arrives, or
  // the other way, when the direction or the strategy's rules change under it; it reads as empty instead.
  const fixed: "pay" | "receive" = exactOut ? "receive" : "pay";
  const [typedFor, setTypedFor] = useState<{ text: string; fix: "pay" | "receive" }>({ text: start.amount, fix: "pay" });
  const typed = typedFor.fix === fixed ? typedFor.text : "";
  const setTyped = (text: string) => setTypedFor({ text, fix: fixed });
  const [slippagePreset, setSlippagePreset] = useState<number>(DEFAULT_SLIPPAGE_PERCENT);
  const [slippageTyped, setSlippageTyped] = useState("");
  // Another value is chosen once something is typed in its box; with the box empty, the preset holds.
  const slippageChoice: number | "other" = slippageTyped.trim() === "" ? slippagePreset : "other";
  /** The answer to the latest quote asked, under the key of what was asked; any other key is still loading. */
  const [quoteFor, setQuoteFor] = useState<{ key: string; state: QuoteState } | null>(null);
  const [reviewState, setReviewState] = useState<{ trader: string | null; review: Review } | null>(null);
  const [fees, setFees] = useState<Fees | null>(null);
  const trader = account?.address ?? null;
  const review: Review | null = reviewState && reviewState.trader === trader ? reviewState.review : null;
  const setReview = useCallback(
    (next: Review | null | ((current: Review | null) => Review | null)) =>
      setReviewState((current) => {
        const before = current && current.trader === trader ? current.review : null;
        const value = typeof next === "function" ? next(before) : next;
        return value === null ? null : { trader, review: value };
      }),
    [trader],
  );
  /** The balances read, under the wallet they were read for: another wallet's are never shown. */
  const [balancesFor, setBalancesFor] = useState<{ trader: string; balances: Record<string, bigint> } | null>(null);
  const [balancesAsked, setBalancesAsked] = useState(0);

  const payDecimals = decimalsOf(pay);
  const receiveDecimals = decimalsOf(receive);
  const typedDecimals = exactOut ? receiveDecimals : payDecimals;
  const amount = useMemo(() => (typedDecimals === null ? ({ kind: "invalid", reason: "" } as const) : parseAmount(typed, typedDecimals)), [typed, typedDecimals]);
  const slippage = slippageChoice === "other" ? parseSlippage(slippageTyped) : ({ kind: "bps", value: Math.round(slippageChoice * 100) } as const);
  const slippageBps = slippage.kind === "bps" ? slippage.value : null;

  // The rates before any quote: the API's, never numbers written here.
  useEffect(() => {
    const controller = new AbortController();
    getFromApi("/v1/fees", Fees, { signal: controller.signal }).then(setFees, () => undefined);
    return () => controller.abort();
  }, []);

  // The connected wallet's balance in each of the market's mints, again after each swap.
  useEffect(() => {
    if (!trader) return;
    const controller = new AbortController();
    getFromApi(`/v1/traders/${trader}/balances?mints=${market.mints.map((m) => m.mint).join(",")}`, Balances, { signal: controller.signal }).then(
      (answer) => setBalancesFor({ trader, balances: Object.fromEntries(answer.balances.map((b) => [b.mint, BigInt(b.amount)])) }),
      () => !controller.signal.aborted && setBalancesFor(null),
    );
    return () => controller.abort();
  }, [trader, market.mints, balancesAsked]);

  // A quote 350 ms after the last keystroke; an answer to an earlier amount is thrown away.
  const value = amount.kind === "amount" ? amount.value : null;
  const quoteKey = value === null ? null : `${market.address}:${pay}:${receive}:${value}:${trader ?? ""}:${exactOut ? "out" : "in"}`;
  const quote: QuoteState = quoteKey === null ? { status: "idle" } : quoteFor?.key === quoteKey ? quoteFor.state : { status: "loading" };
  useEffect(() => {
    if (quoteKey === null || value === null) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const query = new URLSearchParams({ market: market.address, input_mint: pay, output_mint: receive, amount: String(value), ...(trader ? { trader } : {}), ...(exactOut ? { mode: "exact_out" } : {}) });
      getFromApi(`/v1/quote?${query}`, Quote, { signal: controller.signal }).then(
        (answer) => setQuoteFor({ key: quoteKey, state: { status: "ready", quote: answer } }),
        (e: unknown) => {
          if (controller.signal.aborted) return;
          setQuoteFor({ key: quoteKey, state: e instanceof ApiFailure && e.failure ? { status: "refused", failure: e.failure, logs: e.logs } : { status: "failed", message: failureOf(e) } });
        },
      );
    }, QUOTE_PAUSE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [quoteKey, market.address, pay, receive, value, trader, exactOut]);

  // Changing the amount, a mint or the slippage leaves the review and asks for a new quote. Each
  // review is one generation: an answer for an earlier one (a build still on its way when the trader
  // changed the amount) is thrown away, so only the swap on screen can be signed.
  const generation = useRef(0);
  const leaveReview = () => {
    generation.current++;
    setReview(null);
  };
  // A review is built for one wallet and shown only to it, so another wallet is never asked to sign
  // the first one's swap; a build still on its way for the first wallet is thrown away.
  useEffect(() => {
    generation.current++;
  }, [trader]);

  const choosePay = (mint: string) => {
    leaveReview();
    if (mint === receive) setReceive(pay);
    setPay(mint);
    setTyped("");
  };
  const chooseReceive = (mint: string) => {
    leaveReview();
    // An amount typed as what arrives was in the old mint's units: it does not carry over.
    if (mint === pay || exactOut) {
      if (mint === pay) setPay(receive);
      setTyped("");
    }
    setReceive(mint);
  };
  /** Buy or Sell: the market's base mint for its quote mint, either way. */
  const chooseDirection = (nextPay: string, nextReceive: string) => {
    if (nextPay === pay && nextReceive === receive) return;
    leaveReview();
    setPay(nextPay);
    setReceive(nextReceive);
    setTyped("");
  };
  const switchSides = () => {
    leaveReview();
    setPay(receive);
    setReceive(pay);
    setTyped("");
  };
  const chooseFix = (fix: "pay" | "receive") => {
    leaveReview();
    setFixChosen(fix);
    setTyped("");
  };

  const button = tradeButton({
    connected: Boolean(account),
    amount: amount.kind,
    quote: quote.status === "loading" ? "loading" : quote.status === "ready" ? "ready" : "none",
    noticeUnticked: notice.length > 0 && !noticeRead,
    slippageReason: slippage.kind === "invalid" ? slippage.reason : quote.status === "ready" ? slippageFloorReason(quote.quote.min_slippage_bps, slippageBps) : null,
  });

  const build = useCallback(
    async (rebuilt: boolean) => {
      if (!trader || value === null || slippageBps === null) return;
      const mine = ++generation.current;
      setReview({ status: "building", rebuilt });
      try {
        const prepared = await postToApi(
          "/v1/swaps/prepare",
          { market: market.address, input_mint: pay, output_mint: receive, amount: String(value), slippage_bps: slippageBps, trader, ...(exactOut ? { mode: "exact_out" } : {}) },
          PreparedSwap,
        );
        if (mine !== generation.current) return;
        setReview(prepared.simulation.ok && prepared.transaction ? { status: "ready", prepared, at: Date.now(), rebuilt, walletNote: null } : { status: "failed", prepared });
      } catch (e) {
        if (mine === generation.current) setReview({ status: "error", message: failureOf(e) });
      }
    },
    [trader, value, slippageBps, market.address, pay, receive, setReview, exactOut],
  );

  const settle = useCallback(
    async (prepared: PreparedSwap, signature: string) => {
      const mine = generation.current;
      setReview({ status: "sent", prepared, signature });
      try {
        const report = await postToApi("/v1/trades", { signature, market: market.address }, TradeReport);
        // The trade happened whatever the trader did since: it joins Trades either way.
        onTraded(report.trades);
        rules?.onTraded();
        // The swap as the router recorded it, whose two ends Trades and the wallet page show too (#243).
        const trade = report.trades.find((t) => t.market === market.address && t.input_mint === prepared.quote.input_mint && t.output_mint === prepared.quote.output_mint) ?? null;
        if (mine === generation.current) setReview({ status: "confirmed", prepared, signature, slot: report.slot, trade });
      } catch (e) {
        if (mine === generation.current) setReview({ status: "unsettled", prepared, signature, message: failureOf(e), failure: e instanceof ApiFailure ? e.failure : null });
      }
      setBalancesAsked((n) => n + 1);
    },
    [market.address, onTraded, setReview, rules],
  );

  const balance = (balancesFor && balancesFor.trader === trader ? balancesFor.balances[pay] : undefined) ?? null;
  const balanceNote = account && balance !== null ? (rules?.balanceNote(pay) ?? null) : null;
  const label = (mint: string) => <MintLabel {...mintLabelOf(market, mint)} />;
  const showsBreakdown = review === null;
  // The least that may arrive after the slippage chosen, as the breakdown says it too.
  const minimum = quote.status === "ready" && slippageBps !== null ? (BigInt(quote.quote.expected_out) * BigInt(10_000 - slippageBps)) / 10_000n : null;
  const containedRule = containedRuleFor(containment, receive);

  return (
    <section className={styles.box} aria-labelledby={`${ids}-heading`}>
      <h2 id={`${ids}-heading`} className={styles.srOnly}>
        Swap
      </h2>
      {canary.ok && <RefusesLine canary={canary.value} />}

      {/* 0. Buy or Sell the market's base mint for its quote mint: the pair the box opens on, either way */}
      <div className={styles.direction} role="group" aria-label="Buy or sell">
        <button type="button" aria-pressed={pay === market.quote_mint && receive === market.base_mint} data-side="buy" data-tone="gain" onClick={() => chooseDirection(market.quote_mint, market.base_mint)}>
          Buy
        </button>
        <button type="button" aria-pressed={pay === market.base_mint && receive === market.quote_mint} data-side="sell" data-tone="loss" onClick={() => chooseDirection(market.base_mint, market.quote_mint)}>
          Sell
        </button>
      </div>

      {/* 1. You pay, fees included: typed, or in exact out the quote's */}
      <div className={styles.side}>
        <div className={styles.sideTop}>
          {exactOut ? (
            <span className={styles.sideLabel} id={`${ids}-pay-label`}>
              You pay, fees included, expected
            </span>
          ) : (
            <label className={styles.sideLabel} htmlFor={`${ids}-pay`}>
              You pay, fees included
            </label>
          )}
          <span id={`${ids}-pay-balance`} className={styles.balance}>
            {account && balance !== null && payDecimals !== null ? (
              <>
                <span>
                  Balance {formatTokenAmount(balance, payDecimals)} {label(pay)}
                </span>
                {!exactOut && (
                  <button
                    type="button"
                    className={styles.linkButton}
                    onClick={() => {
                      leaveReview();
                      setTyped(writeAmount(balanceToUse(balance, { isSol: pay === WSOL }), payDecimals));
                    }}
                  >
                    Use it all
                  </button>
                )}
              </>
            ) : account ? null : (
              <span>Balance shows once connected</span>
            )}
          </span>
        </div>
        <div className={styles.field}>
          {exactOut ? (
            <QuotedAmount labelledBy={`${ids}-pay-label`} quote={quote} raw={quote.status === "ready" ? quote.quote.total_spend : null} decimals={payDecimals} />
          ) : (
            <input
              id={`${ids}-pay`}
              className={styles.amount}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0"
              value={typed}
              aria-describedby={`${ids}-pay-note ${ids}-pay-balance`}
              onChange={(e) => {
                leaveReview();
                setTyped(e.target.value);
              }}
            />
          )}
          <MintSelect id={`${ids}-pay-mint`} label="Mint to pay with" value={pay} market={market} onChange={choosePay} />
        </div>
        <p id={`${ids}-pay-note`} className={styles.under}>
          {!exactOut && amount.kind === "invalid" && amount.reason ? <span role="alert">{amount.reason}</span> : null}
        </p>
        {balanceNote && <p className={styles.under}>{balanceNote}</p>}
      </div>

      {/* 2. Switch the two sides, between them; and where the strategy takes a fixed output here, which side the amount fixes */}
      <div className={styles.switchRow}>
        <button type="button" className={styles.switch} onClick={switchSides} aria-label="Switch the two sides" title="Switch the two sides">
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
            <path d="M5 2v11M5 13l-3-3M5 13l3-3M11 14V3M11 3l-3 3M11 3l3 3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>

      {/* 3. You receive, expected, with the least that may arrive; or in exact out, exactly what is typed */}
      <div className={styles.side}>
        <div className={styles.sideTop}>
          {exactOut ? (
            <label className={styles.sideLabel} htmlFor={`${ids}-receive`}>
              You receive, exactly
            </label>
          ) : (
            <span className={styles.sideLabel} id={`${ids}-receive-label`}>
              You receive, expected
            </span>
          )}
          {!exactOut && minimum !== null && receiveDecimals !== null && (
            <span className={styles.balance}>
              Minimum {formatTokenAmount(minimum, receiveDecimals)} {label(receive)}
            </span>
          )}
        </div>
        <div className={styles.field}>
          {exactOut ? (
            <input
              id={`${ids}-receive`}
              className={styles.amount}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0"
              value={typed}
              aria-describedby={`${ids}-receive-note`}
              onChange={(e) => {
                leaveReview();
                setTyped(e.target.value);
              }}
            />
          ) : (
            <QuotedAmount labelledBy={`${ids}-receive-label`} quote={quote} raw={quote.status === "ready" ? quote.quote.expected_out : null} decimals={receiveDecimals} />
          )}
          <MintSelect id={`${ids}-receive-mint`} label="Mint to receive" value={receive} market={market} onChange={chooseReceive} />
        </div>
        {exactOut && (
          <p id={`${ids}-receive-note`} className={styles.under}>
            {amount.kind === "invalid" && amount.reason ? <span role="alert">{amount.reason}</span> : null}
          </p>
        )}
        {quote.status === "ready" && quote.quote.priced_at !== null && (
          <p className={styles.under} role="note">
            {pricedAtWords(quote.quote.priced_at)}
          </p>
        )}
        {quote.status === "refused" && (
          <div className={styles.refused} role="alert">
            <p>No quote: {continued(quote.failure.sentence)}</p>
            <code className={styles.raw}>{quote.failure.raw}</code>
            <LogTail logs={quote.logs} />
          </div>
        )}
        {quote.status === "failed" && (
          <p className={styles.refused} role="alert">
            No quote: {quote.message}
          </p>
        )}
      </div>

      {exactOutOffered && (
        <fieldset className={styles.fix}>
          <legend className={styles.rowLabel}>The amount you type fixes</legend>
          <div className={styles.choices}>
            <button type="button" aria-pressed={!exactOut} onClick={() => chooseFix("pay")}>
              What you pay
            </button>
            <button type="button" aria-pressed={exactOut} onClick={() => chooseFix("receive")}>
              What you receive
            </button>
          </div>
        </fieldset>
      )}

      {/* 4. Slippage you accept */}
      <fieldset className={styles.slippage}>
        <legend className={styles.rowLabel}>Slippage you accept</legend>
        <div className={styles.choices}>
          {SLIPPAGE_CHOICES_PERCENT.map((choice) => (
            <button
              key={choice}
              type="button"
              aria-pressed={slippageChoice === choice}
              onClick={() => {
                leaveReview();
                setSlippagePreset(choice);
                setSlippageTyped("");
              }}
            >
              {choice}%
            </button>
          ))}
          <label className={styles.other}>
            <span className={styles.srOnly}>Another slippage, in percent</span>
            <input
              inputMode="decimal"
              autoComplete="off"
              placeholder="Other"
              value={slippageTyped}
              data-chosen={slippageChoice === "other" || undefined}
              onChange={(e) => {
                leaveReview();
                setSlippageTyped(e.target.value);
              }}
            />
            <span aria-hidden="true">%</span>
          </label>
        </div>
        {slippage.kind === "invalid" && (
          <p className={styles.under} role="alert">
            {slippage.reason}
          </p>
        )}
      </fieldset>

      {/* 5. What this swap costs, always open; the review takes its place */}
      {showsBreakdown ? (
        <Breakdown market={market} pay={pay} receive={receive} quote={quote.status === "ready" ? quote.quote : null} fees={fees} slippageBps={slippageBps} exactOut={exactOut} />
      ) : (
        <ReviewPanel
          review={review}
          market={market}
          account={account}
          chain={chain}
          onBack={leaveReview}
          onRebuild={() => void build(true)}
          onSent={(prepared, signature) => void settle(prepared, signature)}
          onDeclined={(note) => setReview((r) => (r && (r.status === "signing" || r.status === "ready") ? { status: "ready", prepared: r.prepared, at: r.at, rebuilt: false, walletNote: note } : r))}
          onSigning={() => setReview((r) => (r && r.status === "ready" ? { status: "signing", prepared: r.prepared, at: r.at } : r))}
          onAgain={() => {
            setReview(null);
            setTyped("");
          }}
        />
      )}

      {/* 6. Before a buy of a contained token, the containment panel's one-line rule (#76) */}
      {showsBreakdown && containedRule && (
        <p className={styles.contained} role="note">
          <strong>Contained.</strong> {containedRule}
        </p>
      )}

      {/* 7. The exit-test notice, directly above the button */}
      {showsBreakdown && <ExitNotice id={`${ids}-read`} sentences={notice} mints={market.mints} ticked={noticeRead} onTick={setNoticeRead} />}
      {showsBreakdown && !canary.ok && (
        <p className={styles.note} role="status">
          Canary&apos;s results could not be read ({canary.message}), so this box cannot repeat what Canary saw. Load the page again to try again.
        </p>
      )}

      {/* 8. The button, while the breakdown shows */}
      {showsBreakdown && (
        <div className={styles.action}>
          <button
            type="button"
            className={styles.primary}
            disabled={button.action === null}
            aria-describedby={button.reason ? `${ids}-reason` : undefined}
            onClick={() => (button.action === "connect" ? openMenu() : void build(false))}
          >
            {button.label}
          </button>
          {button.reason && (
            <p id={`${ids}-reason`} className={styles.under}>
              {button.reason}
            </p>
          )}
        </div>
      )}

      {/* 8. The closing line */}
      <p className={styles.closing}>{tradeBoxClosing(exactOutOffered)}</p>
    </section>
  );
}

/** A mint's menu as a token pill: the chosen token's avatar beside a menu of the market's mints. */
function MintSelect({ id, label, value, market, onChange }: { id: string; label: string; value: string; market: Market; onChange: (mint: string) => void }) {
  const chosen = market.mints.find((m) => m.mint === value)!;
  return (
    <span className={styles.pill}>
      <label htmlFor={id} className={styles.srOnly}>
        {label}
      </label>
      <TokenAvatar mint={chosen.mint} symbol={chosen.symbol} token={chosen.token} size="s" />
      <select id={id} className={styles.mint} value={value} onChange={(e) => onChange(e.target.value)}>
        {market.mints.map((m) => (
          // An option is plain text, where an author's name cannot be set in its own style, so a token Aviary does not name shows its short address;
          // a mint that shorts another is "Short" and that one's (#235).
          <option key={m.mint} value={m.mint}>
            {optionText(market, m.mint)}
          </option>
        ))}
      </select>
    </span>
  );
}

/** A mint's name in an option's plain text: Aviary's name, "Short" and the shorted mint's, or its short address. */
function optionText(market: Market, mint: string): string {
  const held = market.mints.find((m) => m.mint === mint);
  if (held?.short_of) return `Short ${optionText(market, held.short_of)}`;
  return held?.symbol ?? shortAddress(mint);
}

/** The amount a side shows from the quote: "…" while it is asked, 0 before, "no quote" when refused. */
function QuotedAmount({ labelledBy, quote, raw, decimals }: { labelledBy: string; quote: QuoteState; raw: string | null; decimals: number | null }) {
  return (
    <output className={styles.amount} aria-labelledby={labelledBy} aria-live="polite">
      {raw !== null && decimals !== null ? (
        formatTokenAmount(BigInt(raw), decimals)
      ) : quote.status === "loading" ? (
        "…"
      ) : quote.status === "idle" ? (
        "0"
      ) : (
        <span className={styles.noQuote}>no quote</span>
      )}
    </output>
  );
}

/** One amount in a mint, as the box writes it: four significant figures and the mint's name. */
function Amount({ raw, mint, market }: { raw: string; mint: string; market: Market }) {
  const held = market.mints.find((m) => m.mint === mint)!;
  return (
    <>
      {held.decimals === null ? raw : formatTokenAmount(BigInt(raw), held.decimals)} <MintLabel {...mintLabelOf(market, mint)} />
    </>
  );
}

function Breakdown({ market, pay, receive, quote, fees, slippageBps, exactOut }: { market: Market; pay: string; receive: string; quote: Quote | null; fees: Fees | null; slippageBps: number | null; exactOut: boolean }) {
  const pipelineBps = quote?.pipeline_fee_bps ?? fees?.pipeline_fee_bps ?? null;
  const feeMints = fees?.fee_mints ?? [];
  const charged = quote ? quote.integrator_fee_bps > 0 : feeMints.some((m) => m.mint === pay);
  const integratorBps = quote?.integrator_fee_bps ?? fees?.integrator_fee_bps ?? null;
  const intoFeeMint = quote ? quote.fee_side === "output" : market.fee_mint === receive;
  const minimum = quote && slippageBps !== null ? (BigInt(quote.expected_out) * BigInt(10_000 - slippageBps)) / 10_000n : null;
  const atMost = exactOut && quote && slippageBps !== null ? maximumSpend(quote, slippageBps) : null;
  const none = <span className={styles.none}>none yet</span>;
  const feeMintNames = feeMints.map((m) => m.symbol).join(" or ");
  // What this swap pays, the same parts the market's head adds up (#398, PIPESCOPE-324): Pipeline's fee, the market's own and Aviary's on a swap paid in a fee mint.
  const own = useMarketOwnFee(market);
  // A quote's own rates count once it is on screen, so the line and the rows under it agree; before one, the API's.
  const payLabel = market.mints.find((m) => m.mint === pay)?.symbol ?? pay;
  const rates = quote
    ? { pipeline_fee_bps: quote.pipeline_fee_bps, integrator_fee_bps: quote.integrator_fee_bps, fee_mints: charged ? (fees?.fee_mints ?? [{ mint: pay, symbol: payLabel }]) : (fees?.fee_mints ?? []).filter((m) => m.mint !== pay) }
    : fees;
  const total = rates && own ? feeTotal(rates, own, [pay]) : null;
  return (
    <section className={styles.costs} aria-label="What this swap costs">
      {/* Folded until wanted (#263): its fees in one line, every row of the breakdown one click away. */}
      <details className={styles.fold}>
        <summary>
          <h3 className={styles.costsHeading}>What this swap costs</h3>
          <span className={styles.foldLine}>
            <FeesLine total={total} />
          </span>
        </summary>
      <dl className={styles.rows}>
        <div>
          <dt>Goes into the market</dt>
          <dd>{quote ? <Amount raw={quote.net_sent} mint={pay} market={market} /> : none}</dd>
        </div>
        <div>
          <dt>
            Pipeline fee{pipelineBps === null ? "" : `, ${formatBps(pipelineBps)}`}
            <span className={styles.rowNote}>{intoFeeMint ? "of what arrives" : "of what goes into the market"}</span>
          </dt>
          <dd>{quote ? <Amount raw={quote.pipeline_fee} mint={quote.pipeline_fee_mint} market={market} /> : none}</dd>
        </div>
        {charged ? (
          <div>
            <dt>
              {BRAND.feeLabel}
              {integratorBps === null ? "" : `, ${formatBps(integratorBps)}`}
            </dt>
            <dd>{quote ? <Amount raw={quote.integrator_fee} mint={pay} market={market} /> : none}</dd>
          </div>
        ) : (
          <div className={styles.wide}>
            <dt>
              {BRAND.feeLabel}, none on this swap{feeMintNames ? `: only charged when you pay in ${feeMintNames}` : ""}
            </dt>
          </div>
        )}
        <div>
          {/* Its rate, as the head's parts name it; its amount is the strategy's own, inside the quote. */}
          <dt>{total ? total.ownRow : "The strategy's own fee"}</dt>
          <dd>included in the quote</dd>
        </div>
        <div className={styles.total}>
          <dt>{exactOut ? "Leaves your wallet, expected" : "Leaves your wallet"}</dt>
          <dd>{quote ? <Amount raw={quote.total_spend} mint={pay} market={market} /> : none}</dd>
        </div>
        {exactOut ? (
          <>
            <div>
              <dt>
                Leaves your wallet, at most{slippageBps === null ? "" : `, after ${formatBps(slippageBps)} slippage`}
                <span className={styles.rowNote}>What the market does not charge comes back in the same swap.</span>
              </dt>
              <dd>{atMost !== null ? <Amount raw={String(atMost)} mint={pay} market={market} /> : none}</dd>
            </div>
            <div>
              <dt>Arrives, exactly</dt>
              <dd>{quote ? <Amount raw={quote.expected_out} mint={receive} market={market} /> : none}</dd>
            </div>
          </>
        ) : (
          <>
            <div>
              <dt>Expected output</dt>
              <dd>{quote ? <Amount raw={quote.expected_out} mint={receive} market={market} /> : none}</dd>
            </div>
            <div>
              <dt>Minimum received{slippageBps === null ? "" : `, after ${formatBps(slippageBps)} slippage`}</dt>
              <dd>{minimum !== null ? <Amount raw={String(minimum)} mint={receive} market={market} /> : none}</dd>
            </div>
          </>
        )}
      </dl>
      </details>
    </section>
  );
}

/** The folded line's fees: the rate this swap pays in all, built from the parts the head adds up (#398), with what is added in words when the strategy's own cannot be counted. */
function FeesLine({ total }: { total: FeeTotal | null }) {
  if (!total) return <>none yet</>;
  const { low, high, extra } = feeFigure(total);
  return (
    <>
      {low === high ? low : `${low} to ${high}`} in fees{extra ? ` + ${extra}` : ""}
    </>
  );
}

type ReviewProps = {
  review: Review | null;
  market: Market;
  account: UiWalletAccount | null;
  chain: SolanaChain;
  onBack: () => void;
  onRebuild: () => void;
  onSigning: () => void;
  onSent: (prepared: PreparedSwap, signature: string) => void;
  onDeclined: (note: string) => void;
  onAgain: () => void;
};

function ReviewPanel(props: ReviewProps) {
  const { review, market } = props;
  if (!review) return null;
  return (
    <section className={styles.review} aria-labelledby="review-heading" aria-live="polite">
      <h3 id="review-heading" className={styles.reviewHeading}>
        {reviewHeading("Review this swap", "Swap", review)}
      </h3>
      {review.status === "building" && <p>{review.rebuilt ? "Building the swap again, since the first build had grown too old to land, and simulating it." : "Building the swap and simulating it, exactly as it would be signed."}</p>}
      {review.status === "error" && (
        <>
          <p role="alert">The swap could not be built. {review.message}</p>
          <div className={styles.reviewActions}>
            <button type="button" onClick={props.onBack}>
              Back
            </button>
          </div>
        </>
      )}
      {review.status === "failed" && <FailedSimulation prepared={review.prepared} onBack={props.onBack} />}
      {(review.status === "ready" || review.status === "signing") && (
        <>
          {review.status === "ready" && review.rebuilt && <p className={styles.note}>The swap was built and simulated again, since the first build had grown too old to land.</p>}
          <Changes prepared={review.prepared} market={market} />
          {review.status === "ready" && review.walletNote && (
            <p className={styles.note} role="status">
              {review.walletNote}
            </p>
          )}
          {props.account ? (
            <SignControls {...props} account={props.account} prepared={review.prepared} at={review.at} signing={review.status === "signing"} />
          ) : (
            <p role="alert">Connect your wallet again to sign.</p>
          )}
        </>
      )}
      {(review.status === "sent" || review.status === "confirmed" || review.status === "unsettled") && (
        <>
          <p>
            {review.status === "sent" ? "Sent. Waiting for the chain to confirm it." : review.status === "confirmed"
                ? review.trade
                  ? `Confirmed in slot ${formatInteger(review.slot)}. The trade is at the top of Trades.`
                  : `Confirmed in slot ${formatInteger(review.slot)}. It joins Trades as soon as Aviary reads its swap.`
                : review.message}
          </p>
          {review.status === "unsettled" && review.failure && <code className={styles.raw}>{review.failure.raw}</code>}
          {review.status === "confirmed" && review.trade && <Traded trade={review.trade} market={market} />}
          <p>
            <a href={EXPLORER.transaction(review.signature)} target="_blank" rel="noreferrer">
              Transaction <code>{shortAddress(review.signature)}</code> on the explorer
            </a>
          </p>
          {review.status !== "sent" && (
            <div className={styles.reviewActions}>
              <button type="button" onClick={props.onAgain}>
                Make another swap
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/**
 * Step 5, confirmed: the swap's two ends as the router recorded them, counted as the trade box counts
 * them and as Trades and the wallet page show them (#243, PIPESCOPE-194): what left the wallet, fees
 * included, and what arrived and stayed.
 */
function Traded({ trade, market }: { trade: Trade; market: Market }) {
  const { paid, kept } = walletAmounts(trade);
  return (
    <dl className={styles.rows}>
      <div>
        <dt>Left your wallet</dt>
        <dd>
          <Amount raw={String(paid)} mint={trade.input_mint} market={market} />
        </dd>
      </div>
      <div>
        <dt>Arrived</dt>
        <dd>
          <Amount raw={String(kept)} mint={trade.output_mint} market={market} />
        </dd>
      </div>
    </dl>
  );
}

/** Step 2: what the simulation used and what signing would change in the wallet. */
function Changes({ prepared, market }: { prepared: PreparedSwap; market: Market }) {
  const { simulation: sim, quote } = prepared;
  const rent = sim.new_accounts.reduce((n, a) => n + BigInt(a.rent), 0n);
  return (
    <>
      <p>
        {simulationPassed(sim.compute_units)} This is what signing would change in your wallet:
      </p>
      <dl className={styles.rows}>
        <div>
          <dt>Leaves</dt>
          <dd>
            <Amount raw={sim.paid ?? quote.total_spend} mint={quote.input_mint} market={market} />
          </dd>
        </div>
        {prepared.max_spend !== null && (
          <div>
            <dt>
              Leaves, at most
              <span className={styles.rowNote}>The swap names this as its most; what the market does not charge comes back in it.</span>
            </dt>
            <dd>
              <Amount raw={prepared.max_spend} mint={quote.input_mint} market={market} />
            </dd>
          </div>
        )}
        <div>
          <dt>Arrives, expected</dt>
          <dd>
            <Amount raw={sim.received ?? quote.expected_out} mint={quote.output_mint} market={market} />
          </dd>
        </div>
        <div>
          <dt>
            {prepared.max_spend !== null ? "Arrives, exactly" : "Arrives, at least"}
            {prepared.pending_rates && (
              <span className={styles.rowNote}>
                The market&apos;s own rates change from slot {formatInteger(prepared.pending_rates.from_slot)}, while this swap can still land, so this allows for the new rates, at which{" "}
                <Amount raw={prepared.pending_rates.expected_out} mint={quote.output_mint} market={market} /> would arrive.
              </span>
            )}
          </dt>
          <dd>
            <Amount raw={prepared.min_amount_out} mint={quote.output_mint} market={market} />
          </dd>
        </div>
        <div>
          <dt>Network fee</dt>
          <dd>
            <SolAmount lamports={sim.network_fee} />
          </dd>
        </div>
        {rent > 0n && (
          <div>
            <dt>{sim.new_accounts.length === 1 ? "Rent for a new token account" : `Rent for ${sim.new_accounts.length} new token accounts`}</dt>
            <dd>
              <SolAmount lamports={rent} />
            </dd>
          </div>
        )}
        {BigInt(sim.market_rent) > 0n && (
          <div>
            <dt>Rent for the market&apos;s fee account, which this swap creates</dt>
            <dd>
              <SolAmount lamports={sim.market_rent} />
            </dd>
          </div>
        )}
      </dl>
    </>
  );
}

/** Step 4: the failure decoded, its log behind a disclosure, and no way to sign. */
function FailedSimulation({ prepared, onBack }: { prepared: PreparedSwap; onBack: () => void }) {
  const failure = prepared.simulation.failure;
  return (
    <div role="alert" className={styles.failedSim}>
      <p>The simulation failed, so there is nothing to sign.</p>
      {failure && (
        <>
          <p className={styles.decoded}>{failure.sentence}</p>
          <code className={styles.raw}>{failure.raw}</code>
        </>
      )}
      <LogTail logs={prepared.simulation.logs} />
      <p className={styles.note}>The sign button stays off while the simulation fails.</p>
      <div className={styles.reviewActions}>
        <button type="button" className={styles.primary} disabled>
          Sign in wallet
        </button>
        <button type="button" onClick={onBack}>
          Back
        </button>
      </div>
    </div>
  );
}

/** Step 3: Sign in wallet, beside Back. The wallet signs and sends; a decline returns here with nothing changed. */
function SignControls({
  account,
  chain,
  prepared,
  at,
  signing,
  onBack,
  onRebuild,
  onSigning,
  onSent,
  onDeclined,
}: ReviewProps & { account: UiWalletAccount; prepared: PreparedSwap; at: number; signing: boolean }) {
  const signAndSend = useSignAndSendTransaction(account, chain);
  const sign = async () => {
    // A blockhash lasts about a minute: an older build is made and simulated again before the wallet is asked.
    if (Date.now() - at > PREPARED_TRANSACTION_MAX_AGE_MS) return onRebuild();
    onSigning();
    let signature: string;
    try {
      const { signature: bytes } = await signAndSend({ transaction: new Uint8Array(getBase64Encoder().encode(prepared.transaction!)) });
      signature = getBase58Decoder().decode(bytes);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      onDeclined(/reject|declin|cancel|denied/i.test(message) ? "Your wallet did not sign it, so nothing was sent and nothing has changed." : `Your wallet did not send it: ${message}`);
      return;
    }
    onSent(prepared, signature);
  };
  return (
    <>
      <div className={styles.reviewActions}>
        <button type="button" className={styles.primary} onClick={() => void sign()} disabled={signing}>
          {signing ? "Waiting for your wallet" : "Sign in wallet"}
        </button>
        <button type="button" onClick={onBack} disabled={signing}>
          Back
        </button>
      </div>
      <p className={styles.note}>Signed in your own wallet. {BRAND.name} never holds your keys.</p>
    </>
  );
}
