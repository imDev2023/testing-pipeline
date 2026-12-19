import { describe, expect, it } from "vitest";
import { ANSWERED, COMMANDS, findTappable, replies, type Message } from "../src/index";

// The bot's fixed replies (docs/spec/pipescope-telegram.md, Commands and "Safety against impersonation";
// PIPESCOPE-58, PIPESCOPE-61).
const ORIGIN = "https://terminal-web-devnet.rc-labs.workers.dev";
const r = replies(ORIGIN);
const commandsIn = (m: Message) => m.entities.filter((e) => e.type === "bot_command").map((e) => m.text.slice(e.offset, e.offset + e.length));

describe("the bot's replies", () => {
  it.each([
    ["start", r.start()],
    ["help", r.help()],
  ])("/%s says what the bot never does, lists the commands it answers and links Aviary", (_, m) => {
    expect(m.text).toContain("never asks for a private key, a seed phrase or a wallet address");
    expect(m.text).toContain("never holds funds");
    expect(m.text).toContain("never messages first");
    expect(m.text).toContain("Devnet");
    expect(commandsIn(m)).toEqual(ANSWERED.map((c) => `/${c.name}`));
    expect(m.reply_markup).toEqual({ inline_keyboard: [[{ text: "Open Aviary", url: `${ORIGIN}/` }]] });
  });

  it("answers every command of the spec: the lookups (#132), /alerts (#133) and the watch list (#134) besides /start, /help and /stop", () => {
    expect(ANSWERED.map((c) => c.name)).toEqual(["start", "help", "market", "strategy", "search", "new", "buy", "sell", "watch", "unwatch", "watching", "alerts", "fees", "stop"]);
    expect([...COMMANDS].sort()).toEqual(ANSWERED.map((c) => c.name).sort());
  });

  it("lists each command with a hyphen before its line", () => {
    expect(r.help().text).toContain("/stop - Delete everything this bot stores about this chat");
  });

  it("names the command a usage line is for with its own entity", () => {
    const m = r.usage("market", "with a market's address, or a token's name or symbol");
    expect(m.text).toBe("Send /market with a market's address, or a token's name or symbol.");
    expect(commandsIn(m)).toEqual(["/market"]);
  });

  it("/stop says the chat's data is gone", () => {
    expect(r.stopped().text).toMatch(/^Deleted everything this bot stored about this chat/);
  });

  it("names the commands only a group's admins may send, and unknown ones, pointing to /help", () => {
    for (const m of [r.adminsOnly(), r.unknown(), r.notFound("market"), r.notFound("match"), r.gone(), r.tooLong(100)]) expect(commandsIn(m)).toEqual(["/help"]);
  });

  it("holds nothing tappable that the bot did not set itself", () => {
    for (const m of [
      r.start(),
      r.help(),
      r.stopped(),
      r.adminsOnly(),
      r.unknown(),
      r.usage("buy", "with a market's address and an amount, such as 0.5"),
      r.notFound("strategy"),
      r.gone(),
      r.tooLong(100),
      r.badAmount("That token has 6 decimal places."),
      r.noBuySell(),
      r.cannotTrade(),
      r.limited(20),
      r.busy(),
    ]) {
      const outside = m.entities.reduceRight((text, e) => text.slice(0, e.offset) + " ".repeat(e.length) + text.slice(e.offset + e.length), m.text);
      expect(findTappable(outside)).toEqual([]);
    }
  });
});
