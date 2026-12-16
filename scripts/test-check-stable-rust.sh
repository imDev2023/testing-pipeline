#!/usr/bin/env bash
# Tests scripts/check-stable-rust.sh in throwaway git repositories.
#
#   scripts/test-check-stable-rust.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CHECK="$ROOT/scripts/check-stable-rust.sh"

# The throwaway repositories ignore the developer's git configuration (signing, hooks).
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
failures=0
fail() { echo "FAIL: $*" >&2; failures=$((failures + 1)); }
pass() { echo "ok: $*"; }

# A fresh repository holding `files`, given as path=content pairs, all committed.
repo() {
  local dir="$work/$1"
  shift
  rm -rf "$dir" && mkdir -p "$dir"
  git -C "$dir" init --quiet
  git -C "$dir" config user.email test@example.com
  git -C "$dir" config user.name test
  local pair
  for pair in "$@"; do
    mkdir -p "$dir/$(dirname "${pair%%=*}")"
    printf '%b' "${pair#*=}" > "$dir/${pair%%=*}"
  done
  git -C "$dir" add -A
  git -C "$dir" commit --quiet --no-verify --allow-empty -m files
  echo "$dir"
}
check() { (cd "$1" && "$CHECK") > "$work/out.log" 2>&1; }

# A repository that is refused, and the refusal names the file.
refused() {
  local what="$1" file="$2" dir="$3"
  if check "$dir"; then
    fail "$what was not refused"
  elif ! grep -q "$file" "$work/out.log"; then
    fail "the refusal of $what does not name $file: $(cat "$work/out.log")"
  else
    pass "$what is refused by name"
  fi
}

dir="$(repo stable \
  'programs/rust-toolchain.toml=[toolchain]\nchannel = "1.97.1"\nprofile = "minimal"\n' \
  'crates/rust-toolchain.toml=[toolchain]\nchannel = "stable"\n' \
  'legacy/rust-toolchain=1.97.1\n' \
  'crates/canary/Dockerfile=FROM mirror.gcr.io/library/rust:1.97.1-slim-bookworm AS build\nRUN cargo build --release\nFROM gcr.io/distroless/cc-debian12:nonroot\n' \
  '.github/workflows/ci.yml=steps:\n  - run: cargo test --workspace\n  - run: cargo +1.97.1 build\n' \
  'docs/toolchain.md=Kani compiles with its own nightly Rust.\n')"
if check "$dir"; then pass "stable toolchains everywhere pass"; else fail "stable toolchains were refused: $(cat "$work/out.log")"; fi

refused "a nightly rust-toolchain.toml" "programs/rust-toolchain.toml" \
  "$(repo toml 'programs/rust-toolchain.toml=[toolchain]\nchannel = "nightly-2025-11-21"\n')"
refused "a nightly channel in single quotes" "selects Rust \"nightly\"" \
  "$(repo single "rust-toolchain.toml=[toolchain]\nchannel = 'nightly'\n")"
refused "a beta rust-toolchain.toml" "a/rust-toolchain.toml" \
  "$(repo beta 'a/rust-toolchain.toml=[toolchain]\nchannel = "beta"\n')"
refused "a nightly legacy rust-toolchain file" "rust-toolchain" \
  "$(repo legacy 'rust-toolchain=nightly\n')"
refused "a rust-toolchain.toml without a channel" "rust-toolchain.toml" \
  "$(repo nochannel 'rust-toolchain.toml=[toolchain]\nprofile = "minimal"\n')"
refused "a nightly Rust image" "crates/canary/Dockerfile" \
  "$(repo image 'crates/canary/Dockerfile=FROM rustlang/rust:nightly-slim AS build\n')"
refused "a Rust image without a version" "Dockerfile" \
  "$(repo bareimage 'Dockerfile=FROM rust AS build\n')"
refused "cargo +nightly in a workflow" ".github/workflows/fuzz.yml" \
  "$(repo plus '.github/workflows/fuzz.yml=steps:\n  - run: cargo +nightly fuzz run swap\n')"
refused "a nightly toolchain installed by a workflow" ".github/workflows/x.yml" \
  "$(repo action '.github/workflows/x.yml=steps:\n  - uses: dtolnay/rust-toolchain@nightly\n')"
refused "rustup run nightly in a script" "scripts/run.sh" \
  "$(repo rustup 'scripts/run.sh=rustup run nightly cargo build\n')"
refused "RUSTUP_TOOLCHAIN=nightly in a script" "scripts/env.sh" \
  "$(repo envvar 'scripts/env.sh=RUSTUP_TOOLCHAIN=nightly cargo test\n')"
refused "RUSTUP_TOOLCHAIN: nightly in a workflow's env" ".github/workflows/env.yml" \
  "$(repo yamlenv '.github/workflows/env.yml=env:\n  RUSTUP_TOOLCHAIN: nightly\n')"
refused "rustup-init's --default-toolchain nightly" "scripts/ci-runner/Dockerfile" \
  "$(repo init 'scripts/ci-runner/Dockerfile=FROM ubuntu:24.04\nRUN curl -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain nightly\n')"
refused "a Rust version argument defaulting to nightly" "scripts/ci-runner/Dockerfile" \
  "$(repo arg 'scripts/ci-runner/Dockerfile=FROM ubuntu:24.04\nARG RUST_VERSION=nightly\nRUN rustup default "${RUST_VERSION}"\n')"
refused "rustup install nightly" "scripts/i.sh" \
  "$(repo install 'scripts/i.sh=rustup install nightly\n')"
refused "rustup toolchain add beta" "scripts/a.sh" \
  "$(repo add 'scripts/a.sh=rustup toolchain add beta\n')"
refused "--toolchain nightly" "scripts/miri.sh" \
  "$(repo flag 'scripts/miri.sh=rustup component add miri --toolchain nightly\n')"
refused "a nightly Rust image from a registry with a port" "Dockerfile" \
  "$(repo port 'Dockerfile=FROM localhost:5000/rust:nightly AS build\n')"
refused "a nightly Rust image through the mirror" "Dockerfile" \
  "$(repo mirror 'Dockerfile=FROM mirror.gcr.io/library/rust:nightly-slim AS build\n')"
refused "an empty legacy rust-toolchain file" "rust-toolchain" \
  "$(repo empty 'rust-toolchain=\n')"

dir="$(repo kani '.github/workflows/ci.yml=steps:\n  - uses: actions/cache@v6\n    with:\n      path: ~/.rustup/toolchains/nightly-*\n  - run: cargo kani --workspace\n' \
  'Dockerfile=FROM --platform=linux/amd64 rust:1.97.1-slim AS build\nFROM registry.example:5000/rust:1.97.1\n')"
if check "$dir"; then pass "Kani's cached nightly, a platform flag and a registry port pass"; else fail "stable builds were refused: $(cat "$work/out.log")"; fi

dir="$(repo untracked 'rust-toolchain.toml=[toolchain]\nchannel = "1.97.1"\n')"
printf 'rustup run nightly cargo build\n' > "$dir/scratch.sh"
if check "$dir"; then pass "an untracked file is not the repository's concern"; else fail "an untracked file was refused: $(cat "$work/out.log")"; fi

if [ "$failures" -gt 0 ]; then
  echo "$failures failed" >&2
  exit 1
fi
echo "all passed"
