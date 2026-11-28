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
    expect(text).toMatch(/Canary trades a private copy of every market/);
  });

  it("names the explainer without promising an explanation on every strategy", () => {
    const text = textOf(html());
    expect(text).toMatch(/explainer/);
    expect(text).toMatch(/written only once Aviary's operator has approved it, so a strategy may have none yet/);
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
