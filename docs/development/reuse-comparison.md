# Local-world reuse comparison — 2026-12-25

This pass followed [`reuse-plan.md`](reuse-plan.md): first compare CraftMind's hand-written primitives with the existing Mineflayer plugins in a disposable local Java world, then keep or adopt implementation ideas only where CraftMind was slower or less reliable. No public server or player state was used.

## Reproduction

```sh
bash lab/reuse-check
```

The script starts an isolated flat 26.1 server on `127.0.0.1:25681`, applies `lab/fixture.txt`, and runs `test/reuse-lab.ts` with synthetic account `LabReuse`. The world uses seed `1567`, normal survival, fixed noon and prepared blocks. The optional Baritone column is exercised when `@miner-org/mineflayer-baritone@4.7.0` is temporarily installed (it is not a repository dependency because its transitive physics utility is GPL-3.0).

Environment: Node.js 26.13.1, Mineflayer 4.39.1, `mineflayer-collectblock` 1.6.0, `mineflayer-pvp` 1.3.2, `mineflayer-tool` 1.2.0, OpenJDK 27.0.1.1, Minecraft Java 26.1.

## Measured before/after

Times are wall-clock milliseconds for the complete operation, including movement, tool equip, digging, drop pickup and receipt assertions. Flat-world runs have some jitter, so ranges from repeated runs are shown where relevant.

| Scenario | CraftMind before | Ecosystem component | CraftMind after | Outcome |
| --- | --- | --- | --- | --- |
| Collect a 3-log (short) or 5-log (tall) oak trunk with a leaf canopy | Repeatable tall-tree failure at ~9.5 s (`no exposed oak_log` / `Block not in view`); the top log was ~3 blocks above ground | `collectblock.collect(logs)` 5.0 s on the short trunk, but timed out in several runs including the tall trunk (`Took to long to decide path to goal!`, ~10.9 s) | 3-log 4.8 s; 5-log 9.7 s (repeatable success) | Adopted/fixed reach, face and drop handling in `Skills.collect`; no runtime plugin dependency |
| Collect three exposed iron ore blocks with a stone pickaxe | 24.7 s | `collectblock` 19.8 s after deduplicating its vein result; final run 18.2 s | 16.8 s | Slightly faster; plugin not needed |
| Fight one zombie with a stone sword | 5.6 s, 0 damage taken | `pvp` 4.3 s early, final run 3.7 s (range 3.5–5.0 s, 0–1 damage) | 3.8 s, 0 damage | Comparable; kept CraftMind's supervisor and borrowed weapon/timing ideas |
| Walk up one block from flat ground | 2.37 s | `mineflayer-baritone` 2.24–2.29 s | 2.38–2.91 s across runs | Same-level parity; kept current pathfinder |

### Details that mattered

