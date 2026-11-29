"use client";

// The market page's facts panel (docs/spec/pipescope-screens.md, "Explanation, actions and facts";
// PIPESCOPE-16): under the line that says what it is, the parts of Aviary's own reading, "This
// market", "Its strategy" and "Its mints", each worded as Pipeline's SDK words its trust flags. No
// score and no verdict. "What Canary saw" is its first part, across the panel's width, from the
// results the page read with it (#125).
import { Fragment, useCallback, useEffect } from "react";
import { MarketFacts as MarketFactsAnswer, type MintFacts } from "terminal-api/contract";
import { getFromApi } from "@/api";
import { BRAND } from "@/brand";
import { formatDate, formatInteger, formatTokenAmount } from "@/format";
import { ShortAddress, SubjectAddress } from "../Address";
import { FlagFacts } from "../Flags";
import { PanelFrame, useLoad } from "../Panel";
import { inPairOrder, MintLiquidity, TokenAmount } from "../MarketsTable";
import { MintLabel, mintLabelOf } from "../MintLabel";
import { AuthorText } from "../Voice";
import { FactList, FactPart } from "./Facts";
import styles from "./Facts.module.css";
import { StrategyFactList } from "./StrategyFactList";
import { CanaryHeading, CanarySaw } from "../canary/CanarySaw";
import type { CanaryRead } from "../canary/MarketCanary";
import { PRODUCT_PANELS } from "@/products/registry";
import { Failure } from "@/components/State";
import { CANARY_ANCHOR } from "@/routes";
import { ScrollWhenTargeted } from "../ScrollWhenTargeted";
import { Lines } from "../Lines";

const WRAPPED_SOL = "So11111111111111111111111111111111111111112";
const plural = (n: number, one: string, many: string) => `${formatInteger(n)} ${n === 1 ? one : many}`;

/** Dispatched on the window when something on the page changed what the facts say, such as a contained token's unlock clearing its hook (#76): the panel reads them again. */
export const FACTS_STALE_EVENT = "aviary:facts-stale";

export function MarketFacts({ market, canary }: { market: string; canary: CanaryRead }) {
  const load = useCallback((signal: AbortSignal) => getFromApi(`/v1/markets/${encodeURIComponent(market)}/facts`, MarketFactsAnswer, { signal }), [market]);
  const { state, retry, refresh } = useLoad(load);
  // Read again behind the facts shown, so they neither blank nor give way to a failed read.
  useEffect(() => {
    window.addEventListener(FACTS_STALE_EVENT, refresh);
    return () => window.removeEventListener(FACTS_STALE_EVENT, refresh);
  }, [refresh]);
  return (
    <PanelFrame title="Facts" what="this market's facts" state={state} retry={retry}>
      {({ market: m, strategy, mints }) => {
        const quote = m.mints.find((x) => x.mint === m.quote_mint)!;
        const ProductFacts = PRODUCT_PANELS[m.strategy]?.Facts;
        return (
          <>
            <p className={styles.note}>Read from the chain and measured by {BRAND.name}. No score, and no verdict.</p>
            <div className={styles.parts}>
              <div className={styles.whole}>
                {canary.ok ? (
                  <CanarySaw canary={canary.value} mints={m.mints} />
                ) : (
                  <section id={CANARY_ANCHOR} className={`${styles.part} ${styles.landing}`} aria-label="What Canary saw">
                    <ScrollWhenTargeted anchor={CANARY_ANCHOR} />
                    <CanaryHeading>What Canary saw</CanaryHeading>
                    <Failure retry="refresh">Could not load what Canary saw. {canary.message}</Failure>
                  </section>
                )}
              </div>
              {/* A product's own part, right after what Canary saw: Counterflow's risks and trust flags (#235). */}
              {ProductFacts && <ProductFacts market={m} />}
              <FactPart title="This market">
                <FactList
                  facts={[
                    { name: "Market", value: <SubjectAddress address={m.address} short /> },
                    { name: "Market state", value: <ShortAddress address={m.market_state} /> },
                    {
                      name: "Created",
                      value: (
                        <>
                          {formatDate(new Date(m.created_at))} by <ShortAddress address={m.created_by} />
                        </>
                      ),
                    },
                    {
                      name: "Liquidity",
                      value: (
                        <Lines className={styles.lines}>
                          {inPairOrder(m).map((x) => (
                            <MintLiquidity key={x.mint} market={m} mint={x} />
                          ))}
                        </Lines>
                      ),
                    },
                    {
                      name: "Last 24 hours",
                      value:
                        m.stats_24h.trades === 0 ? (
                          "No trades"
                        ) : (
                          <>
                            {plural(m.stats_24h.trades, "trade", "trades")}; volume <TokenAmount raw={m.stats_24h.volume_quote} decimals={quote.decimals} mint={quote.mint} symbol={quote.symbol} token={quote.token} />
                          </>
                        ),
                    },
                    {
                      name: "Exact-out swaps",
                      value:
                        m.supports_exact_out === null ? (
                          <span className={styles.note}>Not read yet</span>
                        ) : m.supports_exact_out ? (
                          (PRODUCT_PANELS[m.strategy]?.exactOutWords ?? `Supported by the strategy; ${BRAND.name} trades exact in only`)
                        ) : (
                          "Not supported"
                        ),
                    },
                  ]}
                />
              </FactPart>
              <FactPart title="Its strategy">
                <StrategyFactList strategy={strategy} />
              </FactPart>
              <FactPart title="Its mints">
                {mints.map((mint) => (
                  <MintFactList
                    key={mint.mint}
                    mint={mint}
                    shortOf={mintLabelOf(m, mint.mint).shortOf}
                    // A mint the market's pool mints, Counterflow's BEAR, says whose authority that is rather than leave its flag unexplained (#235).
                    authorityNote={mint.mint_authority === m.market_state ? "This market's pool: a program-derived address only its strategy's program can sign for, which mints the token when it is bought and burns it when it is sold." : null}
                  />
                ))}
              </FactPart>
            </div>
          </>
        );
      }}
    </PanelFrame>
  );
}

