#!/usr/bin/env bash
# Makes the Neon API key the daily transfer check reads (#283, .github/workflows/neon-transfer.yml)
# and stores it as this repository's secret NEON_API_KEY, without printing it. The key can reach
# only the hosted Aviary's project, terminal-devnet, so the secret reads its usage and nothing else
# of the account. Run by the owner, once, on the Mac where `neon` and `gh` are signed in:
#
#   bash scripts/set-neon-api-key.sh
#
# Running it again makes a new key and replaces the secret; revoke the old one in Neon's console
# (Account settings, API keys, "aviary-transfer-check").
set -euo pipefail

REPO="imDev2023/testing-pipeline"
# The hosted Aviary's Neon project, terminal-devnet (PIPESCOPE-170).
PROJECT="noisy-bar-93968196"

command -v neon >/dev/null || { echo "neon (Neon's CLI) is not installed: npm i -g neonctl, then neon auth." >&2; exit 1; }
command -v gh >/dev/null || { echo "gh is not installed or not signed in." >&2; exit 1; }

key="$(neon api-keys create --name aviary-transfer-check --project-id "$PROJECT" --output json \
  | node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => { const k = JSON.parse(s).key; if (typeof k !== "string" || !k) process.exit(3); process.stdout.write(k); });')" \
  || { echo "Neon did not give a key (is neon signed in? neon auth)." >&2; exit 1; }

printf '%s' "$key" | gh secret set NEON_API_KEY --repo "$REPO"
unset key
echo "NEON_API_KEY is set on $REPO; the daily check reads it from its next run (gh workflow run neon-transfer.yml --repo $REPO runs one now)."
