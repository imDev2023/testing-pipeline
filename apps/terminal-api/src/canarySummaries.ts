// Each market's Canary summary, kept in Postgres (#279; terminal-db's `canary_summaries`): what its row
// says (./canaryView's `marketSummary`) and what its strategy's row takes from it, worked out from its
// latest results once, then read as a few hundred bytes, or counted in Postgres for the home page's
// numbers and the strategies' rows. Before this, every page of markets, the home page's counts and
// every strategy row read every record, whose JSON is most of what Canary stores: 15 MB for one home
// page view once a sweep was stored.
//
// A kept summary is used only while its stamp matches: the latest results' ids, as Postgres digests
// them, and CANARY_SUMMARY_VERSION, the version of the code that works it out, so a new run, a change
// to what a summary says or an upgrade's first results make the next read work it out again. A run
// keeps its markets' summaries as it stores their results (`keepCanarySummary`), so after a sweep no
// page reads the records back.
import { createHash } from "node:crypto";
import { and, asc, inArray, sql, type SQL } from "drizzle-orm";
import { canaryResults, canarySummaries, type CanaryRecord, type CanaryVersion, type Db, type StoredCanaryResult } from "terminal-db";
import { CANARY_SUMMARY_VERSION } from "./config";
import { bandedOrdinaryTrade, BANDS_WORST_LAST, inCheckOrder, marketSummary, strandedBy, strategySummaryOf, worseBand, type BandedOrdinaryTrade, type LeadCounts, type MarketSummary, type StrategyFigures, type StrategySummary } from "./canaryView";

/** What a strategy's row takes from one market: its `readable` and `cost` results, read as `strategySummary` reads them, the ordinary trade with the band Canary named for it (#288). */
export type StrategyPart = { run_at: string; stranded: boolean; ordinary: BandedOrdinaryTrade | null };

/** One market's summary under one version, and what its strategy's row takes from it (null with no `readable` or `cost` result). */
type Summary = { market: MarketSummary | null; strategy: StrategyPart | null };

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
    ? { run_at: parts.reduce((at, r) => (r.runAt > at ? r.runAt : at), parts[0]!.runAt).toISOString(), stranded: strandedBy(parts) !== null, ordinary: bandedOrdinaryTrade(parts) }
    : null;
  return { market: marketSummary(ordered), strategy };
}

const none = (of: SummariesOf) => (of.markets !== undefined && !of.markets.length) || (of.strategies !== undefined && !of.strategies.length);

/**
 * `f`: each market `of` names, with the strategy program and deploy slot its results are under and
 * the digest of its latest results' ids; and `stamp`, what a summary kept current for it is stamped.
 */
function fingerprints(of: SummariesOf, version: number): { cte: SQL; stamp: SQL } {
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
  return {
    cte: sql`with f as (
      select r.market, r.program, r.deploy_slot, md5(string_agg(r.id, ',' order by r.id collate "C")) as ids
      from canary_results r ${current}
      where ${sql.join(filters, sql` and `)}
      group by r.market, r.program, r.deploy_slot
    )`,
    stamp: sql`(${`v${version}`} || ':' || f.ids)`,
  };
}

type Stale = { market: string; program: string; deploySlot: bigint; ids: string };
type WorkedOut = { market: string; program: string; summary: Summary; kept: boolean };

/**
 * Works out each stale market's summary from its records and keeps it, a chunk at a time; says of each
 * whether it was kept. One is kept only when it was worked out from the very results its stamp names,
 * so a run that landed between the two reads is summarised on the next.
 */