- `mineflayer-pathfinder`'s `GoalLookAtBlock` computes vertical reach from the target block's `y + 1.6` rather than the player's eye. It rejects a log directly below a player standing on the ground and also rejects a log high in a trunk; raising its `reach` makes it stop too early and fail `bot.canDigBlock`. `Skills.collect` now uses a small `GoalReachBlock` goal that checks real eye distance and visible block faces.
- Mineflayer's `dig(..., "raycast")` can still reject a valid face when a neighbouring block/overhang makes the exact orange ray ambiguous. `Skills.collect` now falls back to normal look-at digging with the same receipt checks (`read(p)` must still be the verified target, inventory delta is still required).
- Tool choice now uses the durable, lowest-sufficient pickaxe policy already used by expeditions, instead of taking the first matching or fastest tool. Matching the `mineflayer-tool` idea, `digTime`/harvestability decides the non-ore case.
- Post-dig pickup was adding a fixed 510 ms plus 550 ms wait and could path to an item's airborne position. It now waits briefly for the drop to appear, settles only while the item is not resting on a floor block, walks to a stand or the supporting cell below, and polls the inventory receipt for a short bounded time.
- `mineflayer-collectblock` needs `movements.canDig = true` for `safeToBreak`, and its API replaces `bot.pathfinder.movements`; default Movements enable parkour/towers/digging, which made simple flat-world searches time out. Its `findFromVein` also compares Block object identity while `bot.blockAt()` returns fresh objects, so a three-block vein produced 16 entries with duplicates. Both are concrete reasons to keep it behind an adapter or keep the fixed native path rather than loading it directly in the runner.
- `mineflayer-pvp` creates a second pathfinder/attack loop, uses deprecated `physicTick`, and `stop()` can remove unrelated `path_stop` listeners. Its useful ideas are in the timing table: vanilla weapon stats and recharge. CraftMind now ranks weapons by durable damage-per-second and derives cooldown from attack speed. It also clears a live deadlock observed in field notes: a non-attacking skeleton at ~15.8 blocks no longer counts as a 16-block emergency; non-attacker ranged alert range is 14.5 blocks, while an attacker keeps 16.
- `mineflayer-auto-eat` pulls a GPL-3.0 utility plugin and bypasses the shared meal lock, so it was not installed. Its registry-based food idea was adapted by adding common safe foods (`potato`, `cookie`, `honey_bottle`, `glow_berries`, stews, golden apple, chorus fruit) to the existing selector; risky foods stay excluded.
- `@miner-org/mineflayer-baritone` has an ISC package but a GPL-3.0 transitive dependency, raw 26.1 `block_dig`/`block_place` packets that omit required fields, a separate control loop and no CraftMind bounds/permission hooks. It matched current step walking but is not safe to integrate as-is. It remains an optional comparison only.

## Adopted changes

- `src/skills.ts`: `GoalReachBlock` with eye/face-based reach, durable/tier-aware tool selection, raycast-dig fallback and bounded drop settling/pickup.
- `src/defense.ts`: non-attacker ranged alert threshold, weapon DPS/durability ranking, attack-speed cooldowns, copper armor points.
- `src/expedition.ts`: expanded safe-food set.
- `test/reuse-lab.ts` + `lab/reuse-check`: reproducible paired local-world benchmark. MIT plugin packages used only by the benchmark (`mineflayer-collectblock`, `mineflayer-pvp`, `mineflayer-tool`) are pinned in devDependencies.

## Second pass — full reimplementation waves (2026-12-25)

The remaining reuse-plan blocks were implemented behind adapters and deterministic receipts:

- **Collection/timber/ore/survival:** `Skills.collectMany`, safe drop stands and moving-drop matching, connected/2×2/branching log clusters with inventory-room checks and all-drop collection, `routeOre` support for `stone`/predicates/exact names, and quarry pickaxe-tier validation with actual ore drops. Tests cover partial drop failure and hazardous stands.
- **Recipes/acquisition:** `src/recipes.ts` builds a versioned catalog from `minecraft-data` + `prismarine-recipe` (all 1,684 raw 26.1 crafting rows grouped into patterns, mixed/tagged plank alternatives, batch rounding, partial stock, reversible conversions, explicit smelting/fuel map and typed errors). `Skills.craft/smelt` use it for missing prerequisites/recipes and `recipesAll` fallback; `brain.ts` validates arbitrary registry items and exposes compact recipe summaries; `house-production.ts` keeps accent woods and deepslate tile recipes.
- **Food/defense/death:** prompt meal cancellation and verified consumption in `meal.ts`; dependency-free armor helper (`armor.ts`) with copper/new tiers integrated into guard; wider escape path budgets, extra hostiles/TNT/hazards; durable carried-inventory snapshot and exact `recovered/missing/expired` accounting wired into the runner.
- **Supervisor/movement:** `src/supervisor.ts` provides single-owner leases, epochs, preemption, hold/resume and stale-token checks. Runner lifecycle (`halt/death/replaceTask/close`) and late AI advice are epoch-guarded; guard acquires a preempting attack lease; `walk.ts` has a shared hazard predicate, AbortSignal/lease cancellation and block-change replanning.
- **Skill library/knowledge:** deterministic verified skill registry (10 built-in skills, serialization, receipt validation, no code execution) and 8 operational knowledge cards in `docs/skills/`; compact bounded contexts are injected into `brain.ts` planning prompts with safe missing-docs degradation.

