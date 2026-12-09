// The Telegram bot's tables (docs/spec/pipescope-telegram.md, "What the bot stores", "Where it runs"):
// a chat's settings (#131, #133) and watch list (#134), and the alerts with their per-chat deliveries (#133).
import { and, asc, count, eq, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import type { Db } from "./index.ts";
import { canaryResults, markets, telegramAlerts, telegramChats, telegramDeliveries, telegramWatchList } from "./schema.ts";

/**
 * Deletes every row about `chatId`: its chat row, and through `on delete cascade` every row of every
 * table that names the chat, and its alert deliveries, which name the chat with no reference since the
 * channel has none. For `/stop`, and for a chat Telegram reports blocked or removed. True when the chat
 * was stored; running it again changes nothing.
 */
export async function forgetTelegramChat(db: Db, chatId: number): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.delete(telegramDeliveries).where(eq(telegramDeliveries.chatId, chatId));
    const deleted = await tx.delete(telegramChats).where(eq(telegramChats.chatId, chatId)).returning({ chatId: telegramChats.chatId });
    return deleted.length > 0;
  });
}

/**
 * Moves every row about the basic group `from` to `to`, the supergroup Telegram upgraded it to: its chat
 * row's id changes, `on update cascade` takes every row that names it along, and its deliveries move too.
 * When `to` already has a row, it keeps its own and `from` is forgotten. True when rows moved; running
 * it again changes nothing.
 */
export async function moveTelegramChat(db: Db, from: number, to: number): Promise<boolean> {
  return db.transaction(async (txn) => {
    const tx = txn as unknown as Db;
    const [existing] = await tx.select({ chatId: telegramChats.chatId }).from(telegramChats).where(eq(telegramChats.chatId, to)).for("update");
    if (existing) {
      await forgetTelegramChat(tx, from);
      return false;
    }
    const moved = await tx.update(telegramChats).set({ chatId: to }).where(eq(telegramChats.chatId, from)).returning({ chatId: telegramChats.chatId });
    // A delivery the new id already has (the same alert sent to both) keeps the new id's.
    await tx.execute(sql`delete from ${telegramDeliveries} d where d.chat_id = ${from} and exists (select 1 from ${telegramDeliveries} n where n.chat_id = ${to} and n.alert_key = d.alert_key)`);
    const deliveries = await tx.update(telegramDeliveries).set({ chatId: to }).where(eq(telegramDeliveries.chatId, from)).returning({ chatId: telegramDeliveries.chatId });
    return moved.length > 0 || deliveries.length > 0;
  });
}

/** A chat's stored settings: its alert switches and its new-market filters as the bot wrote them. */
export type TelegramChatSettings = { newStrategyAlerts: boolean; newMarketAlerts: boolean; marketFilters: unknown };
export type TelegramChat = TelegramChatSettings & { chatId: number; kind: string };

/** The chat's row, or null for a chat the bot stores nothing about. */
export async function readTelegramChat(db: Db, chatId: number): Promise<TelegramChat | null> {
  const [row] = await db
    .select({ chatId: telegramChats.chatId, kind: telegramChats.kind, newStrategyAlerts: telegramChats.newStrategyAlerts, newMarketAlerts: telegramChats.newMarketAlerts, marketFilters: telegramChats.marketFilters })
    .from(telegramChats)
    .where(eq(telegramChats.chatId, chatId));
  return row ?? null;
}

/** Whether filters hold anything set: a minimum or a hidden flag. */
const anyFilter = (f: unknown) => {
  const filters = (f ?? {}) as { minSolLiquidity?: unknown; hideFlags?: unknown };
  return (filters.minSolLiquidity ?? null) !== null || (Array.isArray(filters.hideFlags) && filters.hideFlags.length > 0);
};

/**
 * Sets a chat's alert settings to `settings` (a value, never a toggle, so a repeated update changes
 * nothing). A chat is stored only while something is on: once its alerts are off, no filter is set and
 * it watches nothing, its row and everything about it are deleted, as a chat that only looks things up
 * is not stored (PIPESCOPE-63).
 */
