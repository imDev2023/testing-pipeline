// /alerts (docs/spec/pipescope-telegram.md, Commands, "A chat's own alerts", "Private chats and groups";
// PIPESCOPE-57; #133): a chat's new-strategy and new-market alerts and its new-market filters, read from
// the command's arguments and shown in one reply. Every change sets a value, never toggles one, so the
// same update delivered twice leaves the same settings.
import type { ChatAlerts } from "./alerts";
import { typedAmount } from "./amounts";
import { formatTokenAmount } from "./format";
import { message, type Message } from "./message";

/** The settings a command names; whatever it leaves out stays as it is. */
export type AlertsChange = { newStrategies?: boolean; newMarkets?: boolean; minSolLiquidity?: string | null; hideFlags?: string[] };

export type AlertsCommand = { kind: "show" } | { kind: "set"; change: AlertsChange } | { kind: "bad"; reason: string };

const SOL_DECIMALS = 9;
const USAGE = "Send /alerts alone to see this chat's alerts and how to change them.";
/** How much of a typed flag a refusal repeats: a flag's own name is short, and a long argument is not echoed. */
const ECHO_MAX = 40;
const SWITCH = new Map([
  ["on", true],
  ["off", false],
]);

const bad = (reason: string): AlertsCommand => ({ kind: "bad", reason });
const list = (items: readonly string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** Lamports as a decimal string, from SOL typed as the trade box reads an amount. */
function lamportsOf(typed: string): string {
  const [whole = "", fraction = ""] = typed.split(".");
  return String(BigInt(whole || "0") * 10n ** BigInt(SOL_DECIMALS) + BigInt((fraction.slice(0, SOL_DECIMALS) || "0").padEnd(SOL_DECIMALS, "0")));
}

/** What `/alerts <args>` asks for; `flags` are Pipeline's trust flags in Pipeline's own order, which a hidden flag must be one of. */
export function parseAlerts(args: string, flags: readonly string[]): AlertsCommand {
  const words = args.trim().toLowerCase().split(/[\s,]+/).filter(Boolean);
  const [what, ...rest] = words;
  if (!what) return { kind: "show" };
  const both = SWITCH.get(what);
  if (both !== undefined && rest.length === 0) return { kind: "set", change: { newStrategies: both, newMarkets: both } };
  if (what === "strategies" || what === "markets") {
    const [value, ...more] = rest;
    const on = value === undefined ? undefined : SWITCH.get(value);
    if (on === undefined || more.length) return bad(`Send /alerts ${what} on, or /alerts ${what} off.`);
    return { kind: "set", change: what === "strategies" ? { newStrategies: on } : { newMarkets: on } };
  }
  if (what === "liquidity") {
    const [value, ...more] = rest;
    if (value === undefined || more.length) return bad("Send /alerts liquidity with an amount of SOL, such as 2.5, or /alerts liquidity off.");
    if (value === "off") return { kind: "set", change: { minSolLiquidity: null } };
    const typed = typedAmount(value, SOL_DECIMALS);
    if (!typed.ok) return bad(typed.reason.replace("That token has", "SOL has"));
    return { kind: "set", change: { minSolLiquidity: lamportsOf(typed.text) } };
  }
  if (what === "hide") {
    if (!rest.length) return bad("Send /alerts hide with one or more of Pipeline's trust flags, or /alerts hide none.");
    if (rest.length === 1 && rest[0] === "none") return { kind: "set", change: { hideFlags: [] } };
    const unknown = rest.find((f) => !flags.includes(f));
    if (unknown !== undefined) {
      const named = unknown.length <= ECHO_MAX && /^[a-z0-9-]+$/.test(unknown) ? `named ${unknown}` : "by that name";
      return bad(`Pipeline has no trust flag ${named}. Its flags are ${list(flags)}.`);
    }
    return { kind: "set", change: { hideFlags: flags.filter((f) => rest.includes(f)) } };
  }
  return bad(USAGE);
}

/** `alerts` with `change` applied: each value named is set, the rest kept. */
export function applyAlertsChange(alerts: ChatAlerts, change: AlertsChange): ChatAlerts {
  return {
    newStrategies: change.newStrategies ?? alerts.newStrategies,
    newMarkets: change.newMarkets ?? alerts.newMarkets,
    filters: {
      minSolLiquidity: change.minSolLiquidity !== undefined ? change.minSolLiquidity : alerts.filters.minSolLiquidity,
      hideFlags: [...(change.hideFlags ?? alerts.filters.hideFlags)],
    },
  };
}

/**
 * The chat's alerts and how to change them: /alerts's reply, after a change too (`changed`). In a group it
 * says that only the group's admins change them. Flag names are Pipeline's own, which hold nothing tappable.
 */
export function alertSettingsReply(origin: string, alerts: ChatAlerts, options: { group: boolean; changed?: boolean }): Message {
  const onOff = (on: boolean) => (on ? "on" : "off");
  const { minSolLiquidity, hideFlags } = alerts.filters;
  const b = message(origin)
    .text(`${options.changed ? "Saved. " : ""}Alerts in this chat:`)
    .line()
    .text(`New strategies: ${onOff(alerts.newStrategies)}.`)
    .line()
    .text(`New markets: ${onOff(alerts.newMarkets)}.`)
    .line()
    .text("Filters for new markets:")
    .line()
    .text(`Minimum SOL liquidity: ${minSolLiquidity === null ? "none" : `${formatTokenAmount(minSolLiquidity, SOL_DECIMALS)} SOL`}.`)
    .line()
    .text(`Hidden trust flags: ${hideFlags.length ? hideFlags.join(", ") : "none"}.`)
    .line()
    .line()
    .text("To change them:")
    .line();
  const commands: [string, string][] = [
    ["alerts", " strategies on or off"],
    ["alerts", " markets on or off"],
    ["alerts", " on or off, for both"],
    ["alerts", " liquidity 2.5, in SOL, or off"],
    ["alerts", " hide mint-authority freeze-authority, any of Pipeline's trust flags, or none"],
  ];
  for (const [name, rest] of commands) b.command(name).text(rest).line();
  b.line()
    .text(`${options.group ? "In a group only its admins can change them. " : ""}The channel carries every new strategy, new market and upgrade, unfiltered.`)
    .line()
    .line()
    .text("Devnet.");
  return b.build();
}

/** A refusal of /alerts's arguments, with each `/alerts` it names set as the command it is. */
export function alertsRefusal(origin: string, reason: string): Message {
  const b = message(origin);
  reason.split("/alerts").forEach((part, i) => {
    if (i) b.command("alerts");
    if (part) b.text(part);
  });
  return b.build();
}
