// A price as every page writes it (docs/spec/pipescope-screens.md, "On every page"): below 0.0001
// with its zeros counted in a subscript, which a newcomer test (#245) met unexplained, so such a
// price carries its full form for a pointer.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Price, PriceSpelledOut } from "@/components/Price";

describe("a price", () => {
  it("written with a subscript shows its full form on pointing, its text still the one notation", () => {
    expect(renderToStaticMarkup(<Price value={0.000009006} />)).toMatch(/^<span class="[^"]*" title="0\.000009006">0\.0₅9006<\/span>$/);
  });

  it("written in full is plain text", () => {
    expect(renderToStaticMarkup(<Price value={0.0123456} />)).toBe("0.01235");
  });
});

describe("the line under a market's latest price", () => {
  it("writes a subscripted price out in full and says what the subscript counts", () => {
    const text = renderToStaticMarkup(<PriceSpelledOut value={0.000009006} />).replace(/<[^>]+>/g, "");
    expect(text).toBe("That is 0.000009006: the small 5 counts the zeros after the decimal point.");
  });

  it("is not there for a price already written in full", () => {
    expect(renderToStaticMarkup(<PriceSpelledOut value={0.0123456} />)).toBe("");
  });
});
