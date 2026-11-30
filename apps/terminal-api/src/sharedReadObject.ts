// A shared answer's object (#283, ./sharedReads): one SQLite-backed Durable Object per public answer
// every page reads, named by the answer's canonical path. It reads the answer through the API itself,
// at most once per period and one read at a time, and keeps the last good copy in its storage, so the
// copy outlives an eviction and an outage of Postgres. An object holds no socket and waits on nothing
// between requests, so it is billed only while it answers.
import { DurableObject } from "cloudflare:workers";
import type { Bindings } from "./env";
import { app } from "./index";
import { readInside, SharedReadCore, type SharedAnswer, type SharedCopy, type SharedRead as Read } from "./sharedReads";

const COPY = "copy";

export class SharedRead extends DurableObject<Bindings> {
  private readonly core = new SharedReadCore({
    store: { get: () => this.ctx.storage.get<SharedCopy>(COPY), put: (copy) => this.ctx.storage.put(COPY, copy) },
    read: (key) => readInside(app, this.env, key),
    version: this.env.CF_VERSION_METADATA.id,
  });

  /** The answer, from the copy while it is due, else read again; the last good copy, marked stale, when Postgres cannot answer. */
  serve(read: Read): Promise<SharedAnswer> {
    return this.core.serve(read);
  }

  /** Keeps a body the indexer read for a live room as this answer's copy (./indexer), so a page with a viewer reloads fresh. */
  keep(body: string, readAt: number): Promise<void> {
    return this.core.keep(body, readAt);
  }
}
