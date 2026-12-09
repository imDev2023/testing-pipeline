// The alerts' queue consumer (docs/spec/pipescope-telegram.md, "Where it runs": Fan-out, Telegram's
// limits, Once per chat, Gone chats; PIPESCOPE-62, PIPESCOPE-64; #133).
//
// - An `alert` message, once its alert is due, builds the alert's messages from the API's own routes
//   (as a lookup reads them, so an alert and a page cannot disagree), chooses its chats by
//   terminal-telegram's routing rule, and fans it out once: the messages and a pending delivery per chat
//   are written in one transaction, then one `deliver` message per chat goes on the queue.
// - A `deliver` message claims its chat's delivery for DELIVERY_LEASE_MS, waits for the sending ceilings,
//   sends, and marks the delivery sent before it is acknowledged, so a retry finds it done and no chat
//   gets an alert twice. A consumer stopped mid-send leaves a claim that runs out, and the delivery is
//   sent by the next try; a send that succeeded just before a stop can repeat, a rare repeat being
//   preferred to a missed alert.
// - A 429 puts the message back on the queue for the wait Telegram names; a 403 means the bot can no
//   longer write to the chat, whose data is deleted; any other refusal would come again, so it ends
//   the delivery; anything else is tried again.
//
// Logs carry the message's type, the alert's key, the chat's id and the outcome; never a message's text.
import { GrammyError, type Api } from "grammy";
import {
  alertChats,
  claimDelivery,
  deliveryDone,
  fanOutAlert,
  forgetTelegramChat,
  markets as marketsTable,
  readAlert,
  readVersionChanges,
  releaseDelivery,
  sentMessageOf,
  type Db,
  type FannedOutAlert,
} from "terminal-db";
import {
  ALERT_HEADINGS,
  alertRecipients,
  chatAlertsOf,
  DELIVERY_LEASE_MS,
  forChannel,
  MessageRefused,
  OUTCOME_CHANGES_IGNORE,
  RESEND_AFTER_MS,
  SEND_WAIT_IN_PLACE_MS,
  upgradeResults,
  type AlertEvent,
  type ChatKind,
  type Message,
  type SendPacer,
  type UpgradeResultsInput,
} from "terminal-telegram";
import { inArray } from "drizzle-orm";
import { checkName, inCheckOrder } from "../canaryView";
import { alertKeys, sendAll, type AlertQueue, type AlertQueueMessage } from "./alertFeed";
import { lookups } from "./lookups";
import { apiReads, type ApiRead } from "./reads";

/** One message of a batch, as the Queues consumer hands it over. */
export type QueuedAlert = { body: AlertQueueMessage; attempts: number; ack(): void; retry(options?: { delaySeconds?: number }): void };

export type AlertDeps = {
  db: Db;
  queue: AlertQueue;
  /** A read of the API's own routes, counted under the alerts' own key. */
  read: ApiRead;
  /** The Bot API, as the bot's token reaches it. */
  api: Api;
  origin: string;
  /** The channel's chat id, or null for a deployment with none. */
  channelId: number | null;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  pacer: SendPacer;
  /** Tells the indexer that an alert's deliveries are unsent until at least `at`, so it drains again then if they still are (../indexer). */
  pending: (at: Date) => Promise<void>;
};

/** The most markets of an upgrade's results whose mints are read to name them; the rest are named by address. */
const NAMED_MARKETS_MAX = 50;
/** The wait before trying again after a failure that may pass, growing with each attempt, at most 10 minutes. */
const backoffSeconds = (attempts: number) => Math.min(600, 5 * 2 ** Math.min(attempts, 7));

type Outcome = { ack: true; outcome: string } | { ack: false; delaySeconds: number; outcome: string };
const done = (outcome: string): Outcome => ({ ack: true, outcome });
const later = (delaySeconds: number, outcome: string): Outcome => ({ ack: false, delaySeconds: Math.max(1, Math.ceil(delaySeconds)), outcome });

