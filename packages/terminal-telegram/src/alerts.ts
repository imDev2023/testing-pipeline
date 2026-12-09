// The alert-routing rule (docs/spec/pipescope-telegram.md, Alerts, "Where it runs"): which chats an
// alert goes to, decided here, with no network, so all of it is tested without Telegram. Built so far is
// what holds before chats have filters and watch lists: the channel carries every new strategy and new
// market unfiltered, and a chat gets a kind only once it has turned that kind on. The new-market filters,
// watch lists, upgrades and changed Canary outcomes join this rule with their tickets (#133, #134).
export type ChatAlerts = { newStrategies: boolean; newMarkets: boolean };
export type AlertEvent = { kind: "new_strategy" } | { kind: "new_market" };
export type AlertChat = { chatId: number; alerts: ChatAlerts };

/** The chats `event` goes to: the channel first, then each chat that turned its kind on. */
export function alertRecipients(event: AlertEvent, chats: AlertChat[], channelId: number): number[] {
  const on = (a: ChatAlerts) => (event.kind === "new_strategy" ? a.newStrategies : a.newMarkets);
  return [channelId, ...chats.filter((c) => on(c.alerts)).map((c) => c.chatId)];
}
