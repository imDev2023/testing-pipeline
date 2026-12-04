"use client";

// "What your settings earn" (#306; docs/spec/pipescope-screens.md, "What your settings earn";
// PIPESCOPE-270 to PIPESCOPE-274): under a create form's fee fields, what a buy and a sale of a few
// sizes pay in all and to whom, and what each receiver would earn a day and a month at a daily volume
// the creator types, which opens at the median day of the strategy's live markets. The strategy's
// rates are the form's, read with its validation (the form hands over its fee model, or why it has
// none); Pipeline's fee and Aviary's are `GET /v1/fees`'s; the volume is
// `GET /v1/strategies/{program}/volume`'s. An estimate, and it says so.
import { useEffect, useId, useState, type ReactNode } from "react";
import { CLUSTER_USDC, WRAPPED_SOL } from "terminal-api/config";
import { Fees, StrategyVolume } from "terminal-api/contract";
import { getFromApi } from "@/api";
import { BRAND } from "@/brand";
import forms from "@/components/forms/Forms.module.css";
import { Table } from "@/components/Table";
import { EARNINGS } from "@/config";
import { formatInteger, formatTokenAmount } from "@/format";
import { parseAmount, writeAmount } from "@/trade";
import { estimate, type Figures } from "./estimate";
import { routerRates, type FeeModel, type Share } from "./split";
import styles from "./Earnings.module.css";

/** The quote mints the calculator works out: those Aviary names itself. */
const QUOTES = {
  [WRAPPED_SOL]: { name: "SOL", decimals: 9 },
  [CLUSTER_USDC]: { name: "USDC", decimals: 6 },
} as const satisfies Record<string, { name: keyof typeof EARNINGS.sizes; decimals: number }>;

/** One receiver of the strategy's own fee or tax, by its part's key in the fee model: its name and who it is. */
export type Receiver = { key: string; name: string; to: ReactNode };

/** What the form hands over: its fee model and its receivers, in the order they show, or why the form cannot work one out yet (its own words). */
export type EarningsSettings = { model: FeeModel; receivers: readonly Receiver[] } | { missing: string };

const percent = (bps: number) => `${Number((bps / 100).toFixed(2))}%`;

/** A trade size from the config module as the page writes amounts: "0.1 SOL", "1,000 USDC". */
const sizeWords = (size: string, quote: { name: string; decimals: number }) => `${formatTokenAmount((parseAmount(size, quote.decimals) as { value: bigint }).value, quote.decimals)} ${quote.name}`;

function useFees(): { fees: Fees | null; failed: boolean; retry: () => void } {
  const [state, setState] = useState<{ fees: Fees | null; failed: boolean }>({ fees: null, failed: false });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    getFromApi("/v1/fees", Fees, { signal: controller.signal }).then(
      (fees) => setState({ fees, failed: false }),
      () => !controller.signal.aborted && setState({ fees: null, failed: true }),
    );
    return () => controller.abort();
  }, [attempt]);
  return { ...state, retry: () => setAttempt((n) => n + 1) };
}

export type VolumeRead = { status: "loading" } | { status: "read"; volume: StrategyVolume } | { status: "failed" };

function useVolume(program: string, quote: string | null): VolumeRead {
  const [read, setRead] = useState<{ key: string; read: VolumeRead } | null>(null);
  const key = `${program}:${quote}`;
  useEffect(() => {
    if (!quote) return;
    const controller = new AbortController();
    getFromApi(`/v1/strategies/${program}/volume?quote=${quote}`, StrategyVolume, { signal: controller.signal }).then(
      (volume) => setRead({ key, read: { status: "read", volume } }),
      () => !controller.signal.aborted && setRead({ key, read: { status: "failed" } }),
    );
    return () => controller.abort();
  }, [program, quote, key]);
  return read?.key === key ? read.read : { status: "loading" };
}

/**
 * The panel, for the strategy `program`, on a market quoted in `quote` (null while the form has no
 * quote mint yet, which reads as SOL), with the form's `settings` and any `lines` of its own.
 */
