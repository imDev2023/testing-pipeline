// The single-use AMM offering page (#339; docs/spec/single-use-amm.md, "The offering" and "In Aviary";
// SINGLE-13): what a single-use AMM is, what the generator gives, what is checked, the offering's terms
// with no published price, and how to ask, through the builder's X account from the brand module; the
// decisions it rests on, each linked to its heading in the register, with an invitation to change any.
// Every word is src/content/singleUse.ts's, and the page is linked from every page's footer and from
// the strategy guide.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { Fees, Strategy } from "terminal-api/contract";
import { describe, expect, it } from "vitest";
import { BUILT_BY } from "@/brand";
import { SingleUsePage } from "@/components/singleUse/SingleUsePage";
import { SiteFooter } from "@/components/SiteFooter";
import { StrategyGuide } from "@/components/strategyGuide/StrategyGuide";
import { DECISION_REGISTER_URL } from "@/content/guide";
import { RULE_SETS_WORDS, SINGLE_USE_DECISIONS, SINGLE_USE_TEXT } from "@/content/singleUse";
import { ROUTES } from "@/routes";

const repo = (...path: string[]) => join(import.meta.dirname, "..", "..", "..", ...path);

const html = renderToStaticMarkup(<SingleUsePage />);
const textOf = (markup: string) => markup.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&").replace(/\s+/g, " ").replace(/ ([.,;:)])/g, "$1").trim();
const text = textOf(html);

