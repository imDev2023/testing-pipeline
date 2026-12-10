// A strategy's description under its card's summary (docs/spec/pipescope-screens.md, Strategy page;
// PIPESCOPE-331, #400): a sentence of the author's description that says what the summary above it
// already says is shown once, in the summary, without republishing the metadata.
import { renderToStaticMarkup } from "react-dom/server";
import type { StrategyDetail } from "terminal-api/contract";
import { describe, expect, it, vi } from "vitest";
import { StrategySummary } from "@/components/strategy/StrategySummary";
import { descriptionShown } from "@/components/strategy/StrategyDescription";
import { cardFor } from "@/content/strategyCards";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));

const BUY_WALL = "BmXEmoN2PubGxDFae8BzxKZv4ZPaXULWYVGGLHsZg4V6";
/** The buy wall AMM's pinned metadata description, as devnet serves it, cut after its third sentence. */
const BUY_WALL_DESCRIPTION =
  "A port of IMD's Pool4 design. Each market pairs a token with wrapped SOL on a constant-product curve whose liquidity is seeded once and locked for good. Nobody controls a market after its seed.";

const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replaceAll("&#x27;", "'").replaceAll("&quot;", '"').replaceAll("&amp;", "&").trim();

describe("the part of a description the page shows", () => {
  const summary = "A token against SOL whose fees build a buy wall under the price; a port of IMD's Pool4 design.";

  it("leaves out a sentence the summary already says, as a sentence or a clause of it", () => {
    expect(descriptionShown("A port of IMD's Pool4 design. Each market pairs a token with SOL.", summary)).toBe("Each market pairs a token with SOL.");
    expect(descriptionShown("Each market pairs a token with SOL. A port of IMD’s Pool4 design!", summary)).toBe("Each market pairs a token with SOL.");
  });

  it("is nothing when every sentence repeats the summary", () => {
    expect(descriptionShown("A port of IMD's Pool4 design.", summary)).toBeNull();
    expect(descriptionShown(summary, summary)).toBeNull();
  });

  it("keeps a sentence that only shares words with the summary", () => {
    expect(descriptionShown("A port of IMD's Pool4 design, with staking.", summary)).toBe("A port of IMD's Pool4 design, with staking.");
  });

  it("keeps the whole description beside no summary", () => {
    expect(descriptionShown("A port of IMD's Pool4 design.", null)).toBe("A port of IMD's Pool4 design.");
  });
});

describe("the buy wall AMM's summary card", () => {
  const strategy: StrategyDetail = {
    program: BUY_WALL,
    metadata_uri: "https://example.org/buy-wall.json",
    fee_paid: "10000000",
    registered_at: "2026-11-20T02:38:00.000Z",
    registered_signature: null,
    market_count: 3,
    name: "Aviary Buy Wall AMM",
    description: BUY_WALL_DESCRIPTION,
    metadata: { status: "valid", uri: "https://example.org/buy-wall.json", url: null, fetched_at: null, checked_at: null, errors: [], warnings: [], sha256: null, removed: null },
    create_form: true,
    flags: ["upgradeable"],
    upgrade_authority: "Gf8tqfAtmJ5Ve8o4ojJDG8wb6NgKqaKJPGXVqG4WsPe",
    current_version: { deploy_slot: 525_467_612, executable_sha256: null, deployed_at: "2026-11-23T14:56:00.000Z" },
    verified_build: null,
    canary: null,
    flag_facts: [],
  };

  it("says \"a port of IMD's Pool4 design\" once, in the summary, and the rest of the description in the author's style", () => {
    const card = cardFor(BUY_WALL);
    expect(card.kind).toBe("ours");
    const html = renderToStaticMarkup(<StrategySummary strategy={strategy} upgrade={null} explained={false} alerts={null} rates={null} />);
    expect(textOf(html).match(/port of IMD's Pool4 design/gi)).toHaveLength(1);
    expect(html).toMatch(/<span class="_author_[^"]*">Each market pairs a token[^<]*after its seed\.<\/span>/);
  });
});
