# Reuse plan: existing Minecraft bot components for CraftMind

This is a planning note, not an implementation or a commitment to a specific dependency. It records which existing open-source projects already solve parts of CraftMind's problem, what is worth reusing, and in what order to integrate it. Verify licenses, versions and behavior against the current Minecraft/Mineflayer client before adopting anything.

## Why this exists

CraftMind's progress feels slow partly because many capabilities are built from scratch across a very broad mission. Other projects already have reliable pieces for movement, collection, combat, testing, skill libraries and resource planning. The fastest path is to reuse those pieces behind stable adapters instead of rebuilding them.

## Relevant projects and their focus

| Project | Stack | Focus | License |
| --- | --- | --- | --- |
| [Mineflayer](https://github.com/PrismarineJS/mineflayer) and plugins | Node.js | Protocol, inventory, entities, pathfinding, collection, combat, schematics | MIT |
| [Baritone](https://github.com/cabaletta/baritone) | Java, Fabric mod | Deterministic pathfinding, mining, building, farming | LGPL-3.0 |
| [AltoClef](https://github.com/gaucho-matrero/altoclef) | Java + Baritone | Symbolic task/resource dependency chains (400+ items, first fully autonomous game completion in 2021) | MIT (archived 2024) |
| [Voyager](https://github.com/MineDojo/Voyager) | Python + Mineflayer | LLM agent, automatic curriculum, executable skill library, iterative self-verification loop | MIT |
| [Mindcraft](https://github.com/mindcraft-bots/mindcraft) | Node.js + Mineflayer | LLM commands, natural-language interaction, in-world tests and challenges | MIT |
| [MineBot](https://github.com/qWaitCrypto/MineBot) | Python + Fabric client + Baritone | Slow LLM planner, fast reflex layer, factual body, trace panel, skill knowledge catalog | MIT |

## 1. Reuse directly as dependencies (Mineflayer plugins)

These fit CraftMind's existing Node.js/Mineflayer stack with the least work.

- **[mineflayer-collectblock](https://github.com/PrismarineJS/mineflayer-collectblock)** (MIT) — high-level block/item collection: pathfinding, tool selection via `mineflayer-tool`, mining, item pickup, queueing and optional chest deposit. Candidate for `ore-pickup`, `mining`, `skills.ts`, `workshop.ts` collection paths.
- **[mineflayer-pvp](https://github.com/PrismarineJS/mineflayer-pvp)** (MIT) — basic PvP/PvE attack timing and target following. Use as a building block inside the existing supervisor/defense layer, never as an unmanaged second controller.
- **[miner-org/mineflayer-baritone](https://github.com/miner-org/mineflayer-baritone)** (ISC) — advanced pathfinder with block breaking/placing, scaffolding, parkour, swimming, ladders and partial replanning. Evaluate against `mineflayer-pathfinder` on known problem scenarios (water exits, caves, construction access). Young project with known parkour/water-exit issues; use behind an adapter with fallback.
- **`mineflayer-tool`** — tool selection utility (dependency of collectblock).
- **`mineflayer-armor-manager` / `mineflayer-auto-eat`** — small utilities for armor equipping and automatic eating; verify compatibility with the pinned Mineflayer version before adopting.
- **`prismarine-recipe` / `minecraft-data` / `recipesAll`** — already reachable through Mineflayer; foundation for the general recipe/acquisition planner.

**Do not use:** `mineflayer-builder` / `prismarine-builder` — explicitly work-in-progress and requires creative/flat/op. There is no ready-made survival house builder in the ecosystem; CraftMind's `house-*` modules are genuinely novel.

## 2. Port or adapt from MIT projects

- **[Mindcraft](https://github.com/mindcraft-bots/mindcraft)** (MIT, Node.js):
  - `src/agent/commands` — ready-made command/skill handlers such as block collection and placement.
  - Test harness: `tests/agent`, `tests/challenges`, mock model, in-world tests, multi-bot survival challenge. Strong reference for measuring real progress instead of only unit tests.
- **[Voyager](https://github.com/MineDojo/Voyager)** (MIT):
  - `skill_library` — executable JS skills (wood gathering, tool crafting, cooking, etc.) and the generate → feedback/error → repair → self-verify → save loop. Skills are tied to their helper API and collectblock, but can be adapted to CraftMind's verified-action interface.
  - Automatic curriculum prompts as a source of ideas for goal selection.
- **[MineBot](https://github.com/qWaitCrypto/MineBot)** (MIT, recent):
  - `minebot/skills/catalog/*/SKILL.md` — game knowledge notes usable as planner/play knowledge.
  - Architecture reference: slow LLM planner + fast reflex layer + body reporting only observed facts, plus session traces/panel.

## 3. Steal ideas and algorithms, not code

- **[Baritone](https://github.com/cabaletta/baritone)** (LGPL-3.0) — reference algorithms for work frontiers, layer scheduling, builder access and mining processes. Do not copy LGPL code into MIT-licensed `src/`; either run it as a separate client/mod process (as MineBot does) or write an independent implementation inspired by the design.
- **[AltoClef](https://github.com/gaucho-matrero/altoclef)** (MIT, archived) — resource catalog and task-tree approach for automatically resolving arbitrary item acquisition chains. Java code, but the resource list and decomposition strategy are useful for Milestone 6.
- **MineBot / Embark-Ai** — keep survival reflexes outside the slow LLM path.

## 4. What has no ready-made solution

- Reliable survival construction of houses with scaffolding, valid access and clean-up. CraftMind's construction modules remain a differentiator.
- A complete universal recipe/resource planner for Mineflayer. Closest ideas are AltoClef (Java) and Voyager (skills, not planning).
- Multi-bot coordination with shared storage, reservations and chat arbitration. Only research demos and benchmarks exist.
- A full reflex/safety layer. Only partial pieces (`mineflayer-pvp`, auto-eat) exist.

## 5. Suggested integration order

1. **Replace hand-written low-level primitives with verified adapters**
   - Wrap `mineflayer-tool` + `collectblock` for mining/pickup paths.
   - Evaluate `mineflayer-pvp` for melee timing inside `defense.ts`.
   - Test `miner-org/mineflayer-baritone` on water exits, caves and construction routes; keep the current pathfinder as fallback.
   - All external plugins stay behind CraftMind adapters and the single control supervisor.
2. **Port the Mindcraft-style test harness ideas**
   - Scripted/mock model, reproducible in-world scenarios and progress metrics for the core survival loop.
3. **Build a verified skill library**
   - Adapt 10–20 Voyager/MineBot skills to CraftMind's receipt-checked actions.
4. **Implement a symbolic acquisition/crafting planner**
   - Use `recipesAll`/`minecraft-data`, inspired by AltoClef's task/resource chains.
5. **Then invest in advanced houses, sustainable farms and multi-bot coordination.**

## 6. Licensing and maintenance hygiene

- CraftMind is MIT. MIT/ISC/Apache components can be reused with attribution. LGPL code (Baritone) must not be copied into `src/`; keep it as a separate process/mod or reimplement the ideas independently. Check GPL dependencies separately.
- Pin and test dependency versions: Mineflayer plugins often lag behind Minecraft protocol versions. Patch upstream bugs locally if needed (`patch-package`, as Mindcraft does) and cover them with tests.
- External plugins must never control the bot directly outside the supervisor; conflicting control ownership is already one of CraftMind's hard problems.
- Validate compatibility with the repository's Node 26 / Mineflayer version before integrating.

## References

- https://github.com/PrismarineJS/mineflayer
- https://github.com/PrismarineJS/mineflayer-collectblock
- https://github.com/PrismarineJS/mineflayer-pvp
- https://github.com/miner-org/mineflayer-baritone
- https://github.com/PrismarineJS/mineflayer-pathfinder
- https://github.com/cabaletta/baritone
- https://github.com/gaucho-matrero/altoclef
- https://github.com/MineDojo/Voyager
- https://github.com/mindcraft-bots/mindcraft
- https://github.com/qWaitCrypto/MineBot

Related repository context: [development mission](mission.md), [research references](research.md), [historical field notes](field-notes.md).
