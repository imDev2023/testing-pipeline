// A counting proxy in front of Postgres (#279): every byte the server sends a client, which is what
// Neon bills as data transfer, attributed to the client's `application_name` (the consumer `createDb`
// names) and to the statement it answered. The transfer budget test and the measuring script
// (apps/terminal-api/scripts/measure-transfer.ts) put it between Aviary's code and the Docker
// Postgres. Node only: it never runs in a Worker.
//
// It reads the wire protocol (https://www.postgresql.org/docs/current/protocol-flow.html) without
// changing a byte: the startup message's parameters, each statement's text from a simple `Query` or
// an extended `Parse`, and each `ReadyForQuery`, which closes the answer to the oldest statement
// still waiting (a simple query, or everything up to a `Sync`).
import { createServer, connect, type Socket } from "node:net";
import { UNNAMED_CONSUMER } from "./index.ts";

export { UNNAMED_CONSUMER };

/** What one consumer's statement moved: how often it ran, the bytes the server sent for it and the rows among them. */
export type StatementTransfer = { consumer: string; statement: string; calls: number; bytes: number; rows: number };

/** Every byte the server sent, by consumer and by statement, and the clients each consumer opened. */
export type TransferTotals = {
  bytes: number;
  byConsumer: Record<string, { bytes: number; connections: number }>;
  statements: StatementTransfer[];
};

/** What a connection's start costs (authentication and the server's parameters), counted apart from any statement. */
export const STARTUP_STATEMENT = "(connection start)";

const SSL_REQUEST = 80_877_103;
const GSS_REQUEST = 80_877_104;
const CANCEL_REQUEST = 80_877_102;

/** Whitespace collapsed and literal lists folded, so one statement's runs are counted together. */
export function statementKey(text: string): string {
  return text.replace(/\s+/g, " ").replace(/\$\d+(\s*,\s*\$\d+)+/g, "$n…").trim();
}

/** Reads framed messages off a byte stream: a type byte and a length that counts itself, after an optional untyped first message. */
class Frames {
  private buffer: Buffer = Buffer.alloc(0);
  private untyped: number;
  private readonly on: (type: string, body: Buffer, size: number) => void;
  constructor(untyped: number, on: (type: string, body: Buffer, size: number) => void) {
    this.untyped = untyped;
    this.on = on;
  }

  push(chunk: Buffer) {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
    for (;;) {
      if (this.untyped > 0) {
        if (this.buffer.length < 4) return;
        const length = this.buffer.readInt32BE(0);
        if (this.buffer.length < length) return;
        const body = this.buffer.subarray(4, length);
        this.buffer = this.buffer.subarray(length);
        this.untyped--;
        this.on("", body, length);
        continue;
      }
      if (this.buffer.length < 5) return;
      const length = this.buffer.readInt32BE(1);
      if (this.buffer.length < length + 1) return;
      const type = String.fromCharCode(this.buffer[0]!);
      const body = this.buffer.subarray(5, length + 1);
      this.buffer = this.buffer.subarray(length + 1);
      this.on(type, body, length + 1);
    }
  }
}

/** The startup message's parameters: pairs of null-terminated strings after the protocol version. */
function startupParameters(body: Buffer): Record<string, string> {
  const parts = body.subarray(4).toString("utf8").split("\0");
  const params: Record<string, string> = {};
  for (let i = 0; i + 1 < parts.length; i += 2) if (parts[i]) params[parts[i]!] = parts[i + 1]!;
  return params;
}

/**
 * Starts the proxy on a free local port in front of `target` (a `postgres://` URL); `url` is
 * `target` with the proxy's host and port. A client may ask for TLS and is told no, as the Docker
 * Postgres tells it.
 */
