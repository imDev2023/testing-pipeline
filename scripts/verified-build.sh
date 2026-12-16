#!/usr/bin/env bash
# Runs `solana-verify build` and removes every Docker container it started, when the build passes,
# when it fails and when it is interrupted, and only those (#444; docs/toolchain.md, "Verified
# builds and their containers").
#
# solana-verify 0.5.2 builds in a container it starts with `docker run --rm -dit <image> bash`,
# the build folder mounted, runs each step in it with `docker exec`, and stops it only at its own
# checkpoints: a build that failed or was interrupted mid-step left its container running for
# good, holding memory in the Docker VM that every session on the machine shares. A run's
# containers are found by the folder they mount, never by their image, since another session's
# build may be running beside it.
#
# For a build by hand (a check of Pipeline's router, say), run it as a command:
#
#   scripts/verified-build.sh <folder> [solana-verify build options...]
#
# A script sources it, as scripts/deploy-devnet.sh does, calls `verified_build <folder>
# [options...]`, and has its traps call verified_build_cleanup on EXIT and exit on INT, TERM and
# HUP, so an interrupt reaches the cleanup without waiting for the build:
#
#   trap verified_build_cleanup EXIT; trap 'exit 130' INT; trap 'exit 143' TERM; trap 'exit 129' HUP
#
# A run killed outright (SIGKILL, which no trap sees) cannot clean up: each run keeps a record
# in $VERIFIED_BUILD_STATE_DIR while it builds, and every verified build first removes the
# containers of the recorded runs whose script is gone. Their build folders stay.
#
# VERIFIED_BUILD_STOP_SECONDS bounds the wait for an interrupted solana-verify to stop once its
# container is gone, after which it is killed.
VERIFIED_BUILD_STATE_DIR="${VERIFIED_BUILD_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/testing-pipeline/verified-builds}"
VERIFIED_BUILD_STOP_SECONDS="${VERIFIED_BUILD_STOP_SECONDS:-60}"

_vb_mount=""  # the folder of this script's build, while it has one
_vb_pid=""    # its solana-verify, while it may run
_vb_record="" # its record in VERIFIED_BUILD_STATE_DIR

# _vb_started <pid>: when the process started, which tells it from a later one given its pid;
# with its spaces squeezed, since ps pads it and a record is read back with `read`.
_vb_started() { ps -o lstart= -p "$1" 2>/dev/null | awk '{ $1 = $1; print }'; }

# _vb_alive <pid>: the process runs (a zombie does not).
_vb_alive() {
  local state
  state="$(ps -o stat= -p "$1" 2>/dev/null)" && [ -n "$state" ] && [ "${state#Z}" = "$state" ]
}

# _vb_containers <folder>: the ids of the containers, running or not, that mount the folder.
# Fails when Docker cannot be asked, so a Docker error never reads as "none".
_vb_containers() {
  local ids id out
  ids="$(docker ps -aq --no-trunc)" || return 1
  for id in $ids; do
    if out="$(docker inspect -f '{{range .Mounts}}{{.Source}}{{"\n"}}{{end}}' "$id" 2>&1)"; then
      if grep -qxF -- "$1" <<< "$out"; then echo "$id"; fi
    elif ! grep -q "No such" <<< "$out"; then
      echo "$out" >&2
      return 1
    fi # else removed since it was listed
  done
}

# _vb_remove <folder>: removes the containers that mount the folder; fails if Docker cannot be
# asked or one is still there.
_vb_remove() {
  local ids
  ids="$(_vb_containers "$1")" || return 1
  [ -n "$ids" ] || return 0
  # shellcheck disable=SC2086
  docker rm -f $ids > /dev/null 2>&1 || true
  ids="$(_vb_containers "$1")" || return 1
  [ -z "$ids" ] || { echo "still there: $ids" >&2; return 1; }
}