export async function saveTelegramChat(db: Db, chatId: number, kind: "private" | "group", settings: TelegramChatSettings): Promise<void> {
  await db.transaction(async (txn) => {
    const tx = txn as unknown as Db;
    if (!settings.newStrategyAlerts && !settings.newMarketAlerts && !anyFilter(settings.marketFilters)) {
      // The chat's row is held before its watch list is read, so a watch being added at once (which holds it too) is seen or waits (#134).
      await tx.select({ chatId: telegramChats.chatId }).from(telegramChats).where(eq(telegramChats.chatId, chatId)).for("update");
      const [watched] = await tx.select({ address: telegramWatchList.address }).from(telegramWatchList).where(eq(telegramWatchList.chatId, chatId)).limit(1);
      if (!watched) {
        await forgetTelegramChat(tx, chatId);
        return;
      }
    }
    await tx
      .insert(telegramChats)
      .values({ chatId, kind, ...settings })
      .onConflictDoUpdate({ target: telegramChats.chatId, set: { kind, newStrategyAlerts: settings.newStrategyAlerts, newMarketAlerts: settings.newMarketAlerts, marketFilters: settings.marketFilters } });
  });
}

/**
 * Changes a chat's settings to what `change` makes of the stored ones (null for a chat not stored), in
 * one transaction holding the chat's row, so two changes sent at once are applied one after the other
 * and neither is lost; saved as `saveTelegramChat` saves them. Returns what was saved.
 */
export async function updateTelegramChat(db: Db, chatId: number, kind: "private" | "group", change: (now: TelegramChatSettings | null) => TelegramChatSettings): Promise<TelegramChatSettings> {
  return db.transaction(async (txn) => {
    const tx = txn as unknown as Db;
    // A row to hold first, so a chat stored by neither change is not inserted twice; it goes again below if nothing is on.
    const [inserted] = await tx.insert(telegramChats).values({ chatId, kind }).onConflictDoNothing().returning({ chatId: telegramChats.chatId });
    const [row] = await tx
      .select({ newStrategyAlerts: telegramChats.newStrategyAlerts, newMarketAlerts: telegramChats.newMarketAlerts, marketFilters: telegramChats.marketFilters })
      .from(telegramChats)
      .where(eq(telegramChats.chatId, chatId))
      .for("update");
    const next = change(inserted ? null : (row ?? null));
    await saveTelegramChat(tx, chatId, kind, next);
    return next;
  });
}

/** A chat's delivery of an alert: its status and Telegram's id of its message once sent; null when there is none. */
export async function deliveryOf(db: Db, key: string, chatId: number): Promise<{ status: string; messageId: number | null } | null> {
  const [row] = await db
    .select({ status: telegramDeliveries.status, messageId: telegramDeliveries.messageId })
    .from(telegramDeliveries)
    .where(and(eq(telegramDeliveries.alertKey, key), eq(telegramDeliveries.chatId, chatId)));
  return row ?? null;
}

/** Every chat with new-strategy or new-market alerts on, the chats an alert's routing rule chooses from. */
export async function alertChats(db: Db): Promise<TelegramChat[]> {
  return db
    .select({ chatId: telegramChats.chatId, kind: telegramChats.kind, newStrategyAlerts: telegramChats.newStrategyAlerts, newMarketAlerts: telegramChats.newMarketAlerts, marketFilters: telegramChats.marketFilters })
    .from(telegramChats)
    .where(or(eq(telegramChats.newStrategyAlerts, true), eq(telegramChats.newMarketAlerts, true)));
}

export type AlertKind = "new_strategy" | "new_market" | "upgrade" | "upgrade_results" | "outcome_change";
export type NewAlert = { key: string; kind: AlertKind; subject: string; payload: Record<string, unknown>; dueAt: Date };
/** A fanned-out alert as a delivery sends it. */
export type FannedOutAlert = { key: string; kind: AlertKind; subject: string; payload: Record<string, unknown>; messages: unknown[] };

/** Records an alert unless its key was recorded before; says whether it was new. */
export async function recordAlert(db: Db, alert: NewAlert): Promise<boolean> {
  const [row] = await db.insert(telegramAlerts).values(alert).onConflictDoNothing().returning({ key: telegramAlerts.key });
  return Boolean(row);
}

/**
 * Makes an alert not fanned out yet due at `at` if that is sooner: a new market's first Canary results,
 * which come before its deadline. Null when there is no such alert to hasten (none recorded, or already
 * fanned out); otherwise when it is now due.
 */
export async function hastenAlert(db: Db, key: string, at: Date): Promise<{ dueAt: Date } | null> {
  const [row] = await db
    .update(telegramAlerts)
    .set({ dueAt: sql`least(${telegramAlerts.dueAt}, ${at.toISOString()}::timestamptz)` })
    .where(and(eq(telegramAlerts.key, key), isNull(telegramAlerts.fannedOutAt)))
    .returning({ dueAt: telegramAlerts.dueAt });
  return row ?? null;
}

