// A strategy version's Anchor IDL (docs/spec/pipescope-canary-acting.md, Where the calls come from;
// CANARY-68, CANARY-74; #355): the one URL inside a metadata document Aviary fetches, the
// document's `links.idl`, fetched with the metadata under the metadata fetcher's limits and
// STRATEGY_IDL's size cap, and kept with the newest strategy version (terminal-db's
// `strategy_idls`). The `CanaryRun` posts it in the snapshot's `idl` field.
//
// terminal-api only fetches and keeps it: an IDL is author text, and Canary's binary checks it
// against the deployed program (its address, every discriminator) before using it. What is kept is
// the text as published, when it is a JSON object. Each metadata fetch fetches it again and takes
// it only when it is valid and its bytes differ, so a corrected IDL, or one a branch link served
// late after an upgrade, arrives at the next fetch; a fetch that fails is recorded only while the
// version holds no valid IDL, which it never replaces.
import { and, desc, eq, sql } from "drizzle-orm";
import { metadataSnapshots, programVersions, strategyIdls, type Db } from "terminal-db";
import { STRATEGY_IDL } from "./config";
import { fetchLimited, httpsUrl, jsonType, sha256Hex, type FetchLike } from "./webFetch";

/** A strategy version, as an IDL is kept for it. */
export type IdlVersion = { program: string; deploySlot: bigint };

type Fetched = Omit<typeof strategyIdls.$inferInsert, "program" | "deploySlot" | "fetchedAt">;

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });

/** Fetches the IDL at `uri`; never throws. */
async function fetchIdl(uri: string, fetch: FetchLike): Promise<Fetched> {
  const url = httpsUrl(uri.trim());
  if (!url) return { uri, status: "unreachable", reason: "unsupported-uri", errors: ["unsupported URI: only https: is fetched"], url: null, sha256: null, idl: null };
  const fetched = await fetchLimited(url, {
    fetch,
    maxBytes: STRATEGY_IDL.maxBytes,
    accept: "application/json",
    acceptBody: (type) => (jsonType(type) ? null : `the IDL has ${type ? `content type ${type.split(";")[0]!.trim()}` : "no content type"}, not JSON`),
  });
  if (!fetched.ok) {
    if ("refused" in fetched) return { uri, status: "invalid", reason: "content-type", errors: [fetched.refused], url: fetched.url, sha256: null, idl: null };
    return { uri, status: "unreachable", reason: fetched.reason, errors: [fetched.error], url: fetched.url, sha256: null, idl: null };
  }
  const sha256 = await sha256Hex(fetched.body);
  const invalid = (reason: string, error: string): Fetched => ({ uri, status: "invalid", reason, errors: [error], url: fetched.url, sha256, idl: null });
  let text: string;
  let json: unknown;
  try {
    text = utf8.decode(fetched.body);
    json = JSON.parse(text);
  } catch {
    return invalid("not-json", "the IDL is not UTF-8 JSON");
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return invalid("not-an-object", "the IDL is JSON but not an object");
  return { uri, status: "valid", reason: null, errors: [], url: fetched.url, sha256, idl: text };
}

/** The `links.idl` of the newest valid metadata Aviary holds for the program, trimmed; null with none. Only the link is read, never the document (#279). */
async function linkedIdl(db: Db, program: string): Promise<string | null> {
  const [row] = await db
    .select({ link: sql<unknown>`${metadataSnapshots.document} -> 'links' -> 'idl'` })
    .from(metadataSnapshots)
    .where(and(eq(metadataSnapshots.program, program), eq(metadataSnapshots.status, "valid")))
    .orderBy(desc(metadataSnapshots.id))
    .limit(1);
  const link = row?.link;
  return typeof link === "string" && link.trim() !== "" ? link.trim() : null;
}

/** The version's IDL text, when one was fetched and is a JSON object; null otherwise. */
export async function readStrategyIdl(db: Db, version: IdlVersion): Promise<string | null> {
  const [row] = await db
    .select({ idl: strategyIdls.idl })
    .from(strategyIdls)
    .where(and(eq(strategyIdls.program, version.program), eq(strategyIdls.deploySlot, version.deploySlot), eq(strategyIdls.status, "valid")));
  return row?.idl ?? null;
}

/**
 * Keeps the version's IDL: fetches the one its program's metadata links and stores it when it is a
 * valid IDL other than the one held, or records the failure while the version holds no valid IDL.
 * With `onlyWhenNone`, as a run asks, it fetches only for a version with no row at all. Returns the
 * version's IDL text, or null when it has none it can post.
 */
export async function keepStrategyIdl(db: Db, version: IdlVersion, { fetch = globalThis.fetch, now, onlyWhenNone = false }: { fetch?: FetchLike; now?: Date; onlyWhenNone?: boolean } = {}): Promise<string | null> {
  const [held] = await db
    .select({ uri: strategyIdls.uri, status: strategyIdls.status, sha256: strategyIdls.sha256 })
    .from(strategyIdls)
    .where(and(eq(strategyIdls.program, version.program), eq(strategyIdls.deploySlot, version.deploySlot)));
  if (held && onlyWhenNone) return readStrategyIdl(db, version);
  const link = await linkedIdl(db, version.program);
  if (link === null) return readStrategyIdl(db, version);
  const outcome = await fetchIdl(link, fetch);
  const holdsValid = held?.status === "valid";
  // A failure never replaces a valid IDL; the same bytes from the same link change nothing.
  const keep = outcome.status === "valid" ? !(holdsValid && held.uri === link && held.sha256 === outcome.sha256) : !holdsValid;
  if (keep) {
    const row = { ...outcome, fetchedAt: now ?? new Date() };
    await db
      .insert(strategyIdls)
      .values({ program: version.program, deploySlot: version.deploySlot, ...row })
      .onConflictDoUpdate({ target: [strategyIdls.program, strategyIdls.deploySlot], set: row });
  }
  return outcome.status === "valid" ? (outcome.idl ?? null) : readStrategyIdl(db, version);
}

/** Keeps the IDL of the program's newest recorded version, as the metadata fetch does after each document; none before a version is recorded. */
export async function keepNewestStrategyIdl(db: Db, program: string, options: { fetch?: FetchLike; now?: Date } = {}): Promise<void> {
  const [newest] = await db.select({ deploySlot: programVersions.deploySlot }).from(programVersions).where(eq(programVersions.program, program)).orderBy(desc(programVersions.deploySlot)).limit(1);
  if (newest) await keepStrategyIdl(db, { program, deploySlot: newest.deploySlot }, options);
}
