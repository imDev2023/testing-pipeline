// Audits every tracked JavaScript lock file against the npm advisory database (BAR-46, BAR-50):
// pnpm-lock.yaml with `pnpm audit`, each package-lock.json with `npm audit`, dev dependencies
// included. An advisory fails the audit unless scripts/js-advisories.json ignores it, with its
// reason and the condition that ends it; an ignored advisory fails again once a patched release
// covers the version the lock holds, and an ignore entry fails once nothing matches it.
// The same file lists the known exceptions no audit can see (a package that bundles its own copy
// of a vulnerable one); each names the advisories that copy carries and the version of its package
// it was checked against, and fails when the lock moves that package, so the copy is looked at again.
//
// Run: node scripts/js-advisories.mjs (GH_TOKEN or GITHUB_TOKEN, if set, authenticates the
// advisory lookups). Tests: node --test scripts/js-advisories.test.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const isPnpmLock = (lock) => lock.split('/').pop() === 'pnpm-lock.yaml';

// The advisories one lock file's audit reports, one finding per advisory and package, with the
// versions of that package the lock holds.
function findingsOf(lock, report, lockedVersions) {
  if (isPnpmLock(lock)) {
    return Object.values(report.advisories).map((advisory) => ({
      lock,
      ghsa: advisory.github_advisory_id,
      name: advisory.module_name,
      severity: advisory.severity,
      title: advisory.title,
      versions: [...new Set(advisory.findings.map((finding) => finding.version))],
    }));
  }
  const findings = [];
  for (const vulnerability of Object.values(report.vulnerabilities)) {
    for (const via of vulnerability.via) {
      if (typeof via === 'string') continue; // a dependent that only carries another package's advisory
      findings.push({
        lock,
        ghsa: via.url.split('/').pop(),
        name: via.name,
        severity: via.severity,
        title: via.title,
        versions: lockedVersions(lock, via.name).filter((version) => inNpmRange(version, via.range)),
      });
    }
  }
  return findings;
}

// Compares two semver versions: negative, zero or positive, as Array.prototype.sort wants.
function compareVersions(a, b) {
  const [coreA, preA] = splitVersion(a);
  const [coreB, preB] = splitVersion(b);
  for (let i = 0; i < 3; i++) {
    if (coreA[i] !== coreB[i]) return coreA[i] - coreB[i];
  }
  if (!preA || !preB) return (preA ? -1 : 0) - (preB ? -1 : 0); // a prerelease sorts before its release
  const partsA = preA.split('.');
  const partsB = preB.split('.');
  for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
    if (partsA[i] === undefined) return -1;
    if (partsB[i] === undefined) return 1;
    const numeric = /^\d+$/.test(partsA[i]) && /^\d+$/.test(partsB[i]);
    const order = numeric ? Number(partsA[i]) - Number(partsB[i]) : partsA[i].localeCompare(partsB[i]);
    if (order !== 0) return order;
  }
  return 0;
}

// A version's three numeric parts (a missing one counts as 0) and its prerelease, if any.
function splitVersion(version) {
  const [core, ...pre] = version.replace(/\+.*$/, '').split('-');
  const parts = core.split('.').map(Number);
  return [[0, 1, 2].map((i) => parts[i] ?? 0), pre.join('-')];
}

// One comparator such as ">= 5.0.0" or "<1.1.4", or null when it is not one.
function comparator(text) {
  const match = text.trim().match(/^(>=|<=|>|<|=)?\s*v?(\d+(?:\.\d+){0,2}(?:-[0-9A-Za-z.-]+)?)$/);
  return match ? { op: match[1] ?? '=', bound: match[2] } : null;
}

function satisfies(version, { op, bound }) {
  const order = compareVersions(version, bound);
  return { '>=': order >= 0, '<=': order <= 0, '>': order > 0, '<': order < 0, '=': order === 0 }[op];
}

// Whether a version is in one of GitHub's advisory ranges, such as ">= 5.0.0, < 5.51.3"; a range
// it cannot read throws.
function inRange(version, range) {
  const comparators = String(range).split(',').map(comparator);
  if (comparators.some((c) => c === null)) throw new Error('unreadable range');
  return comparators.every((c) => satisfies(version, c));
}

