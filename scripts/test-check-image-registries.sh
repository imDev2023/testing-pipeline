#!/usr/bin/env bash
# Tests scripts/check-image-registries.sh in throwaway git repositories.
#
#   scripts/test-check-image-registries.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CHECK="$ROOT/scripts/check-image-registries.sh"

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

# A repository that is refused, and the refusal names the file and the image.
refused() {
  local what="$1" file="$2" image="$3" dir="$4"
  if check "$dir"; then
    fail "$what was not refused"
  elif ! grep -qF "$file" "$work/out.log" || ! grep -qF "$image" "$work/out.log"; then
    fail "the refusal of $what does not name $file and $image: $(cat "$work/out.log")"
  else
    pass "$what is refused by name"
  fi
}

M=mirror.gcr.io/library
dir="$(repo mirrored \
  "crates/canary/Dockerfile=# A comment naming FROM rust:1 is no image.\nFROM --platform=linux/amd64 $M/rust:1.97.1-slim-bookworm AS build\nRUN cargo build --release\nFROM gcr.io/distroless/cc-debian12:nonroot\nCOPY --from=build /canary /usr/local/bin/canary\n" \
  "apps/keeper/Dockerfile=FROM $M/node:24.4.1-bookworm-slim@sha256:36ae19f59c91f3303c7a648f07493fe14c4bd91320ac8d898416327bacf1bbfa\n" \
  "scripts/ci-runner/Dockerfile=from $M/ubuntu:24.04@sha256:2198e4c65076e9cb0b3d695219df667c0e3b0072da64ca3c2648aca17dcecaf5\n" \
  "two/Dockerfile.dev=FROM $M/node:24 AS deps\nFROM deps AS build\nCOPY --from=deps /a /a\nCOPY --from=0 /b /b\nFROM scratch\nCOPY --from=build /a /a\n" \
  "local.Dockerfile=FROM localhost:5000/tool:1\nFROM ghcr.io/owner/tool:2\n" \
  ".github/workflows/ci.yml=jobs:\n  terminal:\n    services:\n      postgres:\n        image: $M/postgres:17-alpine\n    steps:\n      - uses: actions/checkout@v7\n      - uses: docker://$M/alpine:3.20\n      - run: docker run --rm terminal-canary:ci --help\n" \
  ".github/workflows/x.yaml=jobs:\n  a:\n    container: $M/node:24\n  b:\n    container:\n      image: \"$M/node:24\"\n" \
  "docs/toolchain.md=CI used to pull postgres:17-alpine from Docker Hub.\n" \
  "packages/terminal-db/docker-compose.yml=services:\n  postgres:\n    image: postgres:17-alpine\n")"
if check "$dir"; then pass "mirrored images, other registries, stage names and non-CI files pass"; else fail "a mirrored repository was refused: $(cat "$work/out.log")"; fi

refused "a bare Docker Hub base image" "crates/canary/Dockerfile" "rust:1.97.1-slim-bookworm" \
  "$(repo bare 'crates/canary/Dockerfile=FROM rust:1.97.1-slim-bookworm AS build\n')"
refused "a bare image after a platform flag, pinned by digest" "apps/keeper/Dockerfile" "node@sha256:" \
  "$(repo digest 'apps/keeper/Dockerfile=FROM --platform=linux/amd64 node@sha256:36ae19f59c91f3303c7a648f07493fe14c4bd91320ac8d898416327bacf1bbfa\n')"
refused "a Docker Hub image under a user name" "Dockerfile" "solanafoundation/solana-verifiable-build:4.1.2" \
  "$(repo user 'Dockerfile=FROM solanafoundation/solana-verifiable-build:4.1.2\n')"
refused "Docker Hub named by its host" "Dockerfile" "docker.io/library/ubuntu:24.04" \
  "$(repo host 'Dockerfile=FROM docker.io/library/ubuntu:24.04\n')"
refused "Docker Hub's registry host" "Dockerfile" "registry-1.docker.io/library/bash:5" \
  "$(repo registry 'Dockerfile=FROM registry-1.docker.io/library/bash:5\n')"
refused "a lower-case from in a later stage" "Dockerfile.build" "debian:bookworm" \
  "$(repo later "Dockerfile.build=FROM $M/rust:1.97.1 AS build\nfrom debian:bookworm\n")"
refused "a syntax directive's frontend image" "crates/canary/Dockerfile" "docker/dockerfile:1" \
  "$(repo syntax "crates/canary/Dockerfile=# syntax=docker/dockerfile:1\nFROM $M/rust:1.97.1\n")"
refused "an image copied from that is no stage" "Dockerfile" "busybox:1.36" \
  "$(repo copyfrom "Dockerfile=FROM $M/rust:1.97.1 AS build\nCOPY --from=busybox:1.36 /bin/sh /sh\n")"
refused "an image mounted from that is no stage" "Dockerfile" "alpine:3" \
  "$(repo mount "Dockerfile=FROM $M/rust:1.97.1\nRUN --mount=type=bind,from=alpine:3,target=/a ls /a\n")"
refused "an image mounted from on a continuation line" "Dockerfile" "alpine:3" \
  "$(repo mountcont "Dockerfile=FROM $M/rust:1.97.1\nRUN --mount=type=cache,target=/x \\\\\n    --mount=type=bind,from=alpine:3,target=/a \\\\\n    ls /a\n")"
refused "an image copied from on a continuation line, past a comment" "Dockerfile" "busybox:1" \
  "$(repo copycont "Dockerfile=FROM $M/rust:1.97.1\nCOPY \\\\\n# a comment inside the instruction\n  --from=busybox:1 /bin/sh /sh\n")"
refused "a base image on a continuation line" "Dockerfile" "debian:bookworm" \
  "$(repo fromcont "Dockerfile=FROM --platform=linux/amd64 \\\\\n  debian:bookworm AS base\n")"
refused "an image named through a variable" "Dockerfile" '${BASE}' \
  "$(repo variable 'Dockerfile=ARG BASE=postgres:17\nFROM ${BASE}\n')"
refused "a workflow service's bare image" ".github/workflows/ci.yml" "postgres:17-alpine" \
  "$(repo service '.github/workflows/ci.yml=jobs:\n  t:\n    services:\n      postgres:\n        image: postgres:17-alpine\n')"
refused "a workflow service's quoted bare image" ".github/workflows/ci.yml" "redis:7" \
  "$(repo quoted ".github/workflows/ci.yml=jobs:\n  t:\n    services:\n      redis:\n        image: 'redis:7' # a cache\n")"
refused "a job container named as a string" ".github/workflows/build.yaml" "node:24" \
  "$(repo container '.github/workflows/build.yaml=jobs:\n  b:\n    container: node:24\n')"
refused "a docker:// action" ".github/workflows/lint.yml" "hadolint/hadolint:v2" \
  "$(repo action '.github/workflows/lint.yml=jobs:\n  l:\n    steps:\n      - uses: docker://hadolint/hadolint:v2\n')"
refused "an image named through an expression" ".github/workflows/m.yml" '${{ matrix.image }}' \
  "$(repo expression '.github/workflows/m.yml=jobs:\n  m:\n    container:\n      image: ${{ matrix.image }}\n')"

dir="$(repo untracked "Dockerfile=FROM $M/rust:1.97.1\n")"
printf 'FROM rust:1.97.1\n' > "$dir/scratch.Dockerfile"
if check "$dir"; then pass "an untracked file is not the repository's concern"; else fail "an untracked file was refused: $(cat "$work/out.log")"; fi

if [ "$failures" -gt 0 ]; then
  echo "$failures failed" >&2
  exit 1
fi
echo "all passed"
