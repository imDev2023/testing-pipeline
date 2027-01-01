// Tests for scripts/js-advisories.mjs. Run with: node --test scripts/js-advisories.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { auditLocks, lockedVersionsIn } from './js-advisories.mjs';

const NPM_LOCK = 'scripts/kamino-devnet/package-lock.json';
const BIGINT = 'GHSA-3gc7-fjrx-p6mg';

// `npm audit --json` (report version 2) as it reports bigint-buffer under @solana/web3.js: the
// advisory on the package itself, and a dependent that only carries it ("via" a name).
const npmReport = () =>
  JSON.stringify({
    auditReportVersion: 2,
    vulnerabilities: {
      'bigint-buffer': {
        name: 'bigint-buffer',
        severity: 'high',
        via: [
          {
            source: 1103747,
            name: 'bigint-buffer',
            dependency: 'bigint-buffer',
            title: 'bigint-buffer Vulnerable to Buffer Overflow via toBigIntLE() Function',
            url: `https://github.com/advisories/${BIGINT}`,
            severity: 'high',
            range: '<=1.1.5',
          },
        ],
        nodes: ['node_modules/bigint-buffer'],
      },
      '@solana/buffer-layout-utils': {
        name: '@solana/buffer-layout-utils',
        severity: 'high',
        via: ['bigint-buffer'],
        nodes: ['node_modules/@solana/buffer-layout-utils'],
      },
    },
    metadata: { vulnerabilities: { high: 2, total: 2 } },
  });

const lockVersions = { [NPM_LOCK]: { 'bigint-buffer': ['1.1.5'] } };

// Runs auditLocks with every outside call answered from the arguments.
function run({ reports, config = { ignore: [], exceptions: [] }, advisories = {}, versions = lockVersions }) {
  return auditLocks({
    config,
    locks: Object.keys(reports),
    runAudit: async (lock) => reports[lock],
    advisory: async (ghsa) => advisories[ghsa],
    lockedVersions: (lock, name) => versions[lock]?.[name] ?? [],
  });
}

test('an advisory in an npm lock that nothing ignores is a problem', async () => {
  const { problems } = await run({ reports: { [NPM_LOCK]: npmReport() } });
  assert.equal(problems.length, 1);
  assert.match(problems[0], new RegExp(`${NPM_LOCK}: ${BIGINT} \\(high\\) in bigint-buffer`));
});

const PNPM_LOCK = 'pnpm-lock.yaml';
const TERSER = 'GHSA-6jpm-p5cq-9q44';

const terserAdvisory = () => ({
  github_advisory_id: TERSER,
  module_name: 'terser',
  severity: 'moderate',
  title: 'Terser has a regular expression denial of service',
  vulnerable_versions: '>=5.0.0 <5.51.3',
  patched_versions: '>=5.51.3',
  findings: [
    { version: '5.46.0', paths: ['apps__terminal-api>vitest>vite>terser'] },
    { version: '5.46.0', paths: ['apps__terminal-web>@opennextjs/cloudflare>@opennextjs/aws>@node-minify/terser>terser'] },
  ],
});

// `pnpm audit --json` as it reported terser under vitest's vite and OpenNext's minifier.
const pnpmReport = (advisories = [terserAdvisory()]) =>
  JSON.stringify({
    actions: [],
    advisories: Object.fromEntries(advisories.map((advisory, i) => [String(1000 + i), advisory])),
    muted: [],
    metadata: { vulnerabilities: { moderate: advisories.length } },
  });

test('an advisory in the pnpm lock that nothing ignores is a problem', async () => {
  const { problems } = await run({ reports: { [PNPM_LOCK]: pnpmReport() } });
  assert.equal(problems.length, 1);
  assert.match(problems[0], new RegExp(`${PNPM_LOCK}: ${TERSER} \\(moderate\\) in terser 5.46.0`));
});

const bigintIgnore = (overrides = {}) => ({
  lock: NPM_LOCK,
  advisory: BIGINT,
  package: 'bigint-buffer',
  reason: 'No release of bigint-buffer is patched.',
  until: 'A patched bigint-buffer, or @solana/buffer-layout-utils without it.',
  ...overrides,
});

// GitHub's advisory database as GET /advisories/{ghsa} answers it.
const bigintUnpatched = {
  [BIGINT]: {
    ghsa_id: BIGINT,
    vulnerabilities: [
      { package: { ecosystem: 'npm', name: 'bigint-buffer' }, vulnerable_version_range: '<= 1.1.5', first_patched_version: null },
    ],
  },
};

test('an ignored advisory that has no patched release is not a problem', async () => {
  const { problems } = await run({
    reports: { [NPM_LOCK]: npmReport() },
    config: { ignore: [bigintIgnore()], exceptions: [] },
    advisories: bigintUnpatched,
  });
  assert.deepEqual(problems, []);
});

