// A mint's facts on the market page (docs/spec/pipescope-screens.md, Explanation, actions and facts;
// #244): its decimals and its supply each a fact of its own, and for wrapped SOL, whose mint keeps no
// supply, what is true of it rather than a supply of 0.
import { renderToStaticMarkup } from "react-dom/server";
import type { MintFacts } from "terminal-api/contract";
import { describe, expect, it } from "vitest";
import { MintFactList } from "@/components/facts/MarketFacts";

const WSOL = "So11111111111111111111111111111111111111112";
const TOKEN = "5AMPgS3baS6g4gsgSGwkE2wx9dV6iJNzaCMfpDFNfvM9";

const mint = (over: Partial<MintFacts>): MintFacts => ({
  mint: TOKEN,
  symbol: null,
  token: null,
  readable: true,
  token_program: "Token",
  decimals: 6,
  supply: "1000000000000000",
  mint_authority: null,
  freeze_authority: null,
  extensions: [],
  vault_amount: null,
  vault_share_percent: null,
  flags: [],
  read_slot: 1,
  ...over,
});

const textOf = (html: string) => html.replace(/<[^>]+>/g, "").replaceAll("&#x27;", "'").replaceAll("&amp;", "&");
/** Each fact as "name: value", from the list's <dt> and <dd>. */
const factsOf = (html: string) => [...html.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map((m) => `${textOf(m[1]!)}: ${textOf(m[2]!)}`);

describe("a mint's decimals and supply", () => {
  it("are two facts, the supply in the site's number format", () => {
    const facts = factsOf(renderToStaticMarkup(<MintFactList mint={mint({})} />));
    expect(facts).toContain("Decimals: 6");
    expect(facts).toContain("Supply: 1B");
    expect(facts.some((f) => f.startsWith("Decimals, supply"))).toBe(false);
  });

  it("say of wrapped SOL that its mint keeps no supply, never that its supply is 0", () => {
    const facts = factsOf(renderToStaticMarkup(<MintFactList mint={mint({ mint: WSOL, symbol: "SOL", decimals: 9, supply: "0" })} />));
    expect(facts).toContain("Decimals: 9");
    const supply = facts.find((f) => f.startsWith("Supply: "));
    expect(supply).toBe("Supply: None kept: wrapped SOL is SOL held in token accounts, so its mint counts no supply, and any SOL can be wrapped or unwrapped.");
  });
});
