#!/usr/bin/env bash
# Makes the Neon API key the daily transfer check reads (#283, .github/workflows/neon-transfer.yml)
# and stores it as this repository's secret NEON_API_KEY, without printing it. The key can reach
# only the hosted Aviary's project, terminal-devnet, so the secret reads its usage and nothing else
# of the account. Run by the owner on the Mac where `neon` and `gh` are signed in, once, or again to replace the key:
#
#   bash scripts/set-neon-api-key.sh
#
# Each run names its key `aviary-transfer-check-<UTC time>-<random>`, since Neon refuses a name an
# account already has: running it again makes a new key and replaces the secret, and the run before's
# key is then revoked in Neon's console (Account settings, API keys, the older aviary-transfer-check key).
set -euo pipefail

REPO="imDev2023/testing-pipeline"
# The hosted Aviary's Neon project, terminal-devnet (PIPESCOPE-170).
PROJECT="noisy-bar-93968196"

command -v neon >/dev/null || { echo "neon (Neon's CLI) is not installed: npm i -g neonctl, then neon auth." >&2; exit 1; }
command -v gh >/dev/null || { echo "gh is not installed or not signed in." >&2; exit 1; }

NAME="aviary-transfer-check-$(date -u +%Y%m%dT%H%M%SZ)-$(od -An -N2 -tx1 /dev/urandom | tr -d ' \n')"

# Neon's answer, which holds the key, stays in this variable; on a refusal Neon's own message is shown.
created="$(neon api-keys create --name "$NAME" --project-id "$PROJECT" --output json)" \
  || { echo "Neon refused to make the key $NAME (its message is above; neon auth signs the CLI in)." >&2; exit 1; }
key="$(printf '%s' "$created" | node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => { let k; try { k = JSON.parse(s).key; } catch {} if (typeof k !== "string" || !k) process.exit(3); process.stdout.write(k); });')" \
  || { echo "Neon's answer held no key; nothing was stored." >&2; exit 1; }
unset created

printf '%s' "$key" | gh secret set NEON_API_KEY --repo "$REPO"
unset key
echo "NEON_API_KEY is set on $REPO from the new key $NAME; revoke any older aviary-transfer-check key in Neon's console. The daily check reads it from its next run (gh workflow run neon-transfer.yml --repo $REPO runs one now)."