/** An alert as the consumer reads it, or null for a key never recorded. */
export async function readAlert(db: Db, key: string): Promise<(NewAlert & { fannedOutAt: Date | null }) | null> {
  const [row] = await db
    .select({ key: telegramAlerts.key, kind: telegramAlerts.kind, subject: telegramAlerts.subject, payload: telegramAlerts.payload, dueAt: telegramAlerts.dueAt, fannedOutAt: telegramAlerts.fannedOutAt })
    .from(telegramAlerts)
    .where(eq(telegramAlerts.key, key));
  return row ? { ...row, kind: row.kind as AlertKind, payload: row.payload as Record<string, unknown> } : null;
}

/**
 * The alerts not fanned out yet that are to go on the queue: never put there, or still unsent
 * `resendAfterMs` after both the time they were put there and the time they fell due (a message delayed
 * until its alert is due is not lost while it waits). Each is marked put on the queue at `now`.
 */
export async function alertsToQueue(db: Db, now: Date, resendAfterMs: number): Promise<{ key: string; dueAt: Date }[]> {
  const before = new Date(now.getTime() - resendAfterMs).toISOString();
  return db
    .update(telegramAlerts)
    .set({ queuedAt: now })
    .where(and(isNull(telegramAlerts.fannedOutAt), or(isNull(telegramAlerts.queuedAt), lte(sql`greatest(${telegramAlerts.queuedAt}, ${telegramAlerts.dueAt})`, sql`${before}::timestamptz`))))
    .returning({ key: telegramAlerts.key, dueAt: telegramAlerts.dueAt });
}

/**
 * Fans an alert out: keeps its messages and writes a pending delivery for each chat, with the chat's own
 * messages where `own` names some (#134), in one transaction holding the alert's row, so only the first
 * fan-out counts. False when it was fanned out before.
 */
export async function fanOutAlert(db: Db, key: string, messages: unknown[], chats: readonly number[], now: Date, own: ReadonlyMap<number, unknown[]> = new Map()): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [alert] = await tx.select({ fannedOutAt: telegramAlerts.fannedOutAt }).from(telegramAlerts).where(eq(telegramAlerts.key, key)).for("update");
    if (!alert) throw new Error(`there is no alert ${key}`);
    if (alert.fannedOutAt) return false;
    await tx.update(telegramAlerts).set({ fannedOutAt: now, messages }).where(eq(telegramAlerts.key, key));
    const unique = [...new Set(chats)];
    if (unique.length) await tx.insert(telegramDeliveries).values(unique.map((chatId) => ({ alertKey: key, chatId, queuedAt: now, messages: own.get(chatId) ?? null }))).onConflictDoNothing();
    return true;
  });
}

/** The chats an alert's delivery is still pending for. */
export async function pendingDeliveries(db: Db, key: string): Promise<number[]> {
  const rows = await db
    .select({ chatId: telegramDeliveries.chatId })
    .from(telegramDeliveries)
    .where(and(eq(telegramDeliveries.alertKey, key), eq(telegramDeliveries.status, "pending")));
  return rows.map((r) => r.chatId);
}

export type DeliveryClaim = { status: "claimed"; alert: FannedOutAlert } | { status: "held"; until: Date } | { status: "done" };

/**
 * Claims a chat's delivery of an alert for `leaseMs` from `now`, so one sender at a time sends it: claimed
 * (with the alert's messages) when it is pending and nobody holds it, held while another sender's lease
 * runs, and done when it was sent or refused, or there is none (the chat sent /stop meanwhile).
 */
