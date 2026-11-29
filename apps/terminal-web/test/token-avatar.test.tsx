// A token's avatar (#263, the approved mock-up's head and trade box): its image from Aviary's copy,
// Aviary's mark for the mints Aviary names, or else two characters on a ground chosen from the mint.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { avatarOf, TokenAvatar } from "@/components/TokenAvatar";

const MINT = "4KA1vmioSNTyGu2fsH1vaUQDMa3cC5jYDdGaRLUcHJdo";
const OTHER = "9QyvxvMQQcDhRJG8qbrSL7KaXtfoMnfX37ny6XFRL3Eg";

describe("a token's avatar", () => {
  it("is the token's image when Aviary keeps one", () => {
    const hash = "a".repeat(64);
    expect(renderToStaticMarkup(<TokenAvatar mint={MINT} symbol={null} token={{ symbol: "IMG", name: null, image: hash }} />)).toContain(`/images/${hash}`);
  });

  it("is Aviary's mark for SOL", () => {
    const html = renderToStaticMarkup(<TokenAvatar mint="So11111111111111111111111111111111111111112" symbol="SOL" token={null} />);
    expect(html).toContain("<svg");
  });

  it("is otherwise the first two characters of the token's symbol, or of its mint, on a ground the mint chooses", () => {
    expect(avatarOf(MINT, null)).toEqual({ initials: "4K", ground: avatarOf(MINT, null).ground });
    expect(avatarOf(MINT, { symbol: "cft", name: null, image: null }).initials).toBe("CF");
    expect(avatarOf(MINT, null).ground).toMatch(/^--avatar-[1-6]$/);
    expect(avatarOf(MINT, null).ground).toBe(avatarOf(MINT, { symbol: "X", name: null, image: null }).ground);
    expect(new Set([MINT, OTHER, "So11111111111111111111111111111111111111112", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"].map((m) => avatarOf(m, null).ground)).size).toBeGreaterThan(1);
  });

  it("is a picture the name beside it already says, so screen readers skip it", () => {
    expect(renderToStaticMarkup(<TokenAvatar mint={MINT} symbol={null} token={null} />)).toContain('aria-hidden="true"');
  });
});
