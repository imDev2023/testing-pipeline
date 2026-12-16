#!/usr/bin/env bash
# Runs `solana-verify build` and removes every Docker container it started, when the build passes,
# when it fails and when it is interrupted, and only those (#444; docs/toolchain.md, "Verified
# builds and their containers").
#
# solana-verify 0.5.2 builds in a container it starts with `docker run --rm -dit <image> bash`,
# the build folder mounted, runs each step in it with `docker exec`, and stops it only at its own
# checkpoints: a build that failed or was interrupted mid-step left its container running for
# good, holding memory in the Docker VM that every session on the machine shares. A run's
# containers are those that mount its build folder, run solana-verify's `bash` in the run's
# image (its --base-image, or solana-verify's own when it names none) and were not there when
# the run began: never every container of the image, since another session's build may be
# running beside it, nor another tool's container that mounts the same folder.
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
# containers of the recorded runs whose script is gone. Their build folders stay. A second build
# of a folder that a live run is building is refused.
#
# VERIFIED_BUILD_STOP_SECONDS bounds the wait for an interrupted solana-verify to stop once its
# container is gone, after which it is killed.
VERIFIED_BUILD_STATE_DIR="${VERIFIED_BUILD_STATE_DIR:-${XDG_STATE_HOME:-$HOME/.local/state}/testing-pipeline/verified-builds}"
VERIFIED_BUILD_STOP_SECONDS="${VERIFIED_BUILD_STOP_SECONDS:-60}"
# How many times, a second apart, a run's containers are removed before one still there is
# reported.
VERIFIED_BUILD_REMOVE_TRIES="${VERIFIED_BUILD_REMOVE_TRIES:-30}"

_vb_mount=""  # the folder of this script's build, while it has one
_vb_pid=""    # its solana-verify, while it may run
_vb_record="" # its record in VERIFIED_BUILD_STATE_DIR
_vb_image=""  # its --base-image, or empty for solana-verify's own
_vb_before=() # the containers that mounted the folder before it began: never its own
# The image solana-verify 0.5.2 builds in when no --base-image names one (src/main.rs).
VERIFIED_BUILD_DEFAULT_IMAGE=solanafoundation/solana-verifiable-build

# _vb_started <pid>: when the process started, which tells it from a later one given its pid.
# In one locale and time zone whatever the caller's, since another session compares it, and
# with its spaces squeezed, since ps pads it and a record is read back with `read`.
_vb_started() { LC_ALL=C TZ=UTC0 ps -o lstart= -p "$1" 2> /dev/null | awk '{ $1 = $1; print }'; }

# _vb_alive <pid>: the process runs (a zombie does not).
_vb_alive() {
  local state
  state="$(ps -o stat= -p "$1" 2> /dev/null)" && [ -n "$state" ] && [ "${state#Z}" = "$state" ]
}

# _vb_live <record>: the record's script still runs.
_vb_live() {
  local pid started
  { read -r pid; read -r started; } < "$1" || return 1
  [ -n "$pid" ] && [ -n "$started" ] && [ "$(_vb_started "$pid")" = "$started" ]
}

# _vb_mounting <folder> any: the ids of the containers, running or not, that mount the folder.
# _vb_mounting <folder> image <image>: of those, the ones that run solana-verify's `bash` in the
# image (empty: solana-verify's own). Fails when Docker cannot be asked, so a Docker error never
# reads as "none".
_vb_mounting() {
  local folder="$1" ids id out cmd image
  ids="$(docker ps -aq --no-trunc)" || return 1
  for id in $ids; do
    if out="$(docker inspect -f '{{json .Config.Cmd}}{{"\n"}}{{.Config.Image}}{{range .Mounts}}{{"\n"}}{{.Source}}{{end}}' "$id" 2>&1)"; then
      tail -n +3 <<< "$out" | grep -qxF -- "$folder" || continue
      if [ "$2" = image ]; then
        cmd="$(sed -n 1p <<< "$out")"
        image="$(sed -n 2p <<< "$out")"
        [ "$cmd" = '["bash"]' ] || continue
        if [ -n "$3" ]; then
          [ "$image" = "$3" ] || continue
        else
          case "$image" in "$VERIFIED_BUILD_DEFAULT_IMAGE"[:@]*) ;; *) continue ;; esac
        fi
      fi
      echo "$id"
    elif ! grep -q "No such" <<< "$out"; then
      echo "$out" >&2
      return 1
    fi # else removed since it was listed
  done
}

# _vb_base_image <solana-verify build options...>: the image its --base-image names, if any.
_vb_base_image() {
  local image=""
  while [ "$#" -gt 0 ]; do
    case "$1" in
      -b | --base-image) image="${2:-}"; shift ;;
      --base-image=*) image="${1#--base-image=}" ;;
      -b?*) image="${1#-b}" ;;
    esac
    shift
  done
  echo "$image"
}

