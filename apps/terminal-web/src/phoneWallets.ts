// On a phone with no wallet (docs/spec/pipescope-telegram.md, "On a phone"; docs/spec/pipescope-screens.md,
// "Arriving from Telegram"; PIPESCOPE-55, PIPESCOPE-84): Telegram opens a link in its own in-app browser,
// which has no wallet, so the header's wallet button and the trade box's button offer to reopen the
// same address, parameters kept, in a phone wallet's own browser, through each wallet's browse link.
// It serves every phone visitor, not only those who come from Telegram.
import { PHONE_WALLETS } from "./config";

export type WalletBrowseLink = { name: string; href: string; copy: boolean };

/**
 * Each wallet's browse link for `page`: the page's address and the site as the referrer, each
 * URL-encoded whole, as Phantom, Solflare and Backpack document. A wallet whose link was found not to
 * open from Telegram is marked `copy`, and the chooser shows it as the address to copy instead.
 */
export function walletBrowseLinks(page: string, ref: string): WalletBrowseLink[] {
  return PHONE_WALLETS.map((w) => ({ name: w.name, href: `${w.browse}${encodeURIComponent(page)}?ref=${encodeURIComponent(ref)}`, copy: w.copy }));
}

type Navigatorish = { userAgent: string; maxTouchPoints?: number; userAgentData?: { mobile?: boolean } };

/**
 * Whether the browser is a phone's (or a tablet's), where a wallet is an app rather than an extension:
 * by the browser's own word where it gives one, else by its user agent, Telegram's in-app browsers
 * included. An iPad asks for the desktop site and calls itself a Mac, which has no touch screen.
 */
export function isPhone(nav: Navigatorish): boolean {
  if (nav.userAgentData?.mobile) return true;
  if (/Android|iPhone|iPad|iPod|Mobile|Telegram/i.test(nav.userAgent)) return true;
  return /Macintosh/.test(nav.userAgent) && (nav.maxTouchPoints ?? 0) > 1;
}
