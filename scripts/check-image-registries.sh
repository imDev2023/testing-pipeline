#!/usr/bin/env bash
# Refuses any workflow or Dockerfile that pulls an image from Docker Hub (#450).
#
#   scripts/check-image-registries.sh   # from anywhere in the repository
#
# Why: since 2026-12-16 Docker Hub refuses anonymous pulls from GitHub's runners ("toomanyrequests:
# too many failed login attempts for username or IP address"): the runners share addresses that
# others' failed logins got blocked, so a CI that pulls from Docker Hub fails for reasons outside
# this repository. CI pulls Docker Hub's images through Google's mirror instead, `mirror.gcr.io`,
# which needs no login and serves the same digests (docs/toolchain.md, "Where CI's images come
# from"); this check keeps a bare `postgres:17` or `rust:1.97` from coming back.
#
# It reads every image a workflow or Dockerfile names for Docker to pull:
# - in Dockerfiles, each FROM's image (not an earlier stage's name, nor `scratch`), the image of a
#   `COPY --from=` or a `RUN --mount=...,from=` that names no stage (an instruction's backslash
#   continuation lines joined into it), and the `# syntax=` frontend;
# - in workflows, each `image:` (a service's or a job container's), a job's `container:` given as
#   a string, and each `uses: docker://` action.
# An image pulls from Docker Hub when its first path segment is no registry host (no dot, no port,
# not localhost: `rust:1`, `owner/tool:2`) or names Docker Hub itself (`docker.io/...`). An image
# named through a variable or an expression is refused too, since the check cannot read it.
# Images a script names to `docker run` are not read; CI's (scripts/test-verified-build.sh's)
# names the mirror by hand.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
refused=0
refuse() { echo "refused: $*" >&2; refused=1; }
shopt -s nocasematch

# check <file>:<line> <image>: refuses an image that Docker would pull from Docker Hub.
check() {
  local where="$1" image="$2" first
  if [[ "$image" == *'$'* ]]; then
    refuse "$where names its image through a variable ($image), which this check cannot read; name the image itself"
    return
  fi
  first="${image%%/*}"
  if [[ "$image" != */* ]] || [[ "$first" != *[.:]* && "$first" != localhost ]] \
    || [[ "$first" =~ ^(docker\.io|index\.docker\.io|registry-1\.docker\.io|registry\.hub\.docker\.com)$ ]]; then
    refuse "$where pulls $image from Docker Hub, which refuses GitHub's runners; pull it through mirror.gcr.io (docs/toolchain.md)"
  fi
}

# unquote <value>: a YAML scalar without its trailing comment and quotes.
unquote() {
  local value="$1"
  value="${value%%[[:space:]]#*}"
  value="${value%"${value##*[![:space:]]}"}"
  value="${value#[\"\']}"
  value="${value%[\"\']}"
  printf '%s' "$value"
}

# Listed into files first: a failing git command inside `< <(...)` would go unnoticed.
git ls-files -z -- ':(glob)**/Dockerfile' ':(glob)**/Dockerfile.*' ':(glob)**/*.Dockerfile' > "$tmp/dockerfiles"
git ls-files -z -- ':(glob).github/workflows/*.yml' ':(glob).github/workflows/*.yaml' > "$tmp/workflows"

# A stage (named, or by index) or scratch, which Docker never pulls.
is_stage() {
  local name="$1" stage
  [[ "$name" =~ ^[0-9]+$ || "$name" == scratch ]] && return 0
  for stage in ${stages[@]+"${stages[@]}"}; do [[ "$name" == "$stage" ]] && return 0; done
  return 1
}

# instruction <file>:<line> <instruction>: checks the images one Dockerfile instruction names,
# its continuation lines joined into it.
instruction() {
  local where="$1" line="$2" words image i word from
  if [[ "$line" =~ ^[[:space:]]*FROM[[:space:]] ]]; then
    # FROM [--platform=...] image[:tag][@digest] [AS name]
    read -r -a words <<< "$line"
    image=""
    for ((i = 1; i < ${#words[@]}; i++)); do
      [[ "${words[i]}" == --* ]] && continue
      image="${words[i]}"
      [[ "${words[i + 1]:-}" == as ]] && stages+=("${words[i + 2]:-}")
      break
    done
    is_stage "$image" || check "$where" "$image"
  elif [[ "$line" =~ ^[[:space:]]*(COPY|ADD|RUN)[[:space:]] ]]; then
    # COPY --from=<stage|image>, RUN --mount=type=...,from=<stage|image>,...
    read -r -a words <<< "$line"
    for word in "${words[@]:1}"; do
      [[ "$word" == --* ]] || break
      from=""
      if [[ "$word" =~ ^--from=(.+)$ ]]; then
        from="${BASH_REMATCH[1]}"
      elif [[ "$word" =~ ^--mount=(.*,)?from=([^,]+) ]]; then
        from="${BASH_REMATCH[2]}"
      fi
      if [ -n "$from" ] && ! is_stage "$from"; then check "$where" "$from"; fi
    done
  fi
}

while IFS= read -r -d '' file; do
  stages=()
  n=0
  joined=""   # an instruction whose lines so far end in a backslash
  first=0     # the line it starts on
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    if [ -z "$joined" ] && [[ "$line" =~ ^[[:space:]]*#[[:space:]]*syntax[[:space:]]*=[[:space:]]*([^[:space:]]+) ]]; then
      check "$file:$n" "${BASH_REMATCH[1]}"
      continue
    fi
    # Comment lines, even inside an instruction's continuation lines, are no part of it.
    [[ "$line" =~ ^[[:space:]]*# ]] && continue
    [ -z "$joined" ] && first=$n
    if [[ "$line" =~ \\[[:space:]]*$ ]]; then
      joined+="${line%\\*} "
      continue
    fi
    instruction "$file:$first" "$joined$line"
    joined=""
  done < "$file"
  [ -z "$joined" ] || instruction "$file:$first" "$joined"
done < "$tmp/dockerfiles"

while IFS= read -r -d '' file; do
  n=0
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    if [[ "$line" =~ ^[[:space:]]*(-[[:space:]]+)?(image|container):[[:space:]]*([^[:space:]].*)$ ]]; then
      value="$(unquote "${BASH_REMATCH[3]}")"
      [ -n "$value" ] && check "$file:$n" "$value"
    elif [[ "$line" =~ ^[[:space:]]*(-[[:space:]]+)?uses:[[:space:]]*[\"\']?docker://([^[:space:]\"\']+) ]]; then
      check "$file:$n" "${BASH_REMATCH[2]}"
    fi
  done < "$file"
done < "$tmp/workflows"

if [ "$refused" -ne 0 ]; then
  echo "Docker Hub refuses GitHub's runners: see this script's header for why." >&2
  exit 1
fi
echo "no workflow or Dockerfile pulls from Docker Hub"
