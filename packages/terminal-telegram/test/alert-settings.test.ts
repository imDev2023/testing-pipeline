import { describe, expect, it } from "vitest";
import { alertSettingsReply, alertsRefusal, applyAlertsChange, findTappable, NEW_CHAT_ALERTS, parseAlerts, type ChatAlerts } from "../src/index";

// /alerts (docs/spec/pipescope-telegram.md, "A chat's own alerts", "Private chats and groups"; PIPESCOPE-57;
// #133): what it reads from its arguments, and the reply naming the chat's settings and how to change them.
// Every change sets a value, never toggles one, since Telegram can deliver the same update twice.
const ORIGIN = "https://terminal-web-devnet.rc-labs.workers.dev";
const FLAGS = ["upgradeable", "frozen", "token-2022", "mint-authority", "freeze-authority", "paused"];

describe("/alerts arguments", () => {
  it("shows the settings with nothing after it", () => {
    expect(parseAlerts("", FLAGS)).toEqual({ kind: "show" });
  });

  it("turns each kind on or off, or both at once", () => {
    expect(parseAlerts("strategies on", FLAGS)).toEqual({ kind: "set", change: { newStrategies: true } });
    expect(parseAlerts("markets off", FLAGS)).toEqual({ kind: "set", change: { newMarkets: false } });
    expect(parseAlerts("ON", FLAGS)).toEqual({ kind: "set", change: { newStrategies: true, newMarkets: true } });
    expect(parseAlerts("off", FLAGS)).toEqual({ kind: "set", change: { newStrategies: false, newMarkets: false } });
  });

  it("sets the minimum SOL liquidity in SOL, kept in lamports, or takes it off", () => {
    expect(parseAlerts("liquidity 2.5", FLAGS)).toEqual({ kind: "set", change: { minSolLiquidity: "2500000000" } });
    expect(parseAlerts("liquidity 0.000000001", FLAGS)).toEqual({ kind: "set", change: { minSolLiquidity: "1" } });
    expect(parseAlerts("liquidity off", FLAGS)).toEqual({ kind: "set", change: { minSolLiquidity: null } });
    expect(parseAlerts("liquidity 0.0000000001", FLAGS)).toEqual({ kind: "bad", reason: "SOL has 9 decimal places." });
    expect(parseAlerts("liquidity 0", FLAGS)).toMatchObject({ kind: "bad" });
    expect(parseAlerts("liquidity lots", FLAGS)).toMatchObject({ kind: "bad" });
    expect(parseAlerts("liquidity", FLAGS)).toMatchObject({ kind: "bad" });
  });

  it("hides markets by Pipeline's trust flags, by their own names, or hides none", () => {
    expect(parseAlerts("hide mint-authority freeze-authority", FLAGS)).toEqual({ kind: "set", change: { hideFlags: ["mint-authority", "freeze-authority"] } });
    // In Pipeline's own order, each once, with commas too.
    expect(parseAlerts("hide freeze-authority,MINT-AUTHORITY, freeze-authority", FLAGS)).toEqual({ kind: "set", change: { hideFlags: ["mint-authority", "freeze-authority"] } });
    expect(parseAlerts("hide none", FLAGS)).toEqual({ kind: "set", change: { hideFlags: [] } });
    expect(parseAlerts("hide", FLAGS)).toMatchObject({ kind: "bad" });
    expect(parseAlerts("hide rugpull", FLAGS)).toEqual({ kind: "bad", reason: "Pipeline has no trust flag named rugpull. Its flags are upgradeable, frozen, token-2022, mint-authority, freeze-authority and paused." });
  });

  it("takes no name an object inherits for on or off (constructor, toString, valueOf)", () => {
    for (const args of ["constructor", "tostring", "valueof", "strategies constructor", "markets valueof", "__proto__"]) expect(parseAlerts(args, FLAGS).kind, args).toBe("bad");
  });

  it("says what it takes for anything else", () => {
    expect(parseAlerts("strategies maybe", FLAGS)).toMatchObject({ kind: "bad" });
    expect(parseAlerts("everything", FLAGS)).toMatchObject({ kind: "bad" });
  });

  it("names no flag a chat could not type back: a long hostile argument is not echoed", () => {
    const bad = parseAlerts(`hide ${"x".repeat(500)}.example.com`, FLAGS);
    expect(bad.kind).toBe("bad");
    if (bad.kind === "bad") expect(bad.reason).not.toContain("example.com");
  });
});

