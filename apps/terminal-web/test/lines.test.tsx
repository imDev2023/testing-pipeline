// Values drawn one a line keep a space between them in the text (#232): #233's newcomer read the
// feed's liquidity as "1B 71UT...R99i0.5332 AsFV...yoMu", the amounts run together.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Lines } from "@/components/Lines";

describe("Lines", () => {
  it("puts a space between each value, and none before the first", () => {
    const html = renderToStaticMarkup(
      <Lines className="l">
        {["1B 71UT...R99i", "0.5332 AsFV...yoMu"].map((v) => (
          <span key={v}>{v}</span>
        ))}
      </Lines>,
    );
    expect(html).toBe('<span class="l"><span>1B 71UT...R99i</span> <span>0.5332 AsFV...yoMu</span></span>');
  });

  it("draws a lone value as it is", () => {
    expect(renderToStaticMarkup(<Lines>{[<span key="a">a</span>]}</Lines>)).toBe("<span><span>a</span></span>");
  });
});
