// A market's row in the feed (docs/spec/pipescope-screens.md, Feed; #262): one line, its pair beside
// its tokens' avatars, its liquidity on the quote side, its 24 hours' volume, price line and change,
// Canary as an outcome and a figure with the rest in a tip, its trust flags as icons named in a tip,
// and its age; the feed's columns of figures sort from their heads. Since #250 a liquidity says which
// token its amount is in, and a Counterflow market's BEAR, which no vault holds, says why where it is.
import { renderToStaticMarkup } from "react-dom/server";
import type { Market } from "terminal-api/contract";
import { describe, expect, it } from "vitest";
import { MarketsTable, MintLiquidity, inPairOrder } from "@/components/MarketsTable";
import { FlagKey } from "@/components/FlagIcons";
import { pageHref, sortHref, NO_FILTERS } from "@/feedFilters";

const WSOL = "So11111111111111111111111111111111111111112";
const X = "CYkRb6ExampLeXMint1111111111111111111115W7Z";
const BEAR = "9KNWb6ExampLeBearMint11111111111111111u71n";
const market = (over: Partial<Market>): Market => ({
  address: "21kzExampLeMarket111111111111111111111X8w4",
  strategy: "9jd6k8HQkcU2jxe2AcTZVLDGccbo3S8Py6e6E6Aee7QP",
  market_state: "PooLExampLe11111111111111111111111111111111",
  created_at: "2026-11-28T00:00:00.000Z",
  created_by: "E69PqdUigwXRBdCBR5LfkACb9f342QsRK8oRGGdtJnAW",
  created_signature: null,
  fee_mint: null,
  supports_exact_out: false,
  // Mint order, as the router records them: SOL first, as on most of devnet's markets.
  mints: [
    { mint: WSOL, symbol: "SOL", token: null, decimals: 9, vault: null, liquidity: "19990000000", flags: [] },
    { mint: X, symbol: null, token: null, decimals: 6, vault: null, liquidity: "207400000000000", flags: [] },
  ],
  quote_mint: WSOL,
  base_mint: X,
  stats_24h: { trades: 0, volume_quote: "0" },
  strategy_name: "Counterflow",
  strategy_metadata: "valid",
  flags: [],
  canary: null,
  price_24h: { points: [], change_pct: null },
  launch: null,
  ...over,
});
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
/** A cell without its tip, as it reads before a hover; and its tip's words alone. */
const withoutTip = (html: string) => html.replace(/<span[^>]*role="tooltip"[^>]*>.*?<\/span>/g, "");
const tipOf = (html: string) => textOf(html.match(/<span[^>]*role="tooltip"[^>]*>(.*?)<\/span>/)?.[1] ?? "");
const rowOf = (m: Market, flags = new Map<string, string>()) => renderToStaticMarkup(<MarketsTable markets={[m]} flagDescriptions={flags} />);
const cellsOf = (html: string) => html.match(/<td[^>]*>.*?<\/td>/g)!;
const cell = (html: string, className: RegExp) => cellsOf(html).find((c) => className.test(c.match(/^<td class="([^"]*)"/)?.[1] ?? ""))!;

describe("a market's row (#262)", () => {
  it("names the pair, base first, beside its avatars, over the market's short address", () => {
    const market_ = cell(rowOf(market({})), /market/);
    // The pair's avatar comes first in the cell, hidden; the name and the address follow it.
    const at = market_.indexOf("<a ");
    const avatar = market_.slice(0, at);
    expect(avatar).toMatch(/^<td[^>]*><span[^>]*aria-hidden="true"/);
    expect(textOf(market_.slice(at))).toBe("CYkR...5W7Z / SOL market 21kz...X8w4");
    // #263's token avatars, hidden from screen readers: the base token's two characters, and SOL's dot with Aviary's mark, no characters.
    expect(textOf(avatar)).toBe("CY");
    expect(avatar).toContain("<svg");
  });

  it("shows the liquidity on the quote side, with its token named; the market page lists every vault", () => {
    expect(textOf(cell(rowOf(market({})), /liquidity/))).toBe("19.99 SOL");
  });

  it("shows the 24 hours' volume with its trades, or none", () => {
    expect(textOf(cell(rowOf(market({})), /volume/))).toBe("Volume, 24h none");
    expect(textOf(cell(rowOf(market({ stats_24h: { trades: 3, volume_quote: "81850000" } })), /volume/))).toBe("Volume, 24h 0.08185 SOL 3 trades");
  });

  it("draws the 24 hour price line with its change in the direction's colour, or says it was not traded", () => {
    const rose = cell(rowOf(market({ price_24h: { points: [...Array(22).fill(null), "0.002", "0.0025"], change_pct: "25" } })), /change/);
    expect(textOf(withoutTip(rose))).toBe("24h +25.0% over 2 h");
    expect(rose).toContain('data-tone="gain"');
    // Its two closes, after the first trade's price at the start of the first hour (#401).
    expect(rose).toMatch(/<polyline points="[\d.]+,[\d.]+ [\d.]+,[\d.]+ [\d.]+,[\d.]+"/);
    expect(cell(rowOf(market({ price_24h: { points: Array(24).fill("0.002"), change_pct: "-50" } })), /change/)).toContain('data-tone="loss"');
    const untraded = cell(rowOf(market({})), /change/);
    expect(textOf(untraded)).toBe("24h not traded in 24 hours");
    expect(untraded).not.toContain("data-tone");
  });

  // #401 (#308's newcomer test, finding 8): a short line, a dash or a step, said little.
  it("says inline how many hours a line covers when it is shorter than 24, and in its tip what it shows", () => {
    const step = cell(rowOf(market({ price_24h: { points: [...Array(3).fill("0.002"), ...Array(21).fill("0.00196")], change_pct: "-2" } })), /change/);
    expect(textOf(withoutTip(step))).toBe("24h -2.0%");
    expect(tipOf(step)).toBe("Down 2.0% over the last 24 hours. The line is each hour's last price, which changed in 1 hour of the 24.");
    const rose = cell(rowOf(market({ price_24h: { points: [...Array(21).fill(null), "0.002", "0.0025", "0.0025"], change_pct: "25" } })), /change/);
    expect(textOf(withoutTip(rose))).toBe("24h +25.0% over 3 h");
    expect(tipOf(rose)).toBe("Up 25.0% since its first trade, within the last 3 hours. The line is each hour's last price from that trade's, which changed in 1 hour of the 3.");
  });

  it("draws no line, and says only the change, when no price of the day can be written (its tokens' decimals unread)", () => {
    const unread = cell(rowOf(market({ price_24h: { points: Array(24).fill(null), change_pct: "12.5" } })), /change/);
    expect(textOf(withoutTip(unread))).toBe("24h +12.5%");
    expect(unread).not.toContain("<polyline");
    expect(tipOf(unread)).toBe("Up 12.5% over the last 24 hours.");
  });

  it("draws a fall to nothing without working out an opening price from it", () => {
    const gone = cell(rowOf(market({ price_24h: { points: [...Array(22).fill(null), "0.002", "0"], change_pct: "-100" } })), /change/);
    expect(gone).not.toContain("NaN");
    expect(gone.match(/<polyline points="([^"]+)"/)![1]!.split(" ")).toHaveLength(2);
  });

  it("starts a line that begins inside the 24 hours at its first trade's price, so an hour's own move shows", () => {
    // First traded in the hour under way, up 22.7% since: a rising stroke across that hour, never a level dash.
    const first = cell(rowOf(market({ price_24h: { points: [...Array(23).fill(null), "0.00123"], change_pct: "22.7" } })), /change/);
    expect(textOf(withoutTip(first))).toBe("24h +22.7% over 1 h");
    const [[x0, y0], [x1, y1]] = first.match(/<polyline points="([^"]+)"/)![1]!.split(" ").map((p) => p.split(",").map(Number)) as [[number, number], [number, number]];
    expect(x1).toBeGreaterThan(x0);
    expect(y1).toBeLessThan(y0);
    expect(tipOf(first)).toBe("Up 22.7% since its first trade, in the hour under way. The line runs from that trade's price to the latest.");
    // Eight hours at one close, up from the first trade's price within the first of them.
    const eight = cell(rowOf(market({ price_24h: { points: [...Array(16).fill(null), ...Array(8).fill("0.00123")], change_pct: "22.7" } })), /change/);
    expect(eight.match(/<polyline points="([^"]+)"/)![1]!.split(" ")).toHaveLength(9);
    expect(tipOf(eight)).toBe("Up 22.7% since its first trade, within the last 8 hours. The line is each hour's last price from that trade's, which changed in 1 hour of the 8.");
    // A whole-day line whose move came inside its first hour, from the price carried in: drawn and counted (#401's review).
    const early = cell(rowOf(market({ price_24h: { points: Array(24).fill("0.0025"), change_pct: "25" } })), /change/);
    expect(early.match(/<polyline points="([^"]+)"/)![1]!.split(" ")).toHaveLength(25);
    expect(tipOf(early)).toBe("Up 25.0% over the last 24 hours. The line is each hour's last price, which changed in 1 hour of the 24.");
    const flat = cell(rowOf(market({ price_24h: { points: Array(24).fill("0.002"), change_pct: "0" } })), /change/);
    expect(tipOf(flat)).toBe("Unchanged over the last 24 hours. The line is each hour's last price, which changed in none of the 24.");
  });

  it("shows Canary's one result as its outcome beside the return, the phrase and when it ran in its tip", () => {
    const canary = {
      run_at: "2026-11-29T12:11:00.000Z",
      ordinary: { return_ppm: 917_000, amount_words: "0.01 SOL", stand_in: false },
      lead: { check: "exit_queue", outcome: "warn" as const, phrase: "five buyers leaving in turn got back 91.6% together" },
      stranded: null,
      refuses: null,
    };
    const html = cell(rowOf(market({ canary })), /canary/);
    const button = html.match(/<button[^>]*>.*?<\/button>/)![0];
    expect(textOf(button)).toBe("warn 91.7% back");
    expect(textOf(html.match(/<span[^>]*role="tooltip".*$/)![0])).toBe(
      "warn: five buyers leaving in turn got back 91.6% together A 0.01 SOL round trip returned 91.7%. Canary traded a private copy of this market, 29 Nov 2026, 12:11 UTC.",
    );
  });

  it("says a refusal in a few words on the row, its plain phrase and its error as code in the tip", () => {
    const refusal = { by: "the strategy", program: "x", name: "WrongStatus", number: 6004, message: null, stage: null, origin: null, raw: null };
    const canary = { run_at: "2026-11-29T12:11:00.000Z", ordinary: null, lead: { check: "exit_sizes", outcome: "not run" as const, phrase: "the market refuses every trade: it is not open for trading in its current state", error: "WrongStatus (6004)" }, stranded: null, refuses: refusal };
    const html = cell(rowOf(market({ canary: canary as Market["canary"] })), /canary/);
    expect(textOf(html.match(/<button[^>]*>.*?<\/button>/)![0])).toBe("not run refuses trades");
    expect(html).toMatch(/role="tooltip".*the market refuses every trade: it is not open for trading in its current state <code[^>]*>WrongStatus \(6004\)<\/code>/);
  });

  it("shows the return alone when nothing is flagged, and says when Canary has not run", () => {
    const canary = { run_at: "2026-11-29T12:11:00.000Z", ordinary: { return_ppm: 987_000, amount_words: "0.01 SOL", stand_in: false }, lead: null, stranded: null, refuses: null };
    const html = cell(rowOf(market({ canary })), /canary/);
    expect(textOf(html.match(/<button[^>]*>.*?<\/button>/)![0])).toBe("98.7% back");
    expect(html).toContain("Nothing flagged.");
    expect(textOf(cell(rowOf(market({})), /canary/))).toBe("Not run yet");
  });

  it("draws the trust flags as icons, each named with Pipeline's description in their tip", () => {
    const descriptions = new Map([
      ["upgradeable", "The strategy program can be upgraded."],
      ["token-2022", "A mint is owned by Token-2022."],
    ]);
    const html = cell(rowOf(market({ flags: ["upgradeable", "token-2022"] }), descriptions), /flags/);
    expect(html).toContain('aria-label="Trust flags: upgradeable, token-2022"');
    expect(html.match(/data-flag="([^"]+)"/g)).toEqual(['data-flag="upgradeable"', 'data-flag="token-2022"']);
    expect(textOf(html.match(/role="tooltip".*$/)![0])).toContain("upgradeable The strategy program can be upgraded. token-2022 A mint is owned by Token-2022.");
    expect(textOf(cell(rowOf(market({})), /flags/))).toBe("Trust flags none");
  });

  it("names a strategy from its metadata over its short address, and one Aviary names as named", () => {
    expect(textOf(cell(rowOf(market({})), /strategy/))).toBe("Counterflow 9jd6...e7QP");
    const named = cell(rowOf(market({ strategy: "ETrmUegraeyB7B6fXBfANmV7w9aEwM3wUEUzFHqo5zAb", strategy_name: null, strategy_metadata: "unreachable" })), /strategy/);
    // #401 (#308's newcomer test, finding 8): the mark says whose name it is inline, and the rest in a tip a tap opens too.
    expect(textOf(named.replace(/<span[^>]*role="tooltip".*?<\/span>/, ""))).toBe("Pipeline UBC ETrm...5zAb named by Aviary");
    expect(textOf(named.match(/<button[^>]*>.*?<\/button>/)![0])).toBe("named by Aviary");
    // Outside the strategy's links, so a tap opens the tip and follows no link (#401's review); the name's link is named with its address.
    expect(named).not.toMatch(/<a [^>]*>(?:(?!<\/a>).)*<button/);
    expect(named).toContain('aria-label="Pipeline UBC ETrm...5zAb"');
    expect(textOf(named.match(/role="tooltip"[^>]*>.*?<\/span>/)![0].replace(/^[^>]*>/, ""))).toBe("Metadata unavailable: Aviary names it from a published source.");
  });
});

