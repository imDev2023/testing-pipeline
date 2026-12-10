// What feeds the bot's alerts (docs/spec/pipescope-telegram.md, "What is sent", "Where it runs", Queue;
// PIPESCOPE-44, PIPESCOPE-48, PIPESCOPE-62; #133). The indexer's and CanaryRun's outbox events are read
// from the bot's own cursor and recorded as alerts, each due when it should go out:
//
// - a new strategy, at once;
// - a new market, at its Canary deadline (NEW_MARKET_CANARY_WAIT_MS after the indexer recorded it), or
//   at once when its first Canary results are stored first: whichever comes first sends the alert, and
//   the other finds it sent;
// - a strategy upgrade, at once, and its results once the version's Canary run ends;
// - a watched market's changed Canary outcomes (#134), at once, one alert per market and run gathering
//   every check whose outcome word changed, `custom_instructions` (only ever noted) left out.
//
// Something that was already older than ALERT_MAX_AGE_MS on chain when the indexer found it is not new,
// and is not announced. The alerts due are then put on the queue, the deadline as a message delayed
// until it falls due; so are alerts and deliveries that have waited unsent past RESEND_AFTER_MS, so a
// queue message lost delays an alert and never drops it. The Postgres rows are the record; the queue
// only says when to look at them.
//
// It runs in the indexer, after each of its jobs that touched Postgres and when a `CanaryRun` stored
// results, one drain at a time (./indexer), so the database is never woken just to look; and, while
// anything is unsent, at the minute it next falls due, which the indexer keeps in its own storage
// (`nextAt`), so a lost queue message is recovered even when the chain is quiet.
import { and, eq } from "drizzle-orm";
import {
  ackOutbox,
  alertChanges,
  alertsToQueue,
  deliveriesToQueue,
  hastenAlert,
  markets,
  nextResendAt,
  programVersions,
  readAlert,
  readOutbox,
  recordAlert,
  startOutboxAtEnd,
  strategies,
  watchersOf,
  type Db,
  type OutboxEvent,
} from "terminal-db";
import { ALERT_MAX_AGE_MS, NEW_MARKET_CANARY_WAIT_MS, OUTCOME_CHANGES_IGNORE, RESEND_AFTER_MS } from "terminal-telegram";

/** The bot's cursor in `outbox_cursors`. */
export const TELEGRAM_CONSUMER = "telegram";

/** What the alerts' queue carries: an alert to fan out once it is due, or one chat's delivery of one. */
export type AlertQueueMessage = { type: "alert"; key: string } | { type: "deliver"; key: string; chat: number };

/** The queue's producer, as the `TELEGRAM_ALERTS` binding gives it. */
export type AlertQueue = {
  send(body: AlertQueueMessage, options?: { delaySeconds?: number }): Promise<unknown>;
  sendBatch(messages: Iterable<{ body: AlertQueueMessage; delaySeconds?: number }>): Promise<unknown>;
};

/** The most messages one `sendBatch` takes. */
export const QUEUE_BATCH_MAX = 100;
/** The longest a queue message may be delayed: Cloudflare's 12 hours. */
const QUEUE_DELAY_MAX_SECONDS = 12 * 60 * 60;

/** The alert keys, one per event and its subject. */
export const alertKeys = {
  newStrategy: (program: string) => `new_strategy:${program}`,
  newMarket: (market: string) => `new_market:${market}`,
  upgrade: (program: string, deploySlot: string) => `upgrade:${program}:${deploySlot}`,
  upgradeResults: (program: string, deploySlot: string) => `upgrade_results:${program}:${deploySlot}`,
  /** A market's changed outcomes from one run (#134); an event written before runs were named keys by its own result. */
  outcomeChange: (market: string, run: string) => `outcome_change:${market}:${run}`,
};

/** Seconds from `now` until `at`, as a queue message's delay. */
export const delayUntil = (at: Date, now: Date) => Math.min(QUEUE_DELAY_MAX_SECONDS, Math.max(0, Math.ceil((at.getTime() - now.getTime()) / 1000)));

/** Whether something that happened on chain at `at` is still new at `now`. */
const isNew = (at: Date | null | undefined, now: Date) => at != null && now.getTime() - at.getTime() <= ALERT_MAX_AGE_MS;

