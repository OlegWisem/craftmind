# CraftMind

CraftMind is an AI-first autonomous Minecraft Java player. Give your bot an identity, a world, a model, and a goal. It observes the game, asks the configured AI to plan, executes verified game actions through Mineflayer, and adapts when the world changes or a task fails.

## Start with your own agent

Clone the repository and give your coding agent (Codex, Claude Code, OpenCode, or another assistant) a request in natural language. For example:

> Set up a Minecraft bot named Rowan on my private local server. Give it a friendly, curious personality. Connect it to my local model and ask it to build a shelter, establish food production, and explore the area. Keep its credentials and working state local.

[AGENTS.md](AGENTS.md) describes the setup conversation, profile creation, operation, and contribution workflow. The assistant and the in-game planning model can be completely different models.

## What CraftMind can do

- Start a homestead from spawn, survey authorized land, build a starter cabin and bind respawn to its bed.
- Retain farm passes, mining quotas and construction checkpoints across interruptions. Continue local survival and eligible saved work while the planning provider backs off.
- Generate permanent house designs or execute a configured blueprint, with material accounting, owned temporary access and strict block checks. [Building guide](docs/building.md)
- Run a separate team of Mineflayer clients with shared work, knowledge, chest handoffs and a single responder for addressed team chat. [Multi-bot guide](docs/multi-bot.md)

On Java 26.1, the isolated labs verified a 143-block starter cabin and a separate normal-difficulty hour with a deterministic provider. The hour included wheat harvest, bread consumption, a three-iron haul and a safe return. The team lab verified an 11-task shared build and chest transfers resumed across worker restarts. The [verification report](docs/development/result.md#independent-reliability-review--2026-12-28) records the remaining gaps.

## Autonomous contribution mission

Open Claude Code or another coding agent in your own CraftMind checkout and paste this prompt:

```text
Complete the development mission in docs/development/mission.md autonomously. Follow its research and acceptance criteria, use subagents as needed, implement and test the changes, fix failures, and commit the results and report. Do not ask questions.
```

The [development mission](docs/development/mission.md) starts with completion evidence and a fresh-world restart case, followed by the remaining permanent construction, resource and team scenarios. See the [contribution workflow](CONTRIBUTING.md#autonomous-agent-contribution) for a non-interactive invocation.

## Quick start

Prerequisites are Node.js 26 or newer, npm, a Minecraft Java server that permits your player to connect, and an AI model endpoint or command. The pinned Mineflayer installation is tested against Java 26.1. Other Minecraft versions depend on Mineflayer and the selected server adapter.

```sh
git clone https://github.com/OlegWisem/craftmind.git
cd craftmind
npm ci
npm run setup -- rowan
npm start -- run rowan
```

Setup asks what you want the bot to accomplish, how it should speak, where it should play, which land it may use, and which AI provider to connect. For an agent-assisted or non-interactive setup, copy [examples/profile.json](examples/profile.json) to `profiles/rowan.json` and fill in the answers. Use [the shared-world example](examples/shared-world-profile.json) when working on a specific plot or server. API keys belong in environment variables. A profile identifies one bot in one world.

Run the following commands in another terminal while the bot is connected:

```sh
npm start -- status rowan
npm start -- halt rowan
npm start -- resume rowan
npm start -- task rowan "collect 32 oak_log"
npm start -- stop rowan
```

`halt` interrupts gameplay without disconnecting. `task` replaces a completed or paused mission once the current action has stopped. `stop` ends the connection. A stopped player can resume its saved mission with `run`. `status` shows observed inventory, current or suspended work, recent receipts and planner state. For a bounded item order, use `collect <count> <item_id>` or `craft <count> <item_id>`. Submit compound requests one completed order at a time until compound completion is verified.

## Gameplay modes

| Mode        | Purpose                                                                                                                                                                 |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tasks`     | Model-led sequences of collection, crafting, procedural building, exploration, and return-home tasks. Useful for testing a new player or completing a specific request. |
| `homestead` | Establish a verified base, then plan ongoing survival, farming, lighting, resource expeditions, mining, equipment, storage, and construction.                           |

Each profile has its own goal, persona, priorities, and model configuration. Set `progression` to `basic`, `iron`, or `diamond` to choose an equipment policy. A custom blueprint and a construction project can be supplied for more complex building tasks. See [building](docs/building.md).

The executor counts collected items, checks tool requirements, verifies inventory transfers and placement, tracks mining hazards, and persists operation journals. The AI sees observed state and bounded actions. It chooses the next action, while the executor checks permissions, terrain, and actual results.

## AI providers

- OpenAI-compatible chat-completions endpoints, including local model servers.
- OpenCode CLI, with a provider/model identifier.
- Any executable accepting a prompt on standard input and returning model text on standard output.
- Any JavaScript or TypeScript module implementing the small asynchronous provider interface.

See [AI integration](docs/ai-providers.md) for examples and the adapter contract.

## Server adapters

Vanilla is the default. The optional Amata adapter supports a localized inventory-based login challenge, claim markers, home/spawn commands, and custom bed behavior. Similar mechanics can be composed into another adapter without replacing the planning or survival engine. See [server adapters](docs/server-adapters.md).

## Local data and development

CraftMind creates `profiles/` and `state/<profile>/` as needed. Configuration, credentials, player authentication caches, mission databases, land maps, chat memories, build checkpoints, server worlds, and logs stay local and are ignored by Git. Start with a new profile for another account or world.

```sh
npm run check
npm test
```

The repository includes deterministic unit and simulation tests, plus optional Minecraft laboratory fixtures. See [contributing](CONTRIBUTING.md) and [architecture](docs/architecture.md). The project is experimental, especially across multiplayer plugins, Minecraft protocol versions, and imported building geometries. Test a new combination in an isolated world before using it on a shared server.

CraftMind is an independent community project and is unaffiliated with Mojang or Microsoft.
