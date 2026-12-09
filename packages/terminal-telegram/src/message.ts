// The one message builder (docs/spec/pipescope-telegram.md, "Untrusted text in messages"; PIPESCOPE-60).
// Every message the bot sends is built here, as text with explicit entities and no parse mode, so no
// text can add formatting, and with link previews off. Author text is normalised and always sits in a
// `code` entity with the address beside it; the bot's own words never hold anything Telegram would make
// tappable; and the only links are buttons to Aviary's own origin.
import { authorText } from "terminal-explainer";
import { AUTHOR_NAME_CAP, AUTHOR_QUOTE_CAP, CALLBACK_DATA_MAX_BYTES, MESSAGE_MAX_LENGTH } from "./config";
import { shortAddress } from "./format";
import { findTappable } from "./tappable";

/** A message Telegram would refuse for what the data made of it (too long): thrown, so the webhook answers once and does not let Telegram retry it. */
export class MessageRefused extends Error {
  override name = "MessageRefused";
}

/** Text as author text is normalised (control and text-direction characters stripped, breaks made spaces), uncapped. */
const normalised = (text: string) => authorText(text, Number.MAX_SAFE_INTEGER).text;

/** An entity the bot sets itself; offsets and lengths count UTF-16 code units, as Telegram's do. */
export type Entity = { type: "code" | "bot_command"; offset: number; length: number };

/**
 * A button: the bot's own fixed words, and either an address on Aviary's own origin or a callback the
 * bot made itself (./callbacks), which a press sends back to the webhook.
 */
export type Button = { text: string; url: string } | { text: string; callback_data: string };

/** A mint as a message names it (docs/spec/pipescope-telegram.md, The market card): Aviary's own name, or the token's own, with its short address. */
export type NamedMint = { mint: string; symbol: string | null; token: { symbol: string | null; name: string | null } | null; short_of?: string | null };

/** A message as `sendMessage` takes it, less the chat. */
export type Message = {
  text: string;
  entities: Entity[];
  link_preview_options: { is_disabled: true };
  reply_markup?: { inline_keyboard: Button[][] };
};

