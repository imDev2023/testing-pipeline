// Each market's Canary summary, kept in Postgres (#279; terminal-db's `canary_summaries`): what its row
// says (./canaryView's `marketSummary`) and what its strategy's row takes from it, worked out from its
// latest results the first time a page asks after they change, then read as a few hundred bytes. Before
// this, every page of markets, the home page's counts and every strategy row read every record, whose
// JSON is most of what Canary stores: 15 MB for one home page view once a sweep was stored.
//
// A kept summary is used only while its stamp matches: the latest results' ids, as Postgres digests
// them, and `code`, the version of the code reading them (the Worker's), so a new run, a deploy that
// words a lead differently, or an upgrade's first results make the next read work it out again.
import { createHash } from "node:crypto";
import { and, asc, inArray, sql, type SQL } from "drizzle-orm";
import { canaryResults, canarySummaries, type CanaryRecord, type CanaryVersion, type Db, type StoredCanaryResult } from "terminal-db";
import { inCheckOrder, marketSummary, ordinaryTrade, strandedBy, type MarketSummary, type OrdinaryTrade } from "./canaryView";

/** What a strategy's row takes from one market: its `readable` and `cost` results, read as `strategySummary` reads them. */
export type StrategyPart = { run_at: string; stranded: boolean; ordinary: OrdinaryTrade | null };

/** One market's summary under one version, and what its strategy's row takes from it (null with no `readable` or `cost` result). */
type Summary = { market: MarketSummary | null; strategy: StrategyPart | null };

/**
 * What a reader takes of each summary, and only that is read: a market row's whole summary, a strategy
 * row's part, or the lead's outcome alone, which the home page counts.
 */
export type Picks = { market: MarketSummary | null; strategy: StrategyPart | null; lead: { run_at: string; outcome: string | null } | null };
const PICKED: Record<keyof Picks, SQL> = {
  market: sql`s.summary->'market'`,
  strategy: sql`s.summary->'strategy'`,
  lead: sql`case when s.summary->'market' = 'null'::jsonb then null else jsonb_build_object('run_at', s.summary->'market'->'run_at', 'outcome', s.summary->'market'->'lead'->'outcome') end`,
};
const pickOf = <P extends keyof Picks>(summary: Summary, pick: P): Picks[P] =>
  (pick === "lead" ? (summary.market ? { run_at: summary.market.run_at, outcome: summary.market.lead?.outcome ?? null } : null) : summary[pick as "market" | "strategy"]) as Picks[P];

/** One market's pick, with the strategy program whose version it is under. */
export type KeptSummary<P extends keyof Picks> = { program: string; value: Picks[P] };

/** How many markets one read of full records or one write names, well inside Postgres's parameter limit. */
const CHUNK = 300;

/** The markets whose summaries are read: those named, every market of the strategies named, or, with neither, every market; each under its strategy's current version, or under `version` alone. */
export type SummariesOf = { markets?: readonly string[]; strategies?: readonly string[]; version?: CanaryVersion };

const digest = (ids: string[]) =>
  createHash("md5")
    .update([...ids].sort().join(","))
    .digest("hex");

/** A market's summary and its strategy part, from its latest results under one version. */
function summarise(latest: StoredCanaryResult[]): Summary {
  const ordered = inCheckOrder(latest);
  const parts = ordered.filter((r) => r.check === "readable" || r.check === "cost");
  const strategy: StrategyPart | null = parts.length
    ? { run_at: parts.reduce((at, r) => (r.runAt > at ? r.runAt : at), parts[0]!.runAt).toISOString(), stranded: strandedBy(parts) !== null, ordinary: ordinaryTrade(parts) }
    : null;
  return { market: marketSummary(ordered), strategy };
}

/**
 * What `pick` names of the Canary summaries of the markets `of` names, by market; a market with no
 * latest results is left out. Summaries kept under another stamp are worked out from the records and
 * kept again; a failed write is logged, and the summary is still answered.
 */
