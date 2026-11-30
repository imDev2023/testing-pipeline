// `node scripts/measure-transfer.ts`: the bytes each consumer of Postgres moves on the local run
// (#279), measured as Neon bills them, by terminal-db's counting proxy (packages/terminal-db/src/transfer.ts).
//
// It starts the proxy in front of DATABASE_URL and prints the URL to give the API instead (start
// `scripts/dev.ts` with that as DATABASE_URL); with `--cron <API URL>` it also fires the API's cron
// at the start of every minute, as Cloudflare does. A control port (MEASURE_PORT, 8879 by default)
// answers `GET /totals` with every byte so far by consumer and statement, `POST /reset` to start
// counting again, and `POST /mark?label=...` to note a moment in the log. Every minute it appends
// the minute's bytes by consumer to `--log <file>` (JSON lines), so a run's day can be read back.
import { appendFileSync } from "node:fs";
import { createServer } from "node:http";
import { parseArgs } from "node:util";
import { transferProxy, type TransferTotals } from "terminal-db/transfer";

const { values } = parseArgs({ options: { cron: { type: "string" }, log: { type: "string" } } });
const target = process.env.DATABASE_URL;
if (!target) {
  console.error("DATABASE_URL not set: the database to measure in front of.");
  process.exit(1);
}

const proxy = await transferProxy(target);
console.log(`proxy: ${proxy.url.replace(/\/\/[^@]*@/, "//…@")}`);
process.stdout.write(`PROXY_URL=${proxy.url}\n`);

const log = (line: object) => values.log && appendFileSync(values.log, `${JSON.stringify({ at: new Date().toISOString(), ...line })}\n`);

/** Each consumer's bytes since the last minute's line. */
let last: TransferTotals["byConsumer"] = {};
const minuteLine = () => {
  const now = proxy.totals().byConsumer;
  const delta: Record<string, number> = {};
  for (const [name, c] of Object.entries(now)) {
    const moved = c.bytes - (last[name]?.bytes ?? 0);
    if (moved) delta[name] = moved;
  }
  last = now;
  log({ kind: "minute", bytes: delta });
};

const fire = async () => {
  if (!values.cron) return;
  try {
    const response = await fetch(`${values.cron}/__scheduled?cron=*+*+*+*+*`);
    log({ kind: "cron", status: response.status });
  } catch (e) {
    log({ kind: "cron", error: e instanceof Error ? e.message : String(e) });
  }
};

// The minute's line just before each minute turns, then the cron on the minute, as Cloudflare fires it.
const tick = () => {
  const ms = 60_000 - (Date.now() % 60_000);
  setTimeout(() => {
    minuteLine();
    void fire();
    tick();
  }, ms);
};
tick();

const port = Number(process.env.MEASURE_PORT ?? 8879);
createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (req.method === "GET" && url.pathname === "/totals") {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(proxy.totals(), null, 2));
  } else if (req.method === "POST" && url.pathname === "/reset") {
    minuteLine();
    proxy.reset();
    last = {};
    log({ kind: "reset" });
    res.end("reset\n");
  } else if (req.method === "POST" && url.pathname === "/mark") {
    log({ kind: "mark", label: url.searchParams.get("label") });
    res.end("marked\n");
  } else {
    res.statusCode = 404;
    res.end();
  }
}).listen(port, "127.0.0.1", () => console.log(`control: http://127.0.0.1:${port}/totals`));
