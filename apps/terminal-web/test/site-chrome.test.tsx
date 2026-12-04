// What every page wears at its top and its foot (docs/spec/pipescope-screens.md, "On every page";
// #295): the credit to Aviary's builder, a link to their X profile that opens in a new tab
// (PIPESCOPE-265), and a footer without the "Who is speaking" legend, which the styles themselves
// no longer need (PIPESCOPE-65, changed 2026-12-01).
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BUILT_BY } from "@/brand";
import { BuiltBy } from "@/components/BuiltBy";
import { SiteFooter } from "@/components/SiteFooter";

describe("the credit", () => {
  // The owner's exact handle and profile (#295), pinned here on purpose; every other check reads BUILT_BY.
  it("names the owner's X handle and profile, in one named value", () => {
    expect(BUILT_BY).toEqual({ handle: "@Rare_Conviction", url: "https://x.com/Rare_Conviction" });
  });

  it("is one link saying who built Aviary, opening their profile in a new tab with no handle back to the page", () => {
    const html = renderToStaticMarkup(<BuiltBy />);
    const links = [...html.matchAll(/<a\b([^>]*)>(.*?)<\/a>/g)];
    expect(links).toHaveLength(1);
    const [, attributes, text] = links[0]!;
    expect(attributes).toContain(`href="${BUILT_BY.url}"`);
    expect(attributes).toContain('target="_blank"');
    expect(attributes).toMatch(/rel="([^"]* )?noopener( [^"]*)?"/);
    expect(text!.replace(/<[^>]+>/g, "")).toBe(`Built by ${BUILT_BY.handle}`);
  });
});

describe("the footer", () => {
  const html = renderToStaticMarkup(<SiteFooter theme="device" telegram={{ bot: null, channel: null }} />);

  it("carries no legend of who is speaking", () => {
    for (const gone of ["Who is speaking", "who-is-speaking", "Plain text was read", "Text set like this", "Text like this was written"]) expect(html).not.toContain(gone);
  });

  it("keeps the devnet promise, the links and the theme control", () => {
    expect(html).toContain("Devnet only. Aviary never holds your keys");
    for (const name of ["Fees", "Devnet help", "Keeper", "API"]) expect(html).toContain(`>${name}</a>`);
    expect(html.match(/type="radio"/g)).toHaveLength(3);
  });
});
