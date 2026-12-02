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
# Stand-in for `gh secret set NEON_API_KEY --repo <r>`: keeps the value it reads from stdin.
[ "$1 $2 $3" = "secret set NEON_API_KEY" ] || { echo "unexpected: gh $*" >&2; exit 2; }
cat > "$(dirname "$0")/../secret"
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
echo "ok: two runs made two keys with their own names, stored each, and printed neither"
