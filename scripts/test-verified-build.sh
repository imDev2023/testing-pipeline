#!/usr/bin/env bash
# Tests that a verified build removes the Docker containers its `solana-verify build` started,
# on success, on failure and when interrupted, and only those (#444): solana-verify 0.5.2 starts
# `docker run --rm -dit <image> bash` with the build folder mounted and stops it only at its own
# checkpoints, so an interrupted or failed build left its container running, holding memory in
# the Docker VM that every session shares.
#
#   scripts/test-verified-build.sh          a stand-in solana-verify that drives Docker as 0.5.2
#                                           does, in a small image; what CI runs
#   scripts/test-verified-build.sh --real   the real solana-verify, the image fixtures/pins.env
#                                           pins and the tax AMM, from this checkout (needs the
#                                           toolchain and the image; a few minutes)
#
# Each run of scripts/deploy-devnet.sh --build-only builds in a folder of its own, which it
# names; a run's containers are those that mount that folder, found here with Docker alone.
# Needs Docker running.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEPLOY="$ROOT/scripts/deploy-devnet.sh"
# The stand-in's image: anything with bash, which solana-verify's container runs, and sleep.
STAND_IN_IMAGE=mirror.gcr.io/library/bash:5.2.37@sha256:49b882089531d6457c176fd8b0268c732b45a9312a76fe0a28901867edfceee0
WAIT_SECONDS="${WAIT_SECONDS:-600}"

real=false
case "${1:-}" in
  "") ;;
  --real) real=true ;;
  *) echo "Usage: scripts/test-verified-build.sh [--real]" >&2; exit 2 ;;
esac
docker info >/dev/null 2>&1 || { echo "Docker is not running; this test needs it" >&2; exit 1; }

work="$(cd "$(mktemp -d)" && pwd -P)"
started=()
finish() {
  # Best effort, and never the test's exit status: that is the checks'.
  set +e
  local pid name dir id
  for pid in ${started[@]+"${started[@]}"}; do kill -KILL -- "-$pid" 2>/dev/null || true; done
  # Whatever a failed check, or the run killed outright, left behind: only this test's runs'.
  for name in $(ls "$work" 2>/dev/null); do
    [ -f "$work/$name/out" ] || continue
    dir="$(build_dir_of "$name")"
    [ -n "$dir" ] || continue
    for id in $(containers_under "$dir/"); do docker rm -f "$id" >/dev/null 2>&1 || true; done
    rm -rf "$dir"
  done
  rm -rf "$work"
}
trap finish EXIT
failures=0
fail() { echo "FAIL: $*" >&2; failures=$((failures + 1)); }
pass() { echo "ok: $*"; }

# containers_under <path prefix> [running]: ids of the containers (all, or only running ones)
# with a mount whose source starts with the prefix. When Docker cannot be asked it prints
# DOCKER-ERROR, which no check takes for "none".
containers_under() {
  local ids out try
  for try in 1 2 3 4 5; do
    if [ "${2:-}" = running ]; then ids="$(docker ps -q --no-trunc)"; else ids="$(docker ps -aq --no-trunc)"; fi || { sleep 1; continue; }
    [ -n "$ids" ] || return 0
    # shellcheck disable=SC2086
    if out="$(docker inspect -f '{{.Id}}{{range .Mounts}}{{"\t"}}{{.Source}}{{end}}' $ids 2>/dev/null)"; then
      awk -F'\t' -v p="$1" '{ for (i = 2; i <= NF; i++) if (index($i, p) == 1) { print substr($1, 1, 12); break } }' <<< "$out"
      return 0
    fi
    sleep 1 # a container listed was removed before it was inspected
  done
  echo DOCKER-ERROR
}

if $real; then
  # shellcheck source=toolchain-env.sh
  source "$ROOT/scripts/toolchain-env.sh" >/dev/null
  repo="$ROOT"
  program=tax-amm
  lib=tax_amm
  build_image="$(sed -n 's/^VERIFY_IMAGE=//p' "$ROOT/fixtures/pins.env")"
  # A local URL with --build-only builds the checkout's commit without asking it to be on main.
  url_args=(--url http://127.0.0.1:8899)
else
  # The stand-in: drives Docker as solana-verify 0.5.2's `build` does (src/main.rs): starts
  # `bash` in the --base-image's container with the folder mounted, runs the build in it with `docker exec` (named after
  # cargo-build-sbf, so it shows as the build in `docker top`), and kills the container only
  # once the build has passed; SIGINT and SIGTERM are only noted while a step runs, and checked
  # after it, so a build that fails or is interrupted leaves its container running.
  mkdir -p "$work/bin"
  cat > "$work/bin/solana-verify" <<'EOF'
#!/usr/bin/env bash
case "$1" in
  --version) echo "solana-verify 0.5.2"; exit 0 ;;
  get-executable-hash) echo 1111111111111111111111111111111111111111111111111111111111111111; exit 0 ;;
  build) ;;
  *) echo "unexpected: solana-verify $*" >&2; exit 2 ;;
