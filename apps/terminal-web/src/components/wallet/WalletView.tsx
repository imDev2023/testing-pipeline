"use client";

// The wallet page (docs/spec/pipescope-screens.md, Wallet page; docs/spec/pipescope.md, Pages; #122):
// without a wallet, one sentence and "Connect wallet"; with one, its head (the whole address with Copy
// and an explorer link, its SOL and "Disconnect"), the offer to unwrap its wrapped SOL, what it holds
// that trades on Pipeline with those markets and the count of tokens no market trades, and its swaps
// through Pipeline's router, newest first and paged, with their fees and transactions. Balances come
// through the API from RPC; swaps from Aviary's own trades. Every panel loads on its own.
import Link from "next/link";
import { useCallback, useState } from "react";
import { Fees, Holdings, TraderTradesPage, type MintName, type Trade } from "terminal-api/contract";
import { ApiFailure, getFromApi } from "@/api";
import { walletAmounts } from "terminal-api/amounts";
import { BRAND } from "@/brand";
import { SolAmount } from "../SolAmount";
import { EXPLORER, TRADES_SHOWN } from "@/config";
import { formatAge, formatDate, formatInteger, formatTokenAmount, shortAddress } from "@/format";
import { ROUTES } from "@/routes";
import { ShortSignature, SubjectAddress } from "../Address";
import table from "../ListingTable.module.css";
import { MintLabel, mintLabelOf, type NamedMint } from "../MintLabel";
import { PageHead } from "../PageHead";
import { PanelFrame, useLoad } from "../Panel";
import { Unwrap } from "./Unwrap";
import { useWallet } from "./WalletProvider";
import styles from "./WalletView.module.css";
import { Failure } from "../State";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function WalletView() {
  const { account, openMenu, disconnect } = useWallet();
  return (
    <div className={styles.page}>
      <PageHead title="Wallet" />
      {account ? (
        // Keyed by the wallet, so another wallet never sees the first one's balances, swaps or unwrap.
        <Connected key={account.address} address={account.address} onDisconnect={() => void disconnect()} />
      ) : (
        <section className={styles.panel} aria-label="No wallet connected">
          <p>Connect a wallet to see what it holds that trades on Pipeline, and every swap it made through Pipeline&apos;s router.</p>
          <div>
            <button type="button" className={styles.primary} onClick={openMenu}>
              Connect wallet
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

function Connected({ address, onDisconnect }: { address: string; onDisconnect: () => void }) {
  const loadHoldings = useCallback((signal: AbortSignal) => getFromApi(`/v1/traders/${address}/holdings`, Holdings, { signal }), [address]);
  const holdings = useLoad(loadHoldings);
  /** The unwrap that last confirmed, said so once the balances are read again without it. */
  const [unwrapped, setUnwrapped] = useState<{ signature: string; slot: number } | null>(null);
  const { retry } = holdings;
  const confirmed = useCallback(
    (done: { signature: string; slot: number }) => {
      setUnwrapped(done);
      retry();
    },
    [retry],
  );
  const clearUnwrapped = useCallback(() => setUnwrapped(null), []);
  const held = holdings.state.status === "loaded" ? holdings.state.data : null;

  return (
    <>
      <section className={styles.walletHead} aria-label="This wallet">
        <div className={styles.walletWho}>
          <SubjectAddress address={address} />
        </div>
        <dl className={styles.walletSol}>
          <div>
            <dt>SOL</dt>
            <dd>{held ? <SolAmount lamports={held.sol} /> : holdings.state.status === "failed" ? "not read" : "…"}</dd>
          </div>
        </dl>
        <div>
          <button type="button" onClick={onDisconnect}>
            Disconnect
          </button>
        </div>
      </section>

      {unwrapped && (
        <section className={styles.panel} aria-label="Unwrapped" role="status">
          <p>Your wrapped SOL is SOL again: confirmed in slot {formatInteger(unwrapped.slot)}.</p>
          <p>
            <a href={EXPLORER.transaction(unwrapped.signature)} target="_blank" rel="noreferrer">
              Transaction <code>{shortAddress(unwrapped.signature)}</code> on the explorer
            </a>
          </p>
        </section>
      )}
      {held?.wrapped_sol && (
        <Unwrap trader={address} wrapped={held.wrapped_sol.amount} accounts={held.wrapped_sol.accounts.length} onStart={clearUnwrapped} onConfirmed={confirmed} onReload={retry} />
      )}

      <PanelFrame title="What you hold that trades on Pipeline" what="what this wallet holds" state={holdings.state} retry={holdings.retry}>
        {(data) => <HoldingsTable holdings={data} />}
      </PanelFrame>

      <Swaps address={address} />
    </>
  );
}

const nameOf = (names: readonly MintName[], mint: string) => names.find((n) => n.mint === mint) ?? { mint, symbol: null, token: null, decimals: null };

/**
 * A mint by its name, or, for a Counterflow market's BEAR, as "Short X" from the mint it shorts: the
 * one `shortOf` names (a holding's), else the one the list names it with (the swaps', #259).
 */
function Label({ names, mint, shortOf = null }: { names: readonly NamedMint[]; mint: string; shortOf?: string | null }) {
  const label = mintLabelOf({ mints: names }, mint);
  const shorted = shortOf ? mintLabelOf({ mints: names }, shortOf) : label.shortOf;
  return <MintLabel {...label} shortOf={shorted} />;
}

/** A market as a list names it: its pair, base first, linked to its page; with `address`, ", market" and its short address too, where another market of the list trades the same pair (#244). */
function MarketLink({ names, market, base, quote, baseShortOf = null, address = false }: { names: readonly NamedMint[]; market: string; base: string; quote: string; baseShortOf?: string | null; address?: boolean }) {
  // No prefetch (#262, #417): each prefetch renders the market's page on the server, its reads against the reader's limit, for a list of links.
  return (
    <Link href={ROUTES.market(market)} prefetch={false} className={styles.marketLink}>
      <Label names={names} mint={base} shortOf={baseShortOf} /> / <Label names={names} mint={quote} />
      {address && (
        <span className={styles.marketAddress} title={market}>
          , market <code>{shortAddress(market)}</code>
        </span>
      )}
    </Link>
  );
}

export function HoldingsTable({ holdings }: { holdings: Holdings }) {
  const { holdings: rows, mints, not_listed: notListed } = holdings;
  return (
    <>
      {rows.length === 0 ? (
        <p className={styles.note}>This wallet holds no token that a Pipeline market trades.</p>
      ) : (
        <div className={table.frame}>
          <table className={`${table.table} ${styles.holdings}`}>
            <caption className={styles.srOnly}>Tokens this wallet holds that trade on Pipeline, with their markets</caption>
            <thead>
              <tr>
                <th scope="col">Token</th>
                <th scope="col" className={table.num}>
                  Balance
                </th>
                <th scope="col">Markets</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((h) => (
                <tr key={h.mint} className={styles.row}>
                  <td>
                    <span className={table.label}>Token</span>
                    <Label names={mints} mint={h.mint} shortOf={h.short_of} />
                  </td>
                  <td className={table.num}>
                    <span className={table.label}>Balance</span>
                    {formatTokenAmount(BigInt(h.amount), h.decimals)}
                  </td>
                  <td>
                    <span className={table.label}>Markets</span>
                    <ul className={styles.markets}>
                      {h.markets.map((pair) => {
                        const same = h.markets.filter((p) => p.base_mint === pair.base_mint && p.quote_mint === pair.quote_mint).length;
                        return (
                          <li key={pair.address}>
                            <MarketLink names={mints} market={pair.address} base={pair.base_mint} quote={pair.quote_mint} baseShortOf={pair.base_mint === h.mint ? h.short_of : null} address={same > 1} />
                          </li>
                        );
                      })}
                    </ul>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className={styles.note}>
        {notListed > 0 && `${plural(notListed, "token", "tokens")} in this wallet ${notListed === 1 ? "is" : "are"} not listed because no Pipeline market trades ${notListed === 1 ? "it" : "them"}. `}
        Balances are in tokens; there are no dollar prices on devnet.
      </p>
    </>
  );
}

type Page = TraderTradesPage;

const swapsPath = (address: string, before?: string) => `/v1/traders/${address}/trades?limit=${TRADES_SHOWN}${before ? `&before=${encodeURIComponent(before)}` : ""}`;

function Swaps({ address }: { address: string }) {
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [page, fees] = await Promise.all([getFromApi(swapsPath(address), TraderTradesPage, { signal }), getFromApi("/v1/fees", Fees, { signal })]);
      return { page, fees };
    },
    [address],
  );
  const { state, retry } = useLoad(load);
  const [later, setLater] = useState<Page | null>(null);
  const [more, setMore] = useState<{ status: "idle" | "loading" } | { status: "failed"; message: string }>({ status: "idle" });
  const next = later ? later.next : state.status === "loaded" ? state.data.page.next : null;

  const loadEarlier = useCallback(async () => {
    if (!next) return;
    setMore({ status: "loading" });
    try {
      const page = await getFromApi(swapsPath(address, next), TraderTradesPage);
      setLater((had) => ({ trades: [...(had?.trades ?? []), ...page.trades], mints: [...(had?.mints ?? []), ...page.mints], next: page.next }));
      setMore({ status: "idle" });
    } catch (e) {
      setMore({ status: "failed", message: e instanceof ApiFailure ? e.message : "Something went wrong on this page." });
    }
  }, [address, next]);

  return (
    <PanelFrame title="Your swaps through Pipeline" what="this wallet's swaps" state={state} retry={retry}>
      {({ page, fees }) => {
        const trades = [...page.trades, ...(later?.trades ?? [])];
        const names = [...page.mints, ...(later?.mints ?? [])];
        // Aviary's integrator fee goes to the fee wallet's accounts; any other integrator is named as one.
        const ours = new Set([fees.fee_wallet, ...fees.fee_mints.map((m) => m.account)]);
        return (
          <>
            {trades.length === 0 ? (
              <p className={styles.note}>This wallet has made no swap through Pipeline&apos;s router.</p>
            ) : (
              <div className={table.frame}>
                <table className={`${table.table} ${styles.swaps}`}>
                  <caption className={styles.srOnly}>This wallet&apos;s swaps through Pipeline, newest first</caption>
                  <thead>
                    <tr>
                      <th scope="col">When</th>
                      <th scope="col">Market</th>
                      <th scope="col" className={table.num}>
                        Paid, fees included
                      </th>
                      <th scope="col" className={table.num}>
                        Received
                      </th>
                      <th scope="col" className={table.num}>
                        Fees
                      </th>
                      <th scope="col">Transaction</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trades.map((t) => (
                      <SwapRow key={`${t.signature}:${t.event_index}`} trade={t} names={names} integratorName={t.integrator && ours.has(t.integrator) ? BRAND.name : "Integrator"} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {next && (
              <div className={styles.more}>
                <button type="button" onClick={loadEarlier} disabled={more.status === "loading"}>
                  {more.status === "loading" ? "Loading earlier swaps…" : "Show earlier swaps"}
                </button>
                {more.status === "failed" && (
                  <Failure compact retry={loadEarlier}>
                    Could not load earlier swaps. {more.message}
                  </Failure>
                )}
              </div>
            )}
            <p className={styles.note}>Every swap this wallet made through Pipeline&apos;s router, on {BRAND.name} or anywhere else. Trades that bypass the router leave no swap event and are not here.</p>
          </>
        );
      }}
    </PanelFrame>
  );
}

export function SwapRow({ trade: t, names, integratorName }: { trade: Trade; names: TraderTradesPage["mints"]; integratorName: string }) {
  // The trade box's own two ends (#243, PIPESCOPE-194): what left the wallet, fees included, and what arrived and stayed; the fees beside them.
  const wallet = walletAmounts(t);
  const amount = (raw: string, mint: string) => {
    const decimals = nameOf(names, mint).decimals;
    return (
      <span className={styles.amount}>
        {/* The space stays in the text, so the amount reads as two words; the gap draws it. */}
        <span>{decimals === null ? <span className={table.none}>not read</span> : formatTokenAmount(BigInt(raw), decimals)} </span>
        <Label names={names} mint={mint} />
      </span>
    );
  };
  return (
    <tr className={styles.row}>
      <td>
        <span className={table.label}>When</span>
        {t.block_time ? (
          <time className={table.age} dateTime={t.block_time} title={formatDate(new Date(t.block_time))}>
            {formatAge(new Date(t.block_time))}
          </time>
        ) : (
          <span className={table.none}>not read</span>
        )}
      </td>
      <td>
        <span className={table.label}>Market</span>
        <MarketLink names={names} market={t.market} base={t.base_mint} quote={t.quote_mint} />
      </td>
      <td className={table.num}>
        <span className={table.label}>Paid, fees included</span>
        {amount(String(wallet.paid), t.input_mint)}
      </td>
      <td className={table.num}>
        <span className={table.label}>Received</span>
        {amount(String(wallet.kept), t.output_mint)}
      </td>
      <td className={table.num}>
        <span className={table.label}>Fees</span>
        <span className={styles.fees}>
          <span>Pipeline {amount(t.pipeline_fee, t.fee_mint)}</span>
          {BigInt(t.integrator_fee) > 0n && (
            <span>
              {/* In the mint it was taken in: the output's, out of what arrived, since Pipeline 0.7.1 (#465); null from an older API, which took it in the input. */}
              {integratorName} {amount(t.integrator_fee, t.integrator_fee_mint ?? t.input_mint)}
            </span>
          )}
        </span>
      </td>
      <td>
        <span className={table.label}>Transaction</span>
        <ShortSignature signature={t.signature} />
      </td>
    </tr>
  );
}
