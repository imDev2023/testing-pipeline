// The one message builder (docs/spec/pipescope-telegram.md, "Untrusted text in messages"; PIPESCOPE-60).
// Every message the bot sends is built here, as text with explicit entities and no parse mode, so no
// text can add formatting, and with link previews off. Author text is normalised and always sits in a
// `code` entity with the address beside it; the bot's own words never hold anything Telegram would make
// tappable; and the only links are buttons to Aviary's own origin.
import { authorText } from "terminal-explainer";
import { AUTHOR_NAME_CAP, MESSAGE_MAX_LENGTH } from "./config";
import { findTappable } from "./tappable";

/** An entity the bot sets itself; offsets and lengths count UTF-16 code units, as Telegram's do. */
export type Entity = { type: "code" | "bot_command"; offset: number; length: number };

/** A URL button: the bot's own fixed words, and an address on Aviary's own origin. */
export type Button = { text: string; url: string };

/** A message as `sendMessage` takes it, less the chat. */
export type Message = {
  text: string;
  entities: Entity[];
  link_preview_options: { is_disabled: true };
  reply_markup?: { inline_keyboard: Button[][] };
};

/** A Solana address in base58, the only text besides the bot's own words that is not author text. */
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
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
  private readonly buttons: Button[] = [];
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
  author(value: string, address: string): this {
    anAddress(address);
    const { text } = authorText(value, AUTHOR_NAME_CAP);
    if (text) {
      this.entity("code", text);
      this.out += " ";
    }
    return this.address(address);
  }

  /** A button, on a row of its own, to `path` on Aviary's origin: the only way a message carries a link. */
  button(label: string, path: string): this {
    ownWords(label);
    const url = path.startsWith("/") && !path.startsWith("//") ? new URL(path, this.origin) : null;
    if (!url || url.origin !== this.origin) throw new Error(`A button links only to Aviary's own origin, and ${JSON.stringify(path)} is not a path on it.`);
    this.buttons.push({ text: label, url: url.href });
    return this;
  }

  build(): Message {
    // Telegram trims a message's ends, which would move every entity after a space it trimmed at the start.
    const text = this.out.trimEnd();
    if (text === "") throw new Error("A message cannot be empty.");
    if (/^\s/u.test(text)) throw new Error("A message cannot open with a space or a line break, which Telegram would trim.");
    if (text.length > MESSAGE_MAX_LENGTH) throw new Error(`A message holds at most ${MESSAGE_MAX_LENGTH} characters, and this one has ${text.length}.`);
    // Telegram reads the joined text, so words that pass one by one may not together ("claim-now" ".example.com").
    // What sits inside the bot's own entities is set explicitly, and Telegram leaves it be.
    ownWords(this.entities.reduce((out, e) => out.slice(0, e.offset) + " ".repeat(e.length) + out.slice(e.offset + e.length), text));
    return {
      text,
      entities: this.entities.map((e) => ({ ...e })),
      link_preview_options: { is_disabled: true },
      ...(this.buttons.length ? { reply_markup: { inline_keyboard: this.buttons.map((b) => [b]) } } : {}),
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