export async function transferProxy(target: string): Promise<{ url: string; totals: () => TransferTotals; reset: () => void; close: () => Promise<void> }> {
  const upstream = new URL(target);
  const statements = new Map<string, StatementTransfer>();
  const consumers = new Map<string, { bytes: number; connections: number }>();
  let total = 0;
  const sockets = new Set<Socket>();

  const count = (consumer: string, statement: string, bytes: number, rows: number, call: boolean) => {
    total += bytes;
    const c = consumers.get(consumer) ?? { bytes: 0, connections: 0 };
    c.bytes += bytes;
    consumers.set(consumer, c);
    const key = `${consumer}\0${statement}`;
    const s = statements.get(key) ?? { consumer, statement, calls: 0, bytes: 0, rows: 0 };
    s.bytes += bytes;
    s.rows += rows;
    if (call) s.calls++;
    statements.set(key, s);
  };

  const server = createServer((client) => {
    const db = connect(Number(upstream.port || 5432), upstream.hostname);
    sockets.add(client);
    sockets.add(db);
    let consumer = UNNAMED_CONSUMER;
    /** Statements sent and not yet answered, oldest first; the first answer is the connection's start. */
    const waiting: string[] = [STARTUP_STATEMENT];
    let parsed = "";
    let extended: string | null = null;
    let answerBytes = 0;
    let answerRows = 0;
    /** The client's bytes before its startup message, held until a TLS request among them is answered by the proxy itself. */
    let opening: Buffer | null = Buffer.alloc(0);

    const fromClient = new Frames(1, (type, body) => {
      if (type === "") {
        const code = body.readInt32BE(0);
        if (code === CANCEL_REQUEST) return;
        consumer = startupParameters(body).application_name || UNNAMED_CONSUMER;
        const c = consumers.get(consumer) ?? { bytes: 0, connections: 0 };
        c.connections++;
        consumers.set(consumer, c);
        return;
      }
      if (type === "Q") waiting.push(statementKey(body.subarray(0, body.length - 1).toString("utf8")));
      else if (type === "P") {
        // A Parse names its statement first, then its text.
        const nameEnd = body.indexOf(0);
        const textEnd = body.indexOf(0, nameEnd + 1);
        parsed = statementKey(body.subarray(nameEnd + 1, textEnd).toString("utf8"));
        extended = parsed;
      } else if (type === "B" || type === "E") extended ??= parsed || "(prepared statement)";
      else if (type === "S") {
        waiting.push(extended ?? "(sync)");
        extended = null;
      }
    });

    const fromServer = new Frames(0, (type, _body, size) => {
      answerBytes += size;
      if (type === "D") answerRows++;
      if (type === "Z") {
        const statement = waiting.shift() ?? "(unmatched)";
        count(consumer, statement, answerBytes, answerRows, statement !== STARTUP_STATEMENT);
        answerBytes = 0;
        answerRows = 0;
      }
    });

    client.on("data", (chunk: Buffer) => {
      if (opening) {
        // A request for TLS or GSS encryption is answered "no" by the proxy, which reads plain bytes
        // only, and never reaches the server; the startup message that follows goes on as it came.
        let held: Buffer = Buffer.concat([opening, chunk]);
        while (held.length >= 8 && held.readInt32BE(0) === 8 && [SSL_REQUEST, GSS_REQUEST].includes(held.readInt32BE(4))) {
          client.write(Buffer.from("N"));
          held = held.subarray(8);
        }
        opening = held;
        if (held.length < 8) return;
        chunk = held;
        opening = null;
      }
      fromClient.push(chunk);
      db.write(chunk);
    });
    db.on("data", (chunk: Buffer) => {
      fromServer.push(chunk);
      client.write(chunk);
    });
    const end = () => {
      // Bytes sent after the last ReadyForQuery (an error on close, a termination) count with the last statement.
      if (answerBytes) count(consumer, waiting[0] ?? "(connection end)", answerBytes, answerRows, false);
      answerBytes = 0;
      client.destroy();
      db.destroy();
      sockets.delete(client);
      sockets.delete(db);
    };
    client.on("close", end);
    db.on("close", end);
    client.on("error", end);
    db.on("error", end);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const url = new URL(target);
  url.hostname = "127.0.0.1";
  url.port = String(port);

  return {
    url: url.toString(),
    totals: () => ({
      bytes: total,
      byConsumer: Object.fromEntries([...consumers].map(([name, c]) => [name, { ...c }])),
      statements: [...statements.values()].map((s) => ({ ...s })).sort((a, b) => b.bytes - a.bytes),
    }),
    reset: () => {
      statements.clear();
      consumers.clear();
      total = 0;
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