/** Records the alert one event makes, if any, and puts on the queue at once one made due sooner than it was. */
async function act(db: Db, queue: AlertQueue, event: OutboxEvent, now: Date): Promise<void> {
  switch (event.kind) {
    case "strategy_registered": {
      const [row] = await db.select({ registeredAt: strategies.registeredAt }).from(strategies).where(eq(strategies.program, event.subject));
      if (!isNew(row?.registeredAt, now)) return;
      await recordAlert(db, { key: alertKeys.newStrategy(event.subject), kind: "new_strategy", subject: event.subject, payload: {}, dueAt: now });
      return;
    }
    case "market_created": {
      const [row] = await db.select({ createdAt: markets.createdAt }).from(markets).where(eq(markets.address, event.subject));
      if (!isNew(row?.createdAt, now)) return;
      // From when the indexer recorded it, by the database's clock, or the drain's when that reads earlier.
      const dueAt = new Date(Math.min(event.createdAt.getTime(), now.getTime()) + NEW_MARKET_CANARY_WAIT_MS);
      await recordAlert(db, { key: alertKeys.newMarket(event.subject), kind: "new_market", subject: event.subject, payload: { strategy: event.payload.strategy }, dueAt });
      return;
    }
    case "canary_first_results": {
      // Only a market recorded as new has an alert to hasten; an old market's first results make none.
      const key = alertKeys.newMarket(event.subject);
      const hastened = await hastenAlert(db, key, now);
      if (hastened && hastened.dueAt.getTime() <= now.getTime()) await queue.send({ type: "alert", key });
      return;
    }
    case "strategy_version": {
      const { deploySlot, previousSlot } = event.payload;
      // The age of the version the event is about, not of whichever is newest now: a catch-up can drain several.
      const [version] = await db
        .select({ blockTime: programVersions.blockTime })
        .from(programVersions)
        .where(and(eq(programVersions.program, event.subject), eq(programVersions.deploySlot, BigInt(deploySlot))));
      if (!isNew(version?.blockTime ?? event.createdAt, now)) return;
      await recordAlert(db, { key: alertKeys.upgrade(event.subject, deploySlot), kind: "upgrade", subject: event.subject, payload: { deploySlot, previousSlot }, dueAt: now });
      return;
    }
    case "canary_run_finished": {
      if (event.payload.trigger !== "strategy_version") return;
      const { deploySlot } = event.payload;
      // The results follow an upgrade alert that was made; an upgrade too old to announce has none.
      const upgrade = await readAlert(db, alertKeys.upgrade(event.subject, deploySlot));
      if (!upgrade) return;
      const payload = { deploySlot, previousSlot: upgrade.payload.previousSlot, markets: event.payload.markets, failed: event.payload.failed };
      await recordAlert(db, { key: alertKeys.upgradeResults(event.subject, deploySlot), kind: "upgrade_results", subject: event.subject, payload, dueAt: now });
      return;
    }
    case "canary_outcome_changed": {
      const { program, deploySlot, check, from, to, record, runId } = event.payload;
      if (OUTCOME_CHANGES_IGNORE.includes(check)) return;
      // A change on a market nobody watches is recorded for nobody; whoever watches it is read again at the fan-out.
      if (!(await watchersOf(db, [event.subject])).some((w) => w.kind === "market")) return;
      const run = runId ?? `record:${record}`;
      const alert = { kind: "outcome_change" as const, subject: event.subject, payload: { program, deploySlot, runId: run }, dueAt: now };
      const change = { check, from, to, record };
      if (await alertChanges(db, alertKeys.outcomeChange(event.subject, run), alert, change)) return;
      // The run's alert went out before this change reached the feed (two drains overlapping): it goes in an alert of its own.
      await alertChanges(db, alertKeys.outcomeChange(event.subject, `record:${record}`), alert, change);
      return;
    }
    default:
      // A router upgrade alerts nobody.
      return;
  }
}

/** Sends `messages` in batches the queue takes. */
export async function sendAll(queue: AlertQueue, messages: { body: AlertQueueMessage; delaySeconds?: number }[]): Promise<void> {
  for (let i = 0; i < messages.length; i += QUEUE_BATCH_MAX) await queue.sendBatch(messages.slice(i, i + QUEUE_BATCH_MAX));
}

/**
 * Reads the outbox on from the bot's cursor, records the alerts it makes, then puts on the queue every
 * alert and delivery that should be there. A reader with no cursor yet starts at the outbox's end, so a
 * deployment does not announce its history. An event is acknowledged once acted on, so a failure reads it again.
 */
export async function feedAlerts(db: Db, queue: AlertQueue, now: Date): Promise<{ events: number; alerts: number; deliveries: number; nextAt: Date | null }> {
  await startOutboxAtEnd(db, TELEGRAM_CONSUMER);
  let events = 0;
  for (;;) {
    const batch = await readOutbox(db, TELEGRAM_CONSUMER);
    if (!batch.length) break;
    for (const event of batch) {
      await act(db, queue, event, now);
      await ackOutbox(db, TELEGRAM_CONSUMER, event.id);
      events++;
    }
  }
  const alerts = await alertsToQueue(db, now, RESEND_AFTER_MS);
  const deliveries = await deliveriesToQueue(db, now, RESEND_AFTER_MS);
  await sendAll(queue, [
    ...alerts.map((a) => ({ body: { type: "alert" as const, key: a.key }, delaySeconds: delayUntil(a.dueAt, now) })),
    ...deliveries.map((d) => ({ body: { type: "deliver" as const, key: d.key, chat: d.chatId } })),
  ]);
  // When anything still unsent would next go back on the queue, so the indexer drains again then (./indexer).
  return { events, alerts: alerts.length, deliveries: deliveries.length, nextAt: await nextResendAt(db, RESEND_AFTER_MS) };
}