/** Handles a batch, one message at a time, so the sending ceilings hold across it; each message is acknowledged or put back on its own. */
export async function consumeAlerts(messages: readonly QueuedAlert[], deps: AlertDeps): Promise<void> {
  for (const message of messages) {
    let result: Outcome;
    try {
      result = message.body.type === "alert" ? await fanOut(message.body.key, deps) : await deliver(message.body.key, message.body.chat, deps);
    } catch (e) {
      result = later(backoffSeconds(message.attempts), `failed: ${failure(e)}`);
    }
    const chat = message.body.type === "deliver" ? message.body.chat : null;
    console.log("telegram alert", { type: message.body.type, key: message.body.key, chat, outcome: result.outcome });
    if (result.ack) message.ack();
    else message.retry({ delaySeconds: result.delaySeconds });
  }
}

/** Builds an alert's messages and chooses its chats, then fans it out once and queues a delivery per chat. */
async function fanOut(key: string, deps: AlertDeps): Promise<Outcome> {
  const { db, now } = deps;
  const alert = await readAlert(db, key);
  if (!alert) return done("no such alert");
  if (alert.fannedOutAt) return done("fanned out before");
  const wait = alert.dueAt.getTime() - now().getTime();
  if (wait > 1_000) return later(wait / 1000, "not due yet");

  const built = await build(alert, deps);
  const chats = built ? alertRecipients(built.event, (await alertChats(db)).map((c) => ({ chatId: c.chatId, alerts: chatAlertsOf(c) })), deps.channelId) : [];
  const first = await fanOutAlert(db, key, built?.messages ?? [], chats, now());
  if (!first) return done("fanned out before");
  if (chats.length) await deps.pending(new Date(now().getTime() + RESEND_AFTER_MS));
  await sendAll(deps.queue, chats.map((chat) => ({ body: { type: "deliver" as const, key, chat } })));
  return done(built ? `fanned out to ${chats.length}` : "nothing to send: Aviary knows nothing at its address");
}

/** What an alert says and the event its routing reads, or null when Aviary no longer knows its subject. */
async function build(alert: { kind: FannedOutAlert["kind"]; subject: string; payload: Record<string, unknown> }, deps: AlertDeps): Promise<{ messages: Message[]; event: AlertEvent } | null> {
  const reads = apiReads(deps.read);
  const look = lookups(reads, deps.origin, deps.now);
  switch (alert.kind) {
    case "new_strategy": {
      const card = await look.strategyCardOf(alert.subject, ALERT_HEADINGS.newStrategy);
      return card && { messages: card, event: { kind: "new_strategy" } };
    }
    case "upgrade": {
      const card = await look.strategyCardOf(alert.subject, ALERT_HEADINGS.upgrade);
      return card && { messages: card, event: { kind: "upgrade" } };
    }
    case "new_market": {
      const market = await reads.market(alert.subject);
      const card = market && (await look.marketCardOf(alert.subject, undefined, true));
      return market && card ? { messages: card, event: { kind: "new_market", market } } : null;
    }
    case "upgrade_results": {
      const strategy = await reads.strategy(alert.subject);
      if (!strategy) return null;
      const deploySlot = String(alert.payload.deploySlot);
      const previousSlot = String(alert.payload.previousSlot);
      const changes = await readVersionChanges(deps.db, { program: alert.subject, deploySlot: BigInt(deploySlot), previousSlot: BigInt(previousSlot), ignore: OUTCOME_CHANGES_IGNORE });
      const byMarket = new Map<string, typeof changes>();
      for (const c of changes) byMarket.set(c.market, [...(byMarket.get(c.market) ?? []), c]);
      const addresses = [...byMarket.keys()];
      // Named by their mints as the pages name them, oldest market first, as far as NAMED_MARKETS_MAX.
      const order = addresses.length
        ? new Map((await deps.db.select({ address: marketsTable.address, createdAt: marketsTable.createdAt }).from(marketsTable).where(inArray(marketsTable.address, addresses))).map((m) => [m.address, m.createdAt.getTime()]))
        : new Map<string, number>();
      addresses.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0) || a.localeCompare(b));
      const named = await Promise.all(addresses.slice(0, NAMED_MARKETS_MAX).map((a) => reads.market(a)));
      const input: UpgradeResultsInput = {
        strategy: { program: strategy.program, name: strategy.name },
        version: { deploy_slot: Number(deploySlot), deployed_at: strategy.current_version?.deploy_slot === Number(deploySlot) ? strategy.current_version.deployed_at : null },
        previousSlot: Number(previousSlot),
        markets: Number(alert.payload.markets ?? 0),
        failed: Number(alert.payload.failed ?? 0),
        changes: addresses.map((market, i) => ({
          market,
          mints: named[i]?.mints ?? [],
          checks: inCheckOrder(byMarket.get(market)!).map((c) => ({ check: c.check, name: checkName(c.check), from: c.from, to: c.to })),
        })),
      };
      return { messages: [upgradeResults(deps.origin, input)], event: { kind: "upgrade_results" } };
    }
  }
}