export async function claimDelivery(db: Db, key: string, chatId: number, now: Date, leaseMs: number): Promise<DeliveryClaim> {
  const at = now.toISOString();
  const [claimed] = await db
    .update(telegramDeliveries)
    .set({ claimedUntil: new Date(now.getTime() + leaseMs) })
    .where(
      and(
        eq(telegramDeliveries.alertKey, key),
        eq(telegramDeliveries.chatId, chatId),
        eq(telegramDeliveries.status, "pending"),
        or(isNull(telegramDeliveries.claimedUntil), lte(telegramDeliveries.claimedUntil, sql`${at}::timestamptz`)),
      ),
    )
    .returning({ chatId: telegramDeliveries.chatId, own: telegramDeliveries.messages });
  if (claimed) {
    const [alert] = await db
      .select({ key: telegramAlerts.key, kind: telegramAlerts.kind, subject: telegramAlerts.subject, payload: telegramAlerts.payload, messages: telegramAlerts.messages })
      .from(telegramAlerts)
      .where(eq(telegramAlerts.key, key));
    return { status: "claimed", alert: { ...alert!, kind: alert!.kind as AlertKind, payload: alert!.payload as Record<string, unknown>, messages: (claimed.own ?? alert!.messages ?? []) as unknown[] } };
  }
  const [row] = await db
    .select({ status: telegramDeliveries.status, claimedUntil: telegramDeliveries.claimedUntil })
    .from(telegramDeliveries)
    .where(and(eq(telegramDeliveries.alertKey, key), eq(telegramDeliveries.chatId, chatId)));
  if (row?.status === "pending" && row.claimedUntil) return { status: "held", until: row.claimedUntil };
  return { status: "done" };
}

/** Records a delivery's end: sent, with Telegram's id of its first message, or refused for good by Telegram. */
export async function deliveryDone(db: Db, key: string, chatId: number, done: { status: "sent"; messageId: number } | { status: "refused" }): Promise<void> {
  await db
    .update(telegramDeliveries)
    .set({ status: done.status, claimedUntil: null, sentAt: sql`now()`, messageId: done.status === "sent" ? done.messageId : null })
    .where(and(eq(telegramDeliveries.alertKey, key), eq(telegramDeliveries.chatId, chatId)));
}

/** Lets go of a claimed delivery that failed in a way that may pass, so the next try can claim it at once. */
export async function releaseDelivery(db: Db, key: string, chatId: number): Promise<void> {
  await db
    .update(telegramDeliveries)
    .set({ claimedUntil: null })
    .where(and(eq(telegramDeliveries.alertKey, key), eq(telegramDeliveries.chatId, chatId), eq(telegramDeliveries.status, "pending")));
}

/** Telegram's id of the message a chat was sent for an alert, which a later message replies to; null when it was not sent. */
export async function sentMessageOf(db: Db, key: string, chatId: number): Promise<number | null> {
  const [row] = await db
    .select({ messageId: telegramDeliveries.messageId })
    .from(telegramDeliveries)
    .where(and(eq(telegramDeliveries.alertKey, key), eq(telegramDeliveries.chatId, chatId), eq(telegramDeliveries.status, "sent")));
  return row?.messageId ?? null;
}

/**
 * The deliveries to put on the queue again: pending, held by nobody, and put there longer than
 * `resendAfterMs` ago. Each is marked put on the queue at `now`.
 */
export async function deliveriesToQueue(db: Db, now: Date, resendAfterMs: number): Promise<{ key: string; chatId: number }[]> {
  const at = now.toISOString();
  const before = new Date(now.getTime() - resendAfterMs).toISOString();
  const rows = await db
    .update(telegramDeliveries)
    .set({ queuedAt: now })
    .where(
      and(
        eq(telegramDeliveries.status, "pending"),
        lt(telegramDeliveries.queuedAt, sql`${before}::timestamptz`),
        or(isNull(telegramDeliveries.claimedUntil), lte(telegramDeliveries.claimedUntil, sql`${at}::timestamptz`)),
      ),
    )
    .returning({ key: telegramDeliveries.alertKey, chatId: telegramDeliveries.chatId });
  return rows;
}

/** Marks deliveries put on the queue at `now`, as the consumer does when it queues them itself. */
export async function deliveriesQueued(db: Db, key: string, chats: readonly number[], now: Date): Promise<void> {
  if (!chats.length) return;
  await db
    .update(telegramDeliveries)
    .set({ queuedAt: now })
    .where(and(eq(telegramDeliveries.alertKey, key), inArray(telegramDeliveries.chatId, [...chats])));
}

/**
 * When the soonest unsent alert or delivery is next due to go back on the queue (as `alertsToQueue` and
 * `deliveriesToQueue` choose them), or null when nothing is unsent: an alert a resend time after it was
 * due and queued, a delivery a resend time after it was queued or when its claim runs out, whichever is later.
 */
