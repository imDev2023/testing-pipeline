// The welcome above the feed on the home page (#233; docs/spec/pipescope-screens.md, Welcome and
// guide): what Aviary is, what Pipeline is, who it is for, why it is safe to try, one first step,
// and the note for MetalLegBob and his peers, all from the one content module.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Welcome } from "@/components/welcome/Welcome";
import { ROUTES } from "@/routes";

const html = () => renderToStaticMarkup(<Welcome />);
const textOf = (markup: string) => markup.replace(/<[^>]+>/g, " ").replaceAll("&#x27;", "'").replace(/\s+/g, " ").replace(/ ([.,;:)])/g, "$1").trim();

describe("the welcome", () => {
  it("is the home page's heading and says what Aviary is, on devnet", () => {
    const markup = html();
    expect(markup.match(/<h1[ >]/g)).toHaveLength(1);
    const text = textOf(markup);
    expect(text).toContain("Aviary is a terminal for Pipeline's permissionless markets on Solana devnet");
    expect(text).toMatch(/Pipeline is a permissionless router for experimental Solana markets, written by MetalLegBob/);
  });

  it("says who it is for: traders, launchers and strategy builders", () => {
    const text = textOf(html());
    expect(text).toContain("Who it is for");
    for (const who of ["Traders", "Launchers", "Strategy builders"]) expect(text).toContain(who);
  });

  it("says why it is safe to try: devnet only, no keys held, and Canary", () => {
    const text = textOf(html());
    expect(text).toContain("Why it is safe to try");
    expect(text).toContain("Devnet only");
    expect(text).toContain("Aviary never holds your keys");
    expect(text).toContain("Canary checks every market. It trades each one at several sizes, after waits and from fresh wallets, before you do. It detects; it cannot prove a market safe.");
  });

  it("names the explainer without promising an explanation on every strategy", () => {
    const text = textOf(html());
    expect(text).toMatch(/explainer/);
    expect(text).toMatch(/written only once Aviary's operator has approved it, so a strategy may have none yet/);
  });

  it("explains Canary where it is first named, before anything else uses the word", () => {
    const text = textOf(html());
    const first = text.indexOf("Canary");
    // The newcomer test met "Canary's safety checks" here, explained only further down.
    expect(text.slice(first)).toMatch(/^Canary, its own safety checks: before you trade, Canary buys and sells back on a private copy of each market/);
  });

  it("says in plain words what Aviary does with a strategy's metadata", () => {
    const text = textOf(html());
    expect(text).not.toContain("renders your metadata's forms");
    // A second newcomer test met "metadata" unexplained here: it is said what it is where it is used.
    expect(text).toContain("turns the instructions your strategy's metadata (the file of its name, links and forms it registers with Pipeline) describes, such as creating a market, into forms anyone can fill in and sign");
  });

  it("tells MetalLegBob and his peers that every choice is a default he may change, linking the decision register and the repository", () => {
    const markup = html();
    expect(textOf(markup)).toContain("every choice in it is a default he may change");
    expect(markup).toContain('href="https://github.com/imDev2023/testing-pipeline/blob/main/docs/decisions.md"');
    expect(markup).toContain('href="https://github.com/imDev2023/testing-pipeline"');
  });

  it("offers one first step, the guide", () => {
    const markup = html();
    const firstStep = markup.match(/<a[^>]*data-first-step[^>]*>/g) ?? [];
    expect(firstStep).toHaveLength(1);
    expect(firstStep[0]).toContain(`href="${ROUTES.guide}"`);
  });
});
