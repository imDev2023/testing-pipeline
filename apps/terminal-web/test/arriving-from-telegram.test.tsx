// Arriving from Telegram (#130; docs/spec/pipescope-screens.md, "Arriving from Telegram";
// docs/spec/pipescope-telegram.md, "The trade link", "On a phone" and "A chat's own alerts";
// PIPESCOPE-54, PIPESCOPE-55, PIPESCOPE-84, PIPESCOPE-46): the trade link's three parameters read and
// checked, the wallets' browse links that reopen the page in a phone wallet, and the Telegram links
// that appear only when the API names a handle.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SiteFooter } from "@/components/SiteFooter";
import { TelegramOfficial } from "@/components/TelegramOfficial";
import { PHONE_WALLETS } from "@/config";
import { isPhone, walletBrowseLinks } from "@/phoneWallets";
import { telegramLinks } from "@/telegram";
import { readTradeLink } from "@/tradeLink";

const WSOL = "So11111111111111111111111111111111111111112";
const TOKEN = "6DsWxDnR7QaQVzgxWBDKbkdpSdxhvpGEqNbLWNkeeMyp";
const THIRD = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const ELSEWHERE = "9QyvxvMQQcDhRJG8qbrSL7KaXtfoMnfX37ny6XFRL3Eg";
const market = {
  base_mint: TOKEN,
  quote_mint: WSOL,
  mints: [
    { mint: WSOL, decimals: 9 },
    { mint: TOKEN, decimals: 6 },
  ],
};
const link = (query: string, m: typeof market = market) => readTradeLink(new URLSearchParams(query), m);
const AS_OPENED = { pay: WSOL, receive: TOKEN, amount: "" };

describe("the trade link (PIPESCOPE-54)", () => {
  it("fills the box with its input mint, output mint and amount", () => {
    expect(link(`in=${WSOL}&out=${TOKEN}&amount=0.1`)).toEqual({ pay: WSOL, receive: TOKEN, amount: "0.1" });
    expect(link(`in=${TOKEN}&out=${WSOL}&amount=1500.25`)).toEqual({ pay: TOKEN, receive: WSOL, amount: "1500.25" });
  });

  it("takes the amount as optional, leaving it for the trader to type (PIPESCOPE-46)", () => {
    expect(link(`in=${TOKEN}&out=${WSOL}`)).toEqual({ pay: TOKEN, receive: WSOL, amount: "" });
  });

  it("opens the box as it would without the link when there is none", () => {
    expect(link("")).toEqual(AS_OPENED);
    expect(link("interval=1h")).toEqual(AS_OPENED);
  });

  it("ignores a mint that is not one of the market's, keeping the other side's", () => {
    expect(link(`in=${ELSEWHERE}&out=${WSOL}`)).toEqual({ pay: TOKEN, receive: WSOL, amount: "" });
    expect(link(`in=${TOKEN}&out=${ELSEWHERE}`)).toEqual({ pay: TOKEN, receive: WSOL, amount: "" });
    expect(link(`in=not-a-mint&out=${TOKEN}&amount=0.1`)).toEqual(AS_OPENED);
  });

  it("ignores both mints when they are the same", () => {
    expect(link(`in=${TOKEN}&out=${TOKEN}&amount=5`)).toEqual(AS_OPENED);
  });

  it("ignores an amount that does not parse in the input mint, or that it cannot belong to", () => {
    for (const amount of ["abc", "-1", "0", "1e3", "0.1234567", "1,000", "", "0.1.2", "18446744073709.551616"]) {
      expect(link(`in=${TOKEN}&out=${WSOL}&amount=${encodeURIComponent(amount)}`)).toEqual({ pay: TOKEN, receive: WSOL, amount: "" });
    }
    // An amount is of the input mint: with no input mint that passes, there is nothing to read it in.
    expect(link(`out=${TOKEN}&amount=0.1`)).toEqual(AS_OPENED);
    expect(link(`in=${ELSEWHERE}&amount=0.1`)).toEqual(AS_OPENED);
  });

  it("trims the amount as the box would read it typed", () => {
    expect(link(`in=${WSOL}&out=${TOKEN}&amount=%200.5%20`).amount).toBe("0.5");
  });

  it("picks the other side for itself when one mint is given, as the box's own Switch would", () => {
    expect(link(`in=${TOKEN}`)).toEqual({ pay: TOKEN, receive: WSOL, amount: "" });
    expect(link(`out=${WSOL}`)).toEqual({ pay: TOKEN, receive: WSOL, amount: "" });
    const three = { ...market, mints: [...market.mints, { mint: THIRD, decimals: 6 }] };
    expect(link(`in=${THIRD}&amount=2`, three)).toEqual({ pay: THIRD, receive: TOKEN, amount: "2" });
    expect(link(`in=${THIRD}&out=${WSOL}`, three)).toEqual({ pay: THIRD, receive: WSOL, amount: "" });
  });

  it("ignores an amount in a mint whose decimals Aviary has not read", () => {
    const unread = { ...market, mints: [{ mint: WSOL, decimals: 9 }, { mint: TOKEN, decimals: null }] } as unknown as typeof market;
    expect(link(`in=${TOKEN}&out=${WSOL}&amount=1`, unread)).toEqual({ pay: TOKEN, receive: WSOL, amount: "" });
  });
});

