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

After an interrupted action, compare actual blocks or inventory against the saved operation before continuing. Completed construction uses a strict block-state check. Model claims of goal completion should be reviewed against the observed outcomes for the requested goal. The runner keeps local control available even after a mission completes or is blocked.

## Verification boundaries

Unit tests exercise path rules, mission and chat validation, recipe accounting, building states, interrupted transactions, mining yield, safety decisions, verified skills/stations/water/farming, and multi-bot coordination. Local simulation and live-client labs exercise real Minecraft mechanics separately, including paired plugin comparisons (`lab/reuse-check`), located station windows (`lab/station-check`), natural-generation homestead smoke/long runs (`lab/natural-check`) and three-client team collaboration (`lab/multi-bot-check`). A multiplayer server can have different permissions, plugin menus, and world generation; use a compatible adapter and verify behavior in that environment.
