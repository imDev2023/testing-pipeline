// The bot's fixed replies (docs/spec/pipescope-telegram.md, Commands and "Safety against impersonation";
// PIPESCOPE-58, PIPESCOPE-61): every word here is the bot's own, built by the one message builder.
import type { CommandName } from "./commands";
import { message, type Message } from "./message";

/** The commands this build answers, each with the line Telegram's command menu and /help show; the rest of the spec's come with their tickets. */
export const ANSWERED: { name: CommandName; description: string }[] = [
  { name: "start", description: "What this bot is and what it never does" },
  { name: "help", description: "The commands, and what this bot never does" },
  { name: "stop", description: "Delete everything this bot stores about this chat" },
];

/** The safety lines /start and /help both carry (PIPESCOPE-61). */
const SAFETY = [
  "This bot never asks for a private key, a seed phrase or a wallet address.",
  "It never holds funds, and it never messages first.",
  "It holds no key and signs nothing: a trade is signed in your own wallet, on Aviary's own site.",
];

export function replies(origin: string) {
  const intro = (opening: string) => {
    const m = message(origin).text(opening).line().line();
    for (const line of SAFETY) m.text(line).line();
    m.line().text("Commands:").line();
    for (const c of ANSWERED) m.command(c.name).text(` - ${c.description}`).line();
    return m.line().text("Devnet only.").button("Open Aviary", "/");
  };
  const pointer = (words: string) => message(origin).text(words).text(" Send ").command("help").text(" for what it answers.").build();

  return {
    start: (): Message => intro("Aviary on Telegram: facts and Canary results for Pipeline's markets and strategies, on devnet.").build(),
    help: (): Message => intro("What Aviary's bot answers.").build(),
    stopped: (): Message => message(origin).text("Deleted everything this bot stored about this chat. It sends nothing here unless asked.").build(),
    notYet: (): Message => pointer("This command is not built yet on Aviary's devnet bot."),
    /** A private chat's text that is not a command, which the spec treats as a search (#132). */
    searchNotYet: (): Message => pointer("Search is not built yet on Aviary's devnet bot."),
    adminsOnly: (): Message => pointer("In a group, only its admins can change what the bot keeps for it."),
    unknown: (): Message => pointer("This bot has no such command."),
  };
}
