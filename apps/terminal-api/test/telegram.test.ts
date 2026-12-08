// The official Telegram bot and channel as the API names them (#130; docs/spec/pipescope-telegram.md,
// "One place for every value" and "Name and handles"; PIPESCOPE-84): two vars of terminal-api, empty
// until the handles exist, so the pages link to neither until the API returns one.
import { readFileSync } from "node:fs";
import { parse } from "jsonc-parser";
import { describe, expect, it, vi } from "vitest";
import { TelegramHandles } from "../src/contract";
import { app } from "../src/index";
import { telegramHandles } from "../src/telegram";
import { bindings, executionContext } from "./fakes";

const env = (overrides: Partial<Parameters<typeof bindings>[0]> = {}) => bindings({ databaseUrl: "postgres://unused@127.0.0.1:1/unused", rpcUrl: "http://127.0.0.1:1/", ...overrides });

async function read(e: ReturnType<typeof env>) {
  const { ctx } = executionContext();
  const response = await app.request("/v1/telegram", { headers: { "cf-connecting-ip": "192.0.2.1" } }, e, ctx);
  return { status: response.status, body: await response.json() };
}

describe("GET /v1/telegram (#130)", () => {
  it("names no bot and no channel while the vars are empty, as they are until the handles exist", async () => {
    const { status, body } = await read(env());
    expect(status).toBe(200);
    expect(TelegramHandles.parse(body)).toEqual({ bot: null, channel: null });
  });

  it("names the bot and the channel the vars hold, without the @", async () => {
    const { body } = await read(env({ TELEGRAM_BOT_HANDLE: "@aviarytradebot", TELEGRAM_CHANNEL_HANDLE: "aviarytrade" }));
    expect(body).toEqual({ bot: "aviarytradebot", channel: "aviarytrade" });
  });

  it("names one without the other when only one is set", async () => {
    expect((await read(env({ TELEGRAM_CHANNEL_HANDLE: "aviarytrade" }))).body).toEqual({ bot: null, channel: "aviarytrade" });
  });

  it("names nothing for a value that is not a Telegram handle, so no page links to it, and says so in the log", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      for (const [bot, channel] of [
        ["aviarytrade", "avi"], // a bot's handle ends in "bot"; a handle has five characters at least
        ["https://t.me/aviarytradebot", "@aviary-trade"],
        ["1aviarybot", "aviarytrade_"],
        ["a".repeat(30) + "bot", "aviary trade"],
      ]) {
        expect((await read(env({ TELEGRAM_BOT_HANDLE: bot!, TELEGRAM_CHANNEL_HANDLE: channel! }))).body).toEqual({ bot: null, channel: null });
      }
      expect(logged).toHaveBeenCalledTimes(8);
      // Each wrong value is said once, however often the public route is read.
      await read(env({ TELEGRAM_BOT_HANDLE: "aviarytrade", TELEGRAM_CHANNEL_HANDLE: "avi" }));
      expect(logged).toHaveBeenCalledTimes(8);
    } finally {
      logged.mockRestore();
    }
  });

  it("accepts handles at Telegram's limits: five to 32 letters, digits and underscores, starting with a letter", () => {
    expect(telegramHandles({ TELEGRAM_BOT_HANDLE: "a_bot", TELEGRAM_CHANNEL_HANDLE: "A" + "b".repeat(31) })).toEqual({ bot: "a_bot", channel: "A" + "b".repeat(31) });
    expect(telegramHandles({ TELEGRAM_BOT_HANDLE: " aviaryBot ", TELEGRAM_CHANNEL_HANDLE: "" })).toEqual({ bot: "aviaryBot", channel: null });
  });

  it("keeps both vars empty in wrangler.jsonc, the local run and the deployment alike, until the owner registers the handles", () => {
    type Vars = { TELEGRAM_BOT_HANDLE: string; TELEGRAM_CHANNEL_HANDLE: string };
    const config = parse(readFileSync(`${import.meta.dirname}/../wrangler.jsonc`, "utf8")) as { vars: Vars; env: { devnet: { vars: Vars } } };
    for (const vars of [config.vars, config.env.devnet.vars]) expect(vars).toMatchObject({ TELEGRAM_BOT_HANDLE: "", TELEGRAM_CHANNEL_HANDLE: "" });
  });
});
