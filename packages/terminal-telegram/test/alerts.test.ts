import { describe, expect, it } from "vitest";
import { alertRecipients, NEW_CHAT_ALERTS } from "../src/index";

// The alert-routing rule's home (docs/spec/pipescope-telegram.md, Alerts): built here so far is what
// holds before any chat has settings: the channel gets every alert, and a chat none until it turns them on.
const CHANNEL = -1001234567890;

describe("alert routing", () => {
  it("sends every new strategy and new market to the channel, unfiltered", () => {
    expect(alertRecipients({ kind: "new_strategy" }, [], CHANNEL)).toEqual([CHANNEL]);
    expect(alertRecipients({ kind: "new_market" }, [], CHANNEL)).toEqual([CHANNEL]);
  });

  it("sends a chat nothing while its alerts are as a new chat's, off", () => {
    expect(NEW_CHAT_ALERTS).toEqual({ newStrategies: false, newMarkets: false });
    expect(alertRecipients({ kind: "new_market" }, [{ chatId: 42, alerts: NEW_CHAT_ALERTS }], CHANNEL)).toEqual([CHANNEL]);
  });

  it("sends a chat the kind it turned on, and only that kind", () => {
    const chats = [{ chatId: 42, alerts: { newStrategies: true, newMarkets: false } }];
    expect(alertRecipients({ kind: "new_strategy" }, chats, CHANNEL)).toEqual([CHANNEL, 42]);
    expect(alertRecipients({ kind: "new_market" }, chats, CHANNEL)).toEqual([CHANNEL]);
  });
});
