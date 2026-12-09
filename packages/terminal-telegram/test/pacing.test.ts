import { describe, expect, it } from "vitest";
import { SEND_LIMITS, SendPacer } from "../src/index";

// The alerts' sending ceilings (docs/spec/pipescope-telegram.md, "Where it runs", Telegram's limits; #133):
// at most SEND_LIMITS.perSecond messages a second in all, perChatPerSecond to one chat and perGroupPerMinute
// to one group. The pacer says how long to wait before the next message to a chat; it never sends.
describe("the send pacer", () => {
  it("keeps Telegram's free ceilings under the spec's numbers", () => {
    expect(SEND_LIMITS).toEqual({ perSecond: 25, perChatPerSecond: 1, perGroupPerMinute: 20 });
  });

  it("lets the first message go at once", () => {
    expect(new SendPacer().waitMs(1, "private", 0)).toBe(0);
  });

  it("spaces all messages at least a 25th of a second apart", () => {
    const p = new SendPacer();
    p.sent(1, "private", 1_000);
    expect(p.waitMs(2, "private", 1_000)).toBe(40);
    expect(p.waitMs(2, "private", 1_030)).toBe(10);
    expect(p.waitMs(2, "private", 1_040)).toBe(0);
  });

  it("sends one chat at most one message a second", () => {
    const p = new SendPacer();
    p.sent(1, "private", 1_000);
    expect(p.waitMs(1, "private", 1_500)).toBe(500);
    expect(p.waitMs(1, "private", 2_000)).toBe(0);
  });

  it("sends one group at most 20 a minute, waiting for the oldest of them to leave the minute", () => {
    const p = new SendPacer();
    for (let i = 0; i < 20; i++) p.sent(-5, "group", i * 1_000);
    expect(p.waitMs(-5, "group", 20_000)).toBe(40_000);
    expect(p.waitMs(-5, "group", 60_000)).toBe(0);
    // A channel is a chat like a private one: one a second.
    for (let i = 0; i < 20; i++) p.sent(-7, "channel", 100_000 + i * 1_000);
    expect(p.waitMs(-7, "channel", 120_000)).toBe(0);
  });

  it("forgets what is past every window, so it holds only the last minute's chats", () => {
    const p = new SendPacer();
    for (let i = 0; i < 100; i++) p.sent(i, i % 2 ? "group" : "private", i);
    p.sent(1_000, "private", 200_000);
    expect(p.size).toBe(1);
  });

  it("books a send when it says the wait, so two senders asking at once are spaced", () => {
    const p = new SendPacer();
    expect(p.reserve(1, "private", 1_000)).toBe(0);
    expect(p.reserve(2, "private", 1_000)).toBe(40);
    expect(p.reserve(3, "private", 1_000)).toBe(80);
    expect(p.reserve(1, "private", 1_000)).toBe(1_000);
  });

  it("books nothing for a wait past the most it would wait in place", () => {
    const p = new SendPacer();
    p.reserve(1, "private", 1_000);
    expect(p.reserve(1, "private", 1_000, 500)).toBe(1_000);
    expect(p.reserve(2, "private", 1_000)).toBe(40);
  });

  it("never books further ahead than the most it would wait in place, so one busy group cannot hold up the others", () => {
    const p = new SendPacer();
    for (let i = 0; i < 20; i++) p.sent(-5, "group", i * 1_000);
    expect(p.reserve(-5, "group", 20_000, 2_000)).toBe(40_000);
    expect(p.reserve(9, "private", 20_000, 2_000)).toBe(0);
  });
});
