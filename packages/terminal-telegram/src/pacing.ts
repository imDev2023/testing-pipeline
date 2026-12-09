// The alerts' sending ceilings (docs/spec/pipescope-telegram.md, "Where it runs", Telegram's limits;
// PIPESCOPE-64; #133): at most SEND_LIMITS.perSecond messages a second in all, perChatPerSecond to one
// chat and perGroupPerMinute to one group, under Telegram's free ceilings. The pacer only says how long
// to wait before the next message to a chat; the consumer waits, or puts the message back on the queue
// for that long. A 429 from Telegram is honoured on top of it, with the wait Telegram names.
import { SEND_LIMITS } from "./config";

/** A private chat, a group (a supergroup counts as one) or a channel, as Telegram types a chat. */
export type ChatKind = "private" | "group" | "channel";

const MINUTE_MS = 60_000;

export class SendPacer {
  private last = Number.NEGATIVE_INFINITY;
  private readonly chats = new Map<number, { kind: ChatKind; times: number[] }>();

  constructor(private readonly limits: { perSecond: number; perChatPerSecond: number; perGroupPerMinute: number } = SEND_LIMITS) {}

  /** How long to wait, from `now`, before a message to `chat` keeps every ceiling. */
  waitMs(chat: number, kind: ChatKind, now: number): number {
    let at = this.last + 1_000 / this.limits.perSecond;
    const times = this.chats.get(chat)?.times ?? [];
    if (times.length) at = Math.max(at, times.at(-1)! + 1_000 / this.limits.perChatPerSecond);
    if (kind === "group") {
      const inMinute = times.filter((t) => t > now - MINUTE_MS);
      if (inMinute.length >= this.limits.perGroupPerMinute) at = Math.max(at, inMinute[inMinute.length - this.limits.perGroupPerMinute]! + MINUTE_MS);
    }
    return Math.max(0, Math.ceil(at - now));
  }

  /**
   * Books the next message to `chat`: how long to wait from `now`, with the send counted at that time at
   * once, so two sends in one isolate at the same moment (two batches handled together) are spaced too.
   * A wait longer than `maxWaitMs` books nothing: the message goes back on the queue instead.
   */
  reserve(chat: number, kind: ChatKind, now: number, maxWaitMs = Number.POSITIVE_INFINITY): number {
    const wait = this.waitMs(chat, kind, now);
    if (wait <= maxWaitMs) this.sent(chat, kind, now + wait);
    return wait;
  }

  /** Records a message sent to `chat` at `now`, and forgets every chat with nothing left in the last minute. */
  sent(chat: number, kind: ChatKind, now: number): void {
    this.last = Math.max(this.last, now);
    for (const [id, entry] of this.chats) {
      entry.times = entry.times.filter((t) => t > now - MINUTE_MS);
      if (!entry.times.length) this.chats.delete(id);
    }
    const entry = this.chats.get(chat) ?? { kind, times: [] };
    entry.times.push(now);
    entry.times.sort((a, b) => a - b);
    this.chats.set(chat, entry);
  }

  /** How many chats it keeps times for. */
  get size(): number {
    return this.chats.size;
  }
}