export async function readCanarySummaries<P extends keyof Picks>(db: Db, of: SummariesOf, code: string, pick: P): Promise<Map<string, KeptSummary<P>>> {
  if ((of.markets && !of.markets.length) || (of.strategies && !of.strategies.length)) return new Map();
  const filters: SQL[] = [sql`r.latest`];
  if (of.markets) filters.push(sql`r.market in (${sql.join(of.markets.map((m) => sql`${m}`), sql`, `)})`);
  if (of.version) filters.push(sql`r.program = ${of.version.program} and r.deploy_slot = ${String(of.version.deploySlot)}::bigint`);
  // Under each market's strategy's current version, unless a version is named, as readCanaryCurrent reads them.
  const current = of.version
    ? sql``
    : sql`join markets m on m.address = r.market
          join (select program, max(deploy_slot) as deploy_slot from program_versions group by program) c
            on c.program = m.strategy_program and c.program = r.program and c.deploy_slot = r.deploy_slot`;
  if (of.strategies && !of.version) filters.push(sql`m.strategy_program in (${sql.join(of.strategies.map((s) => sql`${s}`), sql`, `)})`);
  // A kept summary that is current is read as its pick alone; one that is not, as what working it out again needs.
  const rows = await db.execute<{ market: string; program: string; fresh: boolean; deploy_slot: string | null; ids: string | null; picked: Picks[P] }>(sql`
    with f as (
      select r.market, r.program, r.deploy_slot, md5(string_agg(r.id, ',' order by r.id collate "C")) as ids
      from canary_results r ${current}
      where ${sql.join(filters, sql` and `)}
      group by r.market, r.program, r.deploy_slot
    )
    select f.market, f.program, s.stamp is not distinct from (${code} || ':' || f.ids) as fresh,
           case when s.stamp is distinct from (${code} || ':' || f.ids) then f.deploy_slot::text end as deploy_slot,
           case when s.stamp is distinct from (${code} || ':' || f.ids) then f.ids end as ids,
           case when s.stamp = ${code} || ':' || f.ids then ${PICKED[pick]} end as picked
    from f
    left join canary_summaries s on s.market = f.market and s.program = f.program and s.deploy_slot = f.deploy_slot
    order by f.market
  `);
  const out = new Map<string, KeptSummary<P>>();
  const stale: { market: string; program: string; deploySlot: bigint; ids: string }[] = [];
  for (const r of rows) {
    if (r.fresh) out.set(r.market, { program: r.program, value: r.picked });
    else stale.push({ market: r.market, program: r.program, deploySlot: BigInt(r.deploy_slot!), ids: r.ids! });
  }
  for (let i = 0; i < stale.length; i += CHUNK) {
    const part = stale.slice(i, i + CHUNK);
    const records = await db
      .select()
      .from(canaryResults)
      .where(
        and(
          sql`${canaryResults.latest}`,
          inArray(canaryResults.market, part.map((s) => s.market)),
          sql`(${canaryResults.market}, ${canaryResults.program}, ${canaryResults.deploySlot}) in (${sql.join(
            part.map((s) => sql`(${s.market}, ${s.program}, ${String(s.deploySlot)}::bigint)`),
            sql`, `,
          )})`,
        ),
      )
      .orderBy(asc(canaryResults.market), asc(canaryResults.check));
    const kept: (typeof canarySummaries.$inferInsert)[] = [];
    for (const s of part) {
      const latest = records
        .filter((r) => r.market === s.market && r.program === s.program && r.deploySlot === s.deploySlot)
        .map((r): StoredCanaryResult => ({ ...r, outcome: r.outcome as StoredCanaryResult["outcome"], slot: Number(r.slot), record: r.record as StoredCanaryResult["record"] }));
      const summary = summarise(latest);
      out.set(s.market, { program: s.program, value: pickOf(summary, pick) });
      // Kept only when it was worked out from the very results the stamp names: a run that landed between the two reads is summarised on the next.
      if (digest(latest.map((r) => r.id)) === s.ids) kept.push({ market: s.market, program: s.program, deploySlot: s.deploySlot, stamp: `${code}:${s.ids}`, summary, updatedAt: new Date() });
    }
    await keep(db, kept);
  }
  return out;
}

/** Keeps summaries, replacing those kept under another stamp; a failed write is logged, since the next read works them out again. */
async function keep(db: Db, rows: (typeof canarySummaries.$inferInsert)[]): Promise<boolean> {
  if (!rows.length) return false;
  try {
    await db
      .insert(canarySummaries)
      .values(rows)
      .onConflictDoUpdate({ target: [canarySummaries.market, canarySummaries.program, canarySummaries.deploySlot], set: { stamp: sql`excluded.stamp`, summary: sql`excluded.summary`, updatedAt: sql`excluded.updated_at` } });
    return true;
  } catch (e) {
    console.error(`keeping ${rows.length} Canary summaries failed; the next read works them out again`, e);
    return false;
  }
}

/**
 * Keeps a market's summary as a run stores its results (./canaryRunCore), from the records in hand,
 * so no page reads them back to work it out: only when they are every latest result the market has
 * under the version, which a sweep's are; otherwise the next read works it out. True when it kept it.
 */
export async function keepCanarySummary(db: Db, stored: { runId: bigint; version: CanaryVersion; market: string; records: readonly CanaryRecord[] }, code: string): Promise<boolean> {
  const { version, market } = stored;
  const [row] = await db.execute<{ ids: string | null }>(sql`
    select md5(string_agg(id, ',' order by id collate "C")) as ids from canary_results
    where latest and market = ${market} and program = ${version.program} and deploy_slot = ${String(version.deploySlot)}::bigint
  `);
  if (!row?.ids || row.ids !== digest(stored.records.map((r) => r.id))) return false;
  const latest = stored.records.map(
    (record): StoredCanaryResult => ({ id: record.id, runId: stored.runId, program: version.program, deploySlot: version.deploySlot, market, check: record.check, outcome: record.outcome, slot: record.slot, runAt: new Date(record.run_at * 1000), latest: true, record: record as CanaryRecord }),
  );
  return keep(db, [{ market, program: version.program, deploySlot: version.deploySlot, stamp: `${code}:${row.ids}`, summary: summarise(latest), updatedAt: new Date() }]);
}
