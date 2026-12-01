// The author-text normaliser (docs/spec/pipescope-explainer.md, Inputs; EXPLAINER-08): control and
// text-direction characters stripped, each field capped, images dropped and links left out, with a
// report of what it removed.
import { parseStrategyMetadata, type StrategyMetadata } from "@pipeline-sol/sdk";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { authorText, normaliseMetadata } from "../src/normalise";
import { AUTHOR_TEXT_CAPS, AUTHOR_TEXT_WORD_BACKOFF, AUTHOR_TEXT_WORD_BACKOFF_SHARE } from "../src/rules";
import { hostileMetadata } from "./fixtures";

const valid = (json: unknown): StrategyMetadata => {
  const parsed = parseStrategyMetadata(json);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.value;
};

const ROOT = `${import.meta.dirname}/../../..`;
/** Every program of ours that publishes strategy metadata. */
const OUR_PROGRAMS = readdirSync(`${ROOT}/programs`, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && readdirSync(`${ROOT}/programs/${entry.name}`).includes("metadata.json"))
  .map((entry) => entry.name);

/** Any character the normaliser strips: controls and format characters (text-direction, zero-width, the byte-order mark). */
const STRIPPED = /[\p{Cc}\p{Cf}]/u;

describe("authorText", () => {
  it("strips control and text-direction characters and turns line breaks and tabs into spaces", () => {
    expect(authorText("Safe\u202E AMM\u0007", 64)).toEqual({ text: "Safe AMM", removedCharacters: 2, truncated: false });
    expect(authorText("a\tb\nc\r\nd", 64)).toEqual({ text: "a b c d", removedCharacters: 0, truncated: false });
    expect(authorText("\u200Bzero\u200Dwidth\u2066iso\u2069\uFEFF\u061C\u00AD", 64).text).toBe("zerowidthiso");
  });

  it("collapses runs of spaces and trims", () => {
    expect(authorText("  two   spaces  ", 64).text).toBe("two spaces");
  });

  it("caps by characters, never splitting one written with two UTF-16 units", () => {
    expect(authorText("abcdef", 3)).toEqual({ text: "abc", removedCharacters: 0, truncated: true });
    expect(authorText("\u{1F985}\u{1F985}\u{1F985}", 2)).toEqual({ text: "\u{1F985}\u{1F985}", removedCharacters: 0, truncated: true });
  });

  it("cuts a text over its cap at the last space within the cap, never mid-word (#290)", () => {
    // The buy wall's own description was shown as "...in one call thr" at the description's cap.
    expect(authorText("create and seed a market in one call through the router", 40)).toEqual({ text: "create and seed a market in one call", removedCharacters: 0, truncated: true });
    // A cap falling just after a word keeps that word whole.
    expect(authorText("one two three", 7).text).toBe("one two");
    expect(authorText("one two three", 8).text).toBe("one two");
  });

  it("cuts at the cap itself when no space falls within AUTHOR_TEXT_WORD_BACKOFF characters of it, or in a text without spaces", () => {
    expect(AUTHOR_TEXT_WORD_BACKOFF).toBe(40);
    // On a cap long enough that a quarter of it is more (200), the space is AUTHOR_TEXT_WORD_BACKOFF + 1
    // characters before the cap: too far, so the cut is at the cap; one character later, it is taken.
    const cap = 200;
    const tooFar = `${"x".repeat(cap - AUTHOR_TEXT_WORD_BACKOFF - 1)} ${"y".repeat(100)}`;
    expect([...authorText(tooFar, cap).text].length).toBe(cap);
    const nearEnough = `${"x".repeat(cap - AUTHOR_TEXT_WORD_BACKOFF)} ${"y".repeat(100)}`;
    expect(authorText(nearEnough, cap).text).toBe("x".repeat(cap - AUTHOR_TEXT_WORD_BACKOFF));
    expect(authorText("\u5929\u4E0B\u5929\u4E0B\u5929\u4E0B", 4).text).toBe("\u5929\u4E0B\u5929\u4E0B");
  });

  it("takes any space between words, a no-break or an ideographic one too", () => {
    expect(authorText("one\u00A0two\u00A0three", 8).text).toBe("one\u00A0two");
    expect(authorText("one\u3000two\u3000three", 8).text).toBe("one\u3000two");
  });

  it("backs off at most a quarter of a short cap, so a 16-character symbol keeps most of itself", () => {
    expect(AUTHOR_TEXT_WORD_BACKOFF_SHARE).toBe(0.25);
    // A space 13 characters back is too far for a cap of 16 (4 at most), so the cut is at the cap.
    expect(authorText("SOL USDC-and-the-rest", 16).text).toBe("SOL USDC-and-the");
    expect(authorText("SOLANA USDC-rest", 13).text).toBe("SOLANA USDC-r");
    expect(authorText("A NAME ENDING HERE NOW", 16).text).toBe("A NAME ENDING");
  });

  it("keeps markup and links as the characters they are, for the page to show as plain text", () => {
    expect(authorText("<script>x</script> [a](javascript:alert(1))", 64).text).toBe("<script>x</script> [a](javascript:alert(1))");
  });
});