esac
mount="$2"; lib=""; image="$STAND_IN_IMAGE"; prev=""
for arg in "$@"; do
  [ "$prev" = --library-name ] && lib="$arg"
  [ "$prev" = --base-image ] && image="$arg"
  prev="$arg"
done
interrupted=""
trap 'interrupted=1' INT TERM
cid="$(docker run --rm -v "$mount:/build" -u "$(id -u):$(id -g)" -dit "$image" bash)" || exit 1
if [ -n "$interrupted" ]; then docker kill "$cid" >/dev/null; exit 130; fi
docker exec -w /build "$cid" sh -c 'sleep "$1" && [ "$2" = pass ] && mkdir -p target/deploy && printf bytes > "target/deploy/$3.so"' \
  cargo-build-sbf "${FAKE_BUILD_SECONDS:-3600}" "${FAKE_BUILD:-pass}" "$lib" || exit 1
if [ -n "$interrupted" ]; then docker kill "$cid" >/dev/null; exit 130; fi
docker kill "$cid" >/dev/null
EOF
  chmod +x "$work/bin/solana-verify"
  # A one-program workspace, as scripts/test-deploy-devnet.sh makes.
  repo="$work/repo"
  mkdir -p "$repo/programs/toy/src" "$repo/scripts" "$repo/fixtures"
  cp "$ROOT/scripts/workspace-programs.py" "$repo/scripts/"
  cat > "$repo/programs/Cargo.toml" <<'EOF'
[workspace]
members = ["toy"]
[workspace.metadata.cli]
solana = "4.3.0"
EOF
  cat > "$repo/programs/toy/Cargo.toml" <<'EOF'
[package]
name = "toy"
[lib]
crate-type = ["cdylib", "lib"]
EOF
  echo 'declare_id!("Toy1111111111111111111111111111111111111111");' > "$repo/programs/toy/src/lib.rs"
  # The image deploy-devnet.sh passes as --base-image: the stand-in's.
  cat > "$repo/fixtures/pins.env" <<EOF
