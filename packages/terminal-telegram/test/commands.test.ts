import { describe, expect, it } from "vitest";
import { parseCommand } from "../src/index";

// The command parser (docs/spec/pipescope-telegram.md, Commands; PIPESCOPE-58).
const BOT = "aviary_dev_bot";

describe("the command parser", () => {
  it("reads a command and its argument", () => {
    expect(parseCommand("/start", BOT)).toEqual({ name: "start", args: "" });
    expect(parseCommand("/start J4sA9oSJcXWbWnU6CtnAW3pHG6Z5XyM6BRw41dQaHcyb", BOT)).toEqual({ name: "start", args: "J4sA9oSJcXWbWnU6CtnAW3pHG6Z5XyM6BRw41dQaHcyb" });
    expect(parseCommand("/market  sniper   tax ", BOT)).toEqual({ name: "market", args: "sniper tax" });
  });

  it("reads a command addressed to this bot, in any case, and leaves one addressed to another bot", () => {
    expect(parseCommand(`/help@${BOT}`, BOT)).toEqual({ name: "help", args: "" });
    expect(parseCommand("/HELP@Aviary_Dev_Bot", BOT)).toEqual({ name: "help", args: "" });
    expect(parseCommand("/help@other_bot", BOT)).toBeNull();
  });

  it("names a command it does not know as unknown, and anything else as no command", () => {
    expect(parseCommand("/frobnicate", BOT)).toEqual({ name: "unknown", args: "" });
    expect(parseCommand("hello /start", BOT)).toBeNull();
    expect(parseCommand("", BOT)).toBeNull();
    expect(parseCommand("/", BOT)).toBeNull();
  });
});
