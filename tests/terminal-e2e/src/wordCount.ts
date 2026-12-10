/**
 * How #308 counts the words a page shows (scripts/count-words.ts): a word is a whitespace-separated
 * token holding at least one letter, so figures, arrows and punctuation alone are tokens, not words.
 */
export const countWords = (text: string): { words: number; tokens: number } => {
  const tokens = text.split(/\s+/).filter(Boolean);
  return { words: tokens.filter((t) => /\p{L}/u.test(t)).length, tokens: tokens.length };
};

/** A count's change from an earlier one, in whole percent, signed. */
export const wordChange = (now: number, was: number): string => {
  if (!was) return "new";
  const percent = Math.round(((now - was) / was) * 100);
  return `${percent < 0 ? "" : "+"}${percent}%`;
};
