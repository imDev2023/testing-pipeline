// The web Worker's version (#402): the one terminal-web runs, whose tag `pnpm terminal:deploy` sets to the commit it
// deployed, as terminal-api's /health reports its own. The web Worker is deployed after the API and apart from it, so
// only its own answer says whether the pages are that commit's (the guide's screenshot run, the deploy's last check).
import { getCloudflareContext } from "@opennextjs/cloudflare";

declare global {
  interface CloudflareEnv {
    /** The version this Worker runs (wrangler.jsonc, version_metadata). */
    CF_VERSION_METADATA?: { id: string; tag: string; timestamp: string };
  }
}

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const { env } = await getCloudflareContext({ async: true });
  const meta = env.CF_VERSION_METADATA;
  // A version deployed without a tag, and the local run's, have an empty tag: said as none.
  const version = meta ? { id: meta.id, tag: meta.tag || null, timestamp: meta.timestamp || null } : null;
  return Response.json({ ok: true, version }, { headers: { "cache-control": "no-store" } });
}