describe("applying a change", () => {
  it("sets the values named and keeps the rest", () => {
    const now: ChatAlerts = { newStrategies: true, newMarkets: false, filters: { minSolLiquidity: "5", hideFlags: ["paused"] } };
    expect(applyAlertsChange(now, { newMarkets: true })).toEqual({ ...now, newMarkets: true });
    expect(applyAlertsChange(now, { minSolLiquidity: null })).toEqual({ ...now, filters: { minSolLiquidity: null, hideFlags: ["paused"] } });
    expect(applyAlertsChange(now, { hideFlags: [] })).toEqual({ ...now, filters: { minSolLiquidity: "5", hideFlags: [] } });
    // Applying the same change twice leaves the same settings.
    expect(applyAlertsChange(applyAlertsChange(now, { newMarkets: true }), { newMarkets: true })).toEqual({ ...now, newMarkets: true });
  });
});

describe("the settings reply", () => {
  it("names each setting, the commands that change them, and that only admins change a group's", () => {
    const m = alertSettingsReply(ORIGIN, { newStrategies: true, newMarkets: true, filters: { minSolLiquidity: "2500000000", hideFlags: ["mint-authority", "freeze-authority"] } }, { group: true });
    expect(m.text).toMatchInlineSnapshot(`
      "Alerts in this chat:
      New strategies: on.
      New markets: on.
      Filters for new markets:
      Minimum SOL liquidity: 2.5 SOL.
      Hidden trust flags: mint-authority, freeze-authority.

      To change them:
      /alerts strategies on or off
      /alerts markets on or off
      /alerts on or off, for both
      /alerts liquidity 2.5, in SOL, or off
      /alerts hide mint-authority freeze-authority, any of Pipeline's trust flags, or none

      In a group only its admins can change them. The channel carries every new strategy, new market and upgrade, unfiltered.

      Devnet."
    `);
    // Each command is set as one, and nothing else in it is tappable.
    expect(m.entities.filter((e) => e.type === "bot_command").map((e) => m.text.slice(e.offset, e.offset + e.length))).toEqual(Array(5).fill("/alerts"));
    const bare = m.entities.reduce((t, e) => t.slice(0, e.offset) + " ".repeat(e.length) + t.slice(e.offset + e.length), m.text);
    expect(findTappable(bare)).toEqual([]);
  });

  it("says a new chat has everything off, and a private chat leaves out the admins' line", () => {
    const m = alertSettingsReply(ORIGIN, NEW_CHAT_ALERTS, { group: false });
    expect(m.text).toContain("New strategies: off.\nNew markets: off.\nFilters for new markets:\nMinimum SOL liquidity: none.\nHidden trust flags: none.");
    expect(m.text).not.toContain("admins");
  });

  it("opens with what changed when a change was made", () => {
    const m = alertSettingsReply(ORIGIN, { ...NEW_CHAT_ALERTS, newMarkets: true }, { group: false, changed: true });
    expect(m.text.startsWith("Saved. Alerts in this chat:\nNew strategies: off.\nNew markets: on.")).toBe(true);
  });
});

describe("a refusal", () => {
  it("sets each /alerts it names as the command, so Telegram finds nothing else tappable", () => {
    const bad = parseAlerts("markets maybe", FLAGS);
    if (bad.kind !== "bad") throw new Error("expected a refusal");
    const m = alertsRefusal(ORIGIN, bad.reason);
    expect(m.text).toBe("Send /alerts markets on, or /alerts markets off.");
    expect(m.entities).toEqual([
      { type: "bot_command", offset: 5, length: 7 },
      { type: "bot_command", offset: 28, length: 7 },
    ]);
  });
});