test('an ignore entry covers only its own lock file and package', async () => {
  const { problems } = await run({
    reports: { [NPM_LOCK]: npmReport() },
    config: { ignore: [bigintIgnore({ lock: 'site/package-lock.json' })], exceptions: [] },
    advisories: bigintUnpatched,
  });
  assert.ok(problems.some((problem) => problem.startsWith(`${NPM_LOCK}: ${BIGINT}`)));
});

const terserIgnore = () => ({
  lock: PNPM_LOCK,
  advisory: TERSER,
  package: 'terser',
  reason: 'A reason.',
  until: 'A condition.',
});

// terser's advisory has a range per major: 4.x is fixed in 4.8.2 and 5.x in 5.51.3.
const terserPatched = {
  [TERSER]: {
    ghsa_id: TERSER,
    vulnerabilities: [
      { package: { ecosystem: 'npm', name: 'terser' }, vulnerable_version_range: '< 4.8.2', first_patched_version: '4.8.2' },
      { package: { ecosystem: 'npm', name: 'terser' }, vulnerable_version_range: '>= 5.0.0, < 5.51.3', first_patched_version: '5.51.3' },
    ],
  },
};

test('an ignored advisory that has a patched release for the locked version is a problem', async () => {
  const { problems } = await run({
    reports: { [PNPM_LOCK]: pnpmReport() },
    config: { ignore: [terserIgnore()], exceptions: [] },
    advisories: terserPatched,
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /terser 5\.46\.0 .*is fixed in 5\.51\.3/);
});

test('a patched release of another range of the advisory does not count as a fix', async () => {
  const onlyFourFixed = structuredClone(terserPatched);
  onlyFourFixed[TERSER].vulnerabilities[1].first_patched_version = null;
  const { problems } = await run({
    reports: { [PNPM_LOCK]: pnpmReport() },
    config: { ignore: [terserIgnore()], exceptions: [] },
    advisories: onlyFourFixed,
  });
  assert.deepEqual(problems, []);
});

const cleanNpmReport = () => JSON.stringify({ auditReportVersion: 2, vulnerabilities: {}, metadata: { vulnerabilities: { total: 0 } } });

test('an ignore entry that no audit reports any more is a problem, so it is dropped', async () => {
  const { problems } = await run({
    reports: { [NPM_LOCK]: cleanNpmReport() },
    config: { ignore: [bigintIgnore()], exceptions: [] },
    advisories: bigintUnpatched,
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], new RegExp(`${NPM_LOCK}: the ignore entry for ${BIGINT} in bigint-buffer matches nothing`));
});

test('an ignore entry for a lock file that is not audited is a problem', async () => {
  const { problems } = await run({
    reports: { [NPM_LOCK]: npmReport() },
    config: { ignore: [bigintIgnore(), bigintIgnore({ lock: 'gone/package-lock.json' })], exceptions: [] },
    advisories: bigintUnpatched,
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^gone\/package-lock\.json: the ignore entry/);
});

const WS = 'GHSA-37g9-w4hg-h9qr';
const WS_FRAMES = 'GHSA-25qv-j4h4-x525';
const cleanPnpmReport = () => pnpmReport([]);

const nextException = (overrides = {}) => ({
  lock: PNPM_LOCK,
  package: 'next',
  version: '16.4.6',
  vendors: 'next/dist/compiled/ws',
  advisories: [WS, WS_FRAMES],
  reason: 'Next bundles its own ws, which no lock or override reaches.',
  until: 'A Next release that vendors ws >= 8.23.4.',
  ...overrides,
});

test('a known exception holds while the lock keeps the version it was checked against', async () => {
  const { problems } = await run({
    reports: { [PNPM_LOCK]: cleanPnpmReport() },
    config: { ignore: [], exceptions: [nextException()] },
    versions: { [PNPM_LOCK]: { next: ['16.4.6'] } },
  });
  assert.deepEqual(problems, []);
});

test('a known exception is a problem once the lock moves its package, so it is checked again', async () => {
  const { problems } = await run({
    reports: { [PNPM_LOCK]: cleanPnpmReport() },
    config: { ignore: [], exceptions: [nextException()] },
    versions: { [PNPM_LOCK]: { next: ['16.5.0'] } },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /pnpm-lock\.yaml: next is at 16\.5\.0, not 16\.4\.6, the version its exception for GHSA-37g9-w4hg-h9qr, GHSA-25qv-j4h4-x525 \(next\/dist\/compiled\/ws\) was checked against/);
});

test('an ignore entry or exception without a reason or an end condition is a problem', async () => {
  const { problems } = await run({
    reports: { [NPM_LOCK]: npmReport(), [PNPM_LOCK]: cleanPnpmReport() },
    config: { ignore: [bigintIgnore({ reason: '' })], exceptions: [nextException({ until: undefined })] },
    advisories: bigintUnpatched,
    versions: { ...lockVersions, [PNPM_LOCK]: { next: ['16.4.6'] } },
  });
  assert.deepEqual(problems, [
    `${NPM_LOCK}: the ignore entry for ${BIGINT} in bigint-buffer has no reason`,
    `${PNPM_LOCK}: the exception for ${WS}, ${WS_FRAMES} in next has no until (the condition that ends it)`,
  ]);
});

test('an exception that names no advisory is a problem, so what it covers is always written down', async () => {
  const { problems } = await run({
    reports: { [PNPM_LOCK]: cleanPnpmReport() },
    config: { ignore: [], exceptions: [nextException({ advisories: [] }), nextException({ advisories: undefined, advisory: WS })] },
    versions: { [PNPM_LOCK]: { next: ['16.4.6'] } },
  });
  assert.deepEqual(problems, [
    `${PNPM_LOCK}: the exception for next/dist/compiled/ws in next names no advisories (a list of GHSA ids)`,
    `${PNPM_LOCK}: the exception for next/dist/compiled/ws in next names no advisories (a list of GHSA ids)`,
  ]);
});

test('an audit that does not report is a problem, not a pass', async () => {
  const npmError = JSON.stringify({ error: { code: 'ENOTFOUND', summary: 'request to registry.npmjs.org failed' } });
  const { problems } = await run({ reports: { [NPM_LOCK]: npmError, [PNPM_LOCK]: 'not json' } });
  assert.equal(problems.length, 2);
  assert.match(problems[0], new RegExp(`^${NPM_LOCK}: the audit did not report: .*ENOTFOUND`));
  assert.match(problems[1], new RegExp(`^${PNPM_LOCK}: the audit did not report: not json`));
});

test("an npm advisory names only the locked versions inside the advisory's range", async () => {
  const report = JSON.parse(npmReport());
  report.vulnerabilities['bigint-buffer'].via[0].range = '>=1.0.0 <1.1.4 || 1.1.5 - 1.1.6';
  const { problems } = await run({
    reports: { [NPM_LOCK]: JSON.stringify(report) },
    versions: { [NPM_LOCK]: { 'bigint-buffer': ['0.9.0', '1.1.3', '1.1.4', '1.1.5', '2.0.0'] } },
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /in bigint-buffer 1\.1\.3, 1\.1\.5,/);
});

test('an ignored advisory that cannot be tied to a locked version is a problem, so a fix is never missed', async () => {
  const noVersions = await run({
    reports: { [NPM_LOCK]: npmReport() },
    config: { ignore: [bigintIgnore()], exceptions: [] },
    advisories: bigintUnpatched,
    versions: { [NPM_LOCK]: {} },
  });
  assert.equal(noVersions.problems.length, 1);
  assert.match(noVersions.problems[0], /no version of bigint-buffer in the lock is inside GHSA-3gc7-fjrx-p6mg's npm ranges/);

  const otherPackage = structuredClone(bigintUnpatched);
  otherPackage[BIGINT].vulnerabilities[0].package.name = 'bigint-buffer-fork';
  const noRange = await run({
    reports: { [NPM_LOCK]: npmReport() },
    config: { ignore: [bigintIgnore()], exceptions: [] },
    advisories: otherPackage,
  });
  assert.equal(noRange.problems.length, 1);
  assert.match(noRange.problems[0], /no version of bigint-buffer in the lock is inside/);
});

test("an advisory range the audit cannot read is a problem that names it", async () => {
  const odd = structuredClone(bigintUnpatched);
  odd[BIGINT].vulnerabilities[0].vulnerable_version_range = '>= 1.0.0, ';
  const { problems } = await run({
    reports: { [NPM_LOCK]: npmReport() },
    config: { ignore: [bigintIgnore()], exceptions: [] },
    advisories: odd,
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /GHSA-3gc7-fjrx-p6mg's range ">= 1\.0\.0, " for bigint-buffer cannot be read/);
});

test('reads the versions a pnpm lock resolved, sorted, and skips a package resolved from a tarball or git', () => {
  const lock = [
    "lockfileVersion: '9.0'",
    '',
    'packages:',
    '',
    '  next@16.4.6:',
    '    resolution: {integrity: sha512-a}',
    '',
    "  next@https://codeload.github.com/vercel/next.js/tar.gz/abc:",
    '    resolution: {tarball: https://codeload.github.com/vercel/next.js/tar.gz/abc}',
    '',
    "  next@git+https://github.com/vercel/next.js.git#abc:",
    '    resolution: {type: git, repo: https://github.com/vercel/next.js.git, commit: abc}',
    '',
    "  '@scope/next@1.0.0':",
    '    resolution: {integrity: sha512-b}',
    '',
    "  next@16.0.0-canary.3(react@19.0.0):",
    '    resolution: {integrity: sha512-c}',
    '',
    'snapshots:',
    '',
    '  next@9.9.9: {}',
    '',
  ].join('\n');
  assert.deepEqual(lockedVersionsIn('pnpm-lock.yaml', lock, 'next'), ['16.0.0-canary.3', '16.4.6']);
});
