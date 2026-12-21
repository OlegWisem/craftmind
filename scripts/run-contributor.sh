#!/usr/bin/env bash
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"

if ! command -v claude >/dev/null 2>&1; then
  echo "Claude Code is required. Install and authenticate it before running this development mission." >&2
  exit 1
fi

# Keep help/version requests useful without starting a mission.
if [[ "${1:-}" == "--help" || "${1:-}" == "-h" || "${1:-}" == "--version" ]]; then
  exec claude "$@"
fi

start_revision=$(git rev-parse HEAD)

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
claude "$@" --print "$prompt" \
  --permission-mode dontAsk \
  --permission-prompts none \
  --allowedTools 'Read,Glob,Grep,Edit,Write,Bash,WebSearch,WebFetch,Agent' \
  --disallowedTools 'AskUserQuestion'

# A successful model invocation can still end before committing its work.
# Give automation a non-zero result if the required Git deliverables are absent.
final_revision=$(git rev-parse HEAD)
if [[ "$final_revision" == "$start_revision" ]] ||
    ! git merge-base --is-ancestor "$start_revision" "$final_revision" ||
    git diff --quiet "$start_revision" "$final_revision" -- docs/development/result.md ||
    ! git cat-file -e "$final_revision:docs/development/result.md"; then
  echo "Contribution run ended without new descendant commits and a committed result report. Inspect the Claude output and continue the mission." >&2
  exit 1
fi

printf 'Contribution commits:\n' >&2
git log --oneline "$start_revision..$final_revision" >&2
