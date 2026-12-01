import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { formatAge, formatAmount, formatChangePercent, formatChoices, formatPer, formatPeriod, formatDate, formatDay, formatInteger, formatPercentPpm, formatPercentRange, formatPrice, formatTokenAmount, priceInFull, shortAddress } from "../src/format";

// The examples are the screens' own (docs/spec/pipescope-screens.md, "On every page").
describe("addresses", () => {
  it("are shown as their first four and last four characters", () => {
    expect(shortAddress("6efYq3Jt7k2bQxW9pLm4nR8sV1uZcA5dHgE2oTiwdnYp")).toBe("6efY...dnYp");
  });
});

describe("amounts", () => {
  it("are written to four significant figures", () => {
    expect(formatAmount(1234.5678)).toBe("1,235");
    expect(formatAmount(0.012345)).toBe("0.01235");
    expect(formatAmount(12.5)).toBe("12.5");
    expect(formatAmount(0)).toBe("0");
  });

  it("use M for millions and B for billions", () => {
    expect(formatAmount(1_234_567)).toBe("1.235M");
    expect(formatAmount(2_500_000_000)).toBe("2.5B");
    expect(formatAmount(999_950)).toBe("1M");
    expect(formatAmount(999_949_999)).toBe("999.9M");
  });

  it("match the cases Canary's sentences are tested against, so its numbers read as the site's (crates/canary/tests/words.rs, #244)", () => {
    const cases = JSON.parse(readFileSync(`${import.meta.dirname}/fixtures/token-amounts.json`, "utf8")) as { units: string; decimals: number; words: string }[];
    for (const { units, decimals, words } of cases) expect(formatTokenAmount(BigInt(units), decimals), `${units} at ${decimals} decimals`).toBe(words);
  });

  it("are read from a token's base units and decimals", () => {
    expect(formatTokenAmount(99_255_583n, 9)).toBe("0.09926");
    expect(formatTokenAmount(1_000_000_000_000_000n, 6)).toBe("1B");
  });
});

describe("counts", () => {
  it("such as slots are whole numbers with their thousands grouped", () => {
    expect(formatInteger(520_629_097)).toBe("520,629,097");
  });
});

describe("prices", () => {
  it("below 0.0001 count their zeros in a subscript", () => {
    expect(formatPrice(0.00000002307)).toBe("0.0₇2307");
    expect(formatPrice(0.00009999)).toBe("0.0₄9999");
  });

  it("from 0.0001 up are written like amounts, to four significant figures", () => {
    expect(formatPrice(0.0123456)).toBe("0.01235");
    expect(formatPrice(1234.5)).toBe("1,235");
    expect(formatPrice(25_550_000)).toBe("25.55M");
  });

  it("always keep four significant figures, trailing zeros too, so prices side by side line up (#289: '0.0₅911' beside '0.0₅9084')", () => {
    expect(formatPrice(0.00000911)).toBe("0.0₅9110");
    expect(formatPrice(0.0000091)).toBe("0.0₅9100");
    expect(formatPrice(0.000009)).toBe("0.0₅9000");
    expect(formatPrice(0.000000000000123)).toBe("0.0₁₂1230");
    expect(formatPrice(0.0001)).toBe("0.0001000");
    expect(formatPrice(0.000099996)).toBe("0.0001000");
    expect(formatPrice(0.25)).toBe("0.2500");
    expect(formatPrice(1.5)).toBe("1.500");
    expect(formatPrice(1000)).toBe("1,000");
    expect(formatPrice(25_000_000)).toBe("25.00M");
    expect(formatPrice(3_000_000_000)).toBe("3.000B");
  });

  it("write zero as 0", () => {
    expect(formatPrice(0)).toBe("0");
  });
});

describe("a price written with a subscript, in full", () => {
  it("writes out every zero the subscript counts, for a reader who has not met the notation", () => {
    expect(priceInFull(0.000009006)).toBe("0.000009006");
    expect(priceInFull(0.00000002307)).toBe("0.00000002307");
    expect(priceInFull(0.000000000000123)).toBe("0.0000000000001230");
    expect(priceInFull(0.00000911)).toBe("0.000009110");
  });

  it("is nothing for a price already written in full", () => {
    expect(priceInFull(0.0001)).toBeNull();
    expect(priceInFull(0.0123456)).toBeNull();
    expect(priceInFull(0)).toBeNull();
  });
});