/** How Telegram types a chat, from its id: the channel, a group (negative ids), or a private chat. */
const kindOf = (chat: number, channelId: number | null): ChatKind => (chat === channelId ? "channel" : chat < 0 ? "group" : "private");

/** Sends one chat its delivery of an alert, once. */
async function deliver(key: string, chat: number, deps: AlertDeps): Promise<Outcome> {
  const { db, now, pacer } = deps;
  const claim = await claimDelivery(db, key, chat, now(), DELIVERY_LEASE_MS);
  if (claim.status === "done") return done("delivered before, or not to be");
  if (claim.status === "held") return later((claim.until.getTime() - now().getTime()) / 1000 + 1, "held by another send");

  const kind = kindOf(chat, deps.channelId);
  // The send's slot is booked now, so batches handled together in one isolate are spaced too.
  const wait = pacer.reserve(chat, kind, now().getTime(), SEND_WAIT_IN_PLACE_MS);
  if (wait > SEND_WAIT_IN_PLACE_MS) {
    await releaseDelivery(db, key, chat);
    return later(wait / 1000, "paced");
  }
  if (wait > 0) await deps.sleep(wait);

  const messages = (claim.alert.messages as Message[]).map((m) => (kind === "channel" ? forChannel(m) : m));
  if (!messages.length) {
    await deliveryDone(db, key, chat, { status: "refused" });
    return done("nothing to send");
  }
  // An upgrade's results reply to the upgrade's alert in the same chat, when that was sent.
  const replyTo = claim.alert.kind === "upgrade_results" ? await sentMessageOf(db, alertKeys.upgrade(claim.alert.subject, String(claim.alert.payload.deploySlot)), chat) : null;

  let first: number | null = null;
  for (const [i, m] of messages.entries()) {
    try {
      if (i) {
        const gap = pacer.reserve(chat, kind, now().getTime());
        if (gap > 0) await deps.sleep(gap);
      }
      const sent = await deps.api.sendMessage(chat, m.text, {
        entities: m.entities,
        link_preview_options: m.link_preview_options,
        ...(m.reply_markup ? { reply_markup: m.reply_markup } : {}),
        ...(i === 0 && replyTo !== null ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
      });
      first ??= sent.message_id;
    } catch (e) {
      // Once the first is out, a failure ends the delivery where it is, so the first is never sent twice.
      if (first !== null) {
        await deliveryDone(db, key, chat, { status: "sent", messageId: first });
        return done(`sent ${i} of ${messages.length}: ${failure(e)}`);
      }
      return refused(e, key, chat, deps);
    }
  }
  await deliveryDone(db, key, chat, { status: "sent", messageId: first! });
  return done("sent");
}

/** What came of a send Telegram refused, or that failed. */
async function refused(e: unknown, key: string, chat: number, deps: AlertDeps): Promise<Outcome> {
  const { db } = deps;
  if (e instanceof GrammyError && e.error_code === 429) {
    await releaseDelivery(db, key, chat);
    return later(e.parameters.retry_after ?? 5, `429, retry after ${e.parameters.retry_after ?? "?"} s`);
  }
  if (e instanceof GrammyError && e.error_code === 403) {
    // The bot can no longer write to the chat: what it keeps for it goes. The channel has no row; its delivery ends.
    if (chat === deps.channelId) await deliveryDone(db, key, chat, { status: "refused" });
    else await forgetTelegramChat(db, chat);
    return done(`gone: 403 ${e.description}`);
  }
  if ((e instanceof GrammyError && e.error_code >= 400 && e.error_code < 500) || e instanceof MessageRefused) {
    await deliveryDone(db, key, chat, { status: "refused" });
    return done(`refused: ${failure(e)}`);
  }
  await releaseDelivery(db, key, chat);
  throw e;
}

/** What went wrong, in words that hold no message text. */
function failure(e: unknown): string {
  if (e instanceof GrammyError) return `${e.error_code} ${e.description}`;
  if (e instanceof Error) return e.name;
  return "unknown";
}