### Second-pass verification

- `npm run check` — passed.
- `npm test` — **388/388 passing**.
- `bash lab/reuse-check` — all 9 active local-world scenarios passed (short logs 5.6 s vs plugin 5.5 s, tall logs 10.7 s vs plugin 9.8 s, ore 16.8 s vs 17.6 s, zombie 3.7 s vs pvp 4.9 s, one-block step 2.4 s; optional Baritone arm skipped unless installed).
- `bash lab/workshop-check --only --house-navigation` — `OPEN_PASSAGE_OK`, `LADDER_OK`.

Remaining work is verification/integration depth rather than missing core blocks: wire move/dig/use leases through every workshop/HomesteadBot call site, run an unaccelerated natural-world survival scenario, extend acquisition coverage to stonecutter/smithing/brewing/loot/mob drops, and keep advanced farms/multi-bot coordination as separate architecture work.

## Third pass — closing the practical gap (2026-12-25)

Additional gaps were implemented and verified:

- **Control leases:** `Skills.go`, `HomesteadBot.walk`, workshop movement/control sites and runner-created Skills share the session `ControlSupervisor`; scoped bot leases now cover move, dig, use, window, model and chat categories with `AsyncLocalStorage` nested reuse, guard preemption, halt/death/task invalidation, abort cleanup and stale-token checks (`test/lease-wiring.test.ts`, `test/lease-categories.test.ts`). Some external helper modules still act unleased when called standalone outside a wrapped operation.
- **Acquisition and station execution:** `recipes-extra.test.ts` adds stonecutter, smithing (netherite upgrade), brewing with blaze-powder fuel, and honest `mob`/`loot`/`trade` raw-source provenance. `src/stations.ts` now executes stonecutter, smithing-table and brewing-stand interactions through bounded window adapters with receipts/typed errors (`test/stations.test.ts`); Mineflayer lacks stonecutter recipe-list mapping, so callers must supply a recipe index/selector, and potion variants need an explicit resolver when components are opaque.
- **Verified skill execution:** `src/skill-executor.ts` runs registered skills through typed capability handlers with preconditions, sequential step receipts, cancellation/timeout/lease cleanup and forged-receipt rejection. `src/skill-adapter.ts` maps 17 capabilities (including stonecutter/smithing/brewing) to real `HomesteadBot`/`Skills`/station operations and exposes `runHomesteadSkill`; 13 built-in skills exist. Runner still needs a user/mission entry point that calls `runHomesteadSkill`.
- **Fast reflexes:** `src/reflex.ts` detects incoming projectiles (dodge/shield), dangerous falls, lava/fire, drowning and on-fire states with priorities/cooldowns; guard integrates them on physics ticks without a second pathfinder controller. Shield aim rotates toward the projectile; fall/env escape uses a carried water bucket first, then a supported disposable-block clutch, else steering fallback. Nonlinear prediction, shield durability/cooldown and per-tick shield re-aim remain future work.
- **Second renewable food source:** typed `wheat/carrot/potato/beetroot` cycles, reserve-preserving `chooseFoodCrop`, `tendCrop`/`harvestHomeCrop`, and workshop mixed-crop harvesting/planting integration; 13 crop tests.
- **Natural-world evidence:** `lab/natural-check` starts a natural-generation seed-1567 private server, uses a scout to choose untouched natural ground and teleports the joining runner there, then runs the ordinary runner with a deterministic local model stub. Observed: route-proven site surveyed, ground/tree cleared, claim confirmed, natural logs/planks handled, starter cabin reached 1–2/143 verified blocks (`NATURAL_OK`) before the bounded smoke stopped. The full unaccelerated house/survival run remains open.
- **Natural tree reachability:** timber repositioning now searches nearby safe stands around high logs, not just the player's current y.

