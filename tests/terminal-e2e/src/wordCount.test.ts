import assert from "node:assert/strict";
import { test } from "node:test";
import { countWords, wordChange } from "./wordCount.ts";

test("a word holds a letter; figures, arrows and punctuation alone are tokens only", () => {
  assert.deepEqual(countWords("Liquidity\n0.7814 SOL\t▲ +0.50%  24h ·"), { words: 3, tokens: 7 });
});

test("short addresses and decimal-subscript prices with letters count as words", () => {
  assert.deepEqual(countWords("4KA1...HJdo / SOL 0.0₄1258"), { words: 2, tokens: 4 });
});

test("empty and blank text count nothing", () => {
  assert.deepEqual(countWords(""), { words: 0, tokens: 0 });
  assert.deepEqual(countWords(" \n\t "), { words: 0, tokens: 0 });
});

test("a change is printed in whole percent of the earlier count", () => {
  assert.equal(wordChange(600, 900), "-33%");
  assert.equal(wordChange(901, 900), "+0%");
  assert.equal(wordChange(5, 0), "new");
});
