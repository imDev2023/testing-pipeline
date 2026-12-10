// "What your settings earn" on the create forms (#306; docs/spec/pipescope-screens.md, "What your
// settings earn"): each form's fee settings, read with the form's own checks, as a fee model and its
// receivers, or the form's own reason; the table of who receives what, Pipeline's fee and Aviary's
// after the strategy's own receivers and "In all" last; the sentence saying where the daily volume
// starts; a quote mint the calculator does not work out said so; and the panel in every create form.
import { renderToStaticMarkup } from "react-dom/server";
import type { Fees, StrategyVolume } from "terminal-api/contract";
import { COUNTERFLOW } from "terminal-api/counterflow";
import { SNIPER_TAX } from "terminal-api/sniper-tax";
import { describe, expect, it } from "vitest";
import { EARNINGS, TAX_LAUNCH_DEFAULTS } from "@/config";
import { EarningsPanel, EarningsTable, openingVolume, volumeSource } from "@/earnings/EarningsPanel";
import { counterflowEarnings, METADATA_EARNINGS, sniperTaxEarnings } from "@/earnings/MetadataEarnings";
import { buyWallEarnings } from "@/products/buyWall/BuyWallCreate";
import { readLpFee } from "@/products/lendingAmm/LendingCreate";
import { taxLaunchEarnings } from "@/products/taxAmm/earnings";
import { readLaunch, type LaunchContext, type LaunchValues } from "@/products/taxAmm/launch";
import type { ArgReading } from "@/formValues";

