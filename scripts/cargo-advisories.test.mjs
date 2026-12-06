// Tests for scripts/cargo-advisories.sh. Run with: node --test scripts/cargo-advisories.test.mjs
// A stand-in for cargo-audit answers from each lock file's contents, as cargo-audit 0.22.0 prints
// its plain-text report: a yanked release is a warning in a passing run, a vulnerability fails it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./cargo-advisories.sh', import.meta.url));

const STUB = `#!/usr/bin/env bash
[ "$1 $2 $3" = "audit --deny unsound" ] || { echo "unexpected arguments: $*" >&2; exit 2; }
if grep -q VULNERABLE Cargo.lock; then
  printf 'Crate:     url\\nVersion:   2.5.8\\nID:        RUSTSEC-2026-0592\\nerror: 1 vulnerability found!\\n'
  exit 1
fi
if grep -q YANKED Cargo.lock; then
  printf 'Crate:     pin-project-lite\\nVersion:   0.2.17\\nWarning:   yanked\\nDependency tree:\\npin-project-lite 0.2.17\\n'
  printf 'warning: 1 allowed warning found\\n'
  exit 0
fi
printf 'Crate:     paste\\nVersion:   1.0.15\\nWarning:   unmaintained\\nwarning: 1 allowed warning found\\n'
`;

// Lays out one directory per lock file under a fresh root and runs the script on them.
const run = (locks) => {
  const root = mkdtempSync(join(tmpdir(), 'cargo-advisories-'));
  const stub = join(root, 'cargo-audit');
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  const paths = Object.entries(locks).map(([dir, contents]) => {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'Cargo.lock'), contents);
    return `${dir}/Cargo.lock`;
  });
  const output = join(root, 'github-output');
  writeFileSync(output, '');
  const result = spawnSync('bash', [SCRIPT, ...paths], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, CARGO_AUDIT: stub, GITHUB_OUTPUT: output },
  });
  return { status: result.status, stdout: result.stdout, githubOutput: readFileSync(output, 'utf8') };
};

test('lock files with only unmaintained warnings pass and name no yanked release', () => {
  const { status, githubOutput } = run({ a: 'clean', b: 'clean' });
  assert.equal(status, 0);
  assert.equal(githubOutput, 'yanked=\n');
});

test('a yanked release passes the audit but names its lock file for the daily report', () => {
  const { status, stdout, githubOutput } = run({ a: 'clean', 'crates/x': 'YANKED', 'programs/y': 'YANKED' });
  assert.equal(status, 0);
  assert.equal(githubOutput, 'yanked=crates/x/Cargo.lock programs/y/Cargo.lock\n');
  assert.match(stdout, /::warning file=crates\/x\/Cargo\.lock::/);
});

test('a vulnerability fails the run, and every other lock file is still audited', () => {
  const { status, stdout, githubOutput } = run({ a: 'VULNERABLE', b: 'YANKED' });
  assert.equal(status, 1);
  assert.match(stdout, /::error file=a\/Cargo\.lock::cargo audit failed on a\/Cargo\.lock/);
  assert.equal(githubOutput, 'yanked=b/Cargo.lock\n');
});

test("the audit's own report is printed in full", () => {
  const { stdout } = run({ a: 'YANKED' });
  assert.match(stdout, /Warning: {3}yanked\nDependency tree:\npin-project-lite 0\.2\.17/);
});
