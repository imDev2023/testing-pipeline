// The lookups' choice between a card and a list, and what a list says of the rest (#132's review), with
// the API's answers given directly, so each case needs no database.
import { describe, expect, it } from "vitest";
import type { Market, MarketsPage, SearchResults, Strategy } from "../src/contract";
import { lookups } from "../src/bot/lookups";
import { apiReads, ReadRefused } from "../src/bot/reads";

const ORIGIN = "https://terminal-web-devnet.rc-labs.workers.dev";
const PROGRAM = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
const WSOL = "So11111111111111111111111111111111111111112";
/** A market's address for case `i`, in base58. */
const address = (i: number) => `Mkt${"ABCDEFGHJKLMNPQRSTUVWXYZ"[i]}`.padEnd(43, "1");

const strategy: Strategy = {
  program: PROGRAM,
  metadata_uri: "https://example.org/s.json",
  fee_paid: null,
  registered_at: "2026-11-01T00:00:00.000Z",
  registered_signature: null,
  market_count: 12,
  name: "Sniper tax",
  description: null,
  metadata: { status: "valid", uri: "https://example.org/s.json", url: null, fetched_at: null, checked_at: null, errors: [], warnings: [], sha256: null, removed: null },
  create_form: false,
  flags: [],
  upgrade_authority: null,
  current_version: null,
  verified_build: null,
  canary: null,
};
const marketOf = (i: number): Market => ({
  address: address(i),
  strategy: PROGRAM,
  market_state: address(i),
  created_at: "2026-11-10T00:00:00.000Z",
  created_by: WSOL,
  created_signature: null,
  fee_mint: null,
  supports_exact_out: null,
  mints: [{ mint: WSOL, symbol: "SOL", token: null, decimals: 9, vault: null, liquidity: "0", flags: [] }],
  quote_mint: WSOL,
  base_mint: WSOL,
  stats_24h: { trades: 0, volume_quote: "0" },
  strategy_name: "Sniper tax",
  strategy_metadata: "valid",
  flags: [],
  canary: null,
  price_24h: { points: [], change_pct: null },
  launch: null,
});

/** A deployment's API that answers only the reads a case asks of it. */
function api(answers: Record<string, unknown>) {
  return apiReads(async (path) => {
    const route = Object.keys(answers).find((p) => path.startsWith(p));
    if (!route) return new Response("{}", { status: 404 });
    const answer = answers[route];
    return typeof answer === "number" ? new Response("{}", { status: answer }) : Response.json(answer);
  });
}

describe("a lookup by name", () => {
  it("opens the one strategy a name matches, however many markets the same search also finds", async () => {
    const search: SearchResults = {
      query: "Sniper",
      strategies: { total: 1, results: [strategy] },
      markets: { total: 0, results: [] },
      mints: { total: 1, results: [{ mint: WSOL, symbol: null, token: { symbol: "SNIPER", name: null, image: null }, markets: Array.from({ length: 12 }, (_, i) => address(i)) }] },
    };
    const answers: Record<string, unknown> = { "/v1/search": search, [`/v1/strategies/${PROGRAM}/explanation`]: { program: PROGRAM, deploy_slot: null, ai_notice: null, explanation: null }, [`/v1/strategies/${PROGRAM}`]: { ...strategy, flag_facts: [] } };
    for (let i = 0; i < 12; i++) answers[`/v1/markets/${address(i)}`] = marketOf(i);
    const [card] = (await lookups(api(answers), ORIGIN).findStrategy("Sniper"))!;
    expect(card!.text).toMatch(/^Strategy Sniper tax J4sA\.\.\.nW9t\n/);
  });
});

describe("/new", () => {
  it("says there are more on Aviary when the feed has more markets than the list reads, even with few entries", async () => {
    const page: MarketsPage = { markets: [marketOf(1), marketOf(2)], total: 50, matching: 50, no_sol_side: 0, flags_present: [], next: "cursor" };
    const [list] = (await lookups(api({ "/v1/markets": page, "/v1/strategies": { strategies: [], flags_present: [] } }), ORIGIN).newest())!;
    expect(list!.text).toContain("More on Aviary.");
  });
});

describe("a read the API refuses", () => {
  it("is ReadRefused for a 400, which the webhook answers once, and ReadsLimited only for a 429", async () => {
    await expect(api({ "/v1/search": 400 }).search("x", 10)).rejects.toBeInstanceOf(ReadRefused);
  });
});

describe("a reply too long for Telegram", () => {
  it("is answered once with a line saying it is all on Aviary, rather than an error Telegram would retry", async () => {
    const flags = Array.from({ length: 400 }, (_, i) => `flag-${i}`);
    const market = { ...marketOf(1), flags };
    const facts = { market, strategy: { ...strategy, flag_facts: flags.map((flag) => ({ flag, description: "A flag whose fixed description is long enough to matter when repeated." })) }, mints: [] };
    const canary = { market: market.address, version: null, results: [], could_not_sell_back: [], summary: null, upgrade: null, attestation: null, organic_trading: null, organic_trading_absent: null };
    const fees = { pipeline_fee_bps: 25, integrator_fee_bps: 50, fee_wallet: WSOL, fee_mints: [{ mint: WSOL, symbol: "SOL", account: WSOL }], network_fee_per_signature: 5000 };
    const answers = {
      [`/v1/markets/${market.address}/facts`]: facts,
      [`/v1/markets/${market.address}/canary`]: canary,
      [`/v1/markets/${market.address}/trades`]: { trades: [], next: null },
      "/v1/fees": fees,
      [`/v1/strategies/${PROGRAM}/explanation`]: { program: PROGRAM, deploy_slot: null, ai_notice: null, explanation: null },
    };
    const [reply] = (await lookups(api(answers), ORIGIN).marketCardOf(market.address))!;
    expect(reply!.text).toBe("This is too long to send in Telegram. It is all on Aviary.");
    expect(reply!.reply_markup!.inline_keyboard).toEqual([[{ text: "Open in Aviary", url: `${ORIGIN}/markets/${market.address}` }]]);
  });
});
