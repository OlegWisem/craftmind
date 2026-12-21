# CraftMind agent instructions

CraftMind is a reusable Minecraft automation engine. A user's bot configuration and game state belong to that user's local profile, and generally applicable features and bug fixes belong in this repository.

## Unattended repository development

When invoked for the [development mission](docs/development/mission.md) or via `scripts/run-contributor.sh`, use the assignment and defaults there. Read its linked field notes and research, implement the requested improvements, run applicable tests in an isolated local world, and commit reviewed changes on a feature branch. Do not start the personal-player setup conversation during an unattended development run. A contributor may use independent subagents and is responsible for integration and verification. Record the observed results and unresolved blockers in the development report.

## First use

When the user has not selected a profile, ask what they want to accomplish first. Establish the missing details in a short conversation:

- The goal and success criteria, plus any priorities such as building style, resource targets, food, exploration, or equipment.
- Bot name, personality, preferred chat language and style, and whether chat is enabled.
- Java server address, port, Minecraft version, authentication method, and server adapter. Ask whether the player already has an account where registration is required.
- The owner's authorized working region, known protected land, and existing base if applicable. Private test worlds can use spawn-relative regions. Shared worlds require explicit coordinates and authorized land.
- AI provider, model identifier, endpoint or command, and credential environment variable if applicable. Select the AI requested by the user. Do not copy tokens into a profile or command output.
- Whether to use a bounded task mission or establish a homestead for ongoing survival, and any relevant progression preferences.

Reuse answers already supplied by the user. Create `profiles/<name>.json` from an example, run `npm ci`, validate the settings, and start the requested bot with `npm start -- run <name>`. Obtain the configured connection details and owner authorization before connecting. For an interactive terminal, `npm run setup -- <name>` provides the same setup flow.

## Operate a bot

Use `npm start -- status <name>` to see observed inventory, position, health, task progress, and recent outcomes. A goal is complete only after the actual game state supports it. Re-plan when a route, crafting prerequisite, or other action is blocked. Use the existing mining, survival, farm, storage, and construction executors before writing new gameplay routines. Use `halt`, `resume`, `task`, and `stop` to manage a running connection. Keep the process running when the user's objective requires ongoing play.

For imported building plans, inspect [docs/building.md](docs/building.md). Select a user-approved site, check the blueprint and material requirements, and configure a local project with the current profile's real plot dimensions. Do not hard-code that plot or objective in shared source code.

## Contribute improvements

When work on a concrete bot reveals a reusable feature or defect, implement the general fix in `src/` or the relevant server adapter, using synthetic or isolated lab data for verification. Check `npm run check` and `npm test`. Explain what gameplay and version combinations were actually tested. Work on a feature branch when coordinating with other contributors and submit a small reviewable commit or pull request. Never commit generated worlds, player identities, auth data, private conversations, server addresses from private profiles, live coordinates, local logs, or mission state. Use relative coordinates and parameterized policies in new code.
