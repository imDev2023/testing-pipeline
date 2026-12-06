#!/usr/bin/env node
// Checks the mainnet plan, docs/mainnet.md, against its ticket's rules (#320):
//
//   node scripts/mainnet-plan.mjs --check
//
// Plain Node, no dependencies, beside scripts/decisions.mjs, whose parser it reuses.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseDecisions } from './decisions.mjs';

export const PLAN_FILE = 'mainnet.md';
export const OWNER_SECTION = 'Owner decisions';
/** How a register block marks a decision that is the owner's to make: its Answer starts with this. */
export const OWNERS_CALL = "Owner's call";

/** A decision ID in backticks, as the plan and the register write one. */
const ID = /`([A-Z][A-Z0-9]*-\d{2,})`/g;

const onThisPlan = (decision) => decision.specifiedIn?.kind === 'file' && decision.specifiedIn.href.split('#')[0] === PLAN_FILE;
const isOwnersCall = (decision) => decision.answer.startsWith(`${OWNERS_CALL}:`);

/** The table rows of a section: each as { line, cells } keyed by the header's names. */
function tableRows(lines, start, end) {
  const rows = [];
  let header = null;
  for (let index = start; index < end; index += 1) {
    const text = lines[index].trim();
    if (!text.startsWith('|')) {
      header = null;
      continue;
    }
    const cells = text.slice(1, text.endsWith('|') ? -1 : undefined).split('|').map((cell) => cell.trim());
    if (!header) {
      header = cells;
    } else if (!cells.every((cell) => /^:?-+:?$/.test(cell))) {
      rows.push({ line: index + 1, cells: Object.fromEntries(header.map((name, i) => [name, cells[i] ?? ''])) });
    }
  }
  return rows;
}

/** Every "## " section of the plan as { title, line, start, end } (line indexes, end exclusive). */
function sections(lines) {
  const found = [];
  lines.forEach((text, index) => {
    const match = /^## (.+?)\s*$/.exec(text);
    if (match) found.push({ title: match[1], line: index + 1, start: index + 1 });
  });
  found.forEach((section, i) => {
    section.end = i + 1 < found.length ? found[i + 1].start - 1 : lines.length;
  });
  return found;
}

/** Problems with the plan, each { line, message }; `decisions` is parseDecisions(register).decisions. */
export function checkPlan(markdown, decisions) {
  const lines = markdown.split('\n');
  const problems = [];
  const all = sections(lines);
  const top = all[0];
  if (!top || top.title !== OWNER_SECTION) {
    problems.push({ line: top?.line ?? 1, message: `the plan's first section must be "## ${OWNER_SECTION}"` });
  }
  const byId = new Map(decisions.map((decision) => [decision.id, decision]));
  const listed = new Set();
  const leadingIdOfLine = new Map(); // a bullet's leading ID, which the owner loop has checked already
  if (top?.title === OWNER_SECTION) {
    for (let index = top.start; index < top.end; index += 1) {
      const match = new RegExp(`^- ${ID.source}`).exec(lines[index]);
      if (!match) continue;
      const [, id] = match;
      listed.add(id);
      leadingIdOfLine.set(index, id);
      const decision = byId.get(id);
      const why = !decision
        ? 'the register has no such decision'
        : !onThisPlan(decision)
          ? `the register specifies it elsewhere than docs/${PLAN_FILE}`
          : !isOwnersCall(decision)
            ? `its Answer in the register does not start with "${OWNERS_CALL}:"`
            : null;
      if (why) problems.push({ line: index + 1, message: `${id} is listed under "## ${OWNER_SECTION}" but ${why}` });
    }
  }
  for (const decision of decisions) {
    if (onThisPlan(decision) && isOwnersCall(decision) && !listed.has(decision.id)) {
      problems.push({
        line: top?.line ?? 1,
        message: `${decision.id} is an owner's call on this plan but is not listed under "## ${OWNER_SECTION}"`,
      });
    }
  }
  lines.forEach((text, index) => {
    for (const [, id] of text.matchAll(ID)) {
      if (!byId.has(id) && leadingIdOfLine.get(index) !== id) {
        problems.push({ line: index + 1, message: `${id} is named in the plan but the register has no such decision` });
      }
    }
  });
  const costs = all.find((section) => section.title === 'Costs');
  const costRows = costs ? tableRows(lines, costs.start, costs.end) : [];
  if (costRows.length === 0) {
    problems.push({ line: costs?.line ?? 1, message: 'the plan has no "## Costs" table with a line per cost' });
  }
  for (const { line, cells } of costRows) {
    const name = cells.Line || `line ${line}`;
    if (!/\]\(https:\/\/[^)\s]+\)/.test(cells.Source ?? '')) {
      problems.push({ line, message: `cost "${name}" has no link to a public page in its Source` });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cells.Read ?? '')) {
      problems.push({ line, message: `cost "${name}" has no date (YYYY-MM-DD) in Read, the day its page was read` });
    }
    const ids = [...(cells.Decision ?? '').matchAll(ID)].map((match) => match[1]);
    if (ids.length === 0) {
      problems.push({ line, message: `cost "${name}" names no owner decision in Decision, so it cannot be approved` });
    }
    for (const id of ids.filter((id) => !listed.has(id))) {
      problems.push({ line, message: `cost "${name}" rests on ${id}, which is not listed under "## ${OWNER_SECTION}"` });
    }
  }
  return problems;
}

function main(argv) {
  if (!argv.includes('--check')) {
    console.error('usage: node scripts/mainnet-plan.mjs --check');
    return 2;
  }
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const planPath = path.join(repoRoot, 'docs', PLAN_FILE);
  if (!existsSync(planPath)) {
    console.error(`docs/${PLAN_FILE} does not exist`);
    return 1;
  }
  const markdown = readFileSync(planPath, 'utf8');
  const register = parseDecisions(readFileSync(path.join(repoRoot, 'docs', 'decisions.md'), 'utf8'));
  if (register.problems.length > 0) {
    console.error('docs/decisions.md has problems; run node scripts/decisions.mjs --check first');
    return 1;
  }
  const { decisions } = register;
  const problems = checkPlan(markdown, decisions);
  if (problems.length > 0) {
    for (const { line, message } of problems) console.error(`docs/${PLAN_FILE}:${line}: ${message}`);
    console.error(`${problems.length} problem${problems.length === 1 ? '' : 's'} in the mainnet plan`);
    return 1;
  }
  const owners = decisions.filter((decision) => onThisPlan(decision) && isOwnersCall(decision)).length;
  const lines = markdown.split('\n');
  const costs = sections(lines).find((section) => section.title === 'Costs');
  console.log(`docs/${PLAN_FILE}: ${owners} owner decisions, ${tableRows(lines, costs.start, costs.end).length} costs, no problems`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
