#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"

if ! command -v claude >/dev/null 2>&1; then
  echo "Claude Code is required. Install and authenticate it before running this development mission." >&2
  exit 1
fi

prompt=$(cat <<'PROMPT'
Execute the unattended CraftMind development mission in docs/development/mission.md.
Read CLAUDE.md, AGENTS.md, docs/development/field-notes.md, and docs/development/research.md.
Use the mission's local test profile and defaults. Independently research, implement,
verify, repair failures, and create local commits for the completed work. You may use
subagents for independent research and implementation, but own integration and final
verification yourself. Do not request routine input or stop after writing a plan.
Follow the mission's scope, permissions, evidence requirements, and completion criteria.
If one scenario is genuinely blocked, record the blocker and finish independent work.
PROMPT
)

# Extra arguments may select a model, effort, budget, or print output format.
# The contributor runs Claude under their existing account and OS permissions.
exec claude "$@" --print "$prompt" \
  --permission-mode dontAsk \
  --permission-prompts none \
  --allowedTools 'Read,Glob,Grep,Edit,Write,Bash,WebSearch,WebFetch,Agent' \
  --disallowedTools 'AskUserQuestion'