describe("the single-use AMM offering page", () => {
  it("lives at /single-use and says first what a single-use AMM is", () => {
    expect(ROUTES.singleUse).toBe("/single-use");
    expect(html).toMatch(/<h1[^>]*>Single-use AMMs<\/h1>/);
    expect(text).toContain("A strategy built for one protocol's or game's token design");
  });

  it("lists the template's three rule sets, as the generator names them, each with the example the generator made of it", () => {
    // The generator's own list (scripts/single-use-amm.mts, SINGLE-07), read as text so the test runs none of the generator.
    const generator = readFileSync(repo("scripts", "single-use-amm.mts"), "utf8");
    const list = generator.match(/export const RULE_SETS = \[([^\]]*)\]/)?.[1] ?? "";
    expect(RULE_SETS_WORDS.map((set) => set.rules)).toEqual([...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
    for (const set of RULE_SETS_WORDS) {
      const manifest = JSON.parse(readFileSync(repo(set.example, "single-use.json"), "utf8")) as { rules: string };
      expect(manifest.rules, set.example).toBe(set.rules);
      // Each example's link names its rule set, so the three read apart in a list of links.
      expect(html).toMatch(new RegExp(`href="https://github.com/imDev2023/testing-pipeline/tree/main/${set.example}">The ${set.rules} example in the repository</a>`));
      expect(html).toMatch(new RegExp(`<h3[^>]*><code>${set.rules}</code></h3>`));
    }
  });

  it("links the time-gated example's strategy page and demo market on devnet, the ones its deploy record names, and no deployment of the other two (#338)", () => {
    const record = JSON.parse(readFileSync(repo("deployments", "devnet-demo-single-use-time-gated.json"), "utf8")) as { program: { programId: string }; market: string };
    const timeGated = RULE_SETS_WORDS.find((set) => set.rules === "time-gated")!;
    expect(timeGated.devnet).toEqual({ strategy: record.program.programId, market: record.market });
    const section = html.match(/<section[^>]*data-rule-set="time-gated"[\s\S]*?<\/section>/)![0];
    expect(section).toContain(`href="${ROUTES.strategy(record.program.programId)}"`);
    expect(section).toContain(`href="${ROUTES.market(record.market)}"`);
    expect(textOf(section)).toContain(SINGLE_USE_TEXT.ruleSets.strategyPage);
    expect(textOf(section)).toContain(SINGLE_USE_TEXT.ruleSets.demoMarket);
    for (const rules of ["fixed-price-sale", "allowlisted"]) {
      expect(RULE_SETS_WORDS.find((set) => set.rules === rules)!.devnet, rules).toBeUndefined();
      const other = html.match(new RegExp(`<section[^>]*data-rule-set="${rules}"[\\s\\S]*?</section>`))![0];
      expect(other, rules).not.toContain('href="/strategies/');
    }
  });

  it("says what the generator gives, what is checked, the terms and how to ask, each under its own heading", () => {
    for (const heading of ["What a single-use AMM is", "What the generator gives", "Three rule sets to start from", "What is checked", "The terms", "How to ask", "The decisions it rests on"]) {
      expect(html).toMatch(new RegExp(`<h2[^>]*>${heading}</h2>`));
    }
    for (const given of ["LiteSVM", "stateful invariant fuzzing", "Anchor IDL, TypeScript client and a demo script", "A devnet deployment from a verified build, registered with Pipeline's router"]) expect(text).toContain(given);
    expect(text).toContain("Stronghold of Security and Book of Knowledge");
    expect(text).toContain("Canary checks the demo market on devnet");
    expect(text).toContain("Apache-2.0");
    // SINGLE-05: a client's timelocked multisig holds the authority until Pipeline's router is frozen or timelocked.
    expect(text).toContain("a timelocked multisig the client chooses");
    expect(text).toContain("once Pipeline's router is frozen or timelocked");
    expect(text).toContain("We never hold a client's private keys, and Aviary never holds a trader's.");
  });

  // The refund holds because every token outside the market was bought from it, which the program
  // enforces since the template's hardening (#337): every seed is the token's whole supply (SINGLE-26).
  it("states the fixed-price sale's refund with the whole-supply seed it rests on, and settling each mint on its own", () => {
    const sale = RULE_SETS_WORDS.find((set) => set.rules === "fixed-price-sale")!;
    expect(sale.fits).toContain("a token's whole supply");
    expect(sale.refuses).toContain("since the seed is the token's whole supply and so every token outside the market was bought from it");
    expect(sale.refuses).toContain("at most one unit of rounding");
    expect(sale.refuses).toContain("each mint on its own");
    expect(text).toContain("with the token's whole supply, so no supply kept back can be sold into it");
  });

  it("publishes no price: terms are agreed with each client", () => {
    expect(text).toContain("No price is published: terms are agreed with each client.");
    expect(text).not.toMatch(/\$\s?\d|\d\s?(SOL|USDC|USD)\b|per hour|per day/i);
  });

  it("never presents a review of ours as an audit", () => {
    const audits = text.match(/[^.]*\baudit[^.]*\./gi) ?? [];
    expect(audits.length).toBeGreaterThan(0);
    for (const sentence of audits) expect(sentence, sentence).toMatch(/never presented as audits|external audit before mainnet is recommended/);
  });

  it("names one contact, the builder's X account from the brand module, opening in a new tab", () => {
    const contacts = [...html.matchAll(/<a\b([^>]*)>([^<]*)<\/a>/g)].filter(([, attributes]) => attributes!.includes(`href="${BUILT_BY.url}"`));
    // One link to the builder's profile on the page: the contact button.
    expect(contacts).toHaveLength(1);
    const button = contacts.find(([, , words]) => words === `Message ${BUILT_BY.handle} on X`);
    expect(button, "the contact button").toBeTruthy();
    expect(button![1]).toContain('target="_blank"');
    expect(button![1]).toMatch(/rel="([^"]* )?noopener( [^"]*)?"/);
    for (const ask of ["The token or game", "The rule set nearest to it.", "What the market should refuse, and when.", "Who should hold the upgrade authority on mainnet."]) expect(text).toContain(ask);
    // No other way to ask: no mail address, form or issue tracker as a sales channel.
    expect(html).not.toMatch(/mailto:|<form\b|\/issues\/new/);
  });

  it("names the decisions it rests on, each linked to its heading in the register, and invites MetalLegBob to change any", () => {
    const register = readFileSync(repo("docs", "decisions.md"), "utf8");
    // GitHub's anchor for a heading: lower case, punctuation dropped, spaces as hyphens.
    const anchors = [...register.matchAll(/^### (.+)$/gm)].map((m) => m[1]!.toLowerCase().replace(/[^a-z0-9 -]/g, "").replaceAll(" ", "-"));
    const ids = SINGLE_USE_DECISIONS.map((d) => d.id);
    for (const id of ["SINGLE-01", "SINGLE-02", "SINGLE-03", "SINGLE-04", "SINGLE-05", "SINGLE-06", "SINGLE-13", "SINGLE-17", "SINGLE-32", "PIPESCOPE-265"]) expect(ids).toContain(id);
    const part = html.slice(html.indexOf('id="decisions"'));
    for (const { id, anchor } of SINGLE_USE_DECISIONS) {
      expect(anchors, id).toContain(anchor);
      expect(anchor.startsWith(`${id.toLowerCase()}-`), id).toBe(true);
      expect(part, id).toContain(`href="${DECISION_REGISTER_URL}#${anchor}">${id}</a>`);
    }
    expect(textOf(part)).toContain("every term on this page is a default he may change");
    expect(textOf(part)).toContain("To change one, name its ID in an issue on the repository.");
  });

  it("writes no figure into its words", () => {
    const source = readFileSync(join(import.meta.dirname, "..", "src", "content", "singleUse.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|\s)\/\/.*$/gm, "")
      .replace(/^import .*$/gm, "");
    // A decision's ID and anchor, an on-chain address and the licence's name are names, not figures.
    expect(source.replace(/\b(SINGLE|PIPESCOPE|single|pipescope)-\d+\b|Apache-2\.0|"[1-9A-HJ-NP-Za-km-z]{32,44}"/g, "").match(/\d/g)).toBeNull();
  });

  it("is linked from every page's footer and from the strategy guide", () => {
    const footer = renderToStaticMarkup(<SiteFooter theme="device" telegram={null} />);
    expect(footer).toContain(`href="${ROUTES.singleUse}">${SINGLE_USE_TEXT.links.footer}</a>`);
    const fees: Fees = { pipeline_fee_bps: 30, integrator_fee_bps: 50, fee_mints: [], network_fee_per_signature: "5000" } as unknown as Fees;
    const guide = renderToStaticMarkup(<StrategyGuide strategies={[] as Strategy[]} fees={fees} />);
    expect(guide).toContain(`href="${ROUTES.singleUse}">${SINGLE_USE_TEXT.links.guide}</a>`);
    expect(textOf(guide)).toContain(`${SINGLE_USE_TEXT.links.guideLead} ${SINGLE_USE_TEXT.links.guide} ${SINGLE_USE_TEXT.links.guideTail}`);
  });

  it("has its route's page", () => {
    expect(existsSync(join(import.meta.dirname, "..", "src", "app", "single-use", "page.tsx"))).toBe(true);
  });
});

