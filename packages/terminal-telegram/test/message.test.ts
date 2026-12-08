import { describe, expect, it } from "vitest";
import { message } from "../src/index";

const ORIGIN = "https://terminal-web-devnet.rc-labs.workers.dev";
const PROGRAM = "J4sA9oSJcXWbWnU6CtnAW3pHG6Z5XyM6BRw41dQaHcyb";

/** The text an entity covers. */
const covered = (text: string, e: { offset: number; length: number }) => text.slice(e.offset, e.offset + e.length);

describe("the message builder", () => {
  it("puts author text inside a code entity, with the address beside it in another", () => {
    const m = message(ORIGIN).text("Strategy ").author("Sniper Tax", PROGRAM).build();
    expect(m.text).toBe(`Strategy Sniper Tax ${PROGRAM}`);
    expect(m.entities.map((e) => [e.type, covered(m.text, e)])).toEqual([
      ["code", "Sniper Tax"],
      ["code", PROGRAM],
    ]);
    expect(m.link_preview_options).toEqual({ is_disabled: true });
    expect(m).not.toHaveProperty("parse_mode");
  });
});

describe("hostile names", async () => {
  const { HOSTILE_NAMES } = await import("./hostile");
  const { authorText } = await import("terminal-explainer");

  it.each(Object.entries(HOSTILE_NAMES))("%s comes out normalised and wholly inside a code entity", (_, name) => {
    const m = message(ORIGIN).text("Strategy ").author(name, PROGRAM).text(" on devnet.").build();
    const normalised = authorText(name, 64).text;
    expect(m.text).toBe(`Strategy ${normalised} ${PROGRAM} on devnet.`);
    const [first] = m.entities;
    expect(first && covered(m.text, first)).toBe(normalised);
    expect(normalised).not.toMatch(/[\p{Cc}\p{Cf}]/u);
  });
});

describe("the bot's own words", async () => {
  const { HOSTILE_NAMES } = await import("./hostile");
  const { findTappable } = await import("../src/index");

  it.each(Object.entries(HOSTILE_NAMES).filter(([k]) => !k.startsWith("explainer:")))("refuses fixed words holding %s", (_, words) => {
    expect(findTappable(words)).not.toEqual([]);
    expect(() => message(ORIGIN).text(words)).toThrow(/tappable/);
  });

  it.each([
    "Aviary never asks for a private key, a seed phrase or a wallet address.",
    "The Pipeline fee is 0.25% and the Aviary fee 0.5%, e.g. on SOL.",
    "Devnet. A 1/2 split, 3 a.m., 100 SOL and/or USDC: nothing here is tappable.",
  ])("lets plain words through: %s", (words) => {
    expect(findTappable(words)).toEqual([]);
    expect(message(ORIGIN).text(words).build().text).toBe(words);
  });

  it("finds each kind Telegram makes tappable", () => {
    expect(findTappable("see https://a.example, www.b.example and c.example.com").map((t) => t.kind)).toEqual(["url", "url", "url"]);
    expect(findTappable("@name /cmd #tag $TAG a@b.example").map((t) => t.kind)).toEqual(["mention", "bot_command", "hashtag", "cashtag", "email"]);
  });
});

describe("buttons", () => {
  it("are the only links, each to a path on Aviary's own origin, one to a row", () => {
    const m = message(ORIGIN).text("Devnet.").button("Open Aviary", "/").button("Fees", "/fees?x=1").build();
    expect(m.reply_markup).toEqual({
      inline_keyboard: [[{ text: "Open Aviary", url: `${ORIGIN}/` }], [{ text: "Fees", url: `${ORIGIN}/fees?x=1` }]],
    });
  });

  it.each(["https://evil.example/", "//evil.example/x", "javascript:alert(1)", "tg://resolve?domain=x", "http://terminal-web-devnet.rc-labs.workers.dev/"])(
    "refuses one that would leave the origin: %s",
    (path) => {
      expect(() => message(ORIGIN).button("Open", path)).toThrow(/origin/);
    },
  );

  it("refuses an origin that is not https", () => {
    expect(() => message("http://localhost:3000")).toThrow(/https/);
  });

  it("refuses a label holding anything tappable, since labels are the bot's own words", () => {
    expect(() => message(ORIGIN).button("@admin", "/")).toThrow(/tappable/);
  });

  it("leave a message without buttons with no keyboard", () => {
    expect(message(ORIGIN).text("Devnet.").build()).not.toHaveProperty("reply_markup");
  });
});

describe("the rest of a message", () => {
  it("sets an explicit bot_command entity on each command the bot names itself", () => {
    const m = message(ORIGIN).text("Send ").command("stop").text(" to forget this chat.").build();
    expect(m.text).toBe("Send /stop to forget this chat.");
    expect(m.entities).toEqual([{ type: "bot_command", offset: 5, length: 5 }]);
  });

  it("puts a bare address in a code entity, and refuses anything that is not one", () => {
    const m = message(ORIGIN).text("Program ").address(PROGRAM).build();
    expect(m.entities).toEqual([{ type: "code", offset: 8, length: PROGRAM.length }]);
    expect(() => message(ORIGIN).address("evil.example")).toThrow(/address/);
    expect(() => message(ORIGIN).author("Name", "@admin")).toThrow(/address/);
  });

  it("keeps an author text that normalises to nothing out, leaving the address", () => {
    const m = message(ORIGIN).author("‮\u0007", PROGRAM).build();
    expect(m.text).toBe(PROGRAM);
    expect(m.entities).toEqual([{ type: "code", offset: 0, length: PROGRAM.length }]);
  });

  it("ends lines with line(), and drops a last line's break", () => {
    expect(message(ORIGIN).text("One.").line().text("Two.").line().build().text).toBe("One.\nTwo.");
  });

  it("refuses a message Telegram would refuse or trim: empty, over 4,096 characters, or opening with a space", () => {
    expect(() => message(ORIGIN).build()).toThrow(/empty/);
    expect(() => message(ORIGIN).text(" Hi.").build()).toThrow(/space/);
    expect(() => message(ORIGIN).text("a".repeat(4097)).build()).toThrow(/4096/);
    expect(message(ORIGIN).text("a".repeat(4096)).build().text).toHaveLength(4096);
  });
});

describe("the whole message", () => {
  it("refuses fixed words that become tappable only once joined", () => {
    expect(() => message(ORIGIN).text("Visit claim-now").text(".example.com").build()).toThrow(/tappable/);
    expect(() => message(ORIGIN).text("Write to support").text("@evil.example").build()).toThrow(/tappable/);
  });

  it("does not count what sits inside the bot's own entities", () => {
    expect(message(ORIGIN).text("Send").text(" ").command("help").build().text).toBe("Send /help");
  });

  it("hands each built message its own entities, which later calls on the builder never change", () => {
    const b = message(ORIGIN).text("Program ");
    const first = b.build();
    b.address(PROGRAM);
    expect(first.entities).toEqual([]);
  });
});