/** A number of a mint's smallest units, in its tokens. */
const tokens = (raw: string, decimals: number | null) => (decimals === null ? `${raw} of its smallest units` : formatTokenAmount(BigInt(raw), decimals));

export function MintFactList({ mint, shortOf = null, authorityNote = null }: { mint: MintFacts; shortOf?: Parameters<typeof MintLabel>[0]["shortOf"]; authorityNote?: string | null }) {
  return (
    <div className={styles.mint}>
      <h4 className={styles.mintTitle}>
        <MintLabel mint={mint.mint} symbol={mint.symbol} token={mint.token} shortOf={shortOf} />
      </h4>
      <FactList
        label={`Mint ${mint.mint}`}
        facts={[
          mint.symbol
            ? { name: "Named by", value: `${BRAND.name}. It names SOL and USDC itself, and no other token.` }
            : mint.token
              ? {
                  name: "Name",
                  value: (
                    <>
                      {[mint.token.symbol, mint.token.name].filter((n): n is string => !!n).map((n, i) => (
                        <Fragment key={i}>
                          {i > 0 && ", "}
                          <AuthorText>{n}</AuthorText>
                        </Fragment>
                      ))}
                      <span className={styles.sub}>From the mint&apos;s own metadata: its author&apos;s claim, which {BRAND.name} does not check. Check the mint address.</span>
                    </>
                  ),
                }
              : { name: "Name", value: "None: shown by its address" },
          {
            name: "Mint",
            value: (
              <>
                <SubjectAddress address={mint.mint} short />
                {mint.mint === WRAPPED_SOL && <span className={styles.sub}>Wrapped SOL: {BRAND.name} wraps and unwraps it for you.</span>}
              </>
            ),
          },
          ...(mint.readable
            ? [
                { name: "Token program", value: mint.token_program },
                { name: "Decimals", value: String(mint.decimals) },
                // Wrapped SOL's mint counts no supply: SOL is the network's own coin, wrapped in a token account and unwrapped at will (#244).
                {
                  name: "Supply",
                  value: mint.mint === WRAPPED_SOL ? "None kept: wrapped SOL is SOL held in token accounts, so its mint counts no supply, and any SOL can be wrapped or unwrapped." : tokens(mint.supply ?? "0", mint.decimals),
                },
                {
                  name: "Mint authority",
                  value: mint.mint_authority ? (
                    <>
                      <ShortAddress address={mint.mint_authority} /> can mint more
                      {authorityNote && <span className={styles.sub}>{authorityNote}</span>}
                    </>
                  ) : (
                    "None"
                  ),
                },
                {
                  name: "Freeze authority",
                  value: mint.freeze_authority ? (
                    <>
                      <ShortAddress address={mint.freeze_authority} /> can freeze accounts
                    </>
                  ) : (
                    "None"
                  ),
                },
                mint.extensions.length > 0 && {
                  name: "Extensions",
                  value: (
                    <ul className={styles.extensions}>
                      {mint.extensions.map((e) => (
                        <li key={e.name}>
                          {e.name}
                          {e.detail && `: ${e.detail}`}
                          {e.address && (
                            <>
                              {" "}
                              <ShortAddress address={e.address} />
                            </>
                          )}
                          {e.authority && (
                            <>
                              ; set by <ShortAddress address={e.authority} />
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  ),
                },
              ]
            : [{ name: "Readable", value: "No: the account is missing, or is no SPL Token or Token-2022 mint" }]),
          // A mint that shorts another is minted when bought and burned when sold, so its vault is always empty and that is no measure of it (#235).
          shortOf && {
            name: "In this market's vault",
            value: (
              <>
                {mint.vault_amount === null ? "Not read" : tokens(mint.vault_amount, mint.decimals)}
                <span className={styles.sub}>The pool mints it when it is bought and burns it when it is sold, so its vault is no measure of it: the Counterflow panel shows how much is outstanding.</span>
              </>
            ),
          },
          !shortOf && mint.vault_amount !== null && {
            name: "In this market's vault",
            value: `${tokens(mint.vault_amount, mint.decimals)}${mint.symbol ? ` ${mint.symbol}` : ""}${mint.vault_share_percent === null ? "" : ` (${mint.vault_share_percent}% of the supply)`}`,
          },
        ]}
      />
      <FlagFacts facts={mint.flags} />
    </div>
  );
}