async function workOut(db: Db, stale: Stale[], version: number): Promise<WorkedOut[]> {
  const out: WorkedOut[] = [];
  for (let i = 0; i < stale.length; i += CHUNK) {
    const part = stale.slice(i, i + CHUNK);
    const records = await db
      .select()
      .from(canaryResults)
      .where(
        and(
          sql`${canaryResults.latest}`,
          inArray(
            canaryResults.market,
            part.map((s) => s.market),
          ),
          sql`(${canaryResults.market}, ${canaryResults.program}, ${canaryResults.deploySlot}) in (${sql.join(
            part.map((s) => sql`(${s.market}, ${s.program}, ${String(s.deploySlot)}::bigint)`),
            sql`, `,
          )})`,
        ),
      )
      .orderBy(asc(canaryResults.market), asc(canaryResults.check));
    const worked = part.map((s) => {
      const latest = records
        .filter((r) => r.market === s.market && r.program === s.program && r.deploySlot === s.deploySlot)
        .map((r): StoredCanaryResult => ({ ...r, outcome: r.outcome as StoredCanaryResult["outcome"], slot: Number(r.slot), record: r.record as StoredCanaryResult["record"] }));
      return { ...s, summary: summarise(latest), exact: digest(latest.map((r) => r.id)) === s.ids };
    });
    const keptAll = await keep(
      db,
      worked.filter((w) => w.exact).map((w) => ({ market: w.market, program: w.program, deploySlot: w.deploySlot, stamp: `v${version}:${w.ids}`, summary: w.summary, updatedAt: new Date() })),
    );
    for (const w of worked) out.push({ market: w.market, program: w.program, summary: w.summary, kept: keptAll && w.exact });
  }
  return out;
}

/**
 * The markets worked out in this request, left out of a sum in Postgres and added from what was worked
 * out, so a run that lands between the two statements can neither count a market twice nor leave it out.
 */
const besides = (worked: readonly WorkedOut[]): SQL => (worked.length ? sql`and f.market not in (${sql.join(worked.map((w) => sql`${w.market}`), sql`, `)})` : sql``);

/** Works out and keeps every summary `of` names that is not current; returns those it worked out. */
async function refresh(db: Db, of: SummariesOf, version: number): Promise<WorkedOut[]> {
  const { cte, stamp } = fingerprints(of, version);
  const stale = await db.execute<{ market: string; program: string; deploy_slot: string; ids: string }>(sql`
    ${cte}
    select f.market, f.program, f.deploy_slot::text as deploy_slot, f.ids
    from f left join canary_summaries s on s.market = f.market and s.program = f.program and s.deploy_slot = f.deploy_slot
    where s.stamp is distinct from ${stamp}
  `);
  return workOut(
    db,
    stale.map((r) => ({ market: r.market, program: r.program, deploySlot: BigInt(r.deploy_slot), ids: r.ids })),
    version,
  );
}

/**
 * The Canary summary of each market `of` names, as its row shows it, by market, with the strategy
 * program it is under; a market with no latest results is left out. Summaries not current are worked
 * out from the records and kept again; a failed write is logged, and the summary is still answered.
 */
export async function readCanarySummaries(db: Db, of: SummariesOf, version: number = CANARY_SUMMARY_VERSION): Promise<Map<string, { program: string; summary: MarketSummary | null }>> {
  if (none(of)) return new Map();
  const { cte, stamp } = fingerprints(of, version);
  // A current summary is read as its row's part alone; one that is not, as what working it out again needs.
  const rows = await db.execute<{ market: string; program: string; fresh: boolean; deploy_slot: string | null; ids: string | null; summary: MarketSummary | null }>(sql`
    ${cte}
    select f.market, f.program, s.stamp is not distinct from ${stamp} as fresh,
           case when s.stamp is distinct from ${stamp} then f.deploy_slot::text end as deploy_slot,
           case when s.stamp is distinct from ${stamp} then f.ids end as ids,
           case when s.stamp = ${stamp} then s.summary->'market' end as summary
    from f left join canary_summaries s on s.market = f.market and s.program = f.program and s.deploy_slot = f.deploy_slot
  `);
  const out = new Map<string, { program: string; summary: MarketSummary | null }>();
  const stale: Stale[] = [];
  for (const r of rows) {
    if (r.fresh) out.set(r.market, { program: r.program, summary: r.summary });
    else stale.push({ market: r.market, program: r.program, deploySlot: BigInt(r.deploy_slot!), ids: r.ids! });
  }
  for (const w of await workOut(db, stale, version)) out.set(w.market, { program: w.program, summary: w.summary.market });
  return out;
}

