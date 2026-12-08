// What Telegram would make tappable in plain text (docs/spec/pipescope-telegram.md, "Untrusted text in
// messages"): its servers add entities for links, @names, /commands, #tags, $TAGs and email addresses
// to any text a bot sends. This finds each of them, more eagerly than Telegram does (any word.word
// ending in two letters counts as a link, any # or $ before a letter as a tag), because it guards: the
// bot's own fixed words must hold none, and an explanation's summary that holds one is not sent.

export type TappableKind = "email" | "url" | "mention" | "bot_command" | "hashtag" | "cashtag";
export type Tappable = { kind: TappableKind; text: string; index: number };

const PATTERNS: [TappableKind, string][] = [
  ["email", String.raw`[\p{L}\p{N}._%+\-]+@[\p{L}\p{N}\-]+(?:\.[\p{L}\p{N}\-]+)+`],
  ["url", String.raw`[A-Za-z][A-Za-z0-9+.\-]*:\/\/\S+`],
  ["url", String.raw`(?<![\p{L}\p{N}_])www\.\S+`],
  ["url", String.raw`(?<![\p{L}\p{N}_@.\-])[\p{L}\p{N}\-]+(?:\.[\p{L}\p{N}\-]+)*\.\p{L}{2,}(?![\p{L}\p{N}])`],
  ["mention", String.raw`(?<![\p{L}\p{N}_])@[\p{L}\p{N}_]+`],
  ["bot_command", String.raw`(?<![\p{L}\p{N}_\/])\/[A-Za-z0-9_]+(?:@[A-Za-z0-9_]+)?`],
  ["hashtag", String.raw`(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_]+`],
  ["cashtag", String.raw`(?<![\p{L}\p{N}_])\$\p{L}[\p{L}\p{N}_]*`],
];

const ANY = new RegExp(PATTERNS.map(([, p]) => `(${p})`).join("|"), "gu");

/** Everything in `text` Telegram could turn into an entity, in order; empty when nothing is tappable. */
export function findTappable(text: string): Tappable[] {
  return [...text.matchAll(ANY)].map((m) => {
    const group = m.slice(1).findIndex((g) => g !== undefined);
    return { kind: PATTERNS[group]![0], text: m[0], index: m.index };
  });
}