# _vb_remove <folder> <image> [ids not the run's...]: removes the run's containers, those of
# `_vb_mounting <folder> image <image>` but the ids given, waiting out a removal under way (a
# container solana-verify has just killed is removed by its --rm, which takes a few seconds);
# fails if Docker cannot be asked or one is still there.
_vb_remove() {
  local folder="$1" image="$2" ids id kept=() try
  shift 2
  for try in $(seq 1 "$VERIFIED_BUILD_REMOVE_TRIES"); do
    ids="$(_vb_mounting "$folder" image "$image")" || return 1
    kept=()
    for id in $ids; do
      case " $* " in *" $id "*) ;; *) kept+=("$id") ;; esac
    done
    [ "${#kept[@]}" -gt 0 ] || return 0
    docker rm -f "${kept[@]}" > /dev/null 2>&1 || true
    sleep 1
  done
  echo "still there: ${kept[*]}" >&2
  return 1
}

# _vb_lock / _vb_unlock: one build at a time checks the records and writes its own, so two
# builds of one folder started together cannot both pass the check. A lock whose holder is gone
# (killed in the few seconds it holds it) is taken over.
_vb_lock() {
  local lock="$VERIFIED_BUILD_STATE_DIR/.lock" deadline=$((SECONDS + 120))
  until mkdir "$lock" 2> /dev/null; do
    if [ -f "$lock/owner" ] && ! _vb_live "$lock/owner"; then
      rm -f "$lock/owner"
      rmdir "$lock" 2> /dev/null || true
      continue
    fi
    if [ "$SECONDS" -ge "$deadline" ]; then
      echo "verified_build: $lock is held; remove it if no verified build is starting" >&2
      return 1
    fi
    sleep 0.2
  done
  printf '%s\n%s\n' "$$" "$(_vb_started "$$")" > "$lock/owner"
}
_vb_unlock() {
  rm -f "$VERIFIED_BUILD_STATE_DIR/.lock/owner"
  rmdir "$VERIFIED_BUILD_STATE_DIR/.lock" 2> /dev/null || true
}

# _vb_sweep <folder>: removes the containers of recorded runs whose script is gone, and refuses
# a folder that a live run is building. Called holding the lock.
_vb_sweep() {
  local record pid started mount before image live=() other is_live
  for record in "$VERIFIED_BUILD_STATE_DIR"/run.*; do
    [ -f "$record" ] || continue
    _vb_live "$record" || continue
    { read -r pid; read -r started; read -r mount; } < "$record" || true
    if [ "$mount" = "$1" ]; then
      echo "Another verified build (pid $pid) is building $mount" >&2
      return 1
    fi
    live+=("$mount")
  done
  for record in "$VERIFIED_BUILD_STATE_DIR"/run.*; do
    [ -f "$record" ] || continue
    ! _vb_live "$record" || continue
    { read -r pid; read -r started; read -r mount; read -r before; read -r image; } < "$record" || true
    # Another run may build in the same folder now: its containers are its own. (A loop, not a
    # pipe into grep -q, which pipefail can fail and so take a live folder for a free one.)
    is_live=false
    for other in ${live[@]+"${live[@]}"}; do
      if [ "$other" = "$mount" ]; then is_live=true; fi
    done
    if [ -n "$mount" ] && ! $is_live; then
      echo "Removing the containers of an earlier verified build of $mount, whose script (pid $pid) is gone"
      # shellcheck disable=SC2086
      if ! _vb_remove "$mount" "$image" $before; then
        echo "warning: could not remove the containers that mount $mount; remove them by hand" >&2
        continue
      fi
    fi
    rm -f "$record"
  done
}

# verified_build <folder> [solana-verify build options...]: builds the folder with solana-verify,
# then removes the containers it started. One build at a time per script.
verified_build() {
  local mount status=0 record started
  mount="$(cd "${1:?verified_build needs a folder}" && pwd -P)" || return 1
  shift
  if [ -n "$_vb_mount" ]; then
    echo "verified_build: $_vb_mount is still building" >&2
    return 1
  fi
  # Without its start time, this run's record would read as a dead run's to every other build.
  started="$(_vb_started "$$")"
  if [ -z "$started" ]; then
    echo "verified_build: ps gave no start time for this script (pid $$)" >&2
    return 1
  fi
  mkdir -p "$VERIFIED_BUILD_STATE_DIR"
  _vb_lock || return 1
  _vb_image="$(_vb_base_image "$@")"
  if ! _vb_sweep "$mount" || ! _vb_before=($(_vb_mounting "$mount" any)); then
    _vb_unlock
    return 1
  fi
  # Written whole before it is named run.*, so no sweep reads half a record.
  record="$(mktemp "$VERIFIED_BUILD_STATE_DIR/.new.XXXXXX")"
  printf '%s\n%s\n%s\n%s\n%s\n' "$$" "$started" "$mount" "${_vb_before[*]}" "$_vb_image" > "$record"
  _vb_record="$VERIFIED_BUILD_STATE_DIR/run.${record##*.new.}"
  mv "$record" "$_vb_record"
  _vb_mount="$mount"
  _vb_unlock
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
      _vb_remove "$_vb_mount" "$_vb_image" ${_vb_before[@]+"${_vb_before[@]}"} 2> /dev/null || true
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
  if _vb_remove "$_vb_mount" "$_vb_image" ${_vb_before[@]+"${_vb_before[@]}"}; then
    rm -f "$_vb_record"
  else
    # The record stays, so the next verified build tries again.
    echo "warning: could not remove the containers that mount $_vb_mount; remove them by hand" >&2
  fi
  _vb_mount=""
  _vb_record=""
  _vb_image=""
  _vb_before=()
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
