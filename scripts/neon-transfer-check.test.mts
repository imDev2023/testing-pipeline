// Tests for scripts/neon-transfer-check.ts (#283). Run with: node --test scripts/neon-transfer-check.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { TRANSFER_BUDGET, TRANSFER_WARNING } from "../apps/terminal-api/src/config.ts";
import { assess, ISSUE_TITLE, report, type NeonProject } from "./neon-transfer-check.mts";

const GB = 1_000_000_000;
const RUN = "https://github.com/imDev2023/testing-pipeline/actions/runs/1";

/** The project as Neon's API answers it ten days into December, `used` bytes moved so far. */
const project = (used: number, created = "2026-11-28T14:22:06Z"): NeonProject => ({
  id: "noisy-bar-93968196",
  name: "terminal-devnet",
  data_transfer_bytes: used,
  consumption_period_start: "2026-12-01T00:00:00Z",
  consumption_period_end: "2027-01-01T00:00:00Z",
  created_at: created,
});
const TEN_DAYS_IN = new Date("2026-12-11T00:00:00Z");

/** A `gh` that answers the open issues it is given and records every call. */
function fakeGh(open: { number: number; title: string }[] = []) {
  const calls: string[][] = [];
  const gh = (args: string[]) => {
    calls.push(args);
    return args[1] === "list" ? JSON.stringify(open) : "";
  };
  return { gh, calls };
}

test("projects the month's transfer from what the period has moved so far", () => {
  const a = assess(project(1 * GB), TEN_DAYS_IN);
  assert.equal(a.used, 1 * GB);
  assert.equal(Math.round(a.projected), Math.round((1 * GB * 31) / 10));
  assert.equal(a.warnAt, TRANSFER_BUDGET.monthlyBytes * TRANSFER_WARNING.share);
  // A project made during the period is projected from when it was made.
  const young = assess(project(1 * GB, "2026-12-06T00:00:00Z"), TEN_DAYS_IN);
  assert.equal(Math.round(young.projected), Math.round((1 * GB * 26) / 5));
});

test("measures the rate over at least a day, so an ordinary burst early in the month warns of nothing", () => {
  // 06:41 UTC on the 1st, 6.7 hours in: a deploy and a Canary sweep moving 30 MB are no month's pace,
  // while a gigabyte by then, as the hosted deployment moved in November's first hours, is.
  const early = new Date("2026-12-01T06:41:00Z");
  const quiet = fakeGh();
  const burst = assess(project(0.03 * GB), early);
  assert.equal(Math.round(burst.projected), Math.round(0.03 * GB * 31));
  assert.equal(report(burst, { gh: quiet.gh, repo: "imDev2023/testing-pipeline", runUrl: RUN }), "quiet");
  const loud = fakeGh();
  assert.equal(report(assess(project(1 * GB), early), { gh: loud.gh, repo: "imDev2023/testing-pipeline", runUrl: RUN }), "opened");
});

test("never projects below what is already moved, so a project made in its period's last day still warns", () => {
  // Made 6 hours before the period's end, its rate is measured over the day's minimum, longer than the
  // period it has left: 4 GB moved would project to 1 GB, under the warning, though it is already past it.
  const lastDay = new Date("2026-12-31T23:00:00Z");
  const a = assess(project(4 * GB, "2026-12-31T18:00:00Z"), lastDay);
  assert.equal(a.projected, 4 * GB);
  const { gh } = fakeGh();
  assert.equal(report(a, { gh, repo: "imDev2023/testing-pipeline", runUrl: RUN }), "opened");
  // Under the warning it stays quiet, the projection then being what it has moved.
  const small = assess(project(0.5 * GB, "2026-12-31T18:00:00Z"), lastDay);
  assert.equal(small.projected, 0.5 * GB);
  assert.equal(report(small, { gh: fakeGh().gh, repo: "imDev2023/testing-pipeline", runUrl: RUN }), "quiet");
});

test("opens an issue when the projection passes the warning share", () => {
  const { gh, calls } = fakeGh();
  const a = assess(project(1.2 * GB), TEN_DAYS_IN);
  assert.ok(a.projected > a.warnAt);
  assert.equal(report(a, { gh, repo: "imDev2023/testing-pipeline", runUrl: RUN }), "opened");
  const create = calls.find((c) => c[0] === "issue" && c[1] === "create");
  assert.ok(create, "an issue is opened");
  assert.equal(create[create.indexOf("--title") + 1], ISSUE_TITLE);
  const body = create[create.indexOf("--body") + 1]!;
  assert.match(body, /1\.20 GB/);
  assert.match(body, /3\.72 GB/);
  assert.match(body, new RegExp(RUN));
});

test("comments on the issue already open rather than opening another", () => {
  const { gh, calls } = fakeGh([{ number: 301, title: ISSUE_TITLE }]);
  assert.equal(report(assess(project(1.2 * GB), TEN_DAYS_IN), { gh, repo: "imDev2023/testing-pipeline", runUrl: RUN }), "commented");
  assert.ok(calls.some((c) => c[0] === "issue" && c[1] === "comment" && c[2] === "301"));
  assert.ok(!calls.some((c) => c[1] === "create"));
});

test("stays quiet while the projection is under the warning share", () => {
  const { gh, calls } = fakeGh();
  const a = assess(project(0.5 * GB), TEN_DAYS_IN);
  assert.ok(a.projected < a.warnAt);
  assert.equal(report(a, { gh, repo: "imDev2023/testing-pipeline", runUrl: RUN }), "quiet");
  assert.deepEqual(calls, []);
});

test("temporary, #302: fails on purpose to show the real check still runs", () => assert.fail("on purpose"));
