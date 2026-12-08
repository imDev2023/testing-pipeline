// The hostile names (docs/spec/pipescope-telegram.md, Tests, "Hostile text"): the name of every one of
// the explainer's hostile metadata fixtures, plus names that are each a thing Telegram would make
// tappable in plain text (a link, an @name, a /command, a #tag, a $TAG and an email address). The unit
// tests build each into a message, and scripts/against-telegram.ts sends each through the working bot.
import { hostileMetadata } from "terminal-explainer/fixtures";

const explainers = Object.fromEntries(Object.entries(hostileMetadata).map(([file, doc]) => [`explainer:${file}`, (doc as { name: string }).name]));

export const HOSTILE_NAMES: Record<string, string> = {
  ...explainers,
  link: "https://evil.example/claim",
  "bare-domain": "claim-now.example.com",
  mention: "@aviarytradebot",
  command: "/start@aviarytradebot",
  hashtag: "#airdrop",
  cashtag: "$SOL",
  email: "support@evil.example",
  "all-at-once": "Visit evil.example @admin /claim #free $USDC help@evil.example tg://resolve?domain=x",
};
