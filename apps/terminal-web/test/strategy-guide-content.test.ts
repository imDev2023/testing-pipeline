// The guide to choosing a strategy's content (#266): one entry for each strategy Aviary has a card
// for, our products' actions as their programs name them and as the keeper runner runs them, whole
// sentences, nothing ranked, and no figure written into the words.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { products } from "../../../packages/keeper-jobs/index.ts";
import { STRATEGY_CARDS } from "@/content/strategyCards";
import { GUIDE_QUESTIONS, STRATEGY_GUIDE, STRATEGY_GUIDE_TEXT } from "@/content/strategyGuide";
import { BUY_WALL_AMM_PROGRAM_ADDRESS } from "buy-wall-amm-scripts/client/index.ts";
import { CONTAINMENT_HOOK_PROGRAM_ADDRESS } from "containment-hook-scripts/client/index.ts";
import { LENDING_AMM_PROGRAM_ADDRESS } from "lending-amm-scripts/client/index.ts";
import { SINGLE_USE_TIME_GATED_PROGRAM_ADDRESS } from "single-use-time-gated-scripts/client/index.ts";
import { TAX_AMM_PROGRAM_ADDRESS } from "tax-amm-scripts/client/index.ts";

const repo = (path: string) => readFileSync(fileURLToPath(new URL(`../../../${path}`, import.meta.url)), "utf8");

const OURS: Record<string, string> = { [TAX_AMM_PROGRAM_ADDRESS]: "tax-amm", [BUY_WALL_AMM_PROGRAM_ADDRESS]: "buy-wall-amm", [LENDING_AMM_PROGRAM_ADDRESS]: "lending-amm", [SINGLE_USE_TIME_GATED_PROGRAM_ADDRESS]: "single-use-time-gated" };
const entries = Object.entries(STRATEGY_GUIDE);

describe("the guide's entries", () => {
  it("cover every strategy with a card, and only those: the containment hook is not a strategy", () => {
    const carded = Object.keys(STRATEGY_CARDS).filter((p) => p !== CONTAINMENT_HOOK_PROGRAM_ADDRESS);
    expect(Object.keys(STRATEGY_GUIDE).sort()).toEqual(carded.sort());
  });

  it("each have their own anchor, apart from the page's own parts", () => {
    const slugs = entries.map(([, e]) => e.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of slugs) {
      expect(slug).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(["when-to-use-which", "side-by-side", "each-strategy", ...GUIDE_QUESTIONS.map((q) => q.id)]).not.toContain(slug);
    }
  });

  it("name, for each of ours, only actions its metadata offers or the keeper runner runs, and every job the runner runs as a keeper job", () => {
    for (const [program, product] of Object.entries(OURS)) {
      const metadata = JSON.parse(repo(`programs/${product}/metadata.json`)) as { aviary_actions: { name: string }[] };
      const offered = new Set(metadata.aviary_actions.map((a) => a.name));
      // A product the keeper runner does not serve, such as a single-use AMM, has no keeper jobs.
      const jobs = (products.find((p) => p.programAddress === program)?.jobs ?? []).map((j) => j.name);
      const actions = STRATEGY_GUIDE[program]!.actions;
      for (const a of actions) expect(offered.has(a.name) || jobs.includes(a.name), `${product} ${a.name}`).toBe(true);
      for (const job of jobs) expect(actions.find((a) => a.name === job)?.keeper, `${product} ${job}`).toBe(true);
      for (const a of actions) if (a.keeper) expect(jobs, `${product} ${a.name}`).toContain(a.name);
      // Every action its metadata offers but the seed, which its create form already sends.
      for (const name of offered) if (name !== "seed") expect(actions.map((a) => a.name), `${product} ${name}`).toContain(name);
    }
  });

  it("say each step, line and phrase as a whole sentence", () => {
    for (const [program, e] of entries) {
      for (const line of [...e.create, ...e.trade, ...e.actions.map((a) => a.what), e.compare.fees, e.compare.liquidity, e.compare.changes]) expect(line, program).toMatch(/^[A-Z0-9].*\.$/);
    }
    for (const q of GUIDE_QUESTIONS) {
      expect(q.question).toMatch(/^[A-Z].*\?$/);
      for (const f of q.fits) expect(f.why, q.id).toMatch(/^[A-Z].*\.$/);
    }
  });
});

describe("the questions", () => {
  it("lead only to strategies the guide has an entry for, each once", () => {
    for (const q of GUIDE_QUESTIONS) {
      expect(q.fits.length, q.id).toBeGreaterThan(0);
      for (const f of q.fits) expect(STRATEGY_GUIDE[f.program], `${q.id} ${f.program}`).toBeDefined();
      expect(new Set(q.fits.map((f) => f.program)).size, q.id).toBe(q.fits.length);
    }
  });

  it("ask each goal the ticket names: a tax to named wallets, a floor of SOL, Kamino, a short, a graduating curve", () => {
    const asked = GUIDE_QUESTIONS.map((q) => q.question).join(" ");
    for (const goal of [/tax .*wallets you name/, /floor of SOL/, /Kamino/, /short a token/, /bonding curve that graduates/]) expect(asked).toMatch(goal);
  });
});

describe("the guide's words", () => {
  const all = JSON.stringify([STRATEGY_GUIDE, GUIDE_QUESTIONS, STRATEGY_GUIDE_TEXT]);

  it("rank nothing and call nothing safe: Canary detects and never scores", () => {
    expect(all.replaceAll("never scores", "")).not.toMatch(/\b(safest|safer|best|recommended|top pick|winner|score[ds]?|ranks?)\b/i);
    // "safe" and "better" only where the page says it never claims them.
    for (const match of all.matchAll(/[^."]*\b(safe|better)\b[^."]*/gi)) expect(match[0], match[0]).toMatch(/never that one is safe or better|cannot prove a strategy safe/);
  });

  it("carry no figure written into the copy: every percentage is read from a constant", () => {
    const source = repo("apps/terminal-web/src/content/strategyGuide.ts");
    const literals = [...source.matchAll(/["`][^"`]*["`]/g)].map((m) => m[0].replace(/\$\{[^}]*\}/g, ""));
    for (const literal of literals) expect(literal).not.toMatch(/[1-9]\d*(\.\d+)?%|\d+(\.\d+)? SOL\b/);
  });
});
