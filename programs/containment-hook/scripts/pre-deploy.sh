#!/usr/bin/env bash
# The containment hook's pre-deploy check, which scripts/deploy-devnet.sh runs on the very
# bytes it is about to deploy: its release gate (hardening findings H011, H002 and R2T-01 to
# R2T-06, #74). It copies every account the hook owns on the cluster, every config with the
# accounts its binding names, the contained mints' Token-2022 accounts, the hook deployed
# there, each strategy its home markets run on and the tax AMM and the buy wall AMM
# deployments/devnet.json records whether or not a home market runs on them (C005, R2-03)
# (scripts/gate_snapshot.py), then lets the deploy go ahead only if the gate ran, wrote its
# report and passed (C045), the census adds up and the new build serves every config the
# deployed build wrote: a fresh mint binds on a tax
# market and on a buy wall market of its own (on the strategies the cluster runs, so a hook
# that binds buy wall markets cannot go out before a buy wall AMM that seeds them, C005), and
# on each of those fresh markets and each home market of a token still contained, on either
# kind, buys, sells, has a buy into an account whose owner can change, a direct Execute and
# a wallet-to-wallet transfer refused, pays and sweeps its fee account where the fee is in
# the token, and unlocks by its goal and at its deadline, and each unlocked one stays
# unlocked (programs/containment-hook/tests/release_gate.rs). A step of a config copied from
# the cluster that the deployed hook fails identically, outside the hook, is excused and
# recorded; nothing on the gate's own fresh markets ever is (R2G-04). On devnet, known by its
# genesis hash, the gate also refuses a hook built for another tax AMM or buy wall AMM than
# deployments/devnet.json records (H072, #373) and a census that misses a config the
# committed fixture holds or of a contained mint any devnet record in deployments/ names (C044).
# What the gate read is written to release-gate.json beside the copy, and when it passes on
# devnet also to deployments/release-gate/containment-hook/devnet-<slot>-<candidate>.json (the
# snapshot's slot and the first 8 hex digits of the candidate's executable hash), for the
# deploy's record PR; earlier reports are kept, so the freeze gate's census source never loses
# a config an earlier gated deploy saw (C044). The same report also replaces devnet.json
# there, the newest passing report, which the freeze gate reads for its devnet evidence that
# the three builds were tested together (R2-F1, C023). HOOK_GATE_RECORDS keeps them elsewhere,
# as for a rehearsal.
#
#   programs/containment-hook/scripts/pre-deploy.sh --url <cluster URL> --so <containment_hook.so> --program <program id>
#
# HOOK_GATE_DIR keeps the copy in a folder of your choosing, which must be empty or new (by
# default a fresh temporary one); the copy goes in its snapshot/ folder and the report beside
# it. HOOK_GATE_ALLOW_EMPTY and HOOK_GATE_ALLOW_FEWER, each set to the reason, let the gate
# pass a deployed hook with no config, or a devnet census missing recorded configs;
# HOOK_GATE_ALLOW_STALE_BUY_WALL, set to the reason, lets the fresh buy wall bind run on this
# tree's build of the buy wall AMM when the cluster's cannot run this tree's launch (R2G-05);
# the report records each reason. Needs the toolchain on PATH (source
# scripts/toolchain-env.sh), python3, and an RPC that serves getProgramAccounts on the hook
# (the public devnet RPC does).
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
so="$(cd "$(dirname "$so")" && pwd)/$(basename "$so")"

dir="${HOOK_GATE_DIR:-$(mktemp -d)}"
if [ -d "$dir" ] && [ -n "$(ls -A "$dir")" ]; then
  echo "pre-deploy.sh: $dir is not empty; the gate copies the cluster into an empty or new folder, so nothing stale is read" >&2
  exit 2
fi
mkdir -p "$dir"
# Absolute from here on: the gate's cargo test runs from programs/, not from here.
dir="$(CDPATH= cd -- "$dir" && pwd)"
snapshot="$dir/snapshot"
# An RPC or transport error stops the copy, and with it the deploy; it never reads as "not deployed".
# The tax AMM and the buy wall AMM the hook is built for, at the ids devnet records (the same
# keypairs on any cluster), each saved whenever it is deployed (C005, R2-03).
recorded_id() { python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1]))["programs"][sys.argv[2]]["programId"])' "$ROOT/deployments/devnet.json" "$1"; }
tax_id="$(recorded_id tax-amm)"
buy_wall_id="$(recorded_id buy-wall-amm)"
python3 -I "$ROOT/programs/containment-hook/scripts/gate_snapshot.py" --url "$url" --program "$program" --tax-amm "$tax_id" --buy-wall-amm "$buy_wall_id" --out "$snapshot"
manifest() { python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1])).get(sys.argv[2]) or "")' "$snapshot/manifest.json" "$1"; }
deployed="" tax_amm="" buy_wall_amm=""
if [ "$(manifest deployed)" = "True" ]; then
  deployed="$snapshot/deployed.so"
else
  echo "pre-deploy.sh: $program is not deployed on $url yet, so the gate checks the new build alone"
fi
# Each strategy whenever the cluster runs it.
if [ -f "$snapshot/tax_amm_deployed.so" ]; then
  tax_amm="$snapshot/tax_amm_deployed.so"
fi
if [ -f "$snapshot/buy_wall_amm_deployed.so" ]; then
  buy_wall_amm="$snapshot/buy_wall_amm_deployed.so"
fi

report="$dir/release-gate.json"
if ! (cd "$ROOT/programs" && HOOK_GATE_SNAPSHOT="$snapshot" HOOK_GATE_CANDIDATE="$so" HOOK_GATE_PROGRAM="$program" \
  HOOK_GATE_TAX_AMM="$tax_amm" HOOK_GATE_BUY_WALL_AMM="$buy_wall_amm" HOOK_GATE_DEPLOYED="$deployed" HOOK_GATE_REPORT="$report" \
  cargo test --quiet -p containment-hook --test release_gate -- --ignored --nocapture \
    --exact the_release_gate_passes_the_candidate_on_the_clusters_configs); then
  echo "pre-deploy.sh: refused: the new build strands a contained token on $url, or the copy does not add up (copied to $snapshot; what it read is in $report)" >&2
  exit 1
fi
# The live gate writes its report before its last assertion, so a run that wrote none ran no
# gate: a cargo test whose --exact filter matched no test runs nothing and exits 0 (C045).
if [ ! -f "$report" ]; then
  echo "pre-deploy.sh: refused: the live gate wrote no report at $report, so it did not run (did its --exact filter match no test?)" >&2
  exit 1
fi
if [ "$(python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1])).get("passed") is True)' "$report")" != "True" ]; then
  echo "pre-deploy.sh: refused: the report $report says the gate did not pass" >&2
  exit 1
fi
# Devnet by its genesis hash, whatever RPC served it (R2T-04).
if [ "$(manifest genesis_hash)" = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" ]; then
  records="${HOOK_GATE_RECORDS:-$ROOT/deployments/release-gate/containment-hook}"
  candidate="$(python3 -I -c 'import json, sys; print(str(json.load(open(sys.argv[1])).get("candidate") or "")[:8])' "$report")"
  record="$records/devnet-$(manifest slot)-${candidate:-unknown}.json"
  mkdir -p "$records"
  cp "$report" "$record"
  # The newest passing report, which the freeze gate reads (R2-F1).
  cp "$report" "$records/devnet.json"
  report="$record"
fi
echo "pre-deploy.sh: the release gate passed; what it read is in $report"
