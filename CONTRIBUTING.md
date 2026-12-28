# Contributing to CraftMind

CraftMind is designed to improve through real survival play. Start a personal profile and give your own coding agent a goal. When the bot encounters a reproducible problem or needs a new skill, use the shared engine to solve it.

## Autonomous agent contribution

In your own dedicated clone, paste this prompt into your coding agent:

```text
Complete the development mission in docs/development/mission.md autonomously. Follow its research and acceptance criteria, use subagents as needed, implement and test the changes, fix failures, and commit the results and report. Do not ask questions.
```

For authenticated Claude Code in non-interactive mode, the same prompt can be passed directly to the CLI:

```sh
claude -p 'Complete the development mission in docs/development/mission.md autonomously. Follow its research and acceptance criteria, use subagents as needed, implement and test the changes, fix failures, and commit the results and report. Do not ask questions.' \
  --permission-mode dontAsk --permission-prompts none \
  --allowedTools 'Read,Glob,Grep,Edit,Write,Bash,WebSearch,WebFetch,Agent'
```

The agent follows the [development mission](docs/development/mission.md), uses local development tools and optional subagents, and records verified outcomes and open criteria in [the results report](docs/development/result.md). Review the feature branch and report before opening a PR. Claude must already have the necessary account and local environment permissions. Use a private test server unless you explicitly authorize a shared-server trial. Choose any model or budget options appropriate to your account. See [Claude Code's programmatic usage](https://code.claude.com/docs/en/headless).

## Manual contribution

1. Fork the repository or create a feature branch.
2. Install dependencies with `npm ci` and create an ignored local profile.
3. Reproduce the problem in an isolated Minecraft world when possible. Record the observed failure, relevant version, and expected result, using synthetic or anonymized data in the issue.
4. Extend the existing executor, planner schema, provider, or server adapter. Keep player identities and goals in profiles; keep coordinates relative or configured.
5. Run `npm run check` and `npm test`. Run the relevant Java fixture when the change affects movement, block interaction or protocol behavior. The [lab guide](lab/README.md) lists the short, long and team suites and their prerequisites. Report the scenario, version, provider kind and exit result.
6. Submit a pull request describing the behavior, verification, limitations, and relevant configuration changes.

Use the existing TypeScript modules and keep each gameplay action bounded and observable. Preserve stop/interrupt behavior and persisted state consistency. Any new AI action must be validated and have an actual executor. For new server mechanics, document which messages, GUI actions, and world effects confirm success.

Only include assets you have permission to redistribute. The sample and test blueprints in CraftMind are synthetic. Store personal designs, logs, credentials, server worlds, and profile configurations under ignored directories.