export async function nextResendAt(db: Db, resendAfterMs: number): Promise<Date | null> {
  const interval = sql`${`${resendAfterMs} milliseconds`}::interval`;
  const [row] = await db.execute<{ at: Date | string | null }>(sql`
    select least(
      (select min(greatest(coalesce(queued_at, due_at), due_at) + ${interval}) from ${telegramAlerts} where fanned_out_at is null),
      (select min(greatest(queued_at + ${interval}, coalesce(claimed_until, queued_at))) from ${telegramDeliveries} where status = 'pending')
    ) as at`);
  return row?.at ? new Date(row.at) : null;
}

/** A watch-list entry: a strategy by its program, or a market by its address. */
export type WatchedAddress = { address: string; kind: "strategy" | "market" };
/** A chat watching an address. */
export type TelegramWatch = WatchedAddress & { chatId: number };

/**
 * Adds `watched` to a chat's watch list, storing the chat if it was not (#134): `added`, `already` when it
 * was on the list, or `full` when the list holds `max` already; with how many the chat watches. Done in
 * one transaction holding the chat's row, so two watches sent at once cannot pass the limit together.
 */
export async function watchAddress(db: Db, chatId: number, kind: "private" | "group", watched: WatchedAddress, max: number): Promise<{ status: "added" | "already" | "full"; count: number }> {
  return db.transaction(async (txn) => {
    const tx = txn as unknown as Db;
    // Stored and held in one statement: an upsert that updates locks the row, and one deleted meanwhile is inserted again,
    // so the row exists while the watch is written and a change that would forget the chat waits for it.
    await tx.insert(telegramChats).values({ chatId, kind }).onConflictDoUpdate({ target: telegramChats.chatId, set: { kind: sql`${telegramChats.kind}` } });
    const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(telegramWatchList).where(eq(telegramWatchList.chatId, chatId));
    const [on] = await tx.select({ address: telegramWatchList.address }).from(telegramWatchList).where(and(eq(telegramWatchList.chatId, chatId), eq(telegramWatchList.address, watched.address)));
    if (on) return { status: "already" as const, count: n };
    if (n >= max) {
      // A chat stored only to hold this row, with nothing on, is not kept.
      if (n === 0) await saveTelegramChat(tx, chatId, kind, { newStrategyAlerts: false, newMarketAlerts: false, marketFilters: {} });
      return { status: "full" as const, count: n };
    }
    await tx.insert(telegramWatchList).values({ chatId, address: watched.address, kind: watched.kind });
    return { status: "added" as const, count: n + 1 };
  });
}

/**
 * Takes `address` off a chat's watch list: what it was watched as (null when it was not on the list) and
 * how many the chat still watches. A chat left with nothing on, no filter and nothing watched is deleted,
 * as a chat that only looks things up is not stored (PIPESCOPE-63).
 */
export async function unwatchAddress(db: Db, chatId: number, address: string): Promise<{ kind: "strategy" | "market" | null; count: number }> {
  return db.transaction(async (txn) => {
    const tx = txn as unknown as Db;
    const [chat] = await tx
      .select({ kind: telegramChats.kind, newStrategyAlerts: telegramChats.newStrategyAlerts, newMarketAlerts: telegramChats.newMarketAlerts, marketFilters: telegramChats.marketFilters })
      .from(telegramChats)
      .where(eq(telegramChats.chatId, chatId))
      .for("update");
    if (!chat) return { kind: null, count: 0 };
    const [removed] = await tx
      .delete(telegramWatchList)
      .where(and(eq(telegramWatchList.chatId, chatId), eq(telegramWatchList.address, address)))
      .returning({ kind: telegramWatchList.kind });
    const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(telegramWatchList).where(eq(telegramWatchList.chatId, chatId));
    if (n === 0) await saveTelegramChat(tx, chatId, chat.kind === "group" ? "group" : "private", { newStrategyAlerts: chat.newStrategyAlerts, newMarketAlerts: chat.newMarketAlerts, marketFilters: chat.marketFilters });
    return { kind: (removed?.kind as "strategy" | "market" | undefined) ?? null, count: n };
  });
}

/** A page of a chat's watch list, oldest first, and how many it holds in all. */
export async function watchListOf(db: Db, chatId: number, page: { offset: number; limit: number }): Promise<{ entries: WatchedAddress[]; total: number }> {
  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(telegramWatchList).where(eq(telegramWatchList.chatId, chatId));
  if (n === 0) return { entries: [], total: 0 };
  const rows = await db
    .select({ address: telegramWatchList.address, kind: telegramWatchList.kind })
    .from(telegramWatchList)
    .where(eq(telegramWatchList.chatId, chatId))
    .orderBy(asc(telegramWatchList.addedAt), asc(telegramWatchList.address))
    .limit(page.limit)
    .offset(page.offset);
  return { entries: rows.map((r) => ({ address: r.address, kind: r.kind as WatchedAddress["kind"] })), total: n };
}

