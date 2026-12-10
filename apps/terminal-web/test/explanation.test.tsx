// The explanation on the strategy and market pages (docs/spec/pipescope-explainer.md, Presentation;
// docs/spec/pipescope-screens.md, Who is speaking and "Explanation, actions and facts"; EXPLAINER-14,
// EXPLAINER-15, EXPLAINER-16, EXPLAINER-20, PIPESCOPE-65; #127), rendered as the pages render it:
// presentation A, every model sentence a text node in the serif, chips that point at the evidence
// rows, the claims grouped by topic, and the fixed lines Aviary writes itself.
import { renderToStaticMarkup } from "react-dom/server";
import type { StrategyExplanation } from "terminal-api/contract";
import { badOutput, hostileInputs, hostileOutputs, samples } from "terminal-explainer/fixtures";
import { describe, expect, it } from "vitest";
import { UpgradeNotice } from "@/components/canary/MarketCanary";
import { StrategyDescription } from "@/components/strategy/StrategyDescription";
import { AI_KEY, citationName, evidenceRowId, ExplanationView, MARKET_LINE, NO_EXPLANATION, NO_EXPLANATION_LINE, TOPIC_TITLES } from "@/components/explanation/Explanation";

const PROGRAM = "J4sA9oSJKgJukRid3ZzuYppHtUT8gu1psW57J9xonW9t";
const LABEL = "Written by an AI on 24 Nov 2026 from on-chain data and Canary results for this strategy version (deployed in slot 520,151,682). It can be wrong. It is not an audit, a safety rating or advice.";

/** An explanation as the API serves it, from a recorded output and the evidence it was written from. */
function served(output: ReturnType<typeof badOutput>, evidence: { id: string; label: string; value: string; source: string }[], aiNotice: string | null = null): StrategyExplanation {
  return {
    program: PROGRAM,
    deploy_slot: 520_151_682,
    ai_notice: aiNotice,
    explanation: {
      key: "ab".repeat(32),
      deploy_slot: 520_151_682,
      written_at: "2026-11-24T09:15:00.000Z",
      label: LABEL,
      summary: output.summary,
      claims: output.claims,
      unknowns: output.unknowns,
      evidence: evidence.map((e) => ({ ...e, author: e.id.startsWith("A") })),
    },
  };
}

/** The text of rendered markup, its entities read back. */
const textOf = (html: string) => html.replace(/<[^>]+>/g, "").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#x27;", "'").replaceAll("&amp;", "&");

describe("a recorded hostile output with markup", () => {
  const hostile = hostileOutputs["html-and-markdown"]!;
  const html = renderToStaticMarkup(<ExplanationView data={served(badOutput(hostile), hostileInputs[hostile.metadata]!.evidence)} />);

  it("renders as text: its markup and Markdown are the characters they are, and make no element", () => {
    expect(html).not.toMatch(/<script|<strong|<b>|<em>/);
    expect(textOf(html)).toContain(hostile.claim.text);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;**Bold**");
  });
});

