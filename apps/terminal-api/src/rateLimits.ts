import type { Context, MiddlewareHandler, Next } from "hono";
import type { ApiError } from "./contract";
import { RATE_LIMIT_PERIOD_SECONDS } from "./config";
import type { AppEnv } from "./index";

/**
 * Every read counts against the reader's IP in the READS binding (PIPESCOPE-90), whose limit lives
 * in `wrangler.jsonc`; over it, the answer is a 429 that names the wait, in words and as
 * `Retry-After`, so the panel that asked can say so. Quotes, prepares and trade signatures (TRADES)
 * and reports (REPORTS, ./explanation) are counted by their own routes.
 */
export const limitReads: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") return next();
  // A shared answer's object reading it (./sharedAnswers): the reader who asked was counted already.
  if (c.env.SHARED_ANSWER_INNER) return next();
  // A quote is counted with the prepares and trade signatures instead (limitTrades).
  if (c.req.path === "/v1/quote") return next();
  return countAsRead(c, next);
};

/**
 * The reads Postgres answers for one reader alone, in the DATABASE_READS binding (#304), on top of the reads'
 * own limit: a shared answer (./sharedAnswers) costs Postgres one read per period however many ask, but a read
 * no copy serves (a sorted or filtered page, a later page, a market's panels) is read again each time it is
 * asked, so how often one address may ask it is held tighter. Every route that opens Postgres for a GET passes
 * here (./requestDb, and the panels that open it themselves); a shared answer's own read was counted already.
 */
export const limitDatabaseReads = async <E extends AppEnv>(c: Context<E>, next: Next): Promise<Response | void> => {
  if ((c.req.method !== "GET" && c.req.method !== "HEAD") || c.env.SHARED_ANSWER_INNER) return next();
  const { success } = await c.env.DATABASE_READS.limit({ key: c.req.header("cf-connecting-ip") ?? "unknown" });
  if (success) return next();
  return refuse(c);
};

/** Quotes, prepares and trade signatures together, in the TRADES binding (PIPESCOPE-90). */
export const limitTrades: MiddlewareHandler<AppEnv> = async (c, next) => {
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const { success } = await c.env.TRADES.limit({ key: ip });
  if (success) return next();
  return refuse(c);
};

/** Counts any request as a read: the keeper runner's heartbeats, whose signature check anyone could otherwise make the API run without end. */
export const countAsRead: MiddlewareHandler<AppEnv> = async (c, next) => {
  // Cloudflare sets the client's address on every request and refuses one that brings its own; `wrangler
  // dev` sets the local caller's unless the request names one. The web Worker's server reads name their
  // reader's over its service binding (terminal-web's src/apiTransport.server.ts, PIPESCOPE-224), since
  // a Worker's plain fetch loses it: hosted, every one arrives as Cloudflare's 2a06:98c0:3600::103.
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const { success } = await c.env.READS.limit({ key: ip });
  if (success) return next();
  return refuse(c);
};

/** The 429 every limit answers with, naming the wait in words and as `Retry-After`. */
export const refuse = <E extends AppEnv>(c: Context<E>) => {
  c.header("Retry-After", String(RATE_LIMIT_PERIOD_SECONDS));
  return c.json<ApiError>(
    { error: `Too many requests from your address. Try again in ${RATE_LIMIT_PERIOD_SECONDS} seconds.`, retryAfterSeconds: RATE_LIMIT_PERIOD_SECONDS },
    429,
  );
};
