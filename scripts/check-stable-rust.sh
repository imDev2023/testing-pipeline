#!/usr/bin/env bash
# Refuses any tracked file that builds this repository's Rust with a nightly or beta toolchain.
#
#   scripts/check-stable-rust.sh   # from anywhere in the repository
#
# Why: the advisories workflow ignores RUSTSEC-2026-0620 (curve25519-dalek 4.1.3's AVX-512
# backend, which 4.x selects only when compiled with nightly Rust) because every build that runs
# the crate uses stable Rust; each lock file's `.cargo/audit.toml` gives the full reason. This
# check keeps that true, so the ignore cannot outlive its reason unnoticed.
#
# It reads what selects a toolchain: every rust-toolchain.toml or rust-toolchain file's channel,
# which must be `stable` or a version; every Dockerfile's Rust base image, whose tag must start
# with a version; and every tracked file for a nightly or beta toolchain named to cargo
# (`cargo +nightly`), rustup (`rustup run nightly`, `rustup install nightly`, `--toolchain
# nightly`, rustup-init's `--default-toolchain nightly`), an environment variable or build
# argument (`RUSTUP_TOOLCHAIN=nightly`, `RUSTUP_TOOLCHAIN: nightly`, `ARG RUST_VERSION=nightly`)
# or a workflow (`toolchain: nightly`, `dtolnay/rust-toolchain@nightly`).
#
# Kani's nightly Rust is the one exception, and is not named in any of these places:
# `cargo kani setup` installs it (scripts/install-toolchain.sh). Kani compiles code into a model
# that its checker reasons about and never runs, so nothing it builds can compute a wrong result.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
refused=0
refuse() { echo "refused: $*" >&2; refused=1; }
stable_channel() { [[ "$1" =~ ^(stable|[0-9]+\.[0-9]+(\.[0-9]+)?)$ ]]; }

# The `channel = "..."` (or '...') of a TOML toolchain file, or nothing.
toml_channel() {
  sed -n -E "s/^[[:space:]]*channel[[:space:]]*=[[:space:]]*[\"']([^\"']*)[\"'].*/\\1/p" "$1" | head -n 1
}

# Listed into files first: a failing git command inside `< <(...)` would go unnoticed.
git ls-files -z -- ':(glob)**/rust-toolchain.toml' ':(glob)**/rust-toolchain' > "$tmp/toolchains"
git ls-files -z -- ':(glob)**/Dockerfile' ':(glob)**/Dockerfile.*' ':(glob)**/*.Dockerfile' > "$tmp/dockerfiles"

while IFS= read -r -d '' file; do
  case "$(basename "$file")" in
    rust-toolchain.toml) channel="$(toml_channel "$file")" ;;
    rust-toolchain)
      if grep -q '^[[:space:]]*\[toolchain\]' "$file"; then
        channel="$(toml_channel "$file")"
      else
        channel="$({ grep -v '^[[:space:]]*$' "$file" || true; } | head -n 1 | tr -d '[:space:]')"
      fi
      ;;
    *) continue ;;
  esac
  if [ -z "$channel" ]; then
    refuse "$file names no channel; pin a stable Rust version"
  elif ! stable_channel "$channel"; then
    refuse "$file selects Rust \"$channel\"; pin a stable Rust version"
  fi
done < "$tmp/toolchains"

while IFS= read -r -d '' file; do
  while IFS= read -r line; do
    # FROM [--platform=...] image[:tag][@digest] [AS name]
    image="$(awk '{ for (i = 2; i <= NF; i++) if ($i !~ /^--/) { print $i; exit } }' <<< "$line")"
    # The last path segment is name[:tag]; a registry may carry a port (host:5000/rust:tag).
    last="${image%%@*}"
    last="${last##*/}"
    [ "${last%%:*}" = rust ] || continue
    tag=""
    [ "$last" != "${last%%:*}" ] && tag="${last#*:}"
    if [[ ! "$tag" =~ ^[0-9]+\.[0-9]+ ]]; then
      refuse "$file builds from $image; use a Rust image tagged with a stable version"
    fi
  done < <(grep -i -E '^[[:space:]]*FROM[[:space:]]' "$file" || true)
done < "$tmp/dockerfiles"

unstable="[\"']?(nightly|beta)"   # the toolchain's name, perhaps after a quote
patterns=(
  "cargo \+(nightly|beta)"
  "rustup( +[a-z-]+)* +$unstable"
  "--(default-)?toolchain( +|=)$unstable"
  "RUST(UP_TOOLCHAIN|_VERSION|_TOOLCHAIN)[[:space:]]*[=:][[:space:]]*$unstable"
  "toolchain:[[:space:]]*$unstable"
  "rust-toolchain@(nightly|beta)"
)
args=()
for p in "${patterns[@]}"; do args+=(-e "$p"); done
# git grep exits 1 when nothing matches; anything else is a broken check, not a pass.
status=0
git grep -I -n -E "${args[@]}" -- . ':!scripts/check-stable-rust.sh' ':!scripts/test-check-stable-rust.sh' \
  > "$tmp/hits" || status=$?
if [ "$status" -gt 1 ]; then
  echo "git grep failed ($status); nothing was checked" >&2
  exit 2
fi
while IFS= read -r hit; do
  refuse "$hit selects a nightly or beta Rust"
done < "$tmp/hits"

if [ "$refused" -ne 0 ]; then
  echo "Every Rust build here must use stable Rust: see this script's header for why." >&2
  exit 1
fi
echo "every Rust toolchain is stable"
