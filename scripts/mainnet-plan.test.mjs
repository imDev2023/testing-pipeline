// Tests for scripts/mainnet-plan.mjs. Run with: node --test scripts/mainnet-plan.test.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { parseDecisions } from './decisions.mjs';
import { checkPlan } from './mainnet-plan.mjs';

const ISSUE = 'https://github.com/imDev2023/testing-pipeline/issues/320';

function block(id, answer, specifiedIn = '[`docs/mainnet.md`, Costs](mainnet.md#costs)') {
  return [
    `### ${id}: A title`,
    '',
    '- Question: What is asked?',
    `- Answer: ${answer}`,
    '- Alternatives: None recorded.',
    `- Specified in: ${specifiedIn}`,
    '- Changes by: spec only',
    '- Status: default',
    `- Decided: 2026-12-06 in [The mainnet plan](${ISSUE})`,
    '',
  ].join('\n');
}

const register = (...blocks) => parseDecisions(['# Decision register', '', '## Suite (SUITE)', '', ...blocks].join('\n')).decisions;

const OWNER = block('SUITE-70', "Owner's call: Neon's Launch plan, about $15 a month.");
const SESSION = block('SUITE-71', 'The same program ids as on devnet.');

const costRow = (source = '[Neon pricing](https://neon.com/pricing)', read = '2026-12-06', decision = '`SUITE-70`') =>
  `| Neon Launch | monthly | $15 | ${decision} | ${source} | ${read} |`;

function plan({ owner = ['- `SUITE-70`: the database plan.'], rows = [costRow()], first = '## Owner decisions', extra = '' } = {}) {
  return [
    '# The mainnet plan',
    '',
    'Intro.',
    '',
    first,
    '',
    ...owner,
    '',
    '## Costs',
    '',
    '| Line | When | Cost | Decision | Source | Read |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
    extra,
    '',
  ].join('\n');
}

const messages = (markdown, decisions = register(OWNER, SESSION)) => checkPlan(markdown, decisions).map((p) => p.message);

test('a plan whose owner decisions and costs are all in order has no problems', () => {
  assert.deepEqual(messages(plan()), []);
});

test('a cost line with no public page behind it is refused', () => {
  const [problem] = messages(plan({ rows: [costRow('the vendor told us')] }));
  assert.match(problem, /Neon Launch.*no link to a public page/);
});

test('a cost line with no date its page was read is refused', () => {
  const [problem] = messages(plan({ rows: [costRow(undefined, 'December')] }));
  assert.match(problem, /Neon Launch.*no date \(YYYY-MM-DD\)/);
});

test('the owner decisions must be the plan\'s first section', () => {
  const [problem] = messages(plan({ first: '## Background' }));
  assert.match(problem, /first section must be "## Owner decisions"/);
});

test('an owner\'s call in the register that the top of the plan leaves out is refused', () => {
  const [problem] = messages(plan({ owner: ['- Nothing yet.'], rows: [costRow(undefined, undefined, '`SUITE-71`')] }));
  assert.match(problem, /SUITE-70 is an owner's call on this plan but is not listed under "## Owner decisions"/);
});

test('a decision listed at the top must be an owner\'s call on this plan in the register', () => {
  const missing = messages(plan({ owner: ['- `SUITE-70`: the database.', '- `SUITE-99`: nowhere.'] }));
  assert.deepEqual(missing, ['SUITE-99 is listed under "## Owner decisions" but the register has no such decision']);
  const notOwners = messages(plan({ owner: ['- `SUITE-70`: the database.', '- `SUITE-71`: the ids.'] }));
  assert.deepEqual(notOwners, [`SUITE-71 is listed under "## Owner decisions" but its Answer in the register does not start with "Owner's call:"`]);
  const elsewhere = block('SUITE-72', "Owner's call: something.", '[`docs/spec/README.md`, Names](spec/README.md#names)');
  const offPlan = messages(plan({ owner: ['- `SUITE-70`: the database.', '- `SUITE-72`: elsewhere.'] }), register(OWNER, SESSION, elsewhere));
  assert.deepEqual(offPlan, ['SUITE-72 is listed under "## Owner decisions" but the register specifies it elsewhere than docs/mainnet.md']);
});

test('every cost line names an owner decision the owner approves it by', () => {
  assert.match(messages(plan({ rows: [costRow(undefined, undefined, 'none')] }))[0], /Neon Launch.*names no owner decision/);
  assert.match(messages(plan({ rows: [costRow(undefined, undefined, '`SUITE-71`')] }))[0], /Neon Launch.*SUITE-71.*not listed under "## Owner decisions"/);
});

test('a plan without a costs table is refused', () => {
  assert.deepEqual(messages(plan({ rows: [] })), ['the plan has no "## Costs" table with a line per cost']);
});

test('every decision the plan names must be in the register', () => {
  assert.deepEqual(messages(plan({ extra: 'This rests on `SUITE-71` and `HOOK-999`.' })), [
    'HOOK-999 is named in the plan but the register has no such decision',
  ]);
});

test('an unknown decision anywhere in the owner decisions, beyond a bullet\'s leading ID, is refused', () => {
  const prose = messages(plan({ owner: ['Each stands as `SUITE-998`\'s recommendation.', '- `SUITE-70`: the database; see also `SUITE-999`.'] }));
  assert.deepEqual(prose, [
    'SUITE-998 is named in the plan but the register has no such decision',
    'SUITE-999 is named in the plan but the register has no such decision',
  ]);
  const notOwners = messages(plan({ first: '## Background', owner: ['Something about `SUITE-997`.'] }));
  assert.ok(notOwners.includes('SUITE-997 is named in the plan but the register has no such decision'), notOwners.join('\n'));
});

test('the repository\'s own plan passes the check', () => {
  const script = fileURLToPath(new URL('./mainnet-plan.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /docs\/mainnet\.md: \d+ owner decisions, \d+ costs, no problems/);
});
