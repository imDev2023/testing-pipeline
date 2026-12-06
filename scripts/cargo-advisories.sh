#!/usr/bin/env bash
# The Rust half of .github/workflows/advisories.yml (BAR-46, BAR-52): runs cargo audit on every
# tracked Cargo.lock, or on the lock files given as arguments, from each lock file's own directory
# so its `.cargo/audit.toml` applies.
# It fails if any lock file has a vulnerability or an unsound advisory, after auditing every one,
# so one failure never hides another.
# A yanked release is only a warning in a passing audit, so the script names each lock file that
# holds one in `yanked=` (space-separated, empty when none) in $GITHUB_OUTPUT, and the workflow's
# daily run opens or updates an issue for it, since no failure would.
# cargo-audit is called directly (CARGO_AUDIT, default ~/.cargo/bin/cargo-audit), not as
# `cargo audit`, so the workspaces' pinned Rust toolchains are not downloaded just to read their
# lock files.
# Test: node --test scripts/cargo-advisories.test.mjs
set -uo pipefail

cargo_audit="${CARGO_AUDIT:-$HOME/.cargo/bin/cargo-audit}"

if [ "$#" -gt 0 ]; then
  locks=("$@")
else
  locks=()
  while IFS= read -r lock; do locks+=("$lock"); done < <(git ls-files '*Cargo.lock')
fi

failed=0
yanked=()
for lock in "${locks[@]}"; do
  echo "::group::$lock"
  if report="$(cd "$(dirname "$lock")" && "$cargo_audit" audit --deny unsound --color never 2>&1)"; then
    status=0
  else
    status=$?
  fi
  printf '%s\n' "$report"
  echo "::endgroup::"
  if [ "$status" -ne 0 ]; then
    echo "::error file=$lock::cargo audit failed on $lock"
    failed=1
  fi
  if grep -Eq '^Warning:[[:space:]]+yanked$' <<<"$report"; then
    echo "::warning file=$lock::$lock holds a yanked release; move it to one that is not yanked (BAR-52)"
    yanked+=("$lock")
  fi
done

if [ -n "${GITHUB_OUTPUT:-}" ]; then
  echo "yanked=${yanked[*]:-}" >> "$GITHUB_OUTPUT"
fi
exit "$failed"
