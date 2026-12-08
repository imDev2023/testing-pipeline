// The Telegram bot's chat tables (docs/spec/pipescope-telegram.md, "What the bot stores"; #131).
import { eq } from "drizzle-orm";
import type { Db } from "./index.ts";
import { telegramChats } from "./schema.ts";

/**
 * Deletes every row about `chatId`: its chat row, and through `on delete cascade` every row of every
 * table that names the chat. For `/stop`, and for a chat Telegram reports blocked or removed. True when
 * the chat was stored; running it again changes nothing.
 */
export async function forgetTelegramChat(db: Db, chatId: number): Promise<boolean> {
  const deleted = await db.delete(telegramChats).where(eq(telegramChats.chatId, chatId)).returning({ chatId: telegramChats.chatId });
  return deleted.length > 0;
}

/**
 * Moves every row about the basic group `from` to `to`, the supergroup Telegram upgraded it to: its chat
 * row's id changes, and `on update cascade` takes every row that names it along. When `to` already has a
 * row, it keeps its own and `from` is forgotten. True when rows moved; running it again changes nothing.
 */
export async function moveTelegramChat(db: Db, from: number, to: number): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [existing] = await tx.select({ chatId: telegramChats.chatId }).from(telegramChats).where(eq(telegramChats.chatId, to)).for("update");
    if (existing) {
      await tx.delete(telegramChats).where(eq(telegramChats.chatId, from));
      return false;
    }
    const moved = await tx.update(telegramChats).set({ chatId: to }).where(eq(telegramChats.chatId, from)).returning({ chatId: telegramChats.chatId });
    return moved.length > 0;
  });
}