describe("the wallets' browse links on a phone (PIPESCOPE-55)", () => {
  const page = `https://terminal-web-devnet.rc-labs.workers.dev/markets/7BctW?in=${WSOL}&out=${TOKEN}&amount=0.1`;
  const origin = "https://terminal-web-devnet.rc-labs.workers.dev";

  it("offers Phantom, Solflare and Backpack, in that order", () => {
    expect(PHONE_WALLETS.map((w) => w.name)).toEqual(["Phantom", "Solflare", "Backpack"]);
  });

  it("reopens the same address, parameters kept, URL-encoded with the site as the referrer, as each wallet documents", () => {
    const page_ = encodeURIComponent(page);
    const ref = encodeURIComponent(origin);
    expect(walletBrowseLinks(page, origin)).toEqual([
      { name: "Phantom", href: `https://phantom.com/ul/browse/${page_}?ref=${ref}`, copy: false },
      { name: "Solflare", href: `https://solflare.com/ul/v1/browse/${page_}?ref=${ref}`, copy: false },
      { name: "Backpack", href: `https://backpack.app/ul/v1/browse/${page_}?ref=${ref}`, copy: false },
    ]);
    // Phantom's own example, rebuilt: a page address and its referrer, each encoded whole.
    expect(walletBrowseLinks("https://magiceden.io/item-details/8yjN", "https://magiceden.io")[0]!.href).toBe(
      "https://phantom.com/ul/browse/https%3A%2F%2Fmagiceden.io%2Fitem-details%2F8yjN?ref=https%3A%2F%2Fmagiceden.io",
    );
  });

  it("knows a phone by its browser, Telegram's in-app browser included, and a computer as none", () => {
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Telegram-iOS/11.4";
    const android = "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 Telegram-Android/11.4.2";
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
    const windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    expect(isPhone({ userAgent: iphone, maxTouchPoints: 5 })).toBe(true);
    expect(isPhone({ userAgent: android, maxTouchPoints: 5 })).toBe(true);
    expect(isPhone({ userAgent: windows, maxTouchPoints: 0, userAgentData: { mobile: true } })).toBe(true);
    // An iPad asks for the desktop site and says it is a Mac, but a Mac has no touch screen.
    expect(isPhone({ userAgent: mac, maxTouchPoints: 5 })).toBe(true);
    expect(isPhone({ userAgent: mac, maxTouchPoints: 0 })).toBe(false);
    expect(isPhone({ userAgent: windows, maxTouchPoints: 0, userAgentData: { mobile: false } })).toBe(false);
  });
});

describe("the Telegram links (PIPESCOPE-84)", () => {
  const MARKET = "7BctWm5wF8m5vJ2jqtB1h1yLxQvwP5nGs4hY1J9vWzQy";

  it("are none while the API names no handle", () => {
    const none = telegramLinks({ bot: null, channel: null });
    expect(none).toEqual({ bot: null, channel: null, alerts: expect.any(Function) });
    expect(none.alerts(MARKET)).toBeNull();
  });

  it("open the bot, the channel, and the bot with an address as its start parameter", () => {
    const links = telegramLinks({ bot: "aviarytradebot", channel: "aviarytrade" });
    expect(links.bot).toEqual({ handle: "@aviarytradebot", href: "https://t.me/aviarytradebot" });
    expect(links.channel).toEqual({ handle: "@aviarytrade", href: "https://t.me/aviarytrade" });
    expect(links.alerts(MARKET)).toBe(`https://t.me/aviarytradebot?start=${MARKET}`);
  });

  it("give no alerts link without the bot, or for a start parameter Telegram would refuse", () => {
    expect(telegramLinks({ bot: null, channel: "aviarytrade" }).alerts(MARKET)).toBeNull();
    expect(telegramLinks({ bot: "aviarytradebot", channel: null }).alerts("not an address")).toBeNull();
  });

  describe("in the footer", () => {
    const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    it("name neither while there is no handle", () => {
      const html = renderToStaticMarkup(<SiteFooter theme="device" telegram={<TelegramOfficial handles={{ bot: null, channel: null }} />} />);
      expect(html).not.toContain("t.me");
      expect(html).not.toContain("Telegram");
    });

    it("name the official bot and channel, each linked", () => {
      const html = renderToStaticMarkup(<SiteFooter theme="device" telegram={<TelegramOfficial handles={{ bot: "aviarytradebot", channel: "aviarytrade" }} />} />);
      expect(html).toContain('href="https://t.me/aviarytradebot"');
      expect(html).toContain('href="https://t.me/aviarytrade"');
      expect(text(html)).toContain("Official on Telegram: the bot @aviarytradebot and the channel @aviarytrade");
    });

    it("name the one that exists when only one does", () => {
      const html = renderToStaticMarkup(<SiteFooter theme="device" telegram={<TelegramOfficial handles={{ bot: null, channel: "aviarytrade" }} />} />);
      expect(text(html)).toContain("Official on Telegram: the channel @aviarytrade");
      expect(html).not.toContain("the bot");
    });
  });
});