describe("the feed's columns of figures (#262)", () => {
  const sorted = (current: Parameters<typeof sortHref>[0]) => renderToStaticMarkup(<MarketsTable markets={[market({})]} flagDescriptions={new Map()} sort={{ current: current.sort ?? { by: "created", order: "desc" }, href: (by) => sortHref(current, by) }} />);
  const heads = (html: string) => html.match(/<th[^>]*>.*?<\/th>/g)!;

  it("sort from their heads, by liquidity, volume, Canary's return and age; the others do not", () => {
    const html = sorted(NO_FILTERS);
    expect(heads(html).map(textOf)).toEqual(["Market", "Strategy", "Liquidity", "Volume, 24h", "24h", "Canary", "Trust flags", "Age , newest first"]);
    expect(heads(html).map((h) => h.match(/href="([^"]*)"/)?.[1] ?? null)).toEqual([null, null, "/?sort=liquidity", "/?sort=volume", null, "/?sort=canary", null, "/?sort=created&amp;order=asc"]);
  });

  it("mark the sort shown with an arrow and aria-sort, descending for the newest or largest first, and say it in words", () => {
    const age = heads(sorted(NO_FILTERS)).find((h) => h.includes("aria-sort"))!;
    expect(age).toMatch(/aria-sort="descending"/);
    expect(textOf(age)).toBe("Age , newest first");
    const byVolume = { ...NO_FILTERS, sort: { by: "volume", order: "desc" } } as const;
    expect(heads(sorted(byVolume)).find((h) => h.includes("aria-sort"))).toMatch(/aria-sort="descending".*Volume, 24h/);
    expect(textOf(heads(sorted({ ...NO_FILTERS, sort: { by: "canary", order: "asc" } })).find((h) => h.includes("aria-sort"))!)).toBe("Canary , smallest first");
    expect(pageHref(byVolume)).toBe("/?sort=volume");
  });
});

describe("a liquidity's words (#250), on the market page's facts", () => {
  it("lists each amount with its token in the order the market's name gives the pair, and a BEAR says why none is held", () => {
    const withBear = market({ mints: [...market({}).mints, { mint: BEAR, symbol: null, token: null, decimals: 6, vault: null, liquidity: "0", flags: [], short_of: X }] });
    const html = renderToStaticMarkup(
      <>
        {inPairOrder(withBear).map((m) => (
          <MintLiquidity key={m.mint} market={withBear} mint={m} />
        ))}
      </>,
    );
    expect(textOf(html)).toBe("207.4M CYkR...5W7Z 19.99 SOL Short CYkR...5W7Z none held: the pool mints it for each buy and burns it on each sale");
  });
});

describe("a row with many trust flags (#262)", () => {
  it("draws the first three as icons and counts the rest, its tip naming every one", () => {
    const flags = ["upgradeable", "metadata-unreachable", "token-2022", "mint-authority", "transfer-fee", "permanent-delegate"];
    const html = cell(rowOf(market({ flags })), /flags/);
    expect(html.match(/data-flag="([^"]+)"/g)).toEqual(['data-flag="upgradeable"', 'data-flag="metadata-unreachable"', 'data-flag="token-2022"']);
    expect(textOf(html.match(/<button[^>]*>.*?<\/button>/)![0])).toMatch(/ \+3$/);
    expect(html).toContain(`aria-label="Trust flags: ${flags.join(", ")}"`);
    for (const flag of flags) expect(html).toMatch(new RegExp(`role="tooltip".*>${flag}<`));
  });
});

describe("the key to the trust flags' icons (#288)", () => {
  const facts = [
    { flag: "upgradeable", description: "The program can be upgraded by its upgrade authority." },
    { flag: "metadata-unreachable", description: "The metadata URI could not be fetched." },
    { flag: "token-2022", description: "The mint is a Token-2022 mint." },
  ];
  const rows = [{ flags: ["upgradeable", "token-2022"] }, { flags: ["metadata-unreachable"] }];
  const names = (html: string) => [...html.matchAll(/data-flag-name="([^"]+)"/g)].map((m) => m[1]);

  it("names each flag of the rows shown beside its icon, in words a reader sees without hovering", () => {
    const html = renderToStaticMarkup(<FlagKey facts={facts} rows={rows} />);
    // The icons are hidden from screen readers (Token-2022's draws "22" as SVG text); the names are the words.
    expect(html.match(/<svg[^>]*aria-hidden="true"/g)).toHaveLength(3);
    expect(names(html)).toEqual(["upgradeable", "metadata-unreachable", "token-2022"]);
    expect(textOf(html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<span[^>]*role="tooltip"[\s\S]*?<\/span>/g, ""))).toBe("Trust flags upgradeable metadata-unreachable token-2022");
    // Each name follows the same icon a row draws for it.
    expect(html.match(/data-flag="([^"]+)"/g)).toEqual(['data-flag="upgradeable"', 'data-flag="metadata-unreachable"', 'data-flag="token-2022"']);
  });

  it("leaves out a flag no row shown has, as when a filter hides every market with it", () => {
    expect(names(renderToStaticMarkup(<FlagKey facts={facts} rows={[{ flags: ["token-2022"] }]} />))).toEqual(["token-2022"]);
  });

  it("gives Pipeline's fixed description of each in a tip, on hover, on focus and on a tap", () => {
    const html = renderToStaticMarkup(<FlagKey facts={facts} rows={rows} />);
    expect(html.match(/<button/g)).toHaveLength(3);
    for (const { description } of facts) expect(html).toMatch(new RegExp(`role="tooltip"[^>]*>[^<]*${description.replace(/[.]/g, "\\.")}`));
  });

  it("is left out when no row shown has a flag", () => {
    expect(renderToStaticMarkup(<FlagKey facts={facts} rows={[{ flags: [] }]} />)).toBe("");
    expect(renderToStaticMarkup(<FlagKey facts={[]} rows={rows} />)).toBe("");
  });
});
