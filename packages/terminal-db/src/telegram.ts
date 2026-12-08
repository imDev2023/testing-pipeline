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