const WSOL = "So11111111111111111111111111111111111111112";
const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const WALLET = "9rYtQM57An5FRiVMkE5aZVRMtq5i1uwN3iiAEjRoywCt";
const FEES: Fees = {
  pipeline_fee_bps: 25,
  integrator_fee_bps: 50,
  fee_wallet: "9QyvxvMQQcDhRJG8qbrSL7KaXtfoMnfX37ny6XFRL3Eg",
  fee_mints: [
    { mint: USDC, symbol: "USDC", account: "6DEijYZbuMg7nQSvYD6KzFuB6jytvCGGmSbtarErySwC" },
    { mint: WSOL, symbol: "SOL", account: "2aCTxPmrJvo9b99kfnR2yk7k647oFb1m5nMWkWmAvThn" },
  ],
  network_fee_per_signature: 5000,
};
const SOL = 1_000_000_000n;
const ok = (value: string): ArgReading => ({ kind: "ok", value });
const readings = (r: Record<string, ArgReading>) => ({ readings: r });
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\u00a0/g, " ").replace(/&#x27;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");
const TOKEN = "6jtEmUreNsX6B7xwnqjB4D3bSASwTZTweL16bk8xHD7D";
const CONTEXT: LaunchContext = { wallet: WALLET as never, token: { mint: TOKEN as never, decimals: 6 }, quotes: { sol: { mint: WSOL as never, decimals: 9 }, usdc: { mint: USDC as never, decimals: 6 } } };
const launch = (change: Partial<LaunchValues>): LaunchValues => ({ ...TAX_LAUNCH_DEFAULTS, token: TOKEN, recipients: [{ wallet: WALLET, share: "100" }], ...change });

describe("the tax launch form's settings", () => {
  it("are its taxes and where they go, the suite share first, each recipient by its slot and wallet, the burn when it has a share", () => {
    const settings = taxLaunchEarnings(launch({ taxedIn: "token", recipients: [{ wallet: WALLET, share: "70" }, { wallet: "", share: "20" }], burnShare: "10" }));
    if ("missing" in settings) throw new Error(settings.missing);
    expect(settings.receivers.map((r) => r.key)).toEqual(["slot-5", "slot-0", "slot-1", "slot-4"]);
    expect(settings.receivers.map((r) => r.name)).toEqual(["The suite share", "Tax recipient 1", "Tax recipient 2", "The burn"]);
    expect(text(renderToStaticMarkup(<>{settings.receivers[2]!.to}</>))).toBe("Its wallet is not entered yet");
  });

  it("leave the launch form naming each recipient's wallet before its share, as it did", () => {
    expect(readLaunch(launch({ recipients: [{ wallet: "nobody", share: "50" }, { wallet: WALLET, share: "" }] }), CONTEXT).missing).toBe("Tax recipient 1 is not an address.");
    // The calculator needs no wallet: it names the share it cannot read.
    expect(taxLaunchEarnings(launch({ recipients: [{ wallet: "nobody", share: "50" }, { wallet: WALLET, share: "" }] }))).toEqual({ missing: "Enter tax recipient 2's share as a percentage above 0." });
  });

  it("are refused in the launch form's own words while a tax or the shares cannot be read", () => {
    expect(taxLaunchEarnings(launch({ buyTax: "12" }))).toEqual({ missing: "The buy tax, 12%, is outside its range of 0% to 10%." });
    expect(taxLaunchEarnings(launch({ buyMax: "12" }))).toEqual({ missing: "The buy tax's highest rate can be at most 10%, the program's cap." });
    expect(taxLaunchEarnings(launch({ recipients: [{ wallet: WALLET, share: "90" }] }))).toEqual({ missing: "The recipients' shares and the burn's add up to 90%; they must add up to 100%." });
  });
});

describe("the metadata forms' settings", () => {
  it("read the buy wall's fee and split as its form reads them, its four receivers in the fee split's order", () => {
    const settings = buyWallEarnings(readings({ fee_bps: ok("100"), wall_split_bps: ok("5000"), fee_recipient: ok(WALLET) }));
    if ("missing" in settings) throw new Error(settings.missing);
    expect(settings.receivers.map((r) => r.key)).toEqual(["recipient", "wall", "designer", "suite"]);
    // IMD and Adam are named, with who they are, in the whole fee split beside the fields; here by who they are (#399).
    expect(settings.receivers.find((r) => r.key === "designer")?.to).toBe("Pool4's designers");
    // The suite share's wallet named as the market's panel names it (#399).
    expect(renderToStaticMarkup(<>{settings.receivers.find((r) => r.key === "suite")?.to}</>)).toMatch(/^<span>Aviary&#x27;s treasury, /);
    expect(buyWallEarnings(readings({ fee_bps: { kind: "empty" }, wall_split_bps: ok("5000") }))).toEqual({ missing: "Fill in fee_bps." });
    expect(buyWallEarnings(readings({ fee_bps: { kind: "invalid", reason: "A u16 is at most 65,535." }, wall_split_bps: ok("5000") }))).toEqual({ missing: "fee_bps: A u16 is at most 65,535." });
  });

  it("read the lending AMM's LP fee as its form does", () => {
    expect(readLpFee(" 30 ", 200)).toEqual({ bps: 30 });
    expect(readLpFee("201", 200)).toEqual({ missing: "The LP fee is a whole number of basis points from 0 to 200." });
    expect(readLpFee("0.3", 200)).toEqual({ missing: "The LP fee is a whole number of basis points from 0 to 200." });
  });

  it("read Counterflow's pool fee for its fee recipient, and Sniper Tax Launch's end rate with the share its settings give a new pool", () => {
    const counterflow = counterflowEarnings(readings({ fee_bps: ok("30"), fee_recipient: ok(WALLET) }));
    if ("missing" in counterflow) throw new Error(counterflow.missing);
    expect(counterflow.model.buy(1_000_000n).parts.get("recipient")!.amount).toBe(3_000n);
    const sniper = readings({ tax_start_bps: ok("9900"), tax_end_bps: ok("100"), tax_duration_secs: ok("90"), creator: ok(WALLET) });
    expect(sniperTaxEarnings(sniper, null)).toEqual({ missing: "Reading the protocol's share of the tax from Sniper Tax Launch's settings." });
    const settings = sniperTaxEarnings(sniper, 3_000);
    if ("missing" in settings) throw new Error(settings.missing);
    expect(settings.receivers.map((r) => r.name)).toEqual(["Creator's share of the tax", "Protocol's share of the tax, 30%"]);
    // 1% of 1 SOL, 30% of it to the protocol.
    const parts = settings.model.buy(SOL).parts;
    expect([parts.get("creator")!.amount, parts.get("protocol")!.amount]).toEqual([7_000_000n, 3_000_000n]);
  });

  it("are offered for Counterflow and Sniper Tax Launch alone among the strategies not ours", () => {
    expect(Object.keys(METADATA_EARNINGS).sort()).toEqual([COUNTERFLOW.program, SNIPER_TAX.program].sort());
  });
});

describe("the table of who receives what", () => {
  const settings = buyWallEarnings(readings({ fee_bps: ok("100"), wall_split_bps: ok("5000"), fee_recipient: ok(WALLET) }));
  if ("missing" in settings) throw new Error(settings.missing);

  it("gives each receiver what a buy and a sale of the size pay it and a day and a month at the volume, then Pipeline's fee, Aviary's and In all", () => {
    const html = renderToStaticMarkup(<EarningsTable settings={settings} fees={FEES} quoteMint={WSOL} sizeText="1" dailyVolume={10n * SOL} />);
    const rows = html.split("<tr>").slice(2).map(text);
    expect(rows.map((r) => r.trim().split(" ").slice(0, 2).join(" "))).toEqual(["Fee recipient", "Buy wall", "Designer share", "Suite share", "Pipeline's fee,", "Aviary fee,", "In all"]);
    // A 1 SOL buy: 0.9925... SOL reaches the market, so the fee's recipient gets 0.4 of its 1%.
    expect(rows[0]).toContain("0.00397 SOL");
    expect(rows[4]).toContain("Pipeline's fee, 0.25% Pipeline, on every trade");
    expect(rows[5]).toContain("Aviary fee, 0.5% Aviary's fee wallet, on buys paid in SOL");
    // In all, with its share of the trade.
    expect(rows[6]).toMatch(/In all \S+ SOL, 1\.\d+% \S+ SOL, 1\.\d+%/);
    expect(text(html)).not.toContain('"about"');
    for (const label of ["Who receives it", "Of a 1 SOL buy", "Of a 1 SOL sale", "A day", "A month"]) expect(html).toContain(`<th scope="col">${label}</th>`);
  });

  it("marks what is paid in the token as about, and says why", () => {
    const tax = taxLaunchEarnings(launch({ taxedIn: "token" }));
    if ("missing" in tax) throw new Error(tax.missing);
    const html = text(renderToStaticMarkup(<EarningsTable settings={tax} fees={FEES} quoteMint={WSOL} sizeText="1" dailyVolume={10n * SOL} />));
    expect(html).toContain("about ");
    expect(html).toContain(`Figures marked "about" are estimates: each is paid in the token, or worked out from a part that is, and shown in SOL at the trade's price.`);
  });

  it("shows a USDC market in USDC", () => {
    const html = text(renderToStaticMarkup(<EarningsTable settings={settings} fees={FEES} quoteMint={USDC} sizeText="100" dailyVolume={1_000_000_000n} />));
    expect(html).toContain("Of a 100 USDC buy");
    expect(text(renderToStaticMarkup(<EarningsTable settings={settings} fees={FEES} quoteMint={USDC} sizeText="1000" dailyVolume={1_000_000_000n} />))).toContain("Of a 1,000 USDC sale");
    expect(html).toContain("Aviary's fee wallet, on buys paid in USDC");
  });
});

describe("where the daily volume starts", () => {
  it("opens at the median day rounded to four significant figures, typed as an amount is typed", () => {
    expect(openingVolume(32_520_939n, 9)).toBe("0.03252");
    expect(openingVolume(12_345_678_901n, 9)).toBe("12.35");
    expect(openingVolume(999n, 9)).toBe("0.000000999");
    expect(openingVolume(70_000_000n, 6)).toBe("70");
  });

  const volume = (markets: number, median: string | null): StrategyVolume => ({ program: COUNTERFLOW.program, quote_mint: WSOL, window_days: 7, markets, median_daily: median });

  it("says it is the median day of the strategy's markets that traded, or a round figure when none did or it could not be read", () => {
    expect(volumeSource({ status: "read", volume: volume(3, "1000") }, "SOL", "0.000001")).toBe("The median day of this strategy's 3 markets that traded in SOL in the last 7 days.");
    expect(volumeSource({ status: "read", volume: volume(1, "1000") }, "SOL", "0.000001")).toBe("The median day of this strategy's 1 market that traded in SOL in the last 7 days.");
    expect(volumeSource({ status: "read", volume: volume(0, null) }, "SOL", EARNINGS.fallbackVolume.SOL)).toBe("None of this strategy's markets traded in SOL in the last 7 days, so this starts at 10 SOL, a round figure to change.");
    expect(volumeSource({ status: "failed" }, "USDC", EARNINGS.fallbackVolume.USDC)).toBe("This strategy's markets' volume could not be read, so this starts at 1000 USDC, a round figure to change.");
  });
});

describe("the panel", () => {
  it("is headed, says it is an estimate, and offers the daily volume and the sizes", () => {
    const html = text(renderToStaticMarkup(<EarningsPanel program={COUNTERFLOW.program} quote={WSOL} settings={{ missing: "Fill in fee_bps." }} />));
    expect(html).toContain("What your settings earn");
    expect(html).toContain("An estimate at the daily volume you type, not a promise");
    expect(html).toContain("Daily volume, in SOL");
    for (const size of EARNINGS.sizes.SOL) expect(html).toContain(`${size} SOL`);
    expect(html).toContain("No estimate yet. Fill in fee_bps.");
  });

  it("says a quote mint other than SOL or USDC is not worked out", () => {
    const html = text(renderToStaticMarkup(<EarningsPanel program={COUNTERFLOW.program} quote="AsFVjoTckjT6uHixGsB88hwWpGnMXYLjVcCJQkxSyoMu" settings={{ missing: "x" }} />));
    expect(html).toContain("The estimate covers markets quoted in SOL or USDC");
    expect(html).not.toContain("Daily volume");
  });
});