// Whether a version is in an npm audit range, such as ">=8.0.0 <8.23.0 || 7.0.0 - 7.5.13". A part
// it cannot read counts as a match: the range only narrows which locked versions a problem names.
function inNpmRange(version, range) {
  return String(range ?? '*')
    .split('||')
    .some((alternative) => {
      const text = alternative.trim();
      if (text === '' || text === '*') return true;
      const hyphen = text.match(/^(\S+)\s+-\s+(\S+)$/);
      const parts = hyphen ? [`>=${hyphen[1]}`, `<=${hyphen[2]}`] : text.split(/\s+/);
      const comparators = parts.map(comparator);
      return comparators.some((c) => c === null) || comparators.every((c) => satisfies(version, c));
    });
}

// For an ignored finding, each locked version inside the advisory's npm ranges for that package,
// with the first patched release of its range (null while none is published).
function fixesFor(record, finding) {
  const ranges = (record.vulnerabilities ?? []).filter(
    (vulnerability) => vulnerability.package?.ecosystem === 'npm' && vulnerability.package?.name === finding.name,
  );
  const fixes = [];
  for (const version of finding.versions) {
    const range = ranges.find((candidate) => {
      try {
        return inRange(version, candidate.vulnerable_version_range);
      } catch {
        throw new Error(
          `${finding.ghsa}'s range "${candidate.vulnerable_version_range}" for ${finding.name} cannot be read`,
        );
      }
    });
    if (range) fixes.push({ version, fix: range.first_patched_version ?? null });
  }
  return fixes;
}

const covers = (entry, finding) =>
  entry.lock === finding.lock && entry.advisory === finding.ghsa && entry.package === finding.name;

// The report one audit printed, or the reason it is not one.
function parseReport(lock, output) {
  let report;
  try {
    report = JSON.parse(output);
  } catch {
    return { failure: output.trim().slice(0, 300) || 'no output' };
  }
  const expected = isPnpmLock(lock) ? 'advisories' : 'vulnerabilities';
  if (report === null || typeof report[expected] !== 'object' || report[expected] === null) {
    return { failure: JSON.stringify(report?.error ?? report).slice(0, 300) };
  }
  return { report };
}

// The advisories an entry names: an ignore entry's one, or the list an exception carries.
const advisoriesOf = (kind, entry) => (kind === 'ignore' ? entry.advisory : (entry.advisories ?? []).join(', '));

function missingFields(kind, entry) {
  const label = kind === 'ignore' ? 'the ignore entry' : 'the exception';
  const fields = { reason: 'reason', until: 'until (the condition that ends it)' };
  return Object.entries(fields)
    .filter(([field]) => typeof entry[field] !== 'string' || entry[field].trim() === '')
    .map(([, name]) => `${entry.lock}: ${label} for ${advisoriesOf(kind, entry)} in ${entry.package} has no ${name}`);
}

// Audits each lock file and checks the result against the ignore list and the known exceptions.
// Every outside call comes in as an argument: runAudit(lock) returns the audit's JSON output,
// advisory(ghsa) GitHub's advisory record, lockedVersions(lock, name) the versions the lock holds.
// Returns every problem found, as one line each; no problems means the audit passes.
export async function auditLocks({ config, locks, runAudit, advisory, lockedVersions }) {
  const problems = [
    ...config.ignore.flatMap((entry) => missingFields('ignore', entry)),
    ...config.exceptions.flatMap((entry) => missingFields('exception', entry)),
    ...config.exceptions
      .filter((entry) => !Array.isArray(entry.advisories) || entry.advisories.length === 0)
      .map((entry) => `${entry.lock}: the exception for ${entry.vendors} in ${entry.package} names no advisories (a list of GHSA ids)`),
  ];
  const used = new Set();
  for (const lock of locks) {
    const { report, failure } = parseReport(lock, await runAudit(lock));
    if (failure) {
      problems.push(`${lock}: the audit did not report: ${failure}`);
      continue;
    }
    for (const f of findingsOf(lock, report, lockedVersions)) {
      const entry = config.ignore.find((candidate) => covers(candidate, f));
      if (!entry) {
        problems.push(`${f.lock}: ${f.ghsa} (${f.severity}) in ${f.name} ${f.versions.join(', ')}, ${f.title}`);
        continue;
      }
      used.add(entry);
      let fixes;
      try {
        fixes = fixesFor(await advisory(f.ghsa), f);
      } catch (error) {
        problems.push(`${f.lock}: ${error.message}`);
        continue;
      }
      if (fixes.length === 0) {
        // Without a version to test, a patched release could go unnoticed, so the entry is checked by hand.
        problems.push(
          `${f.lock}: no version of ${f.name} in the lock is inside ${f.ghsa}'s npm ranges, so whether it is fixed cannot be told: check the ignore entry by hand`,
        );
      }
      for (const { version, fix } of fixes) {
        if (fix) {
          problems.push(
            `${f.lock}: ${f.ghsa} in ${f.name} ${version} is ignored but is fixed in ${fix}: move to it, then drop the ignore entry`,
          );
        }
      }
    }
  }
  for (const entry of config.ignore) {
    if (!used.has(entry)) {
      problems.push(`${entry.lock}: the ignore entry for ${entry.advisory} in ${entry.package} matches nothing the audit reports: drop it`);
    }
  }
  for (const exception of config.exceptions) {
    const versions = lockedVersions(exception.lock, exception.package);
    if (versions.length !== 1 || versions[0] !== exception.version) {
      problems.push(
        `${exception.lock}: ${exception.package} is at ${versions.join(', ') || 'no version'}, not ${exception.version}, ` +
          `the version its exception for ${advisoriesOf('exception', exception)} (${exception.vendors}) was checked against: ` +
          `drop the exception if this version meets its until, else check it and set its version`,
      );
    }
  }
  return { problems };
}

