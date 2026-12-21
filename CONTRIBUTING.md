# Contributing to CraftMind

CraftMind is designed to improve through real survival play. Start a personal profile and give your own coding agent a goal. When the bot encounters a reproducible problem or needs a new skill, use the shared engine to solve it.

## Unattended agent contribution

If you have authenticated Claude Code and want to execute the current development assignment without an interactive conversation, run `./scripts/run-contributor.sh` in your own dedicated clone. It uses Claude's print mode and authorized local development tools, loads [the mission](docs/development/mission.md), runs the agent through implementation, independent testing, and local commits, and requires an evidence report. The research and previous failure analysis are bundled with the assignment. The launcher can accept Claude CLI options (e.g. `--model`); omitted limits use the contributor's configured model and CLI defaults. Set any desired spending budget yourself. An exit from Claude without both new commits and an updated committed `docs/development/result.md` is reported as a failed mission. Review the resulting feature branch and report before opening a PR. Claude must already have the necessary account and local environment permissions. Use a private test server unless you explicitly authorize a shared-server trial.

## Manual contribution

1. Fork the repository or create a feature branch.
2. Install dependencies with `npm ci` and create an ignored local profile.
3. Reproduce the problem in an isolated Minecraft world when possible. Record the observed failure, relevant version, and expected result, using synthetic or anonymized data in the issue.
4. Extend the existing executor, planner schema, provider, or server adapter. Keep player identities and goals in profiles; keep coordinates relative or configured.
5. Run `npm run check` and `npm test`. Run a Minecraft laboratory scenario when the change affects actual movement, block interaction, or protocol behavior.
6. Submit a pull request describing the behavior, verification, limitations, and relevant configuration changes.

Use the existing TypeScript modules and keep each gameplay action bounded and observable. Preserve stop/interrupt behavior and persisted state consistency. Any new AI action must be validated and have an actual executor. For new server mechanics, document which messages, GUI actions, and world effects confirm success.

Only include assets you have permission to redistribute. The sample and test blueprints in CraftMind are synthetic. Store personal designs, logs, credentials, server worlds, and profile configurations under ignored directories.