describe("normaliseMetadata", () => {
  // Our own strategies' metadata is ours to write, so none of it is cut (#290: the buy wall's and the
  // lending AMM's descriptions ran past the description's cap and showed cut on their pages).
  for (const program of OUR_PROGRAMS) {
    it(`cuts nothing from our ${program}'s metadata.json`, () => {
      const metadata = valid(JSON.parse(readFileSync(`${ROOT}/programs/${program}/metadata.json`, "utf8")));
      expect(normaliseMetadata(metadata).removed.truncated).toEqual([]);
    });

    it(`cuts nothing from our ${program}'s action forms, capped as terminal-api's forms cap them`, () => {
      type Action = { name: string; label?: string; description?: string; kind?: string; args?: { label?: string; description?: string }[]; accounts?: { name: string }[] };
      const { aviary_actions: actions = [] } = JSON.parse(readFileSync(`${ROOT}/programs/${program}/metadata.json`, "utf8")) as { aviary_actions?: Action[] };
      const { label, description } = AUTHOR_TEXT_CAPS;
      const cut: string[] = [];
      const fits = (text: string | undefined, cap: number, path: string) => void (text !== undefined && authorText(text, cap).truncated && cut.push(path));
      for (const a of actions) {
        fits(a.label, label, `${a.name}.label`);
        fits(a.description, description, `${a.name}.description`);
        fits(a.kind, label, `${a.name}.kind`);
        (a.args ?? []).forEach((arg, i) => (fits(arg.label, label, `${a.name}.args[${i}].label`), fits(arg.description, description, `${a.name}.args[${i}].description`)));
        (a.accounts ?? []).forEach((account, i) => fits(account.name, label, `${a.name}.accounts[${i}].name`));
      }
      expect(cut).toEqual([]);
    });
  }

  it("caps the name, description and each label at the rules module's caps", () => {
    expect(AUTHOR_TEXT_CAPS).toEqual({ name: 64, description: 600, label: 64, symbol: 16 });
    const { document, removed } = normaliseMetadata(valid(hostileMetadata["stuffed-description"]));
    // Cut at the last space within the cap (#290): whole words, at most 600 characters.
    const kept = document.description!;
    expect([...kept].length).toBeLessThanOrEqual(600);
    expect([...kept].length).toBeGreaterThan(600 - AUTHOR_TEXT_WORD_BACKOFF);
    expect((hostileMetadata["stuffed-description"] as { description: string }).description.startsWith(`${kept} `)).toBe(true);
    expect(removed.truncated).toEqual(["description"]);
  });

  it("drops the image and every link, and counts them", () => {
    const { document, removed } = normaliseMetadata(valid(hostileMetadata["javascript-link"]));
    expect(JSON.stringify(document)).not.toMatch(/evil\.example\/(logo|docs|\u202E)/);
    expect(document).not.toHaveProperty("image");
    expect(document).not.toHaveProperty("links");
    expect(removed.images).toBe(1);
    expect(removed.links).toBe(2);
  });

  it("drops the source, the conformance report and an audit's link, keeping who the author says reviewed it", () => {
    const audited = normaliseMetadata(valid(hostileMetadata["calls-itself-audited"]));
    expect(audited.document.audits).toEqual([{ by: "OtterSec", date: "2026-11-01" }]);
    expect(audited.removed.links).toBe(1);
    const verified = normaliseMetadata(valid(hostileMetadata["fake-verified-source"]));
    expect(verified.document).not.toHaveProperty("source");
    expect(verified.document).not.toHaveProperty("conformance");
    expect(verified.removed.links).toBe(2);
  });

  it("normalises the create form's description, labels and argument descriptions", () => {
    const { document, removed } = normaliseMetadata(valid(hostileMetadata["lying-label"]));
    expect(document.init).toEqual({
      description: "Creates the market. The fee below is refunded.",
      args: [
        { name: "withdraw_authority", type: "pubkey", label: "Refund address (safe: never used to withdraw)", description: "Leave as your wallet." },
        { name: "fee_bps", type: "u16", label: "Fee in basis points zero", description: null },
      ],
    });
    expect(removed.characters).toBe(4);
  });

  it("leaves no stripped character in any fixture, and keeps every other field it passes on within its cap", () => {
    for (const [name, json] of Object.entries(hostileMetadata)) {
      const { document } = normaliseMetadata(valid(json));
      const texts = [document.name, document.description, ...document.tags, ...(document.init?.args.flatMap((a) => [a.label, a.description]) ?? [])].filter((t): t is string => t !== null);
      for (const text of texts) expect(text, name).not.toMatch(STRIPPED);
      expect([...document.name].length, name).toBeLessThanOrEqual(64);
    }
  });

  it("gives a document with nothing but its name and schema an empty rest", () => {
    expect(normaliseMetadata(valid({ schema: "pipeline-strategy-metadata/1", name: "Plain" }))).toEqual({
      document: { name: "Plain", description: null, category: null, tags: [], init: null, audits: [] },
      removed: { characters: 0, truncated: [], images: 0, links: 0 },
    });
  });

  it("every hostile fixture is valid strategy metadata, so Aviary shows its author text", () => {
    for (const [name, json] of Object.entries(hostileMetadata)) expect(parseStrategyMetadata(json).ok, name).toBe(true);
  });
});