VERIFY_SOLANA_VERSION=4.3.0
VERIFY_IMAGE=$STAND_IN_IMAGE
EOF
  git -C "$repo" init -q -b main
  git -C "$repo" -c user.name=t -c user.email=t@t add -A
  git -C "$repo" -c user.name=t -c user.email=t@t commit -q -m one
  program=toy
  lib=toy
  build_image="$STAND_IN_IMAGE"
  url_args=(--url http://127.0.0.1:8899)
fi
docker image inspect "$build_image" >/dev/null 2>&1 || docker pull -q "$build_image" >/dev/null

# start <name> [VAR=value...]: a --build-only run in a process group of its own, as a command
# started from a terminal is, so a Ctrl-C can be sent to it alone.
start() {
  local name="$1"
  shift
  mkdir -p "$work/$name"
  set -m
  env PATH="$work/bin:$PATH" TESTING_PIPELINE_ROOT="$repo" STAND_IN_IMAGE="$STAND_IN_IMAGE" \
    VERIFIED_BUILD_STATE_DIR="$work/state" "$@" \
    bash "$DEPLOY" "$program" --build-only "${url_args[@]}" > "$work/$name/out" 2>&1 &
  echo $! > "$work/$name/pid"
  set +m
  started+=("$(cat "$work/$name/pid")")
}
# start_by_hand <name> <folder> [VAR=value...]: scripts/verified-build.sh run as a command on
# the folder, as for a build by hand, in a process group of its own.
start_by_hand() {
  local name="$1" folder="$2"
  shift 2
  mkdir -p "$work/$name"
  set -m
  env PATH="$work/bin:$PATH" STAND_IN_IMAGE="$STAND_IN_IMAGE" VERIFIED_BUILD_STATE_DIR="$work/state" "$@" \
    "$ROOT/scripts/verified-build.sh" "$folder" --library-name "$lib" --base-image "$build_image" > "$work/$name/out" 2>&1 &
  echo $! > "$work/$name/pid"
  set +m
  started+=("$(cat "$work/$name/pid")")
  echo "== Verified build of $folder by hand, in $(dirname "$folder")" >> "$work/$name/folder"
}
pid_of() { cat "$work/$1/pid"; }
# The folder a run builds in, as it names it (a build by hand, as it was given).
build_dir_of() {
  local file
  for file in "$work/$1/out" "$work/$1/folder"; do
    if [ -f "$file" ]; then sed -n 's/^== Verified build of .*, in \(.*\)$/\1/p' "$file"; fi
  done | head -1
}
# until <seconds> <what> <command...>: waits for the command to succeed.
until_true() {
  local seconds="$1" what="$2"
  shift 2
  local deadline=$((SECONDS + seconds))
  until "$@"; do
    if [ "$SECONDS" -ge "$deadline" ]; then
      fail "waited $seconds s for $what"
      return 1
    fi
    sleep 1
  done
}
# Building: the run's container is up and its build (cargo-build-sbf) runs in it.
is_building() {
  local dir id
  dir="$(build_dir_of "$1")"
  [ -n "$dir" ] || return 1
  for id in $(containers_under "$dir/" running); do
    # Not grep -q: under pipefail, docker top's SIGPIPE when grep stops early would fail it.
    docker top "$id" 2>/dev/null | grep cargo >/dev/null && return 0
  done
  return 1
}
has_exited() { ! kill -0 "$(pid_of "$1")" 2>/dev/null; }
# reap <name>: sets status to the run's exit status, once it has exited (not in a subshell:
# only this shell can wait for its runs).
reap() {
  status=0
  wait "$(pid_of "$1")" || status=$?
}
# left_by <name>: the run's containers still there, running or not.
left_by() { containers_under "$(build_dir_of "$1")/"; }

# 1. Two builds at once; a Ctrl-C to one removes its container and leaves the other's running.
start a
start b
until_true "$WAIT_SECONDS" "run a to build" is_building a
until_true "$WAIT_SECONDS" "run b to build" is_building b
b_containers="$(containers_under "$(build_dir_of b)/" running)"
kill -INT -- "-$(pid_of a)"
if until_true 120 "run a to stop after a Ctrl-C" has_exited a; then
  reap a
  [ "$status" -ne 0 ] || fail "an interrupted build exited 0"
  if [ -z "$(left_by a)" ]; then
    pass "a Ctrl-C mid-build leaves no container of that run (exit $status)"
  else
    fail "a Ctrl-C mid-build left $(left_by a): $(cat "$work/a/out")"
  fi
  [ ! -e "$(build_dir_of a)" ] || fail "a Ctrl-C mid-build left the build folder $(build_dir_of a)"
fi
if [ -n "$b_containers" ] && [ "$(containers_under "$(build_dir_of b)/" running)" = "$b_containers" ] && is_building b; then
  pass "the concurrent build's container is untouched and still building"
else
  fail "the concurrent build's container: before $b_containers, now $(containers_under "$(build_dir_of b)/" running)"
fi

# 2. A SIGTERM to the script alone, as a parent or a timeout sends it.
kill -TERM "$(pid_of b)"
if until_true 120 "run b to stop after a SIGTERM" has_exited b; then
  reap b
  if [ "$status" -ne 0 ] && [ -z "$(left_by b)" ]; then
    pass "a SIGTERM to the script mid-build leaves no container of that run (exit $status)"
  else
    fail "a SIGTERM mid-build: exit $status, left $(left_by b): $(cat "$work/b/out")"
  fi
  # No solana-verify of that run left building in the background either.
  if pgrep -f "solana-verify build $(build_dir_of b)/" >/dev/null; then
    fail "a SIGTERM mid-build left the run's solana-verify running"
  fi
fi

# 3. A run killed outright (SIGKILL, which no trap sees) leaves its container; the next verified
# build removes it, and still leaves a concurrent build's container alone.
start c
# d and e write and read their records in other time zones and locales than each other.
start d TZ=Asia/Kolkata LC_ALL=fr_FR.UTF-8
until_true "$WAIT_SECONDS" "run c to build" is_building c
until_true "$WAIT_SECONDS" "run d to build" is_building d
kill -KILL -- "-$(pid_of c)"
until_true 30 "run c to die" has_exited c && { reap c; } 2>/dev/null # (no "Killed: 9" notice)
d_containers="$(containers_under "$(build_dir_of d)/" running)"
[ -n "$(left_by c)" ] || fail "a SIGKILLed run left no container: the check below would prove nothing"
start e TZ=America/New_York LC_ALL=C
until_true "$WAIT_SECONDS" "run e to build" is_building e
if [ -z "$(left_by c)" ]; then
  pass "the next verified build removes the container of a run killed outright"
else
  fail "the container of a run killed outright is still there: $(left_by c)"
fi
if [ -n "$d_containers" ] && [ "$(containers_under "$(build_dir_of d)/" running)" = "$d_containers" ]; then
  pass "and leaves a live concurrent build's container alone, in another time zone and locale"
else
  fail "a live concurrent build's container: before $d_containers, now $(containers_under "$(build_dir_of d)/" running)"
fi
for run in d e; do
  kill -INT -- "-$(pid_of $run)"
  until_true 120 "run $run to stop" has_exited $run && reap $run
  [ -z "$(left_by $run)" ] || fail "run $run left $(left_by $run)"
done

# 4. A build that fails, and one that passes: neither leaves a container (the stand-in's build
# takes seconds; the real one's takes ten minutes and is left to deploys).
if ! $real; then
  start f FAKE_BUILD=fail FAKE_BUILD_SECONDS=2
  until_true 120 "the failing build to end" has_exited f
  reap f
  if [ "$status" -ne 0 ] && [ -n "$(build_dir_of f)" ] && [ -z "$(left_by f)" ]; then
    pass "a failed build leaves no container (exit $status)"
  else
    fail "a failed build: exit $status, left $(left_by f): $(cat "$work/f/out")"
  fi
  start g FAKE_BUILD_SECONDS=2
  until_true 120 "the passing build to end" has_exited g
  reap g
  if [ "$status" -eq 0 ] && grep -q "Executable hash" "$work/g/out" && [ -z "$(left_by g)" ]; then
    pass "a passing build prints its hash and leaves no container"
  else
    fail "a passing build: exit $status, left $(left_by g): $(cat "$work/g/out")"
  fi
fi

# 5. scripts/verified-build.sh run by hand, as a command, on a folder that lives on: two builds
# of it started together, of which one is refused; then a Ctrl-C leaves no container of the
# build, and leaves alone other tools' containers that mount the same folder, each unlike the
# build's in one way only: one there before the build began, running bash in the build's image;
# one started during it running bash in the same image named another way (by its id); and one
# started during it in the build's image running another command.
mkdir -p "$work/h"
git -C "$repo" archive HEAD programs | tar -x -C "$work/h"
others=("$(docker run -d --rm -v "$work/h/programs:/src" -it "$build_image" bash)")
[ -x "$ROOT/scripts/verified-build.sh" ] || fail "scripts/verified-build.sh is not executable, as the docs run it"
start_by_hand h "$work/h/programs"
start_by_hand h2 "$work/h/programs"
one_builds() { { is_building h && has_exited h2; } || { is_building h2 && has_exited h; }; }
if until_true "$WAIT_SECONDS" "one of two builds of a folder to build and the other to end" one_builds; then
  if has_exited h2; then builder=h; refused=h2; else builder=h2; refused=h; fi
  reap "$refused"
  if [ "$status" -ne 0 ] && grep -q "Another verified build" "$work/$refused/out"; then
    pass "of two builds of a folder started together, one is refused and the other goes on"
  else
    fail "the refused build of the same folder: exit $status: $(cat "$work/$refused/out")"
  fi
  others+=("$(docker run -d --rm -v "$work/h/programs:/src" -it "$(docker image inspect -f '{{.Id}}' "$build_image")" bash)")
  others+=("$(docker run -d --rm -v "$work/h/programs:/src" "$build_image" bash -c 'sleep 3600')")
  kill -INT -- "-$(pid_of "$builder")"
  if until_true 120 "the build by hand to stop after a Ctrl-C" has_exited "$builder"; then
    reap "$builder"
    still="$(containers_under "$work/h/" running | sort)"
    want="$(for id in "${others[@]}"; do echo "${id:0:12}"; done | sort)"
    if [ "$status" -ne 0 ] && [ "$still" = "$want" ]; then
      pass "a Ctrl-C to a build by hand leaves no container of it, and other tools' containers on the folder alone (exit $status)"
    else
      fail "a Ctrl-C to a build by hand: exit $status, left $still, other tools' $want: $(cat "$work/$builder/out")"
    fi
  fi
fi
docker rm -f "${others[@]}" >/dev/null 2>&1 || true

if [ "$failures" -gt 0 ]; then
  echo "$failures failed" >&2
  exit 1
fi
echo "all passed"
