// `node scripts/hosted-reads.ts [--hours 24] [--worker terminal-api-devnet]`: what the hosted API was
// asked, by request and by the caller's origin, from the Worker's own logs (#304). When the daily Neon
// check warns, this names the reads behind it in a minute: #304's were a terminal built on the public
// API polling the whole list of markets every 30 s, which only the hosted logs could show.
//
// It reads Workers Logs (`observability` is on in wrangler.jsonc) through Cloudflare's telemetry API
// with CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (the owner's global env; reading logs is free).
// Cloudflare writes each address in a path as REDACTED, and a long window's counts are sampled, in
// round tens. Requests a page's server makes over the service binding carry no origin; the count "no
// origin" is each request's total less its counts with an origin, from two queries each sampled and kept
// to 2,000 groups across every Worker of the account, so over a long window it is near, not exact.
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { hours: { type: "string", default: "24" }, worker: { type: "string", default: "terminal-api-devnet" }, top: { type: "string", default: "40" } } });
const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!token || !account) throw new Error("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must be set (the owner's global env).");

const now = Date.now();
const hours = Number(values.hours);
type Group = { key: string; value: string | number | null };

/**
 * Every Worker's requests in the window, counted by the fields given. The telemetry API's filters on the
 * Worker's name answered nothing when tried, so every Worker is grouped and this one's are kept here; a
 * request lacking one of the fields (a server read has no origin) is left out of that grouping.
 */
async function countBy(fields: string[]): Promise<{ values: string[]; requests: number }[]> {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/workers/observability/telemetry/query`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      queryId: `hosted-reads-${now}-${fields.length}`,
      timeframe: { from: now - hours * 3_600_000, to: now },
      view: "calculations",
      limit: 2000,
      parameters: {
        datasets: ["cloudflare-workers"],
        filters: [],
        calculations: [{ operator: "count", alias: "requests" }],
        groupBys: ["$workers.scriptName", ...fields].map((value) => ({ type: "string", value })),
        limit: 2000,
      },
    }),
  });
  if (!response.ok) throw new Error(`Cloudflare's telemetry API answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
  const answer = (await response.json()) as { result: { calculations: { aggregates: { value: number; groups?: Group[] }[] }[] } };
  return (answer.result.calculations[0]?.aggregates ?? [])
    .map((row) => ({ groups: (row.groups ?? []).map((g) => (g.value === null ? "" : String(g.value))), requests: row.value }))
    .filter(({ groups }) => groups[0] === values.worker)
    .map(({ groups, requests }) => ({ values: groups.slice(1), requests }));
}

/** A request as one line: its path and query, with cursors and times written as … so a reader's pages count together. */
const requestOf = (url: string) => {
  const { pathname, search } = new URL(url);
  return `${pathname}${search}`.replace(/(before|after|from|to)=[^&]*/g, "$1=…");
};

const URL_FIELD = "$workers.event.request.url";
const [byRequest, byOrigin] = await Promise.all([countBy([URL_FIELD]), countBy([URL_FIELD, "$workers.event.request.headers.origin"])]);
const counts = new Map<string, number>();
const add = (key: string, n: number) => counts.set(key, (counts.get(key) ?? 0) + n);
const NO_ORIGIN = "no origin (a server, or a page's own server read)";
for (const { values: [url], requests } of byRequest) if (url) add(`${requestOf(url)}\t${NO_ORIGIN}`, requests);
for (const { values: [url, origin], requests } of byOrigin) {
  if (!url || !origin) continue;
  add(`${requestOf(url)}\t${origin}`, requests);
  add(`${requestOf(url)}\t${NO_ORIGIN}`, -requests);
}
const total = byRequest.reduce((n, r) => n + r.requests, 0);
console.log(`${values.worker}, the last ${hours} hours: ${total} requests with a URL`);
for (const [key, requests] of [...counts].filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]).slice(0, Number(values.top))) {
  const [request, origin] = key.split("\t");
  console.log(`${String(requests).padStart(7)}  ${request}  from ${origin}`);
}
