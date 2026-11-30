// `node scripts/burst-home.ts <web URL> <API URL> <control URL> [views] [seconds]`: a burst of home page
// views on a local run (#283), 1,000 in 60 s by default, and what they moved from Postgres, read from
// terminal-api's measuring proxy (apps/terminal-api/scripts/measure-transfer.ts, whose control port is
// the third argument). Each view is what a visitor's browser asks for: the page, rendered by the web
// Worker with the home page's numbers read on the server, then the feed's first page and the strategies,
// and the feed's first page again when its live room opens. Each view comes from an address of its own,
// as visitors do, so no reader's limit refuses it. Run it against a local run with no other reader.
type Totals = { statements: { consumer: string; statement: string; calls: number; bytes: number }[] };

const [web, api, control, viewsArg = "1000", secondsArg = "60"] = process.argv.slice(2);
if (!web || !api || !control) {
  console.error("usage: node scripts/burst-home.ts <web URL> <API URL> <control URL> [views] [seconds]");
  process.exit(2);
}
const views = Number(viewsArg);
const seconds = Number(secondsArg);

const totals = async () => (await (await fetch(`${control}/totals`)).json()) as Totals;
/** Per consumer, the bytes moved and how many times its answer was read (a read runs each of its statements once). */
const byConsumer = (t: Totals) => {
  const out: Record<string, { bytes: number; reads: number }> = {};
  for (const s of t.statements) {
    if (!s.calls) continue;
    const c = (out[s.consumer] ??= { bytes: 0, reads: 0 });
    c.bytes += s.bytes;
    c.reads = Math.max(c.reads, s.calls);
  }
  return out;
};

const statuses = new Map<string, number>();
const count = (what: string, status: number) => statuses.set(`${what} ${status}`, (statuses.get(`${what} ${status}`) ?? 0) + 1);
const get = async (url: string, reader: string, what: string) => {
  try {
    const response = await fetch(url, { headers: { "cf-connecting-ip": reader } });
    await response.arrayBuffer();
    count(what, response.status);
  } catch {
    count(what, 0);
  }
};

/** One visitor's home page view. */
async function view(i: number) {
  const reader = `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
  await get(`${web}/`, reader, "page /");
  await Promise.all([get(`${api}/v1/markets?limit=50`, reader, "GET /v1/markets?limit=50"), get(`${api}/v1/strategies`, reader, "GET /v1/strategies")]);
  await get(`${api}/v1/markets?limit=50`, reader, "GET /v1/markets?limit=50 (the room's resync)");
}

const before = byConsumer(await totals());
const started = Date.now();
const running: Promise<void>[] = [];
for (let i = 0; i < views; i++) {
  // Spread evenly over the burst's seconds, as visitors arriving.
  const due = started + (i * seconds * 1000) / views;
  const wait = due - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  running.push(view(i));
}
await Promise.all(running);
const tookMs = Date.now() - started;
// A request's database client closes after its response (waitUntil): give it a moment.
await new Promise((r) => setTimeout(r, 2_000));
const after = byConsumer(await totals());

const moved: Record<string, { bytes: number; reads: number }> = {};
for (const [name, c] of Object.entries(after)) {
  const b = before[name] ?? { bytes: 0, reads: 0 };
  if (c.bytes - b.bytes) moved[name] = { bytes: c.bytes - b.bytes, reads: c.reads - b.reads };
}
const total = Object.values(moved).reduce((n, c) => n + c.bytes, 0);
console.log(`${views} home page views in ${(tookMs / 1000).toFixed(1)} s`);
for (const [what, n] of [...statuses].sort()) console.log(`  ${n}\t${what}`);
console.log(`Postgres moved ${total} bytes:`);
for (const [name, c] of Object.entries(moved).sort((a, b) => b[1].bytes - a[1].bytes)) console.log(`  ${c.bytes}\t${c.reads} reads\t${name}`);
console.log(JSON.stringify({ views, tookMs, statuses: Object.fromEntries(statuses), moved, total }));