describe("dates", () => {
  it("are in UTC, as the screens write them", () => {
    expect(formatDate(new Date("2026-11-10T04:54:31Z"))).toBe("10 Nov 2026, 04:54 UTC");
    expect(formatDate(new Date("2026-01-02T23:05:00Z"))).toBe("2 Jan 2026, 23:05 UTC");
  });

  it("can be a day alone", () => {
    expect(formatDay("2026-11-22")).toBe("22 Nov 2026");
  });

  it("show an age in lists", () => {
    const now = new Date("2026-11-12T05:00:00Z");
    expect(formatAge(new Date("2026-11-10T04:54:00Z"), now)).toBe("2d ago");
    expect(formatAge(new Date("2026-11-12T02:00:00Z"), now)).toBe("3h ago");
    expect(formatAge(new Date("2026-11-12T04:56:00Z"), now)).toBe("4m ago");
    expect(formatAge(new Date("2026-11-12T04:59:48Z"), now)).toBe("12s ago");
    expect(formatAge(new Date("2026-11-12T05:00:03Z"), now)).toBe("just now");
  });
});

describe("Canary's returns", () => {
  it("are written to one decimal place rounded down, as Canary's own sentences write them, so none reads more than it measured (#244)", () => {
    expect(formatPercentPpm(972_960)).toBe("97.2%");
    expect(formatPercentPpm(949_999)).toBe("94.9%");
    expect(formatPercentPpm(1_000_000)).toBe("100.0%");
    expect(formatPercentPpm(0)).toBe("0.0%");
  });

  it("read as one value when both ends of a range are written alike, even from different shares (#244)", () => {
    expect(formatPercentRange(972_100, 972_960)).toBe("97.2%");
    expect(formatPercentRange(916_807, 916_807)).toBe("91.6%");
  });

  it("read low to high when the ends of a range differ", () => {
    expect(formatPercentRange(972_960, 973_040)).toBe("97.2% to 97.3%");
    expect(formatPercentRange(916_807, 989_000)).toBe("91.6% to 98.9%");
  });
});

describe("a 24 hour change (#262)", () => {
  it("is signed with an ASCII sign, to one decimal place, grouped by thousands past a thousand percent", () => {
    expect(formatChangePercent("25")).toBe("+25.0%");
    expect(formatChangePercent("-50")).toBe("-50.0%");
    expect(formatChangePercent("3.33333")).toBe("+3.3%");
    expect(formatChangePercent("0")).toBe("0.0%");
    expect(formatChangePercent("-0.04")).toBe("0.0%");
    expect(formatChangePercent("0.03")).toBe("0.0%");
    expect(formatChangePercent("123456.7")).toBe("+123,457%");
  });
});

describe("periods and rates, as the public API page writes them (#276)", () => {
  it("writes whole hours, whole minutes, and seconds for anything else", () => {
    expect(formatPeriod(3600)).toBe("1 hour");
    expect(formatPeriod(2 * 3600)).toBe("2 hours");
    expect(formatPeriod(60)).toBe("1 minute");
    expect(formatPeriod(30 * 60)).toBe("30 minutes");
    expect(formatPeriod(90)).toBe("90 seconds");
    expect(formatPeriod(30)).toBe("30 seconds");
    expect(formatPeriod(1)).toBe("1 second");
  });

  it("writes a rate's period as a reader says it", () => {
    expect(formatPer(60)).toBe("a minute");
    expect(formatPer(3600)).toBe("an hour");
    expect(formatPer(10)).toBe("every 10 seconds");
    expect(formatPer(300)).toBe("every 5 minutes");
  });

  it("lists choices with an or before the last", () => {
    expect(formatChoices(["a"])).toBe("a");
    expect(formatChoices(["a", "b"])).toBe("a or b");
    expect(formatChoices(["a", "b", "c"])).toBe("a, b or c");
  });
});