Final checks for this pass: `npm run check`; `npm test` **511/511**; `bash lab/reuse-check` (all 9 active CraftMind scenarios pass; upstream collectblock tall-tree arm still intermittently times out); `bash lab/workshop-check --only --house-navigation` (`OPEN_PASSAGE_OK`, `LADDER_OK`); `bash lab/natural-check` (`NATURAL_OK`).


## Fourth pass — closing remaining capability and coordination gaps (2026-12-26)

- **Runner/live skill entry point:** `MissionChoice` supports `kind:"skill"` with strict validated skill id/params; live control accepts `skill <skillId> [json params]` through a bounded queue; `src/skill-runner.ts` executes via `runHomesteadSkill` under a real `ControlSupervisor` lease with receipt verification and cancellation. `executeSkill` now applies validated request parameter overrides to step params while handlers still require observed evidence.
- **All helper leases:** helper modules (`meal`, `ore-pickup`, `irrigation`, survival, house ground/build/place/farm, access/clearance/plot, armor, smithy, estate, approach) resolve a per-bot supervisor binding and acquire standalone leases with cancellation cleanup; nested calls reuse the outer lease. Guard resolve reuses held attack leases.
- **Station parity:** automatic stonecutter recipe-button scanning with bounded cache and explicit index/selector precedence; 26.1 numeric potion mapping; live local-server verification of stonecutter (`recipeIndex:8`, 2 stone bricks), smithing (netherite pickaxe) and brewing (2 awkward potions) with exact inventory deltas.
- **Water pickup and renewable farms:** `src/water-pickup.ts` plans dry-shore/wade/swim/boat/owned-bridge recovery with current/depth/breath/exit/hazard checks, verified inventory deltas and owned bridge cleanup; exposed as `water_pickup` capability and `water_recovery` skill. `src/farming.ts` adds verified fishing, breeding/shearing, sapling replanting/timber planning, sweet berries, sugar cane/bamboo and a renewable farm planner; adapter capabilities and built-in skills expose them to the runner.
- **Multi-bot collaboration:** `src/team.ts`, `team-knowledge.ts` and `team-chat.ts` provide durable plans/leases/reservations/transfers, provenance/freshness-aware knowledge and multi-party chat arbitration/bot protocol; `src/team-runtime.ts` and `src/team-agent.ts` bind them to independent real Mineflayer clients. Live 3-agent + owner lab verified a shared 92-cell original waystation, exact chest/stock exchange, worker kill + coordinator failover with idempotent section resume, knowledge confirmation/depletion/bounds filtering, and single-responder chat without loops.

Follow-up `6e25f7a` fixed a real natural-run crash: cyclic dye/recolor recipes (white bed/wool <-> black/blue variants) could recurse through Mineflayer recipe heuristics until `RangeError: Maximum call stack size exceeded`. `Skills.craft` now follows the planner's concrete ingredient chain first, keeps a per-chain recursion guard with typed `recipe_cycle`, and has a regression test; the natural lab now runs peaceful with natural passive animals allowed. Final check/test count is **615/615**.

Verification for this pass is recorded in `docs/development/result.md` and `docs/multi-bot.md`. Natural-world evidence: the 1200-second unaccelerated seed-1567 run reached 143/143 starter-cabin permanent blocks with 0 deaths and health/food 20, but timed out while 10 owned scaffold blocks remained and door/bed/respawn/renewable food cycle were unfinished (see result.md). Still open: full unaccelerated strict completion, explicit live transfer/drop/trade adapter for multi-bot exchange beyond chest task flow, model-backed multi-party chat generation, loan settlement and legacy village migration.