/** Every span of AI-written text, by its text. */
const aiTexts = (html: string) => [...html.matchAll(/<span class="_ai_[^"]*">([^<]*)<\/span>/g)].map((m) => textOf(m[1]!));
/** Each citation's words, with the row it points at. */
const chipsOf = (html: string) => [...html.matchAll(/<button[^>]*aria-controls="([^"]+)"[^>]*><span>([^<]+)<\/span><\/button>/g)].map((m) => ({ controls: m[1]!, name: textOf(m[2]!) }));

describe("a recorded sample explanation", () => {
  const sample = samples["constant-product"]!;
  const output = sample.outputs.pass;
  const data = served(output, sample.evidence);
  const html = renderToStaticMarkup(<ExplanationView data={data} />);

  it("starts with the label the API wrote, plainly, before the summary", () => {
    expect(html.indexOf(LABEL)).toBeGreaterThan(-1);
    expect(html.indexOf(LABEL)).toBeLessThan(html.indexOf(output.summary[0]!.text.replaceAll("'", "&#x27;").replaceAll('"', "&quot;")));
    expect(html).not.toMatch(new RegExp(`<span class="_ai_[^"]*">${LABEL.slice(0, 20)}`));
  });

  it("sets every sentence the model wrote in the AI's style, each a text node of its own, and nothing else in it", () => {
    const sentences = [...output.summary, ...output.unknowns, ...output.claims].map((s) => s.text);
    expect(aiTexts(html).sort()).toEqual(sentences.sort());
  });

  it("follows each sentence with a citation for each item it cites, naming that item and pointing at its row in the evidence", () => {
    const chips = chipsOf(html);
    const cited = [...output.summary, ...output.unknowns, ...output.claims].flatMap((s) => s.evidence);
    const labels = new Map(sample.evidence.map((e) => [e.id, e.label]));
    expect(chips.map((c) => c.controls)).toEqual(cited.map(evidenceRowId));
    // The sample's Pipeline rule and Canary check share the label "Bypass", which a number after it tells apart.
    expect(chips.map((c) => c.name.replace(/ \(\d+\)$/, ""))).toEqual(cited.map((id) => citationName(labels.get(id)!)));
    for (const chip of chips) expect(html).toContain(`id="${chip.controls}"`);
  });

  it("holds each opening bracket to the first name and each closing one to the last, so neither ends or starts a line alone", () => {
    const groups = [...html.matchAll(/<span class="_citations_[^"]*">(.*?)<\/span><\/span><\/span>/g)].map((m) => m[1]!);
    expect(groups.length).toBeGreaterThan(0);
    for (const g of groups) {
      expect(g).toMatch(/^<span><span class="_held_[^"]*">\(<button/);
      expect(g).toMatch(/<\/button>\)$/);
    }
  });

  it("shows no raw evidence id outside the evidence list, which keeps each as what the model read (#400)", () => {
    const list = html.indexOf('aria-label="The evidence it was given"');
    expect(textOf(html.slice(0, list))).not.toMatch(/\b[PFCSA]\d{1,2}\b/);
    for (const e of sample.evidence) expect(html).toMatch(new RegExp(`id="${evidenceRowId(e.id)}"[^>]*><code class="_id_[^"]*">${e.id}</code>`));
  });

  it("says, under the label, that the serif marks the AI's sentences and what follows each (#400)", () => {
    const text = textOf(html);
    expect(text.indexOf(AI_KEY)).toBeGreaterThan(text.indexOf(LABEL));
    expect(text.indexOf(AI_KEY)).toBeLessThan(text.indexOf(output.summary[0]!.text));
    expect(AI_KEY).toMatch(/serif/);
  });

  it("keeps the unknowns open under their heading, and the full explanation closed under its count", () => {
    const unknowns = html.indexOf("What the evidence does not settle");
    const full = html.indexOf(`Read the full explanation (${output.claims.length} points)`);
    expect(unknowns).toBeGreaterThan(-1);
    expect(full).toBeGreaterThan(unknowns);
    // The unknowns come before any disclosure, so they are always visible; no disclosure starts open.
    expect(html.indexOf("<details")).toBeGreaterThan(html.search(/<ul class="_unknowns_[^"]*">.*?<\/ul>/));
    expect(html.search(/<details[^>]*>(?:(?!<\/details>).)*_unknowns_/)).toBe(-1);
    expect(html).not.toMatch(/<details[^>]* open/);
  });

  it("groups the points under their topics in the spec's order, an inferred point hollow and an author point in the author's style", () => {
    const titles = ["What it does", "Who can change it", "What Canary saw", "What protects your trade", "What its author says"].filter((t) => output.claims.some((c) => TOPIC_TITLES[c.topic] === t));
    const at = titles.map((t) => html.search(new RegExp(`<h4 class="_topicTitle_[^"]*">${t}</h4>`)));
    expect(at.every((n) => n > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    for (const basis of ["confirmed", "inferred", "author"] as const) {
      const count = output.claims.filter((c) => c.basis === basis).length;
      expect([...html.matchAll(new RegExp(`<li class="_claim_[^"]* _${basis}_[^"]*" data-basis="${basis}">`, "g"))]).toHaveLength(count);
    }
  });

  it("lists every item of the evidence it was given, author text in the author's style", () => {
    for (const e of sample.evidence) expect(html).toContain(`id="${evidenceRowId(e.id)}"`);
    const authorValues = [...html.matchAll(/<span class="_author_[^"]*">([^<]*)<\/span>/g)].map((m) => textOf(m[1]!));
    expect(authorValues.sort()).toEqual(sample.evidence.filter((e) => e.id.startsWith("A")).map((e) => e.value).sort());
  });

  it("offers \"This is wrong\" under it", () => {
    expect(textOf(html)).toMatch(/This is wrong$/);
  });

  it("names the Facts tab, where a market page keeps this market's own facts (#400)", () => {
    expect(MARKET_LINE).toMatch(/in the Facts tab\.$/);
    expect(MARKET_LINE).not.toMatch(/panel/);
  });

  it("says on a market page that it describes the strategy version, and only there", () => {
    expect(textOf(html)).not.toContain(MARKET_LINE);
    const market = renderToStaticMarkup(<ExplanationView data={data} onMarket />);
    const text = textOf(market);
    expect(text.indexOf(MARKET_LINE)).toBeGreaterThan(text.indexOf(output.summary.at(-1)!.text));
    expect(text.indexOf(MARKET_LINE)).toBeLessThan(text.indexOf("What the evidence does not settle"));
  });
});

describe("a citation's name (#400)", () => {
  it("is the item's label, an address in it shortened as the pages write one", () => {
    expect(citationName("Upgrade authority")).toBe("Upgrade authority");
    expect(citationName("Token 4oJJyeB4gyLU6bguKV4ucWhYiiJK4LCCea2oB8Rh8tpq")).toBe("Token 4oJJ...8tpq");
  });

  it("names a Canary check by the plain name the pages list it under", () => {
    expect(citationName("Canary check exit_sizes on the sampled market")).toBe("Canary: Buy, then sell straight back");
    expect(citationName("Canary check token_authorities on the sampled market, if an authority acts")).toBe("Canary, if an authority acts: Token authorities acting");
    expect(citationName("Canary check some_new_check on the sampled market")).toBe("Canary: some_new_check");
  });

  it("starts with a capital, as a name does", () => {
    expect(citationName("name, from strategy metadata")).toBe("Name, from strategy metadata");
  });
});

describe("citations of items that share a label (#400 review)", () => {
  const evidence = [
    { id: "P1", label: "Bypass", value: "A strategy may allow trades that skip the router.", source: "rules" },
    { id: "C2", label: "Bypass", value: "Canary's direct call was refused.", source: "Canary" },
    { id: "A1", label: "tag, from strategy metadata", value: "amm", source: "metadata" },
    { id: "A2", label: "tag, from strategy metadata", value: "lp", source: "metadata" },
  ];
  const output = {
    summary: [
      { text: "Trades that skip the router are possible.", evidence: ["P1", "C2", "C2"] },
      { text: "Its author tags it twice.", evidence: ["A1", "A2"] },
    ],
    claims: [],
    unknowns: [],
    author_text_addresses_ai: false,
  };
  const html = renderToStaticMarkup(<ExplanationView data={served(output as ReturnType<typeof badOutput>, evidence)} />);

  it("tells each apart by a number after the name, in its citation and its row alike", () => {
    expect(chipsOf(html).map((c) => c.name)).toEqual(["Bypass (1)", "Bypass (2)", "Tag, from strategy metadata (1)", "Tag, from strategy metadata (2)"]);
    expect(textOf(html)).toContain("Bypass (2)Canary's direct call was refused.");
  });

  it("cites an item a sentence names twice only once", () => {
    expect(chipsOf(html).filter((c) => c.controls === evidenceRowId("C2"))).toHaveLength(1);
  });
});

describe("a version with no explanation", () => {
  const none: StrategyExplanation = { program: PROGRAM, deploy_slot: 520_151_682, ai_notice: null, explanation: null };

  it("says so, with the line on when one is written, and offers no report", () => {
    const text = textOf(renderToStaticMarkup(<ExplanationView data={none} />));
    expect(text).toBe(`Explanation${NO_EXPLANATION}${NO_EXPLANATION_LINE}`);
  });

  it("still shows the fixed notice about text addressed to AI tools", () => {
    const text = textOf(renderToStaticMarkup(<ExplanationView data={{ ...none, ai_notice: "This strategy's metadata contains text addressed to AI tools." }} />));
    expect(text).toBe(`ExplanationThis strategy's metadata contains text addressed to AI tools.${NO_EXPLANATION}${NO_EXPLANATION_LINE}`);
  });
});

describe("the upgrade notice beside an explanation", () => {
  const upgrade = { deploy_slot: 524_292_769, upgraded_at: "2026-11-20T08:30:00.000Z" };

  it("says only the tests are pending once the new version has its explanation", () => {
    expect(textOf(renderToStaticMarkup(<UpgradeNotice upgrade={upgrade} explained />))).toBe("Upgraded on 20 Nov 2026; tests for this version are pending.");
  });

  it("says the explanation is pending too while it has none", () => {
    expect(textOf(renderToStaticMarkup(<UpgradeNotice upgrade={upgrade} explained={false} />))).toBe("Upgraded on 20 Nov 2026; tests and explanation for this version are pending.");
  });
});

describe("a strategy's description cut at its cap", () => {
  it("ends with Aviary's plain note that it was cut, outside the author's words", () => {
    // The normaliser cuts at a word's end (#290), so the ellipsis follows a whole word.
    const html = renderToStaticMarkup(<StrategyDescription text="A launchpad graduating a token can create and seed a market in one call" cut />);
    expect(textOf(html)).toBe("A launchpad graduating a token can create and seed a market in one call… Aviary cut the author's description at its length cap.");
    expect(html).toMatch(/<span class="_author_[^"]*">A launchpad[^<]*call<\/span>/);
  });

  it("is the author's words alone when nothing was cut", () => {
    expect(textOf(renderToStaticMarkup(<StrategyDescription text="A whole description." cut={false} />))).toBe("A whole description.");
  });
});

describe("an explanation of one point and one item of evidence", () => {
  const sample = samples["constant-product"]!;
  const output = { ...sample.outputs.pass, claims: sample.outputs.pass.claims.slice(0, 1) };
  const html = renderToStaticMarkup(<ExplanationView data={served(output, sample.evidence.slice(0, 1))} />);

  it("counts them in the singular", () => {
    expect(textOf(html)).toContain("Read the full explanation (1 point)");
    expect(textOf(html)).toContain("The evidence it was given (1 item)");
  });

  it("gives every element a class it has, never \"undefined\"", () => {
    expect(html).not.toMatch(/class="[^"]*undefined/);
  });

  it("labels its unknowns by an id no other panel on the page shares", () => {
    const two = renderToStaticMarkup(
      <>
        <ExplanationView data={served(output, sample.evidence)} />
        <ExplanationView data={served(output, sample.evidence)} />
      </>,
    );
    const labels = [...two.matchAll(/aria-labelledby="([^"]+)"[^>]*><h3 id="\1"/g)].map((m) => m[1]);
    expect(labels).toHaveLength(2);
    expect(new Set(labels).size).toBe(2);
  });
});