export function EarningsPanel({ program, quote: quoteMint, settings, lines = [] }: { program: string; quote: string | null; settings: EarningsSettings; lines?: readonly ReactNode[] }) {
  const id = useId();
  const mint = quoteMint ?? WRAPPED_SOL;
  const quote = mint in QUOTES ? QUOTES[mint as keyof typeof QUOTES] : null;
  const { fees, failed, retry } = useFees();
  const volume = useVolume(program, quote ? mint : null);
  const [sizeIndex, setSizeIndex] = useState<number>(EARNINGS.openSize);
  // What the creator typed into the volume, for this quote mint; until they type, the volume read.
  const [typed, setTyped] = useState<{ mint: string; text: string } | null>(null);

  const heading = (
    <h3 className={forms.subheading} id={`${id}-heading`}>
      What your settings earn
    </h3>
  );
  if (!quote)
    return (
      <section className={styles.panel} aria-labelledby={`${id}-heading`}>
        {heading}
        <p className={forms.note}>The estimate covers markets quoted in SOL or USDC, the two {BRAND.name} names itself; this form&apos;s quote mint is another token.</p>
      </section>
    );

  const opening = volume.status === "read" && volume.volume.median_daily !== null ? openingVolume(BigInt(volume.volume.median_daily), quote.decimals) : EARNINGS.fallbackVolume[quote.name];
  const text = typed?.mint === mint ? typed.text : volume.status === "loading" ? "" : opening;
  const parsed = parseAmount(text, quote.decimals);
  const source = typed?.mint === mint ? null : volumeSource(volume, quote.name, opening);
  const sizes = EARNINGS.sizes[quote.name];
  const sizeText = sizes[sizeIndex]!;

  let body: ReactNode;
  if ("missing" in settings) body = <p className={forms.note}>No estimate yet. {settings.missing}</p>;
  else if (!fees)
    body = failed ? (
      <div className={forms.control} role="alert">
        <span className={forms.note}>Could not read Pipeline&apos;s fee and {BRAND.name}&apos;s, so there is no estimate yet.</span>
        <button type="button" onClick={retry}>
          Read them again
        </button>
      </div>
    ) : (
      <p className={forms.note}>Reading Pipeline&apos;s fee and {BRAND.name}&apos;s…</p>
    );
  // Until the strategy's volume is read the field is empty and its line says so; the panel asks for nothing yet.
  else if (volume.status === "loading" && typed?.mint !== mint) body = null;
  else if (parsed.kind !== "amount") body = <p className={forms.note}>{parsed.kind === "invalid" ? `The daily volume: ${parsed.reason}` : `Type a daily volume in ${quote.name} to see what each receiver would earn.`}</p>;
  else body = <EarningsTable settings={settings} fees={fees} quoteMint={mint as keyof typeof QUOTES} sizeText={sizeText} dailyVolume={parsed.value} />;

  return (
    <section className={styles.panel} aria-labelledby={`${id}-heading`}>
      {heading}
      <p className={forms.note}>An estimate at the daily volume you type, not a promise: nothing here is known until the market trades.</p>
      {lines.map((line, i) => (
        <p key={i} className={forms.note}>
          {line}
        </p>
      ))}
      <div className={styles.inputs}>
        <div className={forms.field}>
          <label htmlFor={`${id}-volume`}>Daily volume, in {quote.name}</label>
          <div className={forms.control}>
            <input id={`${id}-volume`} type="text" inputMode="decimal" autoComplete="off" value={text} aria-invalid={parsed.kind === "invalid" || undefined} aria-describedby={source ? `${id}-source` : undefined} onChange={(e) => setTyped({ mint, text: e.target.value })} />
          </div>
          {source && (
            <p id={`${id}-source`} className={forms.note}>
              {source}
            </p>
          )}
        </div>
        <fieldset className={styles.sizes}>
          <legend className={styles.legend}>Trade size</legend>
          <div className={styles.sizeChoices}>
            {sizes.map((s, i) => (
              <label key={s} className={styles.size}>
                <input type="radio" name={`${id}-size`} value={s} checked={i === sizeIndex} onChange={() => setSizeIndex(i)} />
                <span>{sizeWords(s, quote)}</span>
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      {body}
    </section>
  );
}

/** A receiver's name and who it is, as one element: at narrow widths a cell is a grid, which would set loose parts on lines of their own. */
function Who({ name, to }: { name: string; to: ReactNode }) {
  return (
    <span className={styles.who}>
      <span>{name}</span>
      <span className={styles.to}>{to}</span>
    </span>
  );
}

/** The median day as the volume field opens with it: rounded to four significant figures, as the page writes amounts, and typed as a trader types an amount. */
export function openingVolume(raw: bigint, decimals: number): string {
  const digits = raw.toString().length;
  if (digits <= 4) return writeAmount(raw, decimals);
  const unit = 10n ** BigInt(digits - 4);
  return writeAmount(((raw + unit / 2n) / unit) * unit, decimals);
}

/** Where the daily volume the panel opens at comes from, in a sentence. */
export function volumeSource(volume: VolumeRead, quoteName: string, opening: string): string {
  if (volume.status === "loading") return "Reading this strategy's markets' volume…";
  if (volume.status === "failed") return `This strategy's markets' volume could not be read, so this starts at ${opening} ${quoteName}, a round figure to change.`;
  const { markets, window_days: days, median_daily: median } = volume.volume;
  return median === null
    ? `None of this strategy's markets traded in ${quoteName} in the last ${days} days, so this starts at ${opening} ${quoteName}, a round figure to change.`
    : `The median day of this strategy's ${formatInteger(markets)} ${markets === 1 ? "market" : "markets"} that traded in ${quoteName} in the last ${days} days.`;
}

/**
 * "Who receives what": each of the strategy's receivers, then Pipeline's fee and Aviary's, then "In
 * all", with what a buy and a sale of the size chosen pay each and what each receives a day and a month
 * at `dailyVolume`, all in the quote mint (`quoteMint`, one the calculator works out).
 */
export function EarningsTable({ settings, fees, quoteMint, sizeText, dailyVolume }: { settings: Extract<EarningsSettings, { model: FeeModel }>; fees: Fees; quoteMint: keyof typeof QUOTES; sizeText: string; dailyVolume: bigint }) {
  const quote = QUOTES[quoteMint];
  const size = (parseAmount(sizeText, quote.decimals) as { value: bigint }).value;
  const rates = routerRates(fees, quoteMint);
  const result = estimate(settings.model, rates, { size, dailyVolume });
  // A no-break space keeps each figure with its unit when a phone's block wraps it.
  const amount = (share: Share) => `${share.about ? "about " : ""}${formatTokenAmount(share.amount, quote.decimals)}\u00a0${quote.name}`;
  const ofSize = (share: Share) => `${amount(share)}, ${percent(Number((share.amount * 1_000_000n) / size) / 100)}`;
  const row = (key: string, who: ReactNode, figures: Figures, total = false) => ({
    key,
    cells: {
      who,
      buy: total ? ofSize(figures.buy) : amount(figures.buy),
      sale: total ? ofSize(figures.sale) : amount(figures.sale),
      day: amount(figures.day),
      month: amount(figures.month),
    },
  });
  const anyAbout = [...result.rows.values()].some((f) => f.buy.about || f.sale.about);
  return (
    <>
      <Table
        caption="Who receives what"
        columns={[
          { key: "who", label: "Who receives it" },
          { key: "buy", label: `Of a ${sizeWords(sizeText, quote)} buy` },
          { key: "sale", label: `Of a ${sizeWords(sizeText, quote)} sale` },
          { key: "day", label: "A day" },
          { key: "month", label: "A month" },
        ]}
        rows={[
          ...settings.receivers.flatMap((r) => {
            const figures = result.rows.get(r.key);
            return figures ? [row(r.key, <Who name={r.name} to={r.to} />, figures)] : [];
          }),
          row("pipeline", <Who name={`Pipeline's fee, ${percent(rates.pipelineBps)}`} to="Pipeline, on every trade" />, result.rows.get("pipeline")!),
          row("aviary", <Who name={`${BRAND.feeLabel}, ${percent(rates.integratorBps)}`} to={`${BRAND.name}'s fee wallet, on buys paid in ${quote.name}`} />, result.rows.get("aviary")!),
          row("total", <strong>In all</strong>, result.total, true),
        ]}
      />
      <p className={forms.note}>
        A buy&apos;s size is everything that leaves the wallet, fees included; a sale&apos;s is what the tokens fetch before any fee or tax. A day takes half the volume as buys and half as sales, every buy paid in {quote.name}; a month is {EARNINGS.daysAMonth} days.
        {anyAbout && ` Figures marked "about" are estimates: each is paid in the token, or worked out from a part that is, and shown in ${quote.name} at the trade's price.`}
      </p>
    </>
  );
}
