// The command parser (docs/spec/pipescope-telegram.md, Commands; PIPESCOPE-58): every command the spec
// names, read from a message's text. In a group a command may name the bot it is for, `/help@bot`, and
// one for another bot is not this bot's.

/** Every command of the spec, built or not; which of them this deployment answers is the bot's own list. */
export const COMMANDS = ["start", "help", "market", "strategy", "search", "new", "buy", "sell", "watch", "unwatch", "watching", "alerts", "fees", "stop"] as const;
export type CommandName = (typeof COMMANDS)[number];

export type Command = { name: CommandName | "unknown"; args: string };

const SHAPE = /^\/([A-Za-z0-9_]{1,32})(?:@([A-Za-z0-9_]{1,64}))?(?:\s+([\s\S]*))?$/;

/** The command `text` opens with, for the bot `username`, or null when it opens with none or names another bot. */
export function parseCommand(text: string, username: string): Command | null {
  const m = SHAPE.exec(text.trim());
  if (!m) return null;
  const [, name, addressee, rest] = m;
  if (addressee && addressee.toLowerCase() !== username.toLowerCase()) return null;
  const lower = name!.toLowerCase();
  const known = (COMMANDS as readonly string[]).includes(lower) ? (lower as CommandName) : "unknown";
  return { name: known, args: (rest ?? "").trim().replace(/\s+/g, " ") };
}
