// The chart's axes (docs/spec/pipescope-screens.md, Chart; #250): one notation down a price axis, so its
// labels compare at a glance, and a time axis whose day labels say they are days.
import { TickMarkType, type UTCTimestamp } from "lightweight-charts";
import { describe, expect, it } from "vitest";
import { clearOfTag, formatPriceAxis, formatTimeTick } from "@/chartAxes";

const at = (iso: string) => (Date.parse(iso) / 1000) as UTCTimestamp;

describe("the price axis", () => {
  it("writes every label with the same zeros counted, the newcomer test's axis no longer mixing 0.0₄ and 0.0₅", () => {
    // The guide's buy wall market at 15m on 2026-11-29: "0.0₄11", "0.0₄105", "0.0₄1" above "0.0₅95".
    expect(formatPriceAxis([0.000011, 0.0000105, 0.00001, 0.0000095])).toEqual(["0.0₄110", "0.0₄105", "0.0₄100", "0.0₄095"]);
  });

  it("gives every label the same digits after the zeros, the fewest that tell each apart", () => {
    expect(formatPriceAxis([0.0000092, 0.000009, 0.0000088])).toEqual(["0.0₅92", "0.0₅90", "0.0₅88"]);
    expect(formatPriceAxis([0.00000915, 0.0000091, 0.00000905])).toEqual(["0.0₅915", "0.0₅910", "0.0₅905"]);
  });

  it("writes an axis from 0.0001 up plainly, with the same decimal places on every label", () => {
    expect(formatPriceAxis([0.0012, 0.001, 0.0008])).toEqual(["0.0012", "0.0010", "0.0008"]);
    expect(formatPriceAxis([0.00012, 0.0001, 0.00008])).toEqual(["0.00012", "0.00010", "0.00008"]);
    expect(formatPriceAxis([1.5, 1, 0.5])).toEqual(["1.5", "1.0", "0.5"]);
  });

  it("gives labels close together enough places to tell them apart (code review)", () => {
    expect(formatPriceAxis([1.0003, 1.0002, 1.0001])).toEqual(["1.0003", "1.0002", "1.0001"]);
    expect(formatPriceAxis([0.0000090003, 0.0000090002, 0.0000090001])).toEqual(["0.0₅90003", "0.0₅90002", "0.0₅90001"]);
  });

  it("writes zero as 0 and keeps large prices as every page writes them", () => {
    expect(formatPriceAxis([0.00001, 0])).toEqual(["0.0₄1", "0"]);
    expect(formatPriceAxis([2_000_000, 1_000_000])).toEqual(["2M", "1M"]);
    expect(formatPriceAxis([1_500, 1_000])).toEqual(["1,500", "1,000"]);
  });
});

describe("the axis beside the last price's tag", () => {
  // #289: on a phone in dark, the tag "0.0₅9322" was drawn over the label "0.0₄094" a few pixels from it.
  it("leaves out a label the tag would cover, and keeps every other", () => {
    expect(clearOfTag(["0.0₄110", "0.0₄100", "0.0₄094", "0.0₄090"], [10, 60, 104, 130], 110, 16)).toEqual(["0.0₄110", "0.0₄100", "", "0.0₄090"]);
  });

  it("keeps a label just clear of the tag, above or below it", () => {
    expect(clearOfTag(["a", "b"], [84, 136], 110, 16)).toEqual(["a", "b"]);
    expect(clearOfTag(["a", "b"], [95, 125], 110, 16)).toEqual(["", ""]);
  });

  it("keeps every label when there is no tag on the axis, or a label has no place on it", () => {
    expect(clearOfTag(["a", "b"], [10, 20], null, 16)).toEqual(["a", "b"]);
    expect(clearOfTag(["a", "b"], [null, 112], 110, 16)).toEqual(["a", ""]);
  });
});

describe("the time axis", () => {
  it("marks a day's label as a day, with its month, beside times of day in UTC (#250: '20', '28', '01:00')", () => {
    expect(formatTimeTick(at("2026-11-28T00:00:00Z"), TickMarkType.DayOfMonth)).toBe("28 Nov");
    expect(formatTimeTick(at("2026-11-29T01:00:00Z"), TickMarkType.Time)).toBe("01:00");
    expect(formatTimeTick(at("2026-11-29T01:00:30Z"), TickMarkType.TimeWithSeconds)).toBe("01:00:30");
    expect(formatTimeTick(at("2026-12-01T00:00:00Z"), TickMarkType.Month)).toBe("Dec 2026");
    expect(formatTimeTick(at("2027-01-01T00:00:00Z"), TickMarkType.Year)).toBe("2027");
  });
});
