#!/usr/bin/env bash
# Tests scripts/set-neon-api-key.sh without the network: stand-in `neon` and `gh` first on PATH.
# The stand-in `neon` refuses a key name it has made before, as Neon does ("choose another unique
# name for api key"), so running the script twice passes only when each run names its key afresh;
# the stand-in `gh` keeps what `secret set` reads from its stdin. The key must reach the secret and
# never the script's output.
#
#   scripts/test-set-neon-api-key.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPT="$ROOT/scripts/set-neon-api-key.sh"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin"
cat > "$work/bin/neon" <<'EOF'
#!/usr/bin/env bash
# Stand-in for `neon api-keys create --name <n> --project-id <p> --output json`.
dir="$(dirname "$0")/.."
name=""
prev=""
for arg in "$@"; do [ "$prev" = --name ] && name="$arg"; prev="$arg"; done
[ "$1 $2" = "api-keys create" ] || { echo "unexpected: neon $*" >&2; exit 2; }
if grep -qxF "$name" "$dir/names" 2>/dev/null; then
  echo "ERROR: choose another unique name for api key" >&2
  exit 1
fi
echo "$name" >> "$dir/names"
n="$(wc -l < "$dir/names" | tr -d ' ')"
printf '{"id":%s,"key":"napi_secret_%s","name":"%s"}\n' "$n" "$n" "$name"
EOF
cat > "$work/bin/gh" <<'EOF'
#!/usr/bin/env bash
# Stand-in for `gh secret set NEON_API_KEY --repo <r>`: keeps the value it reads from stdin, or
# refuses it, as GitHub does to a token without the right, while the file gh-refuses exists.
[ "$1 $2 $3" = "secret set NEON_API_KEY" ] || { echo "unexpected: gh $*" >&2; exit 2; }
dir="$(dirname "$0")/.."
if [ -e "$dir/gh-refuses" ]; then cat > /dev/null; echo "HTTP 403: Resource not accessible by integration" >&2; exit 1; fi
cat > "$dir/secret"
EOF
chmod +x "$work/bin/neon" "$work/bin/gh"

fail() { echo "FAIL: $*" >&2; exit 1; }

for run in 1 2; do
  out="$(PATH="$work/bin:$PATH" bash "$SCRIPT" 2>&1)" || fail "run $run failed: $out"
  [ "$(cat "$work/secret")" = "napi_secret_$run" ] || fail "run $run stored '$(cat "$work/secret")', not its key"
  case "$out" in *napi_secret_*) fail "run $run printed the key: $out" ;; esac
  # A later run within the same second must still name its key afresh.
done
[ "$(sort -u "$work/names" | wc -l | tr -d ' ')" = 2 ] || fail "the two runs named their keys $(tr '\n' ' ' < "$work/names")"
grep -q '^aviary-transfer-check-' "$work/names" || fail "the key's name does not say what it is for: $(head -1 "$work/names")"

# When GitHub refuses the secret after Neon made the key, the run fails, still prints neither the key nor
# anything but its name, and names the live key and how to revoke it, so it is not left in Neon unknown.
touch "$work/gh-refuses"
if out="$(PATH="$work/bin:$PATH" bash "$SCRIPT" 2>&1)"; then fail "the run passed though gh refused the secret: $out"; fi
third="$(sed -n 3p "$work/names")"
[ -n "$third" ] || fail "the refused run made no key: $out"
case "$out" in *napi_secret_*) fail "the refused run printed the key: $out" ;; esac
case "$out" in *"$third"*) ;; *) fail "the refused run did not name its key $third: $out" ;; esac
case "$out" in *"neon api-keys revoke 3"*) ;; *) fail "the refused run did not say how to revoke its key, id 3: $out" ;; esac
[ "$(cat "$work/secret")" = "napi_secret_2" ] || fail "the refused run changed the secret"
echo "ok: two runs made two keys with their own names, stored each, and printed neither; a refused secret names its live key to revoke"
