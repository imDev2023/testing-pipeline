// The official Telegram bot and channel in every page's footer (#130; docs/spec/pipescope-screens.md,
// "Arriving from Telegram"; PIPESCOPE-84, PIPESCOPE-283): a line under the footer's links naming those
// the API names, and nothing while it names neither. The read is streamed under the layout's Suspense,
// so no page waits for it.
import type { TelegramHandles } from "terminal-api/contract";
import { readTelegramHandles } from "@/serverReads";
import { TELEGRAM_TEXT, telegramLinks } from "@/telegram";
import styles from "./SiteFooter.module.css";

export function TelegramOfficial({ handles }: { handles: TelegramHandles }) {
  const { bot, channel } = telegramLinks(handles);
  if (!bot && !channel) return null;
  return (
    <p className={styles.official}>
      {TELEGRAM_TEXT.official}{" "}
      {bot && (
        <>
          {TELEGRAM_TEXT.bot}{" "}
          <a href={bot.href} rel="noreferrer" target="_blank">
            {bot.handle}
          </a>
        </>
      )}
      {bot && channel && " and "}
      {channel && (
        <>
          {TELEGRAM_TEXT.channel}{" "}
          <a href={channel.href} rel="noreferrer" target="_blank">
            {channel.handle}
          </a>
        </>
      )}
    </p>
  );
}

/** The line as the API names the handles now, read on the server. */
export async function TelegramOfficialRead() {
  return <TelegramOfficial handles={await readTelegramHandles()} />;
}
