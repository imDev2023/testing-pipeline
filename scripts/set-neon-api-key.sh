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
# The new key's name and id are printed before it is stored, and if GitHub then refuses the secret, the run
# says how to revoke that key, so no live key is left in Neon unknown.
set -euo pipefail

REPO="imDev2023/testing-pipeline"
# The hosted Aviary's Neon project, terminal-devnet (PIPESCOPE-170).
PROJECT="noisy-bar-93968196"

command -v neon >/dev/null || { echo "neon (Neon's CLI) is not installed: npm i -g neonctl, then neon auth." >&2; exit 1; }
command -v gh >/dev/null || { echo "gh is not installed or not signed in." >&2; exit 1; }

NAME="aviary-transfer-check-$(date -u +%Y%m%dT%H%M%SZ)-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"

# Neon's answer, which holds the key, stays in this variable; on a refusal Neon's own message is shown.
created="$(neon api-keys create --name "$NAME" --project-id "$PROJECT" --output json)" \
  || { echo "Neon refused to make the key $NAME (its message is above; neon auth signs the CLI in)." >&2; exit 1; }
# The key's id, which is no secret, names it to `neon api-keys revoke`.
id="$(printf '%s' "$created" | node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => { let i; try { i = JSON.parse(s).id; } catch {} if ((typeof i !== "number" && typeof i !== "string") || i === "") process.exit(3); process.stdout.write(String(i)); });')" \
  || id=""
key="$(printf '%s' "$created" | node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => { let k; try { k = JSON.parse(s).key; } catch {} if (typeof k !== "string" || !k) process.exit(3); process.stdout.write(k); });')" \
  || { echo "Neon's answer held no key; nothing was stored. If Neon made $NAME, revoke it: ${id:+neon api-keys revoke $id, or }Neon's console, Account settings, API keys." >&2; exit 1; }
unset created
revoke="${id:+neon api-keys revoke $id (or }Neon's console, Account settings, API keys, $NAME${id:+)}"

echo "Neon made the key $NAME${id:+ (id $id)}; storing it as NEON_API_KEY on $REPO."
printf '%s' "$key" | gh secret set NEON_API_KEY --repo "$REPO" \
  || { unset key; echo "GitHub refused the secret (its message is above), so NEON_API_KEY is unchanged and the new key $NAME is live in Neon unused: revoke it with $revoke." >&2; exit 1; }
unset key
echo "NEON_API_KEY is set on $REPO from the new key $NAME; revoke any older aviary-transfer-check key in Neon's console. The daily check reads it from its next run (gh workflow run neon-transfer.yml --repo $REPO runs one now)."