/**
 * The markets `of` names counted by the lead their rows show (./canaryView's `LeadCounts`), with when
 * the newest of their results ran: counted in Postgres from the kept summaries, once every one is
 * current, and those that could not be kept added from what was worked out.
 */
export async function readCanaryLeadCounts(db: Db, of: SummariesOf, version: number = CANARY_SUMMARY_VERSION): Promise<{ counts: LeadCounts; runAt: string | null }> {
  const counts: LeadCounts = { checked: 0, nothing_flagged: 0, warn: 0, fail: 0, refuses: 0 };
  let runAt: string | null = null;
  const add = (outcome: string | null, n: number, at: string | null) => {
    counts.checked += n;
    if (outcome === null) counts.nothing_flagged += n;
    else if (outcome === "fail") counts.fail += n;
    else if (outcome === "warn") counts.warn += n;
    else counts.refuses += n;
    if (at !== null && (runAt === null || at > runAt)) runAt = at;
  };
  if (none(of)) return { counts, runAt };
  const worked = await refresh(db, of, version);
  const { cte, stamp } = fingerprints(of, version);
  const rows = await db.execute<{ outcome: string | null; n: number; run_at: string | null }>(sql`
    ${cte}
    select s.summary->'market'->'lead'->>'outcome' as outcome, count(*)::int as n, max(s.summary->'market'->>'run_at') as run_at
    from f join canary_summaries s on s.market = f.market and s.program = f.program and s.deploy_slot = f.deploy_slot
    where s.stamp = ${stamp} and s.summary->'market' <> 'null'::jsonb ${besides(worked)}
    group by 1
  `);
  for (const r of rows) add(r.outcome, Number(r.n), r.run_at);
  for (const w of worked) if (w.summary.market) add(w.summary.market.lead?.outcome ?? null, 1, w.summary.market.run_at);
  return { counts, runAt };
}

/**
 * Each strategy's Canary summary from its markets' `readable` and `cost` results (./canaryView's
 * `strategySummaryOf`), by strategy program, for the markets `of` names: their figures summed in
 * Postgres from the kept summaries, once every one is current, and those that could not be kept added
 * from what was worked out. A strategy none of whose markets has such a result is left out.
 */