/** A Solana address in base58, the only text besides the bot's own words that is not author text. */
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** An address as a sentence holds it: a whole base58 word of 32 to 44 characters (as terminal-web's CanarySentence finds them). */
const ADDRESS_IN_TEXT = /(?<![1-9A-Za-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-Za-z])/g;
/** A callback the bot makes itself: a short kind and an address (./callbacks). */
const CALLBACK = /^[a-z]{1,3}:[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** A command's name, as BotFather allows it. */
const COMMAND = /^[a-z0-9_]{1,32}$/;

/** The bot's own words never hold anything Telegram would make tappable: a mistake in them is refused, never sent. */
function ownWords(words: string): void {
  const found = findTappable(words);
  if (found.length) throw new Error(`The bot's own words hold something tappable (${found.map((t) => t.kind).join(", ")}): ${JSON.stringify(words)}`);
}

function anAddress(value: string): string {
  if (!ADDRESS.test(value)) throw new Error(`${JSON.stringify(value)} is not an address, and only an address may stand beside author text.`);
  return value;
}

class MessageBuilder {
  private out = "";
  private readonly entities: Entity[] = [];
  private readonly rows: Button[][] = [];
  /** Whether the next link or callback joins the last row, rather than starting one. */
  private rowOpen = false;
  private readonly origin: string;

  constructor(origin: string) {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.origin !== origin) throw new Error(`A message's links go only to an https origin, and ${JSON.stringify(origin)} is not one.`);
    this.origin = origin;
  }

  /** The bot's own fixed words. */
  text(words: string): this {
    ownWords(words);
    this.out += words;
    return this;
  }

  /** Ends the line. */
  line(): this {
    this.out += "\n";
    return this;
  }

  /** One of the bot's commands, named by the bot itself, as `/name` with its `bot_command` entity set explicitly. */
  command(name: string): this {
    if (!COMMAND.test(name)) throw new Error(`${JSON.stringify(name)} is not a command's name.`);
    return this.entity("bot_command", `/${name}`);
  }

  /** An address, in a `code` entity so it is copied with a tap. */
  address(value: string): this {
    return this.entity("code", anAddress(value));
  }

  /**
   * Author text (a strategy's name, a token's symbol), normalised as the explainer's inputs are (control
   * and text-direction characters stripped, cut at the cap), inside a `code` entity, with the address
   * it belongs to beside it in another. A text that normalises to nothing leaves only the address.
   */
  author(value: string, address: string, options: { short?: boolean } = {}): this {
    anAddress(address);
    const { text } = authorText(value, AUTHOR_NAME_CAP);
    if (text) {
      this.entity("code", text);
      this.out += " ";
    }
    return options.short ? this.shortAddress(address) : this.address(address);
  }

  /** An address as people read it, "6efY...dnYp", in a `code` entity. */
  shortAddress(value: string): this {
    return this.entity("code", shortAddress(anAddress(value)));
  }

  /**
   * A mint as the pages' mint label names it: Aviary's own name (SOL, USDC) set plainly, or else the
   * token's own symbol (or name) as author text, with the short address beside either; a Counterflow
   * market's BEAR, which names nothing, as "Short" and the mint it shorts (`of`, the market's mints).
   */
  mint(m: NamedMint, of: readonly NamedMint[] = []): this {
    if (m.short_of) {
      // As the pages' mint label names it, "Short X"; with the mint's own short address beside it, which the pages show on hover.
      const shorted = of.find((o) => o.mint === m.short_of);
      if (shorted) {
        const own = shorted.token?.symbol || shorted.token?.name;
        if (shorted.symbol) return this.text(`Short ${shorted.symbol} `).shortAddress(m.mint);
        if (own) return this.text("Short ").author(own, m.mint, { short: true });
        return this.text("Short ").shortAddress(shorted.mint).text(" ").shortAddress(m.mint);
      }
    }
    if (m.symbol) return this.text(m.symbol).text(" ").shortAddress(m.mint);
    const own = m.token?.symbol || m.token?.name;
    return own ? this.author(own, m.mint, { short: true }) : this.shortAddress(m.mint);
  }

  /**
   * A sentence Aviary's code wrote that can carry author text inside it (a Canary reason quoting a
   * program's own error, a notice): an identifier it marks in backticks is set as code, as the pages
   * set it; a mint of `mints` is named as `mint` names it and any other address is set as code; each
   * of `quoted` (the refusing program's error name and message) is set as code wherever it appears;
   * and anything else Telegram would make tappable is set as code too, so the sentence's words stay
   * as written and nothing in it becomes a link.
   */
  sentence(text: string, options: { mints?: readonly NamedMint[]; quoted?: readonly string[] } = {}): this {
    const mints = options.mints ?? [];
    // The whole sentence and each quote normalised alike, so a quote is still found in it; a quote is set cut at its cap.
    const quoted = [...new Set((options.quoted ?? []).map(normalised).filter((q) => q.length > 0))].sort((a, b) => b.length - a.length);
    const quote = (value: string) => authorText(value, AUTHOR_QUOTE_CAP).text;
    const plain = (part: string) => {
      // Spans to set as code, earliest first, none overlapping: quoted author text, then addresses, then anything tappable.
      const spans: { start: number; end: number; mint?: NamedMint }[] = [];
      const free = (start: number, end: number) => spans.every((s) => end <= s.start || start >= s.end);
      for (const q of quoted) for (let at = part.indexOf(q); at >= 0; at = part.indexOf(q, at + q.length)) if (free(at, at + q.length)) spans.push({ start: at, end: at + q.length });
      for (const m of part.matchAll(ADDRESS_IN_TEXT)) {
        const end = m.index + m[0].length;
        if (free(m.index, end)) spans.push({ start: m.index, end, mint: mints.find((n) => n.mint === m[0]) });
      }
      const rest = spans.reduce((t, s) => t.slice(0, s.start) + " ".repeat(s.end - s.start) + t.slice(s.end), part);
      for (const t of findTappable(rest)) spans.push({ start: t.index, end: t.index + t.text.length });
      spans.sort((a, b) => a.start - b.start);
      let at = 0;
      for (const s of spans) {
        if (s.start > at) this.out += part.slice(at, s.start);
        if (s.mint) this.mint(s.mint, mints);
        else this.entity("code", quote(part.slice(s.start, s.end)));
        at = s.end;
      }
      this.out += part.slice(at);
    };
    normalised(text)
      .split("`")
      .forEach((part, i) => {
        if (i % 2 === 1 && part.trim()) this.entity("code", quote(part));
        else plain(part);
      });
    return this;
  }

  /**
   * Model text (an explanation's summary), which Aviary's validator already holds to plain text: set
   * as written, and refused when Telegram would find anything tappable in it, which the caller checks
   * first with findTappable and then leaves out (docs/spec/pipescope-telegram.md, "Untrusted text in messages").
   */
  modelText(words: string): this {
    const found = findTappable(words);
    if (found.length) throw new Error(`Model text holds something tappable (${found.map((t) => t.kind).join(", ")}), so it is not sent.`);
    this.out += words.replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === "\n" ? "\n" : ""));
    return this;
  }

  /** A button, on a row of its own, to `path` on Aviary's origin: the only way a message carries a link. */
  button(label: string, path: string): this {
    this.rows.push([this.linkButton(label, path)]);
    this.rowOpen = false;
    return this;
  }

  /** A button to `path` on Aviary's origin, on the row being filled. */
  link(label: string, path: string): this {
    return this.onRow(this.linkButton(label, path));
  }

  /** A button that sends `data`, a callback the bot made (./callbacks), back to the webhook, on the row being filled. */
  callback(label: string, data: string): this {
    ownWords(label);
    if (!CALLBACK.test(data) || new TextEncoder().encode(data).length > CALLBACK_DATA_MAX_BYTES) throw new Error(`${JSON.stringify(data)} is not a callback the bot makes.`);
    return this.onRow({ text: label, callback_data: data });
  }

  /** Ends the row being filled: the next link or callback starts another. */
  row(): this {
    this.rowOpen = false;
    return this;
  }

  private onRow(button: Button): this {
    if (!this.rowOpen) this.rows.push([]);
    this.rows.at(-1)!.push(button);
    this.rowOpen = true;
    return this;
  }

  private linkButton(label: string, path: string): Button {
    ownWords(label);
    const url = path.startsWith("/") && !path.startsWith("//") ? new URL(path, this.origin) : null;
    if (!url || url.origin !== this.origin) throw new Error(`A button links only to Aviary's own origin, and ${JSON.stringify(path)} is not a path on it.`);
    return { text: label, url: url.href };
  }

  /** How long the text is so far, in UTF-16 code units, as Telegram counts it. */
  get length(): number {
    return this.out.trimEnd().length;
  }

  build(): Message {
    // Telegram trims a message's ends, which would move every entity after a space it trimmed at the start.
    const text = this.out.trimEnd();
    if (text === "") throw new Error("A message cannot be empty.");
    if (/^\s/u.test(text)) throw new Error("A message cannot open with a space or a line break, which Telegram would trim.");
    if (text.length > MESSAGE_MAX_LENGTH) throw new MessageRefused(`A message holds at most ${MESSAGE_MAX_LENGTH} characters, and this one has ${text.length}.`);
    // Telegram reads the joined text, so words that pass one by one may not together ("claim-now" ".example.com").
    // What sits inside the bot's own entities is set explicitly, and Telegram leaves it be.
    ownWords(this.entities.reduce((out, e) => out.slice(0, e.offset) + " ".repeat(e.length) + out.slice(e.offset + e.length), text));
    return {
      text,
      entities: this.entities.map((e) => ({ ...e })),
      link_preview_options: { is_disabled: true },
      ...(this.rows.length ? { reply_markup: { inline_keyboard: this.rows.map((row) => row.map((b) => ({ ...b }))) } } : {}),
    };
  }

  private entity(type: Entity["type"], value: string): this {
    this.entities.push({ type, offset: this.out.length, length: value.length });
    this.out += value;
    return this;
  }
}

/** A new message whose buttons may link only to `origin`, Aviary's own site. */
export function message(origin: string): MessageBuilder {
  return new MessageBuilder(origin);
}