/** Every chat watching any of `addresses`. */
export async function watchersOf(db: Db, addresses: readonly string[]): Promise<TelegramWatch[]> {
  if (!addresses.length) return [];
  const rows = await db
    .select({ chatId: telegramWatchList.chatId, address: telegramWatchList.address, kind: telegramWatchList.kind })
    .from(telegramWatchList)
    .where(inArray(telegramWatchList.address, [...addresses]));
  return rows.map((r) => ({ ...r, kind: r.kind as WatchedAddress["kind"] }));
}

/**
 * Every chat watching a strategy or one of its markets, whom its upgrade and results reach (#134), and its
 * markets that someone watches, oldest first; joined in Postgres, so the work and the query grow with the
 * watchers, not with how many markets the strategy has.
 */
export async function watchersOfStrategy(db: Db, program: string): Promise<{ markets: string[]; watches: TelegramWatch[] }> {
  const rows = await db.execute<{ chat_id: string | number; address: string; kind: string; created_at: Date | string | null }>(sql`
    select w.chat_id, w.address, w.kind, m.created_at
    from ${telegramWatchList} w
    left join ${markets} m on m.address = w.address and m.strategy_program = ${program}
    where (w.kind = 'strategy' and w.address = ${program}) or (w.kind = 'market' and m.address is not null)
    order by m.created_at nulls first, w.address, w.chat_id`);
  const watches = rows.map((r) => ({ chatId: Number(r.chat_id), address: r.address, kind: r.kind as WatchedAddress["kind"] }));
  const watched = [...new Set(rows.filter((r) => r.created_at !== null).map((r) => r.address))];
  return { markets: watched, watches };
}

/** One check whose outcome changed on a market in a run, as the outbox wrote it; `record` names the result. */
export type OutcomeChange = { check: string; from: string; to: string; record: string };

/**
 * Records a watched market's changed outcome in the alert of its run (#134), or adds it to that alert when
 * the run's earlier changes made it: one alert per market and run, gathering each change once while it is
 * not fanned out. False when the alert was fanned out already without this change, so it is in nobody's message.
 */
export async function alertChanges(db: Db, key: string, alert: Omit<NewAlert, "key">, change: OutcomeChange): Promise<boolean> {
  const one = JSON.stringify([change]);
  const rows = await db.execute<{ key: string }>(sql`
    insert into ${telegramAlerts} (key, kind, subject, payload, due_at)
    values (${key}, ${alert.kind}, ${alert.subject}, ${JSON.stringify({ ...alert.payload, changes: [change] })}::jsonb, ${alert.dueAt.toISOString()}::timestamptz)
    on conflict (key) do update set payload = jsonb_set(${telegramAlerts.payload}, '{changes}', coalesce(${telegramAlerts.payload}->'changes', '[]'::jsonb) || ${one}::jsonb)
      where ${telegramAlerts.fannedOutAt} is null and not exists (select 1 from jsonb_array_elements(coalesce(${telegramAlerts.payload}->'changes', '[]'::jsonb)) c where c->>'record' = ${change.record})
    returning key`);
  if (rows.length) return true;
  // Nothing written: the change was there already, or the alert went out without it.
  const [row] = await db.select({ fannedOutAt: telegramAlerts.fannedOutAt, payload: telegramAlerts.payload }).from(telegramAlerts).where(eq(telegramAlerts.key, key));
  if (!row) return false;
  const has = (((row.payload as { changes?: unknown }).changes ?? []) as { record?: unknown }[]).some((c) => c.record === change.record);
  return row.fannedOutAt === null || has;
}

/** Which of `among` have Canary results under a strategy version: the markets its run did. */
export async function versionMarketsRun(db: Db, program: string, deploySlot: bigint, among: readonly string[]): Promise<Set<string>> {
  if (!among.length) return new Set();
  const rows = await db
    .selectDistinct({ market: canaryResults.market })
    .from(canaryResults)
    .where(and(eq(canaryResults.program, program), eq(canaryResults.deploySlot, deploySlot), eq(canaryResults.latest, true), inArray(canaryResults.market, [...among])));
  return new Set(among.filter((m) => rows.some((r) => r.market === m)));
}
