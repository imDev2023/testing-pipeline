#!/usr/bin/env bash
# Aviary Single-use AMM (fixed-price-sale example)'s pre-deploy check, which scripts/deploy-devnet.sh runs on the very bytes it
# is about to deploy: every test of the program (LiteSVM through the real router, the invariant
# fuzzer, the compute ceilings and pipeline-check's conformance checks among them) on those
# bytes, so the solana-verify Docker build, made with another cargo-build-sbf than CI's, is
# what passed them (docs/toolchain.md, "Deploy to devnet"). It sends nothing.
#
#   programs/single-use-fixed-price-sale/scripts/pre-deploy.sh --url <cluster URL> --so <single_use_fixed_price_sale.so> --program <program id>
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
[ "$(basename "$so")" = "single_use_fixed_price_sale.so" ] || { echo "pre-deploy.sh: $so is not single_use_fixed_price_sale.so" >&2; exit 2; }
dir="$(cd "$(dirname "$so")" && pwd)"

echo "== Every test of single-use-fixed-price-sale on the bytes to be deployed ($dir/single_use_fixed_price_sale.so)"
(cd "$ROOT/programs" && SBF_OUT_DIR="$dir" cargo test -p single-use-fixed-price-sale)
