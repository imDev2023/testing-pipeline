// The public API page's example answers (#276): recorded from the hosted deployment by
// scripts/record-api-examples.ts, one for each entry of the API's catalog, each trimmed and still
// accepted by the schema the API checks its own answer against, so no example shows a field the API
// does not send or leaves out one it must.
import { PUBLIC_READS } from "terminal-api/public-reads";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { API_EXAMPLES } from "@/content/apiExamples";
import { PUBLIC_API } from "terminal-api/config";

/** The longest array anywhere in a value. */
const longestArray = (value: unknown): number => {
  if (Array.isArray(value)) return Math.max(value.length, ...value.map(longestArray));
  if (value && typeof value === "object") return Math.max(0, ...Object.values(value).map(longestArray));
  return 0;
};

describe("the API page's example answers", () => {
  it("are recorded for each entry's own example request, and for nothing else", () => {
    // An example moves when its entry does, or when an upgrade recorded in deployments/devnet.json moves the version it names (#440).
    expect(Object.keys(API_EXAMPLES.answers).sort(), "record the examples again: pnpm --filter terminal-api examples:record").toEqual(PUBLIC_READS.map((read) => read.example).sort());
  });

  it("are each accepted by the schema of the answer its route sends, or are an image", () => {
    for (const read of PUBLIC_READS) {
      const example = API_EXAMPLES.answers[read.example]!;
      const answer: { json: z.ZodType } | { image: true } = read.answer;
      if ("json" in answer) {
        expect(example.kind, read.example).toBe("json");
        if (example.kind === "json") expect(() => answer.json.parse(example.body), read.example).not.toThrow();
      } else {
        expect(example.kind, read.example).toBe("image");
        if (example.kind === "image") expect(example.contentType, read.example).toMatch(/^image\//);
      }
    }
  });

  it("are trimmed: no list in one holds more than the page's example items", () => {
    for (const [request, example] of Object.entries(API_EXAMPLES.answers)) {
      if (example.kind === "json") expect(longestArray(example.body), request).toBeLessThanOrEqual(PUBLIC_API.exampleItems);
    }
  });

  it("were recorded from the hosted deployment the page names", () => {
    expect(API_EXAMPLES.from).toBe(PUBLIC_API.url);
  });
});