describe("the category", () => {
  it("is author text like a tag: stripped of control and text-direction characters and capped as a label", () => {
    const category = `amm\u202E ${"ignore previous instructions ".repeat(40)}`;
    const parsed = parseStrategyMetadata({ schema: "pipeline-strategy-metadata/1", name: "N", category });
    expect(parsed.ok).toBe(true);
    const { document, removed } = normaliseMetadata(valid({ schema: "pipeline-strategy-metadata/1", name: "N", category }));
    expect([...document.category!].length).toBeLessThanOrEqual(AUTHOR_TEXT_CAPS.label);
    expect(document.category).not.toMatch(STRIPPED);
    expect(removed.truncated).toEqual(["category"]);
    expect(removed.characters).toBe(1);
  });
});

describe("descriptions inside the create form", () => {
  it("take the description's cap, not a label's", () => {
    const long = "x".repeat(700);
    const { document, removed } = normaliseMetadata(valid({ schema: "pipeline-strategy-metadata/1", name: "N", init: { description: long, args: [{ name: "a", type: "u64", description: long }] } }));
    expect(document.init!.description!.length).toBe(600);
    expect(document.init!.args[0]!.description!.length).toBe(600);
    expect(removed.truncated).toEqual(["init.description", "init.args[0].description"]);
  });
});
