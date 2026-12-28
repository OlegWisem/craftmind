# Architecture

```mermaid
flowchart TD
  Owner[Owner or coding assistant] --> Profile[Local bot profile]
  Profile --> Runner[Persistent runner]
  Runner --> Mission[AI mission planner]
  Mission --> Provider[Selected model adapter]
  Provider --> Mission
  Mission --> Skills[Validated gameplay skills]
  Skills --> Home[Homestead and survival workshop]
  Skills --> Server[Server adapter / Mineflayer]
  Home --> Server
  Server --> State[Observed game state and journals]
  State --> Mission
  State --> Evidence[Goal completion checks]
  Evidence --> Runner
  Owner --> Control[Local control commands]
  Control --> Runner
```

- `main.ts`, `setup.ts`, `profile.ts`, `runner.ts` handle the first-run conversation, configuration, local control, mission lifecycle, and Minecraft connection.
- `mission.ts`, `brain.ts`, `advisor.ts`, and `ai-provider.ts` expose structured model requests, validation, feedback and provider selection. The owner's mission and priorities enter the planning context. Game chat and observations are untrusted data.
- `skills.ts`, `walk.ts`, `world.ts`, `survival.ts`, `defense.ts`, `meal.ts` implement bounded collection, crafting, navigation, safety and construction.
- `homestead.ts`, `workshop.ts`, `life.ts`, `initiative.ts`, `routine.ts` combine those skills into survival campaigns, storage, food, farming, scouting, field smelting, ore recovery, base maintenance and equipment.
- `mining.ts`, `route-ore.ts`, `mine-risk.ts`, `ore-pickup.ts`, `cave-survey.ts`, `expedition.ts`, `scouting.ts` implement route geometry, terrain checks, actual yield observation and resource trips.
- `house*.ts`, `rebuild.ts`, `estate.ts`, `smithy.ts` handle imported blueprints, material accounting, safe block placement, construction journals, scaffolding, and procedural builds.
- `courtesy.ts`, `chat-memory.ts`, `night-policy.ts` combine address detection, short-message aggregation, memory, model replies, and requests to preserve night.
- `recipes.ts`, `stations.ts`, `farming.ts`, `water-pickup.ts` provide versioned recipe/acquisition planning, bounded station windows (stonecutter/smithing/brewing), renewable food/farm executors and water-capable drop recovery.
- `skill-library.ts`, `skill-executor.ts`, `skill-adapter.ts`, `skill-runner.ts` provide data-only verified skills, deterministic capability execution, Homestead/station/farming/water adapters, receipt verification and the runner/live `skill` entry point (model-planned or live control).
- `supervisor.ts` provides single-owner control leases/epochs; `reflex.ts` adds projectile/shield/fall/water/lava/drowning reflexes integrated with guard.
- `team.ts`, `team-knowledge.ts`, `team-chat.ts`, `team-runtime.ts`, `team-agent.ts` provide durable multi-bot plans/leases/reservations/transfers, provenance-aware shared knowledge, multi-party chat arbitration and an independent Mineflayer team-agent adapter. `village*.ts` remains the experimental legacy multi-bot starting point.
- `servers/` contains server-specific mechanics. `service.ts`, `cli.ts`, and the local panel are retained laboratory entry points for the earlier bounded-job service.

## State and recovery

State is generated in `state/<profile>/`. The mission SQLite database saves task targets, observations, and current progress. The runner retains a selected workshop operation across time slices. It replaces that work at a verified milestone, a repeatable blocker, or a safe checkpoint for campaign review. Model requests for mission selection and recovery run in the background. The active executor keeps ownership of movement, inventory, and world interactions. Local attention checks can send a ready chat reply at a safe checkpoint. Game knowledge, home placement, storage, land exclusions, construction and scaffold ledgers, chat memory, and authentication records are saved by the relevant modules. A profile is bound to the server and player identity. Use another profile for a new world, even if it runs at the same address.

Farm passes save their remaining plots and the harvest, bake, and pantry phases. Mining orders retain an absolute inventory target. Autonomous mining trips use the combined deficit of upcoming equipment or construction work, and record actual ore yield and the reason a trip ends. Only a verified field-furnace load counts toward the working inventory balance, and the trip remains active while that batch needs collecting.

After an interruption the executor reconciles recorded intent against current blocks or inventory. The homestead saves bed placement intent, bed position and respawn confirmation separately. Construction checks required block states and owned scaffolds. Surviving an encounter and recovering dropped gear are independent observations in the death journal.

The runner keeps valid saved work through a planner failure and accepts a fresh plan at a safe checkpoint. Model calls carry a control lease and a goal snapshot. Invalid, stale or aborted responses leave execution with the local runner. `completion.ts` checks action, item and quantity for recognized single-item goals and requires a construction result for build goals. Free-form and compound goals have incomplete receipt correlation. See [the verified cases and gaps](development/result.md#independent-reliability-review--2026-12-28).

`chest-transfer.ts` supplies item identity, capacity and two-sided inventory delta checks for solo withdrawal and team delivery/retrieval. Solo pantry state lives with the profile. Team chest tasks persist their opening counts and reservations in `team.db`; the original worker can reconcile a partial move under a fresh token. [Team recovery](multi-bot.md#recovering-a-chest-task)

## Verification boundaries

Unit tests exercise path rules, mission and chat validation, recipe accounting, building states, interrupted transactions, mining yield, safety decisions, verified skills/stations/water/farming, and multi-bot coordination. The Java 26.1 labs cover station windows, paired plugin comparisons, assisted cabin verification, a separate normal-difficulty survival hour, and three-client team collaboration. A deterministic provider exercises the real runner and game mechanics. A real-provider run is a separate acceptance case. Multiplayer servers can have different permissions, plugin menus and world generation. Verify each supported combination with its adapter. [Lab commands and prerequisites](../lab/README.md)
