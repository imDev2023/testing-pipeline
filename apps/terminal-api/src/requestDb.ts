// A database client per request for the read endpoints: opened on first use, so a request that
// needs none never wakes Postgres, and closed once the handler is done with it. A GET route that
// reads Postgres takes `readsPostgres`, which passes the tighter limit on reads Postgres answers for
// one reader alone first (#304, ./rateLimits); each route names it, never a sub-app's `use` with no
// path, which a sub-app mounted at "/" would run for every request the API gets.
import type { Context, MiddlewareHandler } from "hono";
import { createDb, type Db } from "terminal-db";
import type { AppEnv } from "./index";
import { limitDatabaseReads } from "./rateLimits";

export type DbEnv = AppEnv & { Variables: { db: () => Db } };

export const requestDb: MiddlewareHandler<DbEnv> = async (c, next) => {
  let client: ReturnType<typeof createDb> | null = null;
  c.set("db", () => (client ??= createDb(c.env.HYPERDRIVE.connectionString, { consumer: `${c.env.SHARED_ANSWER_INNER ? "shared" : "api"}:${c.req.method} ${c.req.routePath}` })).db);
  try {
    await next();
  } finally {
    if (client) c.executionCtx.waitUntil((client as ReturnType<typeof createDb>).close());
  }
};

export const dbOf = (c: Context<DbEnv>): Db => c.var.db();

/** A GET route's reads of Postgres: counted against the tighter limit (./rateLimits), then given their client. */
export const readsPostgres: MiddlewareHandler<DbEnv> = (c, next) =>
  limitDatabaseReads(c, async () => {
    await requestDb(c, next);
  });
