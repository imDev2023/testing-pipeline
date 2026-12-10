#!/usr/bin/env bash
# __PUBLIC_NAME__'s pre-deploy check, which scripts/deploy-devnet.sh runs on the very bytes it
# is about to deploy: every test of the program (LiteSVM through the real router, the invariant
# fuzzer, the compute ceilings and pipeline-check's conformance checks among them) on those
# bytes, so the solana-verify Docker build, made with another cargo-build-sbf than CI's, is
# what passed them (docs/toolchain.md, "Deploy to devnet"). It sends nothing.
#
#   programs/__CRATE__/scripts/pre-deploy.sh --url <cluster URL> --so <__LIB__.so> --program <program id>
#
# Needs the toolchain on PATH (source scripts/toolchain-env.sh) and the router fixture
# (scripts/fetch-router.sh).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"

url="" so="" program=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --url) url="${2:?--url needs a value}" ;;
    --so) so="${2:?--so needs a value}" ;;
    --program) program="${2:?--program needs a value}" ;;
    *) echo "pre-deploy.sh: unexpected argument $1" >&2; exit 2 ;;
  esac
  shift 2
done
[ -n "$url" ] && [ -n "$so" ] && [ -n "$program" ] || { echo "pre-deploy.sh: --url, --so and --program are required" >&2; exit 2; }
[ "$(basename "$so")" = "__LIB__.so" ] || { echo "pre-deploy.sh: $so is not __LIB__.so" >&2; exit 2; }
dir="$(cd "$(dirname "$so")" && pwd)"

echo "== Every test of __CRATE__ on the bytes to be deployed ($dir/__LIB__.so)"
(cd "$ROOT/programs" && SBF_OUT_DIR="$dir" cargo test -p __CRATE__)