# _vb_sweep <folder>: removes the containers of recorded runs whose script is gone, and refuses
# a folder that a live run is building.
_vb_sweep() {
  local record pid started mount live=() other is_live
  for record in "$VERIFIED_BUILD_STATE_DIR"/run.*; do
    [ -f "$record" ] || continue
    { read -r pid; read -r started; read -r mount; } < "$record" || true
    if [ -n "$pid" ] && [ -n "$started" ] && [ "$(_vb_started "$pid")" = "$started" ]; then
      if [ "$mount" = "$1" ]; then
        echo "Another verified build (pid $pid) is building $mount" >&2
        return 1
      fi
      live+=("$mount")
    fi
  done
  for record in "$VERIFIED_BUILD_STATE_DIR"/run.*; do
    [ -f "$record" ] || continue
    { read -r pid; read -r started; read -r mount; } < "$record" || true
    if [ -n "$pid" ] && [ -n "$started" ] && [ "$(_vb_started "$pid")" = "$started" ]; then
      continue
    fi
    # Another run may build in the same folder now: its containers are its own. (A loop, not a
    # pipe into grep -q, which pipefail can fail and so take a live folder for a free one.)
    is_live=false
    for other in ${live[@]+"${live[@]}"}; do
      if [ "$other" = "$mount" ]; then is_live=true; fi
    done
    if [ -n "$mount" ] && ! $is_live; then
      echo "Removing the containers of an earlier verified build of $mount, whose script (pid $pid) is gone"
      if ! _vb_remove "$mount"; then
        echo "warning: could not remove the containers that mount $mount; remove them by hand" >&2
        continue
      fi
    fi
    rm -f "$record"
  done
}

# verified_build <folder> [solana-verify build options...]: builds the folder with solana-verify,
# then removes the containers that mount it. One build at a time per script.
verified_build() {
  local mount status=0 record started
  mount="$(cd "${1:?verified_build needs a folder}" && pwd -P)" || return 1
  shift
  if [ -n "$_vb_mount" ]; then
    echo "verified_build: $_vb_mount is still building" >&2
    return 1
  fi
  mkdir -p "$VERIFIED_BUILD_STATE_DIR"
  # Without its start time, this run's record would read as a dead run's to every other build.
  started="$(_vb_started "$$")"
  if [ -z "$started" ]; then
    echo "verified_build: ps gave no start time for this script (pid $$)" >&2
    return 1
  fi
  _vb_sweep "$mount" || return 1
  # Written whole before it is named run.*, so no sweep reads half a record.
  record="$(mktemp "$VERIFIED_BUILD_STATE_DIR/.new.XXXXXX")"
  printf '%s\n%s\n%s\n' "$$" "$started" "$mount" > "$record"
  _vb_record="$VERIFIED_BUILD_STATE_DIR/run.${record##*.new.}"
  mv "$record" "$_vb_record"
  _vb_mount="$mount"
  # In the background, so a signal to this script runs its traps now, not after the build.
  solana-verify build "$mount" "$@" &
  _vb_pid=$!
  wait "$_vb_pid" || status=$?
  _vb_pid=""
  verified_build_cleanup
  return "$status"
}

# verified_build_cleanup: stops this script's build if it still runs and removes its containers.
# Safe to call at any time, and more than once.
verified_build_cleanup() {
  [ -n "$_vb_mount" ] || return 0
  if [ -n "$_vb_pid" ] && _vb_alive "$_vb_pid"; then
    echo "Stopping the verified build of $_vb_mount" >&2
    kill -TERM "$_vb_pid" 2> /dev/null || true
    # solana-verify notes the signal and waits for the step it runs; the step's `docker exec`
    # ends once the container is gone. Until solana-verify has stopped, a container it is
    # starting can still appear, so the removal repeats.
    local deadline=$((SECONDS + VERIFIED_BUILD_STOP_SECONDS))
    while _vb_alive "$_vb_pid" && [ "$SECONDS" -lt "$deadline" ]; do
      _vb_remove "$_vb_mount" 2> /dev/null || true
      sleep 1
    done
    if _vb_alive "$_vb_pid"; then
      echo "solana-verify did not stop in $VERIFIED_BUILD_STOP_SECONDS s; killing it" >&2
      pkill -KILL -P "$_vb_pid" 2> /dev/null || true
      kill -KILL "$_vb_pid" 2> /dev/null || true
      sleep 2 # a container its killed `docker run` had asked for
    fi
    wait "$_vb_pid" 2> /dev/null || true
  fi
  _vb_pid=""
  if _vb_remove "$_vb_mount"; then
    rm -f "$_vb_record"
  else
    # The record stays, so the next verified build tries again.
    echo "warning: could not remove the containers that mount $_vb_mount; remove them by hand" >&2
  fi
  _vb_mount=""
  _vb_record=""
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -euo pipefail
  if [ "$#" -lt 1 ] || [ "${1#-}" != "$1" ]; then
    echo "Usage: scripts/verified-build.sh <folder> [solana-verify build options...]" >&2
    exit 2
  fi
  trap verified_build_cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
  verified_build "$@"
fi