export async function readCanaryStrategySummaries(db: Db, of: SummariesOf, version: number = CANARY_SUMMARY_VERSION): Promise<Map<string, StrategySummary>> {
  const figures = new Map<string, StrategyFigures>();
  const add = (program: string, more: StrategyFigures) => {
    const was = figures.get(program);
    if (!was) return void figures.set(program, more);
    figures.set(program, {
      markets: was.markets + more.markets,
      stranded: was.stranded + more.stranded,
      minPpm: was.minPpm === null ? more.minPpm : more.minPpm === null ? was.minPpm : Math.min(was.minPpm, more.minPpm),
      maxPpm: was.maxPpm === null ? more.maxPpm : more.maxPpm === null ? was.maxPpm : Math.max(was.maxPpm, more.maxPpm),
      words: [...new Set([...was.words, ...more.words])],
      runAt: was.runAt > more.runAt ? was.runAt : more.runAt,
      worstBand: worseBand(was.worstBand, more.worstBand),
    });
  };
  if (!none(of)) {
    const worked = await refresh(db, of, version);
    const { cte, stamp } = fingerprints(of, version);
    const part = sql`s.summary->'strategy'`;
    // The worst band among the markets, as its place in BANDS_WORST_LAST.
    const bandRank = sql.raw(`case ${BANDS_WORST_LAST.map((band, i) => `when s.summary->'strategy'->'ordinary'->>'band' = '${band}' then ${i}`).join(" ")} end`);
    const rows = await db.execute<{ program: string; markets: number; stranded: number; min_ppm: string | null; max_ppm: string | null; words: string[] | null; run_at: string; worst_band: number | null }>(sql`
      ${cte}
      -- The sizes as JSON: this client reads Postgres arrays as text.
      select f.program, count(*)::int as markets,
             count(*) filter (where (${part}->>'stranded')::boolean)::int as stranded,
             min((${part}->'ordinary'->>'return_ppm')::numeric)::text as min_ppm,
             max((${part}->'ordinary'->>'return_ppm')::numeric)::text as max_ppm,
             to_jsonb(array_agg(distinct ${part}->'ordinary'->>'amount_words') filter (where ${part}->'ordinary' <> 'null'::jsonb)) as words,
             max(${part}->>'run_at') as run_at,
             max(${bandRank})::int as worst_band
      from f join canary_summaries s on s.market = f.market and s.program = f.program and s.deploy_slot = f.deploy_slot
      where s.stamp = ${stamp} and ${part} <> 'null'::jsonb ${besides(worked)}
      group by f.program
    `);
    for (const r of rows) add(r.program, { markets: Number(r.markets), stranded: Number(r.stranded), minPpm: r.min_ppm === null ? null : Number(r.min_ppm), maxPpm: r.max_ppm === null ? null : Number(r.max_ppm), words: r.words ?? [], runAt: r.run_at, worstBand: r.worst_band === null ? null : (BANDS_WORST_LAST[r.worst_band] ?? null) });
    for (const w of worked) {
      const p = w.summary.strategy;
      if (p) add(w.program, { markets: 1, stranded: p.stranded ? 1 : 0, minPpm: p.ordinary?.return_ppm ?? null, maxPpm: p.ordinary?.return_ppm ?? null, words: p.ordinary ? [p.ordinary.amount_words] : [], runAt: p.run_at, worstBand: p.ordinary?.band ?? null });
    }
  }
  return new Map([...figures].map(([program, f]) => [program, strategySummaryOf(f)]));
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

const storedOf = (record: CanaryRecord, runId: bigint, version: CanaryVersion, market: string): StoredCanaryResult => ({
  id: record.id,
  runId,
  program: version.program,
  deploySlot: version.deploySlot,
  market,
  check: record.check,
  outcome: record.outcome,
  slot: record.slot,
  runAt: new Date(record.run_at * 1000),
  latest: true,
  record,
});

/** A market's summary from a run's records, as `keepCanarySummary` keeps it: what a page shows, and what its strategy's row takes. */
export function summariseRecords(records: readonly CanaryRecord[]): Summary {
  return summarise(records.map((record) => storedOf(record, 0n, { program: record.strategy ?? "", deploySlot: BigInt(record.strategy_version.deploy_slot ?? 0) }, record.market)));
}

/**
 * Keeps a market's summary as a run stores its results (./canaryRunCore), from the records in hand,
 * so no page reads them back to work it out: only when they are every latest result the market has
 * under the version, which a sweep's are; otherwise the next read works it out. True when it kept it.
 */
export async function keepCanarySummary(db: Db, stored: { runId: bigint; version: CanaryVersion; market: string; records: readonly CanaryRecord[] }, summaryVersion: number = CANARY_SUMMARY_VERSION): Promise<boolean> {
  const { version, market } = stored;
  // Never fails the run that stored the results: a summary not kept is worked out by the next read.
  try {
    const [row] = await db.execute<{ ids: string | null }>(sql`
      select md5(string_agg(id, ',' order by id collate "C")) as ids from canary_results
      where latest and market = ${market} and program = ${version.program} and deploy_slot = ${String(version.deploySlot)}::bigint
    `);
    if (!row?.ids || row.ids !== digest(stored.records.map((r) => r.id))) return false;
    const latest = stored.records.map((record) => storedOf(record, stored.runId, version, market));
    return await keep(db, [{ market, program: version.program, deploySlot: version.deploySlot, stamp: `v${summaryVersion}:${row.ids}`, summary: summarise(latest), updatedAt: new Date() }]);
  } catch (e) {
    console.error(`keeping ${market}'s Canary summary failed; the next read works it out`, e);
    return false;
  }
}
