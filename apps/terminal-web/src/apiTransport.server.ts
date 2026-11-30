// How server components reach the API (#269): every read carries the address the page's request came
// from, as `cf-connecting-ip`, which the API's limits key on (PIPESCOPE-90), so a page's server reads
// count against its reader, as its browser's own reads do, never against one address every reader
// shares (PIPESCOPE-224).
//
// The reads go over the API service binding (`API` in wrangler.jsonc), the one way a Worker can hand
// that header on: hosted, a Worker's fetch to another workers.dev Worker reaches it as Cloudflare's own
// `2a06:98c0:3600::103` whatever it sets, and `wrangler dev` drops the header from a Worker's fetches
// the same way, while a binding hands the request on as built. The public cannot set the header, since
// Cloudflare refuses a request that brings its own.
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { headers } from "next/headers";

/** The header the reader's address travels in: the one Cloudflare sets and the API's limits read. */
const READER_ADDRESS = "cf-connecting-ip";

declare global {
  interface CloudflareEnv {
    /** terminal-api (wrangler.jsonc). */
    API?: { fetch(request: Request): Promise<Response> };
  }
}

export async function apiFetch(url: string, init: RequestInit): Promise<Response> {
  const forwarded = new Headers(init.headers);
  const reader = (await headers()).get(READER_ADDRESS);
  if (reader) forwarded.set(READER_ADDRESS, reader);
  const { env } = await getCloudflareContext({ async: true });
  // Without the binding a read would count against an address every reader shares, so there is none.
  if (!env.API) {
    const missing = "terminal-web has no API binding, so it reads nothing on the server: see wrangler.jsonc.";
    console.error(missing);
    throw new Error(missing);
  }
  return env.API.fetch(new Request(url, { ...init, headers: forwarded }));
}