// ---- The command line: the outside calls auditLocks takes as arguments. ----

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const CONFIG = path.join(ROOT, 'scripts', 'js-advisories.json');

function trackedLocks() {
  const output = execFileSync('git', ['ls-files', '-z', '--', '*pnpm-lock.yaml', '*package-lock.json'], { cwd: ROOT });
  return output.toString().split('\0').filter(Boolean).sort();
}

// The audit's JSON output; it exits non-zero when it finds an advisory, so the code is not checked
// here: auditLocks reads the output and fails on anything that is not a report.
function runAudit(lock) {
  const [command, args] = isPnpmLock(lock)
    ? ['pnpm', ['audit', '--json']]
    : ['npm', ['audit', '--json', '--package-lock-only']];
  const result = spawnSync(command, args, { cwd: path.join(ROOT, path.dirname(lock)), maxBuffer: 256 * 1024 * 1024 });
  if (result.error) return `could not run ${command}: ${result.error.message}`;
  return result.stdout.toString();
}

async function advisory(ghsa) {
  if (!/^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/.test(ghsa)) throw new Error(`not a GitHub advisory id: ${ghsa}`);
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const response = await fetch(`https://api.github.com/advisories/${ghsa}`, {
    headers: {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
  if (!response.ok) throw new Error(`GitHub's advisory database answered ${response.status} for ${ghsa}`);
  return response.json();
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Every version of a package the lock file holds.
function lockedVersions(lock, name) {
  return lockedVersionsIn(lock, readFileSync(path.join(ROOT, lock), 'utf8'), name);
}

// The versions of a package that one lock file's text resolved, sorted. A package resolved from a
// tarball or git, whose key holds no version, is skipped: the advisory database knows only versions.
export function lockedVersionsIn(lock, text, name) {
  const versions = new Set();
  if (isPnpmLock(lock)) {
    // The `packages:` section has one key per resolved version, such as `  next@16.4.6:` or
    // `  '@scope/name@1.2.3':`.
    const section = text.split(/^packages:$/m)[1]?.split(/^\S/m)[0] ?? '';
    const key = new RegExp(`^  '?${escapeRegExp(name)}@(\\d[^'(:]*)'?[(:]`, 'gm');
    for (const match of section.matchAll(key)) versions.add(match[1]);
  } else {
    for (const [key, entry] of Object.entries(JSON.parse(text).packages ?? {})) {
      if (key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`)) versions.add(entry.version);
    }
  }
  return [...versions].sort(compareVersions);
}

async function main() {
  const config = JSON.parse(readFileSync(CONFIG, 'utf8'));
  const locks = trackedLocks();
  console.log(`Auditing ${locks.join(', ')}`);
  const { problems } = await auditLocks({ config, locks, runAudit, advisory, lockedVersions });
  console.log(
    `Ignored: ${config.ignore.length} (${config.ignore.map((entry) => `${entry.advisory} in ${entry.package}`).join(', ') || 'none'}); ` +
      `known exceptions: ${config.exceptions.length} (${config.exceptions.map((entry) => `${advisoriesOf('exception', entry)} in ${entry.vendors}`).join(', ') || 'none'})`,
  );
  if (problems.length > 0) {
    for (const problem of problems) console.error(`::error::${problem}`);
    process.exitCode = 1;
    return;
  }
  console.log('No advisory outside the ignore list.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(`::error::the JavaScript audit could not finish: ${error.message}`);
    process.exitCode = 1;
  }
}
