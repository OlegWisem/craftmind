# Development verification report

See the [independent reliability review](#independent-reliability-review--2026-12-28) for the latest results and the [mission](mission.md) for open work.

## Integration status — 2026-12-23

The development mission remains open. The contributor's 17 commits through `0718d1e` were merged into `main` (`0631d1d`). The integration fixes are in `da528b7` and `4f02711`. The contributor supplied substantial survey, design, building, recovery and chat improvements. Several required scenarios are still unverified or have incomplete implementations.

The normal profile and runner executed bounded owner tasks on the Minecraft Java 26.1 laboratory server. Autonomous homestead and long-running survival remain under development. The results here use disposable local worlds and synthetic accounts.

## Integration changes and checks

The independent source project completed its imported house with 1,663 matching plan cells and no recorded scaffolds remaining. Its observation report also recorded operator interventions, deaths and some lost items. Those observations motivated a comparison of the shared construction code, navigation, storage and production paths. The source project had no Git history, so the comparison used current source files and the dated change observations. The shared integration contains general mechanics, with runtime project state kept local.

- `walk.ts`, `skills.ts`, `house-approach.ts` and `house-place.ts` correct path nodes over open doors and trapdoors, hold jump continuously during ladder climbs, use actual collision height for slab/bed placement poses, and try bounded alternate stands when a composite route stalls. Placement still observes the authorized stand filter.
- `house-access.ts` and `house-scaffold.ts` select nearby owned scaffold anchors, centre the player before extending them, avoid unstable ladder stands during removal, and distinguish standing lanterns from hanging lanterns that need overhead support.
- `workshop.ts` prefers usable timber-stripping sites, keeps pickup near the verified cut, considers owned chest stock when ranking imported construction operations, and recognizes a confirmed server response for an already-bound bed.
- `house-plot.ts` saves intent before temporary placement and adopts it after matching block and inventory evidence. An ambiguous receipt requires reconciliation. It rechecks plot permissions and the block before removal, and only marks a generated house complete after strict verification and empty temporary records.
- `climb-down.ts`, `homestead.ts` and `survey.ts` address a fresh natural-world startup failure. A safe leaf descent checks all landings and permissions. The route checker reserves a fresh search budget after terrain evaluation and considers a nearer alternative when distant candidates run out of search time. The ordinary homestead selection prefers a proven candidate when scouting another location. `land.ts` recognizes natural leaf litter around trees during surface forest checks. The regression was reproduced in a natural forest where 33 of 50 roots passed the isolated-tree shape check and all 33 failed the surrounding-land check due to leaf litter.

The integration uses site-independent fixes and the shared engine’s verified ownership and site permission checks.

## Milestone review

| Mission | State and evidence | Remaining acceptance work |
| --- | --- | --- |
| 0. Repository audit and baseline | Substantial. Dependency install, type check, unit suite, contributor diff review, normal runner, paired plugin benchmark and multiple local labs are reproducible; operation/concurrency audit findings are registered throughout the reuse report and tests. | Broader source-wide audit inventory beyond the changed surfaces and a fresh one-hour baseline. |
| 1. Survey and resources | Partial. `survey.ts`, `site-routes.ts`, `survey-store.ts`, natural scout probing and the normal homestead path survey/persist route-proven sites and resource palettes; fixture and natural cases cover missing species/materials and established-site restart. | Amata-compatible random-travel/onboarding live fixture, more terrain/resource combinations, and explicit unknown-vs-confirmed resource reporting in every planning view. |
| 2. Original design | Substantial. Three generated styles, research guidance, two synthetic previews, material/geometry checks, rotated layouts, model option selection and a prepared-material cottage built and strictly verified. | Model-driven preview selection with a real configured provider and the complete natural-world survey-to-build pipeline. |
| 3. Construction sequence and access | Substantial. Schedule/stand simulation, ground prep, temporary platforms and strict journals are covered; a prepared-material 336-cell cottage and a live multi-bot 92-cell shared waystation with permanent access steps, kill/failover and idempotent resume passed strict verification. | Full natural-resource permanent house completion, full scaffold/dynamic-obstruction/inventory-pressure interruption matrix in real gameplay, and fresh natural-world timing. |
| 4. Attention, movement, defense and chat | Substantial. Single-owner leases cover move/dig/use/window/model/chat and helper modules; guard/reflexes handle projectiles, shield aim, fall/water/lava/drowning; live multi-party chat arbitration produced one responder per message with failover handoff and bounded bot chatter. | Complete latency/warp-reason metrics and remaining live combat/ranged/creeper/chat interruption matrix; model-backed chat generation. |
| 5. Item and death recovery | Substantial. Durable death accounting, exact carried/missing/expired reconciliation, safer pickup/drop handling and a verified dry/wade/swim/boat/bridge water-pickup planner/executor (`water_recovery`) are implemented and unit-tested. | Live water-death/moving-drop/swim server scenario, partial pickup/full-inventory live evidence, and exact resumed mission metrics. |
| 6. General crafting and resource acquisition | Strong local verification. Versioned registry recipes/acquisition, tags/batches/fuel/reversible conversions, planner coverage, executable stonecutter auto-discovery, smithing and brewing, verified skill catalog/executor/adapter and live `skill` command are implemented; station lab passed on real 26.1. | Broader live expedition/field-smelting metrics, recipe coverage beyond explicit planning maps, and arbitrary real-provider resource missions. |
| 7. Renewable farms | Substantial local verification. Wheat/root cycles, fishing, breeding/shearing, sapling/timber cycle, berries, sugar cane/bamboo and a 14-family renewable planner have verified receipts and 32 focused tests; farm capabilities/skills are wired. | Live unaccelerated growth/harvest/breed/fishing scenario and executable melon/pumpkin/mushroom/cobblestone-generator/semi-automation variants; natural-run food-cycle completion. |
| 8. Multi-bot architecture | Substantial live verification. Durable team plans/leases/reservations/transfers/offers, provenance knowledge and chat arbitration with 29 focused tests (including real multi-process SQLite); three real agents + owner passed shared 92-cell build, chest exchange, worker kill/coordinator failover, knowledge confirm/deplete/bounds isolation and single-responder chat in `lab/multi-bot-check`. | Live member-to-member drop/trade transfer adapter beyond chest tasks, atomic exchange/loan settlement, model-backed chat, legacy village migration and integration into ordinary solo `runner.ts` team mode. |

The integrated one-hour natural survival scenario, full metrics report and all remaining acceptance cases are still required. The mission and its contributor instructions therefore remain active.

## Reproduction and observed results

The tests used Node.js 26.13.1, OpenJDK 27.0.1.1, and Minecraft Java 26.1 in private loopback worlds using the locally available server distribution. Flat and natural worlds used seed `1567`. AI was a deterministic local command or module stub, or the fixture's deterministic design chooser. All provider calls and Minecraft connections in these checks were local.

| Command / scenario | Observed result |
| --- | --- |
| `npm ci --offline` | Installed the locked dependency set. npm reported zero vulnerabilities. |
| `npm run check` and `npm test` on the merged contributor revision | Type check passed, 268 tests passed. The sandboxed command-provider test initially returned empty child-process output. Running outside that restricted process environment passed. |
| `npm run check` and `npm test` on integration code | Type check passed, 276 tests passed on `da528b7` and 277 on `4f02711`. |
| `bash lab/workshop-check --only --night-home --site-survey --plan-house` | Night-home and site-survey scenarios passed. The planner offered six options, produced both previews and the schedule, fetched raw stock, crafted planks and placed 84 of 463 cells. This checks initial campaign integration using prepared supplies. |
| `LAB_TIMEOUT=900 bash lab/workshop-check --only --design-cottage` | On the intermediate integration code, a rotated 336-cell cottage was constructed in 672 seconds with fixture-provided materials. Strict world verification was 336/336, with zero missing, conflicts or mismatched states. All 57 recorded temporary blocks were removed, no foreign edits or leftover drops were detected, and three placement replans occurred. This flat peaceful fixture froze the game clock and provided inventory, but the bot placed the permanent house itself in survival mode. |
| `bash lab/workshop-check --only --site-survey --plan-house --house-navigation` | On `da528b7`, the site survey, initial planning, 85/463 placed cells, open passage and ladder fixtures passed. |
| `DESIGN_PREFILL=walls LAB_TIMEOUT=480 bash lab/workshop-check --only --design-cottage` | On `da528b7`, the prepared-wall follow-up finished the roof, furniture, door and cleanup in 266 seconds. Strict verification was 336/336. The bot recorded and removed 20 temporary steps, with zero placement replans or left-over drops. The existing walls were fixture-prepared. |
| Local CLI smoke | A new `tasks` profile was launched through `src/main.ts run`. A command provider read the observed inventory and planned one log collection and four oak planks. The runner verified both task outcomes and the final world inventory `{oak_planks: 4}`. `halt`, `status`, `resume`, and `stop` worked and the runner PID marker was removed. Health and food were both 20. |
| Local navigation fixture | A one-cell corridor with an open door and trapdoor and a five-block ladder to a landing passed with the real bot. Before normalizing pathfinder nodes, the open passage returned a nominal route but the body repeatedly collided. With the correction both traversals succeeded. Reproduce with `bash lab/workshop-check --only --house-navigation`. |

A natural-world restart exercise used the same saved disposable profile. For the canopy regression, generate a fresh normal world with seed `1567`, set the respawn radius to zero and the synthetic world spawn to `7 111 40`, then run a fresh `homestead` profile with the local module-provider stub. The initial canopy spawn produced repeated `path noPath`. After the descent fix the player reached solid ground. A subsequent run with the route-budget fix scouted, selected a site with a proven route, reached it and established its claim. The first cabin attempt rejected all nearby trees due to leaf litter. After `4f02711` the same profile resumed at its saved site, harvested four five-log trees, crafted planks and progressed to 54/143 starter-house cells during a three-minute resume window. Health and food were both 20, and the saved claim was retained. The cabin and respawn binding were still pending when this bounded observation ended. The earlier failed starts remained in the task history.

The normal runner smoke can be repeated in a fresh offline flat server with `lab/fixture.txt` applied. Create a disposable profile in `tasks` mode with a local command provider that chooses `collect oak_log` (one item), then `craft oak_planks` (four items), then `complete` only when the observed inventory contains at least four planks. Use the regular CLI for run, halt, status, resume and stop and check its verified task history.

## Reuse reimplementation pass — 2026-12-25

The reusable component comparison and adopted changes are recorded in [reuse-comparison.md](reuse-comparison.md). This pass added:

- Versioned registry-backed recipe/acquisition planning (`src/recipes.ts`) with tag alternatives, batch/fuel/reversible conversions, typed errors and integration into `Skills.craft/smelt`, `brain.ts` and `house-production.ts`.
- Connected-tree timber harvesting, safer collection/drop pickup, quarry tool checks and actual ore drops; prompt meal cancellation, carried-armor equipping, wider defense path/hazard handling and exact death recovery accounting wired into the runner.
- Single-owner `ControlSupervisor` epochs/leases wired into runner lifecycle, stale AI-advice rejection and guard attack leases; shared walk hazard predicate, abort signals and block-change replanning.
- Deterministic verified skill library/knowledge cards and bounded prompt context in `brain.ts`.
- The optional local browser viewer (`prismarine-viewer`) profile setting and validation.

Verification at this revision: `npm run check` passed; `npm test` passed 388/388; `bash lab/reuse-check` passed all 9 active scenarios; `bash lab/workshop-check --only --house-navigation` passed (`OPEN_PASSAGE_OK`, `LADDER_OK`). Long unaccelerated natural-world survival, full command leases across all workshop sites, stonecutter/smithing/brewing/loot coverage, advanced farms and multi-bot verification remain open.

### Follow-up gap-closing pass — 2026-12-25

- Wired session `ControlSupervisor` move leases through `Skills.go`, `HomesteadBot.walk` and workshop movement/control paths, with guard preemption, halt/death/task invalidation and nested reuse tests.
- Added stonecutter/smithing/brewing planning, potion/station fuel rules and mob/loot/trade provenance to `recipes.ts`; planner coverage expands while execution for these stations remains explicitly unimplemented.
- Added `skill-executor.ts`: deterministic capability handler execution, preconditions, sequential receipt verification, cancellation/timeout/lease cleanup; runner adapter wiring is next.
- Added `reflex.ts`: incoming projectile dodge/shield, fall/lava/drowning/on-fire reflexes with priorities/cooldowns, integrated into guard on physics ticks without a second pathfinder controller.
- Added renewable root-crop cycles (`carrot`/`potato`/`beetroot`) with seed reserve, `tendCrop`/`harvestHomeCrop`, and mixed-crop workshop farm paths.
- Added `lab/natural-check`: natural-gen seed 1567 runner smoke passed (`NATURAL_OK`): a scout selects a nearby untouched natural ground spawn, the runner surveys a route-proven site, clears natural ground, confirms its claim, handles logs/planks and reaches 2/143 verified starter-cabin cells within a bounded run.
- Added high-tree stand repositioning in `homestead.ts`.

Additional follow-up closed the lease categories (`dig`/`use`/`window`/`model`/`chat`), added executable station adapters (`src/stations.ts`: stonecutter/smithing/brewing with bounded windows, receipts and typed limits), mapped them and the other capabilities through `src/skill-adapter.ts` (`runHomesteadSkill`, 13 built-in skills), and added shield facing plus water-bucket/disposable-block fall clutches in `src/reflex.ts`. `test/natural-world-lab.ts` now chooses natural ground with a scout and teleports the joining runner there for a stable natural smoke.

Verification: `npm run check`; `npm test` **511/511**; `bash lab/reuse-check` (9/9 active scenarios); `bash lab/workshop-check --only --house-navigation`; `bash lab/natural-check` (`NATURAL_OK`). Still open: runner mission/control entry point for `runHomesteadSkill`, standalone leases in external helper modules, stonecutter recipe-list integration without explicit index/selector, potion-component resolver for arbitrary modded/26.1 components, full unaccelerated natural-world house/survival completion, advanced farms and multi-bot coordination.


## Final capability pass — 2026-12-26

The remaining reusable gaps from the previous pass were implemented on `main` above `c4fbba2`:

- **Runner/live skill entry:** `MissionChoice` supports `kind:"skill"` (strict id and bounded scalar/array params), live control accepts `skill <skillId> [json params]` through a bounded queue, and `src/skill-runner.ts` runs selected skills through `runHomesteadSkill` under a real `ControlSupervisor` lease with verified receipts and cancellation. `executeSkill` applies validated override params while handlers still require current observational evidence.
- **Standalone helper leases:** `meal`, `ore-pickup`, `irrigation`, survival operations, house ground/build/place/farm/access/clearance/plot, armor, smithy, estate and approach helpers resolve a per-bot supervisor binding and acquire leases with cleanup; nested calls share the outer lease. Guard-held actions reuse the attack lease instead of conflicting.
- **Stations end-to-end:** `src/stations.ts` supports bounded stonecutter recipe-button scanning with cache and explicit index/selector precedence, fixed 26.1 smithing/brewing window layouts, 26.1 numeric potion mapping and typed limits. `src/skill-adapter.ts` exposes stonecutter/smithing/brewing capabilities and built-in `cut_stone`/`upgrade_netherite`/`brew_potion` skills. `bash lab/station-check` passed live on a private 26.1 server: `STONECUTTER_OK` (recipeIndex 8, 2 stone bricks), `SMITHING_OK` (netherite pickaxe), `BREWING_OK` (2 awkward potions), `STATION_OK`.
- **Water pickup and renewable farms:** `src/water-pickup.ts` adds deterministic dry-shore/wade/swim/boat/bridge planning and receipt-checked execution with current/depth/breath/exit/hazard checks, bridge ownership cleanup and authorization; exposed as `water_pickup` capability and `water_recovery` skill with a knowledge card. `src/farming.ts` adds verified fishing, animal breeding/shearing, sapling replanting/timber planning, sweet berries, sugar cane/bamboo and a 14-family renewable farm planner; adapter capabilities and built-in skills expose fishing, breeding, shearing, sapling, berry, stalk and farm assessment flows. 32 focused farming tests and 10 water tests pass.
- **Multi-bot architecture:** `src/team.ts`, `team-knowledge.ts`, `team-chat.ts` implement durable plans/tasks with expiring lease tokens, stock/chest/area/cell reservations, transactional transfers, offers/loans, coordinator election/failover, provenance/freshness-aware shared knowledge and multi-party chat arbitration with bounded bot protocol. `src/team-runtime.ts` and independent `src/team-agent.ts` processes bind the core to real Mineflayer clients; `src/team-cli.ts` provides host-local operator controls.
- **Live multi-bot evidence:** `bash lab/multi-bot-check` passed on a private flat 26.1 world (seed 1567) with three real agent processes (`LabMiner`, `LabBuilder`, `LabHelper`) plus external owner `LabOwner`: 11/11 tasks, 92/92 permanent shared-hut cells strictly verified, 0 mismatches, 0 foreign edits, 0 duplicate placements; gather 3 -> deliver/retrieve chest 3 -> ledger stock returned to `{}` and physical chest to 0; `LabHelper` killed at a failpoint after 1 placement, heartbeat timeout quarantined the task, coordinator failover to `LabBuilder` reassigned and idempotently resumed floor (`placed 24, already verified 1`); knowledge fact observed by `LabMiner` was confirmed by `LabBuilder` from live evidence, then marked `depleted` after removal and was never visible outside helper bounds; direct/group chat produced exactly one coherent responder per message, post-failover group chat handed off to `LabBuilder`, 11 bounded terminal bot messages and no loop chatter. 29 team tests (including 3 real SQLite processes and concurrent cold-open lock retry regression) pass.
- **Docs/knowledge:** Added `docs/multi-bot.md`, `docs/skills/water-recovery.md`, `docs/skills/renewable-farms.md`; updated architecture, reuse report and lab README.

Full verification for this integrated revision (`fcee462` + `6e25f7a`): `npm run check` passed; `npm test` **615/615** passed; `bash lab/reuse-check` passed all 9 active scenarios; `bash lab/workshop-check --only --house-navigation` passed (`OPEN_PASSAGE_OK`, `LADDER_OK`); `bash lab/station-check` passed live (`STATION_OK`); `bash lab/multi-bot-check` passed (`MULTIBOT_OK`); `bash lab/natural-check` passed (`NATURAL_OK`, 2/143 starter progress). The longer natural completion run reached 143/143 blocks but was not strictly complete at timeout, as recorded below.

### Natural-world long-run note

`NATURAL_TIMEOUT=1200 NATURAL_TARGET_PROGRESS=143 NATURAL_REQUIRE_COMPLETE=1 NATURAL_METRICS_INTERVAL=60 bash lab/natural-check` ran on a private natural-generation seed-1567 Minecraft 26.1 world with a deterministic local model stub, peaceful difficulty, passive animals allowed and no prepared inventory/material placement. The scout probed untouched natural terrain and placed the runner on a natural ground landing (`valid=44`, nearby logs `36`).

Observed before the bounded run ended:

- Site surveyed, route-proven and claimed; no deaths; health and food stayed 20.
- The starter cabin reached **143/143 verified permanent blocks** from naturally gathered oak logs/planks and surviving cooked/food drops; the runner recovered automatically from 8 transient step failures (trunk obscured, partial wood drop, sheep reach/wool) without losing verified progress.
- At timeout the job was still `running`: **10 owned temporary scaffold blocks remained**, and the oak door, white-bed/respawn binding and scaffold cleanup were not yet finished. Accordingly `NATURAL_REQUIRE_COMPLETE=1` failed its final strict assertion instead of claiming completion.
- Earlier in this pass the real run exposed the cyclic dye/recolor recipe bug; `6e25f7a` fixed it (planner-first ingredient acquisition plus recursion guard), after which the same natural scenario progressed from stalling at 35/143 to 143/143 blocks.
- A sustained renewable farm/food cycle was not reached in this run; food came from gathered/hunted natural items. The separate December 28 survival run resolved this initial cabin and wheat-cycle gap. See the [independent review](#independent-reliability-review--2026-12-28).

The bounded smoke (`NATURAL_TIMEOUT=300 bash lab/natural-check`) passes (`NATURAL_OK`, 2/143 starter-cabin blocks immediately after survey/claim under the fast-exit target) and remains only a quick scout/site/claim/starter-progress check, not a completion claim.

## Reliability implementation pass — 2026-12-26

### Step 0 — Baseline

- Branch: `feat/reliability-plan` created from `a53c228` (`main`).
- The pre-implementation reliability plan entered Git with the baseline record. Revision `7604434` retains the full plan evaluated in this report.
- Toolchain: Node.js `v26.13.1`, OpenJDK `27.0.1.1` (2026-11-17).
- `npm ci --offline`: installed 206 packages, audited 207 packages, 0 vulnerabilities.
- `npm run check`: passed (exit 0, `tsc --noEmit`).
- `npm test`: **615/615** passed, 0 failed/cancelled/skipped (46.9s).
- Lab prerequisites: `state/server/server.jar`, `versions/`, and `libraries/` are present as authorized symlinks; `eula.txt` contains `eula=true`; `server.properties` is present. `node` bound an isolated loopback listener on `127.0.0.1:25682` (`LISTENER_OK`); no lab listeners were already active on ports 25576/25682/25683/25684.
- Next task: A1 — reproduce and fix the natural-lab exit predicate and shell timeout expansion before any live long run.

### A1 — Natural lab stop decisions and timeout handling

Reproduced before fixing:

- Synthetic old predicate on `claimed=true, job.status=running, progress=143/143, requireComplete=true` returned `broke=true` (`{"status":"running","progress":143,"requireComplete":true,"broke":true}`), confirming the early stop at full block progress while unfinished.
- Old shell command-local assignment with unset timeout under `set -u`:
  `env -u NATURAL_TIMEOUT bash -uc 'NATURAL_TIMEOUT="${NATURAL_TIMEOUT:-300}" timeout "$((NATURAL_TIMEOUT + 60))" true'`
  exited 127 with `NATURAL_TIMEOUT: unbound variable`; explicit `NATURAL_TIMEOUT=1800` exited 0.

Implemented:

- Added pure `test/natural-check.ts` decision helper separating smoke and strict acceptance, terminal `blocked`, early runner exit code/signal, and deadline reasons, retaining blockers for diagnostics.
- `test/natural-world-lab.ts` now uses the helper, tracks child exit/signals, logs one final `NATURAL_RESULT` with scenario/budget/elapsed/stop reason/phase/outstanding criteria, closes the child on success or failure, and emits `NATURAL_OK` only for smoke or `NATURAL_STRICT_OK` only after strict acceptance.
- `lab/natural-check` validates positive integer `NATURAL_TIMEOUT` (default 300), passes the same budget to the child, gives the outer wait a separate 60s teardown grace, bounds Java shutdown, and collects the child before releasing the lab lock. Added `NATURAL_CHECK_DRY_RUN=1` timeout check hook only for launcher regression tests.

Verified:

- `node --test --test-isolation=none test/natural-check.test.ts`: 8/8 passed (running-job strict observation, finished below threshold, missing/unfinished strict evidence, full acceptance, missing survey/site/claim, blocked/exit/deadline, unset/explicit/invalid shell timeout).
- `bash -n lab/natural-check` passed.
- `env -u NATURAL_TIMEOUT NATURAL_CHECK_DRY_RUN=1 bash lab/natural-check` -> `NATURAL_TIMEOUT_OK 300 360`.
- `NATURAL_TIMEOUT=1800 NATURAL_CHECK_DRY_RUN=1 bash lab/natural-check` -> `NATURAL_TIMEOUT_OK 1800 1860`.
- `NATURAL_TIMEOUT=abc bash lab/natural-check` -> `NATURAL_TIMEOUT must be a positive integer`, exit 2.
- `npm run check` passed.
- Remaining at this commit: A2 strict world evidence and the live smoke/strict runs on seed 1567.

### A2 — Strict world evidence observer

Implemented:

- `src/homestead.ts`: stores the active `dimension` in saved home state (fresh `choose()` and filling missing on existing claim) so strict verification can tie the claimed home to the observer's active dimension without changing pre-existing ownership fields.
- `test/natural-strict.ts`: derives starter `house()`, `stairs()` and door geometry from saved `job.base`, `job.plan`, `timber` and wood; evaluates survey choice/route evidence, claimed home/dimension, permanent block counts (missing/mismatched/unloaded separately), both door halves (type/facing/relative position), recorded bed pair (type/facing/relative position), scaffold baseline/ledger cleanup, saved respawn flag backed by `RESPAWN_CONFIRMED` server acknowledgment, and the controlled respawn probe with world-spawn separation margin.
- `test/natural-world-lab.ts`: starts a read-only Mineflayer observer in strict mode (`LabObserver`, spectator, no edits/materials/inventory changes), positions it near the chosen site to capture the 10-cell scaffold baseline, polls the independent evidence into the strict decision, keeps polling for unloaded chunks, runs one labelled respawn probe after static criteria pass (moves global spawn to a verified natural safe location ≥64 blocks from the bed, kills the subject once, confirms a fresh entity respawned within 4 blocks of the verified bed in the same dimension), logs `NATURAL_RESULT` with compact strict evidence and closes the observer on success/failure.
- `test/natural-strict.test.ts`: 8 focused tests covering full acceptance, separate missing/mismatched/unloaded counts, door halves/type/facing, bed pair/recorded location, scaffold ledger/baseline/restored/foreign/remaining, survey route/site/claim/dimension, respawn flag/ack/probe margins/dimension, and missing geometry inputs.

Observed:

- `npm run check`: passed.
- `node --test --test-isolation=none test/natural-check.test.ts test/natural-strict.test.ts`: 16/16 passed.
- Fresh natural smoke on seed 1567:
  `NATURAL_TARGET_PROGRESS=2 bash lab/natural-check` -> exit 0, `NATURAL_OK`, budget 300s, elapsed 255s, survey chose `jungle` site `[32,71,121]`, claim confirmed, progress `3/143 blocks` while job still `running` (the corrected smoke accepted initial progress instead of waiting for completion).
- Short strict observer diagnostic in a fresh world:
  `NATURAL_TIMEOUT=90 NATURAL_TARGET_PROGRESS=143 NATURAL_REQUIRE_COMPLETE=1 NATURAL_METRICS_INTERVAL=15 bash lab/natural-check` -> exit 1 at deadline (expected for a 90s incomplete run), `NATURAL_RESULT` emitted compact strict evidence, observer recorded `NATURAL_SCAFFOLD_BASELINE` for 10 cells (7 air, 3 leaf-litter baseline), reported `survey` ok, `door-mismatched` (birch leaves at doorway), `bed-record-missing`, `respawn-flag-missing`, `respawn-probe-pending`, and closed cleanly; no observer errors.

Remaining: the full seed-1567 strict run (`NATURAL_TIMEOUT=1800 ...`) has not yet reached completion evidence; run it next and handle any gameplay blocker under A3.

### A3 — First strict gameplay blocker: bed/respawn and post-completion spin

First full strict seed-1567 run (`NATURAL_TIMEOUT=1800 NATURAL_TARGET_PROGRESS=143 NATURAL_REQUIRE_COMPLETE=1 NATURAL_METRICS_INTERVAL=60 bash lab/natural-check`) observed:

- Fresh seed-1567 natural world; survey chose `oak` site `[52,72,111]` with `reachable: true`, claim confirmed, dimension `overworld`.
- Independent strict evidence reached **143/143 permanent blocks** (0 missing/mismatched/unloaded), door verified (`oak_door`, facing south, lower/upper halves), scaffold ledger empty and all 10 external stair cells clear, no deaths, health/food 20.
- Bed/respawn failed: `bed-record-missing`, `respawn: false`; runner log showed repeated `HOME_STEP_FAILED Error: No white wool collected` and `Sheep moved beyond reach`, while inventory accumulated `white_wool:1` and `gray_wool:1`.
- After 143/143 and door completion the runner exited code 0 at ~1038s: `home.run()` returned immediately on job `done` with `respawn: false` while `bedRetry` was in the future, the runner loop re-invoked it without yielding, saturated logs (`11,448` `HOUSE_COMPLETE` lines) and starved the connection (`CONNECTION_ERROR write EPIPE`, server saw `LabNatural lost connection: Disconnected`) before bed binding. A1 correctly reported `stopReason: runner-exit:code 0` and did not emit `NATURAL_STRICT_OK`.

Focused fixes:

- `src/skills.ts` `gatherWool()` now accepts naturally coloured sheep drops, picks nearby `*_wool` drops, and verifies the actual per-colour inventory delta (`WOOL_GATHERED`) instead of requiring `white_wool`.
- `src/homestead.ts` exports `chooseBedColor()` and `bed()` chooses a matching wool colour with at least 3 units (white on ties), crafts that coloured bed, journals `pendingBed`, reconciles an interrupted pair without placing twice, and logs bounded server feedback if binding does not arrive. `respawn` remains true only after the genuine server acknowledgment (`RESPAWN_CONFIRMED`).
- `HomesteadBot.run()` now handles the `done + respawn:false` state inside the slice with bounded 15s source retries/seekSheep and 500ms yields instead of returning in a tight loop; `bed` source failures no longer fail construction; completion logs once and waits for verified binding.
- Added `test/bed-recovery.test.ts`: matching wool colour selection, coloured wool collection delta, coloured bed crafting, pendingBed pair reconciliation without second placement, and no `respawn` without server ack.

Verified:

- `npm run check` passed.
- `node --test --test-isolation=none test/bed-recovery.test.ts`: 5/5 passed.
- `npm test`: **636/636** passed (0 failed/cancelled/skipped).
- `bash lab/workshop-check --only --house-navigation`: passed (`OPEN_PASSAGE_OK`, `LADDER_OK`).
- Disposable loopback vanilla 26.1 bed diagnostic: right-clicking a valid red bed emitted `{"origin":"system","text":"Respawn point set"}`; the existing server-notice pattern accepts it, so adapter verification was not loosened.
- `test/natural-world-lab.ts` now supports `NATURAL_RESTART_AT=scaffold` for one controlled restart after a recorded non-empty scaffold ledger checkpoint, verifies same site/plan and new progress after the resumed runner reports READY, and records `NATURAL_RESTART*` evidence in `NATURAL_RESULT`.

Remaining: rerun the full seed-1567 strict command with a recorded scaffold restart and verify all five A2 criteria, `NATURAL_STRICT_OK`, and the independent respawn probe.

### A3 follow-up — restart checkpoint and canopy recovery

Second strict restart run:
`NATURAL_RESTART_AT=scaffold NATURAL_TIMEOUT=1800 NATURAL_TARGET_PROGRESS=143 NATURAL_REQUIRE_COMPLETE=1 NATURAL_METRICS_INTERVAL=60 bash lab/natural-check`

Observed:

- Controlled restart at a non-empty scaffold checkpoint worked: old runner PID `3511532` stopped, new PID `3514886` joined, `NATURAL_RESTART_READY` reported `sameSite:true, samePlan:true, progress:"35/143 blocks"`, and `NATURAL_RESTART_RESUMED` reported new progress `36/143` (`siteBase [52,72,111]`).
- The resumed runner then reached `87/143` but stalled for the rest of the 1800s budget: `HOME_STEP_FAILED Error: path noPath` repeated, `MISSION_RETRY house progress stalled`, and `SHEEP_SEARCH ... Error: path noPath`. Independent evidence showed player at `[54,75,108]` on an `oak_leaves` canopy next to the unfinished north wall, with 10 scaffold cells still ledgered; `Skills.step` placement pathfinding could not leave the canopy (drop below leaf allowed range), and bed wool was still pending (`gray_wool:1`). No deaths; health/food remained 20.
- `NATURAL_RESULT` ended `stopReason: deadline`, expiry explicit; no `NATURAL_STRICT_OK`.

Focused fixes:

- `src/homestead.ts` `run()` now catches movement failures (`path noPath/timeout`, `walk stuck/stalled`), attempts bounded `climbDown()` from natural leaf/log canopy onto a permitted loaded landing (`BUILD_STAND_RECOVERED`), resets the stall counter only after actual descent, and retries the existing build plan.
- `seekSheep()` now approaches an already-visible sheep within its permitted ground step instead of aborting the walk the moment it becomes visible at range 40, then falls back to directional scouting with a nearer (16-block) stop threshold.
- Verified `npm run check`; focused tests `test/bed-recovery.test.ts`, `test/natural-check.test.ts`, `test/natural-strict.test.ts`, `test/climb-down.test.ts`: 22/22 passed (`climbDown` loaded/permitted landing coverage included).

Remaining: rerun fresh seed-1567 strict with restart and verify cabin+door+bed+respawn+probe+scaffold plus same-plan resume.

### A3 follow-up — mixed-species natural canopy and tall-tree partial harvest

Third strict restart run on seed 1567 selected the other seeded natural candidate `[24,71,123]` (`jungle` wood, 9 survey trunks) and observed:

- `HOME_STEP_FAILED Error: no isolated reachable tree in reviewed forest` repeated until timeout at `0/143`, with `TREE_SKIP ... plan` for almost every nearby `jungle_log` root. Independent world inspection showed natural 26.1 trees whose trunks are `jungle_log` with non-persistent `oak_leaves` canopies; `naturalTrunk()` required the same-species leaf block name and rejected them. A tall jungle tree attempt also hit `trunk too far` when the crown log exceeded reach from the available stand.
- Controlled restart checkpoint is already verified on this path in the previous run (same site/plan/progress 35→36); no strict completion.

Focused fixes:

- `src/homestead.ts` `naturalTrunk()` now accepts any non-persistent `*_leaves` canopy (still rejecting player-placed persistent leaves) and retains the crown-shape check.
- `timberInner()` now skips an individual `trunk too far` crown log with `TREE_LOG_SKIP`, harvests reachable logs in the same connected tree with bottom/remaining order tolerance, reports `TREE_PARTIAL` when the harvest is partial, and verifies the actual dropped-log receipt count instead of requiring the unreachable top; fully reachable trees still report `TREE_COMPLETE` and existing drop-mismatch failure semantics are unchanged.
- Added `test/collection.test.ts` regression: mixed-species grown canopy accepted, persistent placed leaves rejected.

Verified: `npm run check` passed; `node --test --test-isolation=none test/collection.test.ts` 9/9 passed. Remaining: fresh strict restart rerun to complete all five criteria and strict marker.

### A3 follow-up — wider sheep search and travel-scoped wool gathering

Fourth strict restart run:
`NATURAL_RESTART_AT=scaffold NATURAL_TIMEOUT=1800 NATURAL_TARGET_PROGRESS=143 NATURAL_REQUIRE_COMPLETE=1 NATURAL_METRICS_INTERVAL=60 bash lab/natural-check`

Observed:

- Controlled scaffold restart again resumed the same site/plan (`progressBefore 35 -> progressAfter 36`, `sameSite:true`, `samePlan:true`, `resumed:true`), completed **143/143** permanent blocks, door (`oak_door` south halves), and scaffold cleanup (`clear 10`, empty ledger) against `[52,72,111]`, no deaths.
- Bed remained unfinished: inventory ended with `gray_wool:1` and `white_wool:1` (from two different sheep), so no 3-wool colour match. After house completion the bot repeatedly logged `BED_WOOL_NEEDED {"gray_wool":1,"white_wool":1}`, `BED_SOURCE_RETRY Error: Bed wool source: No sheep found in the authorized gathering area`, and `SHEEP_SEARCH` scouting only 36 blocks in four directions while `Skills.woolSheep()` restricted targets to the 42-block `mine` box. Strict timed out at `stopReason: deadline` with only bed/respawn/probe blockers.

Focused fixes:

- `src/skills.ts` `woolSheep()` and `gatherWool()` now allow passive sheep and wool drops inside the authorized `travel` area when the home hunt predicate permits them (still excluding protected/unauthorized or built-up spots), so distant naturally spawned sheep are collectable once reached.
- `src/homestead.ts` `seekSheep()` scopes eight directions and expanding rings (48, 80, 112 blocks within travel), continues to approach visible sheep within permitted ground steps, and uses a 16-block near stop for scouting.

Verified: `npm run check` passed; focused tests `bed-recovery`, `skills-craft`, `collection`: 22/22 passed. Remaining: fresh strict restart rerun for full `NATURAL_STRICT_OK`.

### A3 follow-up — return home, open the sealed starter door, and faster wool recovery

Fifth strict restart run on seed 1567 (`NATURAL_RESTART_AT=scaffold`, 1800s) reached the same successful state on alternate site `[24,71,121]`:

- Same-site/same-plan restart resumed (`progressBefore 35 -> 36`), **143/143 permanent blocks**, door verified, scaffold ledger empty and all 10 stairs clear, no deaths.
- Bed sourcing succeeded in the fixed wider search (three `white_wool`, `BED_CRAFT white_bed`), but the runner then timed out returning to place/bind: the completed cabin door was closed, and `bed()`'s approach/placement pathfinder could not enter the sealed house from the distant sheep pasture, logging `MISSION_RETRY path timeout` until the 1800s deadline. Mixed-colour/travel search also waited too long between retries (`Sheep moved beyond reach`).

Focused fixes:

- `src/homestead.ts` `ensureBedAccess()` returns home when the cabin is done and the runner is far, opens the recorded closed starter door from a verified exterior stand via the `use` lease, and runs before bed placement/binding; normal inside-room placement is unaffected.
- `src/skills.ts` `gatherWool()` now retries approaching a moving sheep up to four times before failing and retries within the attack window without consuming attacks when a sheep steps away; `bed()` source retries use 1.2–2.5s in finished-cabin recovery instead of 15s (still 45s during wall construction to avoid starving it).
- Added `test/bed-recovery.test.ts` regression for a sealed completed cabin opening the recorded door before inside placement/binding; 6/6 bed-recovery tests pass.

Verified: `npm run check` passed; focused tests `bed-recovery`, `skills-craft`, `collection`: 23/23 passed. Remaining: strict restart rerun to complete bed binding, controlled respawn probe, strict marker.

### A3 follow-up — persist bed record, scope baseline to claimed site, protect cabin logs

Sixth strict restart run on seed 1567 completed the key gameplay path:

- `BED_CRAFT white_bed` -> `BED_DOOR_OPEN [67,72,117] true` -> `BED_PLACED [67,72,121]` -> `RESPAWN_CONFIRMED Respawn point set` on site `[65,71,117]`; **143/143 permanent blocks**, door and 10-cell scaffold cleanup observed; strict scanner initially showed 143/143 then regressions caused by later campaign work.
- Three observer/state defects surfaced after completion:
  1. `home.run()` saved a stale local `home` after `bed()` persisted `bed`/`respawn`, so `home.json` ended with `respawn:true` but no `bed`, causing `bed-record-missing`. Fixed by `syncHomeAfterBed()` after every bed call before any later `save(home)`.
  2. The observer captured a scaffold baseline for a site that was subsequently abandoned (`SITE_GIVEN_UP` after failed preparation), so the final site `[65,71,117]` reported `scaffold-baseline-missing:10`. Fixed `updateStrictObserver()` to wait for `claimed === true`, key the baseline by site base + plan + timber, and recapture/reset evidence when the site identity changes.
  3. Post-respawn `workshop` campaign `timber` treated the completed cabin's corner `oak_log` pillars as a natural tree (`TREE_TRY [65,72,123] 3`), harvesting 3 permanent cells. Fixed `harvestTreeOnLease()` with `cabinCellKeys(state)` to exclude/forbid all current starter-cabin cells (and reject connected components touching them); added `test/workshop.test.ts` regression.

Verified: `npm run check` passed; focused tests `bed-recovery`, `workshop`, `natural-check`, `natural-strict`: 25/25 passed. Remaining: rerun strict restart and observe controlled respawn probe + `NATURAL_STRICT_OK`.

### D1 — Gate CraftMind's own reuse benchmark cases

Implementation:

- `test/reuse-result.ts` now types required (`craft.collect.logs.short`, `craft.collect.logs.tall`, `craft.collect.ore`, `craft.defense.zombie`, `craft.walk.step`), comparison (`collectblock.*`, `pvp.zombie`) and optional (`baritone.walk.step`) cases and produces the bounded `SUMMARY` with `requiredPassed`, `requiredFailed`, `requiredMissing`, `timeouts`, `skipped`, `comparisonIssues`, per-case `ms` diagnostics and `exitCode`.
- `test/reuse-lab.ts` classifies each result line, keeps every comparison running after a failure, waits for client `end` cleanup before printing the summary, appends missing required labels as `missing`, and sets `process.exitCode` from the summary.
- `lab/reuse-check` traps `EXIT`/`INT`/`TERM`, terminates and waits for the child timeout/lab clients, stops the loopback server cleanly, still prints summary on failure, and propagates the child exit status.

Verified:

- `npm run check` passed.
- `node --test --test-isolation=none test/reuse-result.test.ts`: 5/5 passed (all-required pass, missing required, own required failure, upstream timeout visibility, optional skip/comparison failure).
- `bash lab/reuse-check` (fresh loopback flat 26.1 world, exit code 0): required 5/5 passed — `craft.collect.logs.short` 5608ms, `craft.collect.logs.tall` 8311ms, `craft.collect.ore` 16753ms, `craft.defense.zombie` 4716ms, `craft.walk.step` 2859ms. Comparison 3 passed/1 timeout (`collectblock.logs.short` 10852ms `Timeout: Took to long to decide path to goal!`) and optional `baritone.walk.step` skipped (package not installed); summary reported `requiredPassed:5`, `requiredFailed:[]`, `requiredMissing:[]`, `comparisonIssues:["collectblock.logs.short:timeout"]`, `skipped:["baritone.walk.step"]`, `exitCode:0`. Required cases gated the exit; upstream timeout stayed visible without masking them.

### E1 — Trace callers and reuse one verified chest-transfer primitive

Trace of normal callers before extraction:

| Concrete entry point | Current executor | Permission / lease owner | Persisted state | Game receipt |
| --- | --- | --- | --- | --- |
| `runner.ts` mission work `farm` / `workshop.ts` `harvestPass` (or `maintain` farm) | `workshop.ts` campaign + `Skills` tendCrop/craftBatch; `skill-adapter.ts` has separate `farm_plan`/`stalk_crop`/`sweet_berries` skill capabilities | runner `HomesteadBot` + `ControlSupervisor` (`window`/`use`/`move` leases), `land()` home/estate permission | `state/<profile>/home.json` `farmPass`/`farm`; `mission.db` work and history | `CAMPAIGN` farm batch + harvested/replanted/baked/stored counts, actual inventory/block deltas; observer later scans wheat/farmland/chest bread |
| `runner.ts` quantified `collect` task through `miningOrder` → `workshop.ts` `auto` order → `mineExposedOre`/`mineStep` | `workshop.ts` mining campaign + `Skills` dig/equip under `withLease("dig")`; `skill-adapter.ts` `collect`/`dig` are separate skill entry points; `team-runtime.ts` `performGather` is a separate shared-task executor | runner `ControlSupervisor` (`dig`/`move`) + `land()` quarry/tunnel; team has board lease/fence instead | `mission.db` `task`/`suspendedTask` with absolute `target` and progress; `home.json` `mineTrip`/`freshMine` | `ROUTE_ORE`/`EXPOSED_ORE` + `observeOrder` progress `n/target item`; `Verified completion:` receipt + inventory-store deltas |
| `runner.ts` homestead `home.run(60,true)` → `homestead.ts` `run` build branch → `Skills.step`; configured project path uses `workshop.ts` `house-build`/`house-build.ts` | `HomesteadBot`/`Skills` starter builder; `house-build.ts` + `house-place.ts` for configured blueprints; `skill-adapter.ts` `build_starter_step` wraps bounded `home.run`; `team-runtime.ts` `performBuild` is separate | runner supervisor (`dig`/`use`/`move`) + `HomesteadBot` site/plot containment; `land()` home/estate/tunnel; team board area locks | `home.json` `job` (`base`, `plan`, `scaffold`, progress); `house-project.json`/`house-build.json` for configured projects; `team.db` task/lease | `HOME_PROGRESS` strict cell verification; `verifyHouse()` for configured builds; team runtime re-reads section cells after placement |
| Solo chest withdraw/store: `workshop.ts` `withdrawInnerOnLease` / `storeGoodsInner` → `openContainer`/`chest.withdraw`/`chest.deposit`; team `performChestTransfer` → checkpoint + delivery/retrieval | Solo `workshop.ts` under `withLease("window")`; team `TeamBotRuntime` under one `withControlLease("window")` around open/observe/move/close | Solo `land()` home + `emptyHand` + runner supervisor; team board task chest lock + member eligibility/bounds + member supervisor | Solo `home.json` `life.bank`/`inventoryKnown` (`memory.db` container notes), team `team.db` task `checkpoint`, `reservations` and history | Solo `chest.withdraw`/`deposit` plus shared item-count/delta checks; team cumulative `chest-verified` moved/remaining plus inventory/container counts |

First safe recombination: extracted `src/chest-transfer.ts` for item identity/counting (`matchesChestItem`, `countChestItems`), slot/container capacity (`slotRoom`, `containerRoom`) and equal chest/carried delta calculation (`chestTransferDeltas`). `team-runtime.ts` uses it for both delivery and retrieval observation/verification; `workshop.ts` `withdrawInnerOnLease` now uses the same count and two-sided receipt primitive (chest and carried delta must equal the requested amount, with bounded polling and cursor check) while keeping its own lease, `bank`/pantry accounting, chest selection and deposit path. Farm, mining and construction executors remain with their existing distinct callers and accounting (team stock ledger vs solo pantry); no executor merge was justified.

### E2 — Durable team chest checkpoint and live recovery

Implementation:

- `src/team.ts`: typed `ChestTransferCheckpoint` on task records, `recordChestCheckpoint` (validates task/chest lock/target/dimension, stores opening chest and carried counts, token and epoch before movement), `verifyChestTransfer` (same worker/ticket, identity metadata/type checks, equal integer deltas `0..quantity`, no movement regression, records `verifiedMoved`/`verifiedRemaining`), `resumeChestTask` (fresh fenced token/epoch for the same eligible online worker, preserves holds, dependency and exclusive chest lock checks), completion requires verified remaining zero/moved quantity, and `reconcileTask`/`reassignTask` reject journaled chest tasks.
- `src/team-runtime.ts`: `performChestTransfer` holds one window control lease across observation, movement and close; counts chest/player inventory from the open container window (mineflayer's `bot.inventory` lags while a container window is open); moves bounded chunks (`chestChunkSize`, default 64) and pauses only the verified remainder; emits bounded `TEAM_CHEST_CHECKPOINT`/`TEAM_CHEST_VERIFIED` events and fixture-only `onChestChunk`.
- `src/team-agent.ts`: fixture env `CRAFTMIND_TEAM_CHEST_CHUNK` and `CRAFTMIND_TEAM_CHEST_DIE_AFTER` configure chunk size and abrupt failpoint; inactive for ordinary agents.
- `test/chest-transfer.test.ts`, `test/team.test.ts`: identity/capacity/deltas; partial retrieve and partial delivery quarantine/resume/posting once; zero movement remains resumable; full prior movement finishes without another container operation; wrong worker, stale token, reassign/reconcile rejection and inconsistent/regressed deltas stay rejected. `npm run check` passed; focused `chest-transfer` + `team` tests 36/36 passed (33 team + 3 chest-transfer); full `npm test` later verified 658/658.

Live verification (`LAB_TIMEOUT=300 bash lab/multi-bot-check`, exit 0):

- Three real `src/team-agent.ts` processes plus external owner completed the 11-task / 92-cell waystation scenario. `MULTIBOT_TASKS_OK {"done":11,"floorAttempts":2,...}` and `MULTIBOT_WORLD_OK {"cells":92,"mismatches":0,"foreignEdits":0,"chestDirt":0,"chestItems":0,"recipientDirt":3,"giverDirt":0}`.
- Partial delivery: `LabMiner` moved one of three dirt, was SIGKILLed at the fixture callback before durable completion, task quarantined in review with `direction:deliver`, `chestBefore:0`, `carriedBefore:3`; another worker could not resume, reassign or reconcile-past; `LabMiner` restarted, resumed same worker with fresh epoch, remaining two moved, chest received 3, ledger posted 3, worker ended 0 dirt (`giverDirt:0`).
- Partial retrieval: `LabBuilder` moved one of three from the depot chest, SIGKILLed similarly, checkpoint review showed `direction:retrieve`, `chestBefore:3`, `carriedBefore:0`, holds `dirt:3`; other workers blocked; restart resumed same worker, completed remaining 2 with cumulative `moved=3/3`, task done once, ledger stock 0, holds 0, chest empty and recipient inventory independently read by server `data get` held 3 dirt.
- Both directions crossed real process boundaries and emitted `MULTIBOT_CHEST_FAILPOINT_OBSERVED`, `MULTIBOT_CHEST_RESTART` (with `dependentStillPending` for retrieval), and one-shot completion replay stayed unchanged. During the live run a fresh bug was found and fixed: open chest windows update their player-inventory region, not `bot.inventory`, so carried-side observations now read `chest.items()`/`emptySlotCount()` while open; without that fix the first live run failed receipt checks and auto-retried instead of reaching the crash failpoint.

Unresolved scope: direct drops/trades, loans, model-generated multi-party dialogue and legacy migration of pre-checkpoint tasks are intentionally not claimed here; legacy tasks without checkpoints retain the explicit manual review path.

### D2 — Java lab workflow entry points

Added `lab/java-labs-ci <short|long|team>` and `.github/workflows/java-labs.yml`; documented prerequisites, Java/Node requirements, EULA/distribution setup, runner labels, modes and no-artifact policy in `lab/README.md`.

- The script validates prerequisites first and prints `MISSING_PREREQUISITE: ...` with exit 2 on a temporary project copy without `state/server` (`MISSING_PREREQUISITE: state/server/server.jar state/server/versions state/server/libraries state/server/eula.txt state/server/server.properties`); invalid mode exits 2. Each case runs in its own `/tmp` lab directory through bounded `timeout`, records a compact `LAB_CASE` JSON line (exit status/timeout/reason + bounded selected result lines) and prints a final `LAB_SUMMARY` with mode, revision, Minecraft 26.1, Node/Java version, seed, provider kind, pass/fail counts and results. No worlds/logs/profiles are uploaded as artifacts.
- Short mode runs in stable order `--house-navigation`, `--work-dispatch`, natural smoke (`NATURAL_TARGET_PROGRESS=2`), `--planner-recovery`, and `lab/reuse-check`; long mode runs strict scaffold-restart cabin verification and the survival hour; team mode runs `lab/multi-bot-check`.
- `.github/workflows/java-labs.yml` exposes manual `workflow_dispatch` short/long/team on a protected `java-lab` environment self-hosted runner labelled `linux, craftmind-java-lab`, gated to trusted `main`/tags; regular hosted `check.yml` is unchanged. The workflow was YAML-parsed locally (workflow_dispatch inputs short/long/team, jobs.steps present); `bash -n lab/java-labs-ci lab/natural-check lab/reuse-check lab/workshop-check` passed; local commands corresponding to short/team cases were exercised individually (`lab/reuse-check`, `--planner-recovery`, `lab/multi-bot-check`, natural dry-run/assisted checks). Remote workflow execution has not been observed and is not claimed; it requires the documented provisioned runner and authorized server distribution/EULA.

### A3 follow-up — dye mixed natural wool and complete strict evidence

Seventh strict restart run (pre-dye seed-1567 assisted world, site `[32,71,119]`) reached **143/143** permanent blocks, verified jungle door and scaffold cleanup after same-site/same-plan scaffold restart (`35 -> 36`), but stalled for the remaining 600s in wool search: ended with `mutton:5`, `white_wool:2`, `brown_wool:2`, `cocoa_beans:10`; `chooseBedColor` requires 3 same-colour wool and sheep colours were mixed. Strict timed out at elapsed 1801s with `stopReason:deadline` and `bed-record-missing`/respawn blockers (no `NATURAL_STRICT_OK`).

Focused fixes before the passing run:

- `src/homestead.ts`: added pure `planBedDye`/`BED_DYE_SOURCES` fallback for mixed coloured wool when a matching sheep reserve is absent. It uses already-harvested natural dye sources (first observed: cocoa beans -> brown dye) to recolor carried wool to a 3-wool reserve (including converting all carried wool to a dyeable target color when needed); if unavailable/failing it falls back to ordinary sheep gathering. `bed()` logs `BED_DYE_PLAN`/`BED_DYE_FAILED` and only crafts a bed after the recolored reserve is confirmed.
- `src/skills.ts`: added `dyeWool(dye, sourceWool, targetWool)` composing the server's any-wool shapeless dye recipe for the actual carried source colour (the versioned recipe data collapses the tag to `black_wool`), under the window control lease, with exact dye/source/target inventory-delta verification.
- `src/homestead.ts` `openTreeStandInner`: bounded reachable checks to 1500ms (2500ms final) and 8 rounds so dense natural jungle trees do not spend ~6s per leaf; tree clearing remains read/verified everywhere else.
- `test/bed-recovery.test.ts`/`test/skills-craft.test.ts` regressions for mixed-wool dye planning, full mixed conversion, synthetic any-wool crafting recipe, and bed flow; `test/natural-world-lab.ts` respawn probe now reads both `observer.players[...].entity` and the entity map (`observedSubject`) and accepts the post-death valid subject entity rather than requiring a changed numeric id. A prior strict run (`/tmp/natural-strict-a3h.log`, site `[16,71,131]`, elapsed 1801) had already placed `white_bed`, confirmed `RESPAWN_CONFIRMED Respawn point set`, verified 143/143/door/scaffold, but its probe missed respawn due stale entity lookup (`respawn-position-not-observed`, `respawn-point-missing`); that run is the concrete blocker fixed by the entity-map probe update. (An intermediate run aborted after `lab/natural-check` source edit/terminated SIGTERM; both are retained in `/tmp`.)

Passing strict evidence — fresh seed-1567 assisted world (`NATURAL_RESTART_AT=scaffold NATURAL_TIMEOUT=1800 NATURAL_TARGET_PROGRESS=143 NATURAL_REQUIRE_COMPLETE=1 NATURAL_METRICS_INTERVAL=60 bash lab/natural-check`, exit code **0**):

- `NATURAL_STRICT_OK`; `NATURAL_RESULT` `stopReason:"strict-complete"`, `elapsedSeconds:1517`, `outstanding:[]`, site base `[28,71,123]`, marker `[26,71,125]`, `wood:"jungle"`, terrain `reachable:true`, `spacious:true`.
- Controlled scaffold restart: old PID `3634484` stopped, new PID `3638990` joined; `sameSite:true`, `samePlan:true`, `progressBefore:35`, `progressAfter:36`, `resumed:true`.
- Independent static observations all `ok:true`: survey chosen/route evidence matches home; claim matches `dimension:"overworld"`; permanent `143/143` matching, `missing:0`, `mismatched:0`, `unloaded:0`; door `jungle_door` `facing:"south"`, `half:"lower"/"upper"`; bed `white_bed` `part:"foot"/"head"` at `[30,72,127]` and `[30,72,128]` `facing:"south"`; scaffold cells 10 clear/restored 0/remaining 0/foreign 0/unloaded 0/baselineMissing 0/ledger 0.
- Respawn: saved `respawn:true`, genuine system ack `Respawn point set` (`RESPAWN_CONFIRMED`), bed pair verified, controlled probe `performed:true, ok:true`, separated world spawn `[125,64,127]` (distance 95 from bed), subject respawned `[30,72,125]` (`distanceToBed:2`), same `overworld` dimension, zero blockers.
- Fixture conditions recorded in result/log: peaceful assisted world seed 1567, fixed noon (`advance_time false`), natural ground landing, local deterministic model stub; no observer edits/materials; observer read-only plus fixture teleport/probe; no active deaths outside the controlled kill.
- `npm run check` passed; `node --test --test-isolation=none test/bed-recovery.test.ts test/skills-craft.test.ts test/natural-strict.test.ts test/natural-check.test.ts`: passed; full `npm test`: **658/658** passed. (Final full suite rerun after all changes recorded in summary section.)

### C — Durable progress during a planner outage

- Added `src/completion.ts` goal-scoped completion evidence and wired it into the runner's completion checkpoint (`src/runner.ts`). Inventory completions require the observed item count. Receipt completions require a current, latest `Verified completion:` record whose action/result shares a goal token; a prior farm or skill receipt cannot complete an unrelated owner goal. Rejected claims log a bounded `deferred/backoff` state with `cause:"completion-rejected"` and keep the mission running.
- Runner planner status/events now expose `provider unavailable`, `invalid plan`, `deferred/backoff`, `unsafe to resume` and `verified progress` through `__state` and bounded `PLANNER_STATE` lines. Failed planning preserves the goal/task/work and absolute quota, uses the existing bounded backoff/retry window, and leaves local maintenance/chat alive. Delayed replies are rejected when the planning epoch, lease, active state or goal changes; a fresh valid reply schedules once at a safe checkpoint. Default review/work timing remains production 300s/60s, with fixture-only `CRAFTMIND_REVIEW_MS` and `CRAFTMIND_FIXTURE_WORK_SLICE` hooks used by the prepared fixture.
- Added `--planner-recovery` to `test/work-dispatch-lab.ts` and `lab/workshop-check` with a purpose-routed module provider scripted to produce, in separate measured mission calls: transport failure, abortable timeout, malformed JSON, an unrelated farm-receipt completion claim, a valid resume plan for the quantified iron order, a delayed stale plan after halt, and a fresh post-resume farm plan. `LAB_TIMEOUT=360 bash lab/workshop-check --only --planner-recovery` exited **0** with observed markers `PLANNER_FAILURE transport`, `PLANNER_CHAT_OK`, `PLANNER_FAILURE timeout`, `PLANNER_FAILURE malformed`, `PLANNER_COMPLETION_REJECTED_OK`, `PLANNER_RECOVERY_OK 3`, `PLANNER_STALE_HALT_OK`, `PLANNER_RESUME_SCHEDULE_OK`. The resumed task verified `3/3 raw_iron` with inventory raw_iron 3 and no suspended task; during the outage chat answered and local maintenance/work remained present.
- Unchanged `bash lab/workshop-check --only --work-dispatch` now exits **0** (`/tmp/work-dispatch-c6.log`): `FARM_CHECKPOINT 2 18`, farm batch `Harvested 20, replanted 20, baked 6, skipped 0, stored 6`, `FARM_DISPATCH_OK 20 8 6`, `WORK_DISPATCH_OK 3`, recovered inventory `{stone_pickaxe:1,wheat_seeds:93,torch:10,raw_iron:3,wheat:2,gold_ingot:7,bread:8}` and `GRAVE_RECOVERY_OK 3 7`.
- Two pre-existing real-client robustness defects surfaced during those runs and were fixed narrowly: (1) runner death recovery passed the newly accounted record as the `attempted` snapshot to `settleDeath`, so partial recovery looked like a new death and reused the record without settling (observed repeated `GRAVE_DROPS gained124 remaining0` and timeout). It now settles against the attempted snapshot and retains verified recovered stacks only when a retry keeps the same death. (2) In the workshop campaign error branch, when the guard was interrupted by an active local reflex, `await watch.resolve()` returned immediately while the campaign retried on resolved promises, starving the event loop until the server timed it out (`THREAT safe_block void/grass_block`, `Timed out`, `CONNECTION_ERROR write EPIPE`). When the guard is still unavailable because a reflex owns movement, the loop now yields 200ms before continuing.
- Targeted checks: `npm run check` passed; `node --test --test-isolation=none test/completion.test.ts test/death-record.test.ts test/reflex.test.ts test/guard-close.test.ts` passed 37/37. Full `npm test` is rerun in the final verification section.

### Reliability follow-up — goal-scoped completion evidence

- `src/completion.ts` now resolves criteria from the structured local plan (and explicit task/receipt metadata): quantified collect/craft goals require matching action, item, requested count and a completed absolute target; build goals accept only a verified building result (completed block verification or verified building executor/project result) and reject inventory and unrelated skill receipts; generic goals retain goal-token receipt matching but require inventory items to belong to the goal. The runner records the goal identity plus structured `plan`/`target`/`progress`/`taskStatus` on completed tasks and checks the current goal's local plan at both receipt reuse and the completion checkpoint, preventing stale confirmations from prior goals.
- Added regressions in `test/completion.test.ts` for bread/stone inventory on `построить каменную башню`, stone-cutting `skill:cut_stone` reports on Russian and English tower goals, verified build completion, successful `добудь 3 железной руды` completion through `localPlan` + completed task evidence (`3/3 raw_iron`), and rejection of confirmations recorded under previous goals.
- `npm run check` passed; `npm test` **665/665** passed; `LAB_TIMEOUT=360 bash lab/workshop-check --only --planner-recovery` exited 0 with `PLANNER_FAILURE transport/timeout/malformed`, `PLANNER_CHAT_OK`, `PLANNER_COMPLETION_REJECTED_OK`, `PLANNER_RECOVERY_OK 3`, `PLANNER_STALE_HALT_OK`, `PLANNER_RESUME_SCHEDULE_OK`. Open blockers: survival-hour criteria and chest/wool regressions remain for subsequent steps.

### Reliability follow-up — natural survival acceptance criteria

Preserved the uncommitted hourly-stand changes (`lab/natural-check`, `test/natural-check.test.ts`, `test/natural-world-lab.ts`, `test/natural-survival.ts`) and tightened their evidence before rerunning the hour.

- `src/meal.ts` now emits one bounded `FOOD_CONSUMED {item,foodBefore,foodAfter,countBefore,countAfter,confirmedBy}` diagnostic only after a meal is actually consumed. `test/natural-survival.ts` counts meals only from that diagnostic with a hunger-bar increase and item-stack decrease; the previous inventory-total decrease heuristic (which treated baking 3 wheat into 1 bread as eating 2 food) was removed.
- Resume progress now uses `test/natural-survival-evidence.ts`: after the single chat reply, the same goal and task/work identity must produce a new task progress value, a later work progress timestamp, or a new verified completion/farm-batch history result. Inventory/store changes alone cannot satisfy it.
- The hour window accumulates monotonic milliseconds only while `__state` reports `connected: true`; a disconnect/reconnect, a second connection, an exited runner process or a non-positive final health keeps the window incomplete. The 3600-second target is checked against actual connected milliseconds.
- Final home verification now reuses `test/natural-strict.ts` (`starterGeometry` + `evaluateStrictEvidence` points, claims, permanent cells, door, bed, scaffold and saved respawn acks) through `strictHomeOutcome`, with the controlled respawn probe recorded separately as allowed by B; duplicate custom house/door/bed checks were removed from `natural-survival.ts`. Playable console commands remain required empty.
- Short false-success regressions were added in `test/natural-survival-evidence.test.ts`: wheat-to-bread conversion without a confirmed meal is rejected, arbitrary inventory changes after chat are rejected while same-task progress/completion is accepted, shortened/failed-connection/restarted-process windows are rejected, and strict home evidence requires verified static home/binding without demanding the separate respawn probe.
- `npm run check` passed; `node --test --test-isolation=none test/natural-survival-evidence.test.ts test/natural-check.test.ts test/meal.test.ts test/natural-strict.test.ts test/climb-down.test.ts` passed 28/28.

Observed pre-fix hour blocker (fresh seed-1567 normal-difficulty run `/tmp/natural-lab.Mt9HBBgJ`, stopped after diagnosis): reached **143/143** verified permanent blocks and `claimed:true` at 17 minutes with `gray_wool:1` but `respawn:false`/`bed:false`. The runner log showed repeated `BED_WOOL_NEEDED {"gray_wool":1}` and `BED_SOURCE_RETRY Error: Bed wool source: Unsafe wool gathering conditions`; the saved world `level.dat` had `Time=21087`, inside the natural night period, while `gatherWool()` rejects `timeOfDay >= 12000` and `retryBedSource` retried every ~1.2s. The bot was healthy (20/20) and inside its completed cabin; this is a bounded nocturnal wool wait, not lost progress. Open blocker: schedule a daylight wait instead of tight retries and rerun the full 5400-second survival hour to its final `NATURAL_RESULT`.

### Reliability follow-up — nocturnal bed wool wait

The diagnosed 143/143 survival stall was `gatherWool()` rejecting natural night (`timeOfDay=21087`) while the bed retry loop re-attempted every ~1.2s. `gatherWool()` now distinguishes low health/food, threat and night in its bounded `Unsafe wool gathering conditions:` message; `retryBedSource` schedules a capped daylight wait (`BED_NIGHT_WAIT` with remaining tick duration up to 60s) instead of tight retries, while health/threat failures wait 5s. The completed-cabin no-bed branch yields until the retry or 5s. `npm run check` passed; focused `bed-recovery` + `skills-craft` tests 18/18 passed. Next: rerun the full survival hour with the tightened criteria.

### Reliability follow-up — inconsistent chest checkpoint quarantine

- team task records/views now persist optional `checkpointBlocked`; `blockTask` marks it for checkpoint reconciliation failures (inconsistent chest/carried deltas, regressed/out-of-bounds movement, receipt/destination/chest mismatch, or an explicit runtime flag), while ordinary worker-crash review stays resumable. `TeamBotRuntime.claimAndRunOne` passes the checkpoint flag for in-process transfer failures except lease/stop/inactive cases.
- `resumeChestTask` skips `checkpointBlocked` tasks, so a mismatched remaining chest amount stays in review with its chest/stock reservations intact instead of looping automatic resume attempts. Logs emit bounded `task-checkpoint-blocked`; manual reconcile/reassign continue to reject checkpointed tasks.
- `node --test --test-isolation=none --test-name-pattern="inconsistent chest checkpoint" test/team.test.ts`: 1/1 passed; it reproduces a partial retrieval checkpoint, disagrees the next observation, blocks the resumed attempt, verifies the `holds.cobblestone:3` reservation, task stock ledger and `checkpointBlocked` flag remain, and confirms same/other worker automatic resume returns undefined. Focused `node --test --test-isolation=none test/team.test.ts` passed 34/34.

### Reliability follow-up — explicit white_wool requests vs bed wool source

- `Skills.gatherWool(requiredColor?)` now verifies the requested colour's actual inventory increase after collection. Explicit `collect("white_wool")` and the `craft("white_wool")` source path pass `"white_wool"`, so a gray/other-colour sheep drop is rejected with `No white wool collected` and does not report success. `bed()` still calls unqualified `gatherWool()`, accepts any natural wool colour delta, and uses the existing dye/matching-colour logic for crafting the bed.
- Regression in `test/bed-recovery.test.ts`: explicit `collect("white_wool")` with a gray drop rejects while leaving `white_wool` at 0; unqualified bed-style `gatherWool()` accepts gray wool; explicit request with a white drop confirms `white_wool:1`.
- `node --test --test-isolation=none --test-name-pattern="explicit white_wool" test/bed-recovery.test.ts`: 1/1 passed; `node --test --test-isolation=none test/bed-recovery.test.ts test/skills-craft.test.ts`: 19/19 passed. Full suite rerun remains in final verification.

## Reliability takeover — 2026-12-27

The continuation started from `536c4d9` on `feat/reliability-plan` with a clean worktree. Node 26.13.1 and the authorized local Minecraft Java 26.1 server distribution ran under OpenJDK 27.0.1.1. `npm run check` and all **675/675** baseline tests passed. `LAB_TIMEOUT=360 bash lab/workshop-check --only --work-dispatch` exited 0 with a farm restart at 2 of 20 plots, all 20 replanted after restart, 6 bread deposited and 8 carried, 3 iron verified and iron/gold recovered after a separate controlled death.

The earlier natural attempts exposed three independent blockers. The freshest completed-house attempt without a harvest carried six oak slabs and six birch slabs, while the registry offered separate homogeneous composter recipes. The workshop now builds a mixed recipe from the registered variants using the slabs actually held. `bash lab/workshop-check --only --mixed-composter` exited 0 on Java 26.1. An observer saw the placed composter, exactly seven wooden slabs were spent and all seven unrelated stone slabs remained. The farm and recipe unit checks passed **45/45**.

A food event in the earlier attempt showed hunger increasing from 16 to 20 while the inventory still reported one bread. The use lease now allows a bounded wait for the late slot update. The survival evidence still requires both consumption and a retained reserve. Its hour requires a single connected runner for 3,600 seconds, a current quantified iron completion, observed net carried or stored iron, and a return after the receipt. An unrelated old receipt or a home position observed before the order cannot satisfy the mining requirement.

The previous raw-iron attempts first failed on missing stone and sticks, then on expedition lighting or a rejected route. A restarted copy of an earlier natural world verified that the ordinary runner could resume the new staircase, mine cobblestone with the wooden pickaxe and craft the stone pickaxe. Further excavation picked up coal while the iron target remained unchanged. This replay is diagnostic evidence from a prepared checkpoint. The complete B gate requires a separate fresh natural world.

## Reliability plan continuation — 2026-12-28 (B hour pass, labs, audit)

The continuation resumed the Codex takeover (`74935b1`, `49e33c9`) on `feat/reliability-plan`. The local toolchain remained Node 26.13.1 and OpenJDK 27.0.1.1 with the authorized Minecraft Java 26.1 server distribution. Only disposable `/tmp/natural-lab.*` and `/tmp/atlas.*` worlds/profiles were used; Disposable worlds were removed. The local run logs used for the independent review remained available at review time.

### B-session failures fixed on the way to the passing hour

The earlier session observations `B52`–`B58` exposed independent gameplay failures, fixed in small commits:

- `157e78f` made composter interaction approach verified adjacent ground cells instead of pathing into the composter cell.
- `b99bd0e` gathered timber when replacement pickaxes needed sticks, and skipped `night-smelt` while a short raw-iron order was active so collected raw iron stayed as order progress instead of being smelted to ingots.
- `08d0235` and `1eb7abe` made `ensureSticks` and the first wooden-pickaxe path craft from a single plank species and gather timber when none was carried.
- `b12cc49` (later tightened in `270ac9c`) moved meal consumption to the first hunger drop; the first attempt used `<19`, which still waited for hunger 18, and `270ac9c` changed the threshold to `<20` so a meal is consumed at the first lost hunger point. `270ac9c` also enabled sprint on ordinary travel walks so natural Minecraft exhaustion produces a hunger drop within the hour instead of leaving a healthy walking/mining bot at food 20 forever.
- `649ccb1` persisted staircase floor supports (`mineFloors`) and protected them from later staircases; `B57` had collapsed its own exit staircase by cutting the floor cells of the earlier staircase, producing `path noPath`. The same commit stopped field-bench selection from choosing the bot's own standing cell.
- `c8e2228` waits for site chunks before leveling and makes `levelGround` fail site preparation when grown leaves remain or the plot is unloaded. `B58` had claimed a site while canopy leaves were still present in unloaded cells, then failed `site obstructed`.
- `a7b6b1c` fixed the `B59` zombie-death trap: risk-memory filtering was applied to `proveMineExit`/`leaveBlockedMine`, so the only stair step back up (the zombie site) produced `path noPath`; risk filtering now applies only to production `mineStep`, exit proof/escape use unfiltered movements and a path acceptance that checks dry reachable movement rather than risk memory, and `maintain` returns the bot to base when it is deep or far away.
- `B60` ended in an infrastructure blocker, not a gameplay failure: the Java server reported `java.io.IOException: Disk quota exceeded` writing a chunk (`Failed to store chunk [-12, 12]`). Disposable `/tmp` lab directories were cleaned and the hour rerun.
- `B61` completed home, bed/respawn, chat, farm harvest/replant/bake and 5/3 raw iron with safe return, but `food` stayed 20 and no meal was consumed; that confirmed the `<19` off-by-one. `B62` used `270ac9c` and passed.

### Passing survival hour — `B62`

Command (fresh seed-1567 normal-difficulty world, no subject teleport/stocked inventory/time/growth/damage injection):

```sh
NATURAL_SCENARIO=survival NATURAL_TIMEOUT=5400 NATURAL_METRICS_INTERVAL=60 bash lab/natural-check
```

Result: exit code **0**, final marker `NATURAL_SURVIVAL_OK`, log `/tmp/natural-survival-b62.log`, `NATURAL_RESULT` fields:

- `scenario:"survival"`, `seed:1567`, `minecraftVersion:"26.1"`, `provider:"module fixture"`, `budgetSeconds:5400`, `targetSeconds:3600`, `connectedSeconds:3600`, `connectedMs:3600490`, `sameRunnerProcess:true`, `sameConnection:true`, `stopReason:"verified-window"`, `outstanding:[]`.
- Safety/injection flags: `subjectTeleportUsed:false`, `injectedDamage:false`, `assistedScoutUsed:false`, `timeChanges:[]`, `gameplayConsoleCommands:[]`, `spawnPosition:[3,111,42]`, `zoneSource:"fresh privateWorld profile from observed spawn"`.
- Home: claimed true, job done, **143/143 blocks**, respawn true, respawn ack true, bed recorded true, world verified, site base `[59,72,94]`, marker `[57,72,96]`, wood `oak`, survey chosen matches site, dimension overworld; strict static checks (survey/claim/permanent/door/bed/scaffold/respawn flag/ack/bed binding) passed. `home.strict.blockers` contained only `respawn-probe-pending` because the natural-hour scenario deliberately does not run the controlled kill probe; the separate strict A run retains the verified probe evidence.
- Food: harvest observed, replant observed, bake observed; confirmed meals `mutton 15->17`, `apple 17->20`, `apple 16->20`, `bread 19->20` (all with item-count decrease); surplus at end `breadCarried:3` (observer saw 4 wheat plots/4 farmland); `reserveThroughTrip` recorded (`bread:1,totalFood:4,minDuringTrip:0,end:1`).
- Mining: task observed true (`collect raw_iron`, target 3), initial stock zero, measured final stock raw_iron 3, `receiptObserved:true` for `Verified completion: 3/3 raw_iron`, `totalEquivalent:3`, `picked:3`, `converted:0`, `stored:0`, `safeReturn:true` at `returnPosition:[68,72,100]` after the receipt.
- Resume: synthetic owner chat sent, `replies:1`, same task/work identity after chat, `progressAfterChat:true`, `newResultAfterReply:true`; milestone `farm: Verified completion: Harvested 1, replanted 1, baked 0, skipped 0, stored 0` on baseline work `work:farm:1798425266665`.
- Survival: health low `2`, food low `15`, final health/food `20/20`; **1 natural death** (zombie encounter in the mine, no injected damage), `deaths:1`, `deathsRecovered:0` (grave recovery attempts logged `path noPath`/`path timeout`), mission nevertheless resumed after respawn and completed 3/3 raw iron plus the farm cycle; `warpReasons:[]`, `failedPaths:49`, `noProgressMs:25493`, `longestNoProgressMs:25493`, `reportedWaitMs:641750`, `idleWithoutWorkMs:259456`.

### Remaining B/C/D/E verification at the passing revision

- `bash lab/workshop-check --only --work-dispatch` -> exit **0**: `FARM_CHECKPOINT 2 18`, `FARM_DISPATCH_OK 20 8 6`, `WORK_DISPATCH_OK 3`, `GRAVE_RECOVERY_OK 3 7`.
- `bash lab/workshop-check --only --field-smelt` -> exit **0**: `FIELD_PLACED` bench/furnace, `FIELD_SMELT_START`, `FIELD_SMELT_LOADED`, waited while furnace ran, `FIELD_SMELT_DONE iron_ingot 1 left 0`, `FIELD_CRAFT iron_shovel`, `FIELD_SMELT_OK 34 -40`. The synthetic sealed-chamber fixture in `test/workshop-lab.ts` was given a two-step exit stair and matching base/marker (`7e96507`) so the production mine-exit safety proof can verify a real exit without weakening it.
- `bash lab/workshop-check --only --order` -> exit **0**: `ORDER_OK 3/3 raw_iron` (2 iron ores cut, 3 raw iron carried, order complete).
- `bash lab/workshop-check --only --order-bootstrap` -> exit **0**: `ORDER_RETURN_OK`, carried `raw_iron:3`, crafted `stone_pickaxe:1`, wooden pickaxe retained.
- `bash lab/workshop-check --only --mixed-composter` -> exit **0**: `MIXED_COMPOSTER_OK 4,-42,-1 seven wooden slabs consumed`.
- `bash lab/workshop-check --only --planner-recovery` -> exit **0**: `PLANNER_FAILURE transport`, `PLANNER_FAILURE timeout`, `PLANNER_FAILURE malformed`, `PLANNER_COMPLETION_REJECTED_OK`, `PLANNER_RECOVERY_OK 3`, `PLANNER_STALE_HALT_OK`, `PLANNER_RESUME_SCHEDULE_OK`.
- `bash lab/workshop-check --only --house-navigation` -> exit **0**: `OPEN_PASSAGE_OK`, `LADDER_OK` (rerun after sprint/movement changes).
- Second seed: `NATURAL_SCENARIO=survival NATURAL_SITE_ONLY=1 NATURAL_SEED=42 NATURAL_TIMEOUT=420 bash lab/natural-check` -> exit **0**: `NATURAL_SITE_OK`, `NATURAL_RESULT` `stopReason:"verified-site"`, `outstanding:[]`, `connectedSeconds:112`, spawn `[-22,81,-8]`, chosen base `[-78,64,-32]`, marker `[-80,64,-30]`, wood `dark_oak`.
- `LAB_TIMEOUT=300 bash lab/multi-bot-check` -> exit **0**: `MULTIBOT_OK`, 11/11 tasks, 92/92 cells verified, 0 duplicate placements, 0 foreign edits; both live `MULTIBOT_CHEST_FAILPOINT_OBSERVED` deliver and retrieve directions crossed process restart and resumed on the same worker; coordinator failover, knowledge confirm/deplete bounds and single-responder chat handoff also passed.
- `npm run check` passed; `npm test` **681/681** passed (`/tmp/npm-test-final.log`).

### Closure audit against the original reliability plan and mission table

| Plan/milestone item | State at this revision | Evidence / remaining open work |
| --- | --- | --- |
| 0. Baseline and branch | Complete for this pass | Baseline was recorded earlier at `a53c228` then `536c4d9`; branch `feat/reliability-plan`, Node 26.13.1, Java 27.0.1.1, MC 26.1; final typecheck/tests rerun above. |
| A. Strict starter cabin | Complete | Earlier strict seed-1567 run with controlled scaffold restart, 143/143, door/bed/scaffold, respawn ack and controlled respawn probe (`NATURAL_STRICT_OK`) remains valid; B62 independently re-verified the static strict home geometry/door/bed/claim/ledger in a fresh natural hour. |
| B1 separate world rules | Complete | B62 `NATURAL_RESULT` flags and fresh private profile confirm normal difficulty, natural seed 1567, no teleport/stock/time/growth/damage/console commands; second seed 42 site-only passed. |
| B2 ordinary main entry point | Complete | `src/main.ts run survival` with vanilla adapter, homestead mode, chat, deterministic module provider; `sendLive(__state)` observations recorded. |
| B3 uninterrupted hour | **Complete** | B62 `NATURAL_SURVIVAL_OK` with 3600 connected seconds, all acceptance outcomes, natural death/respawn and mission resumption; see fields above. |
| B4 controlled interruptions | Complete for prepared cases; separate natural restart limited | `--work-dispatch` farm restart/iron/gold death recovery exit 0, `--planner-recovery` exit 0, chat reply + same-work progress verified in B62; multi-bot process failures pass. A separate fresh natural survival restart at a durable work checkpoint was not added beyond the assisted `NATURAL_RESTART_AT=scaffold` path and B62's natural death/respawn; record as not exercised rather than claimed. |
| C. Provider outage | Complete | `--planner-recovery` fixture passed at latest revision with transport/timeout/malformed failures, rejected unrelated receipt, stale-plan halt guard, valid resume schedule and goal-specific 3/3 iron receipt; existing `--work-dispatch` unchanged and passed. |
| D1 benchmark gate | Complete from earlier evidence | Typed required-case exit gating and unit tests recorded earlier; `lab/reuse-check` 5/5 required cases passed on Java 26.1. Not rerun after unrelated survival changes; no benchmark code changed in this continuation. |
| D2 CI entry points | Complete locally; remote workflow pending | `.github/workflows/java-labs.yml`, `lab/java-labs-ci` modes and `lab/README.md` are present and syntax-checked earlier; long scenarios were exercised directly (`strict` earlier, B62 survival hour, multi-bot now). No remote self-hosted workflow run has been observed and none is claimed. |
| E1 executor reuse | Complete from earlier evidence | Trace table and shared chest transfer helpers are in this report; solo runner/workshop labs and multi-bot lab pass at latest revision. |
| E2 partial chest recovery | Complete | `lab/multi-bot-check` at latest revision observed live partial delivery and retrieval failpoints, same-worker resume, ledger/stock/hold reconciliation and 0 further changes; focused `team.test.ts` checkpoint regressions pass in 681/681 suite. |
| Mission 1 Survey/resources | Partial; unassisted natural part complete this pass | Natural seed-1567 site verified in hour, second seed 42 site-only passed; Amata-compatible live onboarding/travel fixture remains open. |
| Mission 2 Original design | Partial | Generated styles/preview/blueprint and earlier prepared-material cottage verification remain; full natural-resource blueprint continuation not rerun in this pass. |
| Mission 3 Construction/access | Partial | Starter cabin strictly verified including restart and B62 fresh natural hour; full permanent non-starter house from gathered natural materials remains open. |
| Mission 4 Attention/movement/defense/chat | Partial | Natural death/respawn, chat reply and same-task progress, sprint travel, night shelter, and station/guard/reflex fixtures exist; complete ranged/creeper/water interruption latency metrics and model-backed chat remain open. |
| Mission 5 Item/death recovery | Partial | Natural death recovery resumed mission and work-dispatch grave assertions passed; live water-death/moving-drop/full-inventory scenarios remain open; B62 grave recovery itself hit path failures (`deathsRecovered:0`). |
| Mission 6 Crafting/acquisition | Partial | `--order`, `--order-bootstrap`, `--field-smelt`, `--mixed-composter`, and earlier `station-check` pass; arbitrary multistage owner-requested item from a real provider remains open. |
| Mission 7 Renewable farms | Partial | Natural wheat harvest/replant/bake/consume cycle verified in B62; unaccelerated second food source and sapling/wood replenishment live cycle remain open. |
| Mission 8 Multi-bot | Partial | Latest `MULTIBOT_OK` verifies shared build, chest handoff/checkpoint recovery, failover, knowledge/chat; direct member-to-member drops/trades, atomic exchange/loan, model-backed chat and legacy migration remain open. |

These were the implementation run conclusions. The independent review below checks the integrated `main` revision and records additional gaps.

## Independent reliability review — 2026-12-28

Reviewed `main` at `7604434` against the original reliability plan from `a53c228`. The implementation is integrated into `main`. The strict cabin, survival hour, planner recovery, lab entry points and chest restart work have recorded evidence. Full acceptance remains partial because a separate fresh-world restart is missing and receipt checks still accept some partial or different objectives.

| Plan criterion | Evidence and scope |
| --- | --- |
| 0. Baseline | `npm run check` and all **681/681** tests passed in this review on Node 26.13.1. The initial restricted run failed three child-process tests. The same suite passed with process permissions. The [hosted check for `7604434`](https://github.com/OlegWisem/craftmind/actions/runs/52218646677) also passed. |
| A. Assisted strict cabin | Inspected the original `NATURAL_RESULT`, exit status 0 and `NATURAL_STRICT_OK`. The seed-1567 Java 26.1 run stopped for `strict-complete` with no outstanding criteria. Restart began at 35/143 with a recorded scaffold and continued on the same site and plan. The observer verified 143/143 permanent cells, door, bed, scaffold cleanup and respawn near the bed in the controlled probe. This run predates the final survival fixes. |
| B1–B3. Fresh natural play | Inspected B62's `NATURAL_RESULT`, exit status 0 and `NATURAL_SURVIVAL_OK`. Java 26.1, seed 1567, normal difficulty, deterministic module provider, 3,600.490 connected seconds in the same runner process and connection. The subject used natural spawn and had no gameplay teleport, stocked supplies or injected damage. The lab confirmed the 143/143 cabin, bed binding, wheat harvest/replant/bake, four measured meals, three extra raw iron and return to the home area. A separate seed-42 `NATURAL_SITE_OK` log confirms initial site survey and claim. |
| B4. Interruptions | The prepared `--work-dispatch` fixture proves a farm checkpoint restart, exact pantry and bread counts, a quantified order and controlled gear recovery. B62 recorded one chat reply and a later verified farm receipt. The harness can accept a receipt from a different pass with the same action name, so it does not conclusively prove same-pass resumption. A separate fresh-world process restart at a durable work checkpoint is missing. |
| C. Provider recovery | The real-client `--planner-recovery` fixture recorded continuing work through transport/timeout/invalid-plan responses, rejected the unrelated completion claim, fenced a late response after halt, and accepted a valid plan after recovery. The Russian three-iron completion and both original tower false-positive examples have regressions. General goal evidence remains incomplete, as detailed below. |
| D. Repeatable lab gate | The required classification uses five CraftMind cases and fails for missing/failed required results. The saved benchmark summary shows 5/5 required cases, one upstream timeout and an optional skip. Shell and workflow syntax passed review. GitHub lists no run of the manual `Java labs` workflow. |
| E. Executor reuse and chest recovery | Reviewed the shared item/capacity/delta code and the task checkpoint transitions. The `MULTIBOT_OK` log shows three agents completing 11 tasks and 92 strict cells with zero duplicates or foreign edits. Both transfer directions restarted the original worker after moving one unit and verified exactly two remaining. Unit tests cover retained holds and suppression of retries for mismatched checkpoint deltas. |

The current regressions also confirm that colored wool cannot satisfy an explicit `white_wool` request and that a chest delta mismatch keeps its reservation without automatically issuing another ticket. The survival tests require a food-item decrease with a confirmed hunger increase, which excludes bread crafting as meal evidence.

B62 had one natural death and **zero recovered graves**. The mission resumed and finished the mining and farm outcomes after respawn. The recorded food reserve reached zero during the trip and ended at one, with three bread carried at the end of the run. The separate assisted probe supplies the controlled respawn evidence. The vanilla lab fixtures establish game behavior with a deterministic provider. Real-provider planning and Amata-compatible onboarding remain open.

### Reproduced acceptance gaps

- `completionEvidence` can approve a compound goal from one inventory line. With goal `Gather 32 oak logs and make a chest`, a completion choice citing 32 `oak_log` returns `confirmed: true` when the inventory has 32 logs and zero chests. For `Explore a cave`, a same-goal survey receipt `Verified completion: Explored nearby forest` also returns true. A generic `build` receipt of `143/143 blocks` can satisfy a stone watchtower goal without identifying the project. The exact local `добудь 3 железной руды` goal correctly accepts its `3/3 raw_iron` receipt. The remaining cases need proofs tied to the requested outcomes.
- `evaluatePostReplyProgress` accepts a result from another farm pass. Use a baseline with `workAction: "farm"`, `workStartedAt: 1` and an empty history key. Use a sample with the same goal, `work.startedAt: 2` and a new `farm` receipt `Verified completion: Harvested 1, replanted 1, baked 0`. The function returns `sameIdentity: true` and `newResult: true`; the receipt has no work ID. Keep the observed post-chat receipt and treat exact work identity as open.

These reproducers use synthetic inputs. They are tracked in the [remaining mission](mission.md). The original reliability and reuse plans are available in Git history, and the measured comparisons remain in the [reuse report](reuse-comparison.md).

### Java lab reruns at `7604434`

The review used Java 27.0.1.1 and the local Minecraft Java 26.1 distribution. The runner was allowed to bind loopback after the restricted sandbox rejected Netty's socket creation. `bash lab/java-labs-ci short` passed 5/5 cases. House navigation verified open passage and ladder travel. Work dispatch verified farm restart, 20 replanted plots, 8 bread carried, 6 in the pantry, the three-iron order and controlled gear recovery. Assisted smoke claimed its site and reached 3/143 verified cabin cells after 296 seconds of a 300-second budget. The full strict-cabin and survival-hour results above come from their original logs.

The planner recovery case exited 0 after the three injected provider failures, stale-halt rejection and successful rescheduling. The required benchmark passed 5/5 CraftMind cases. All four active upstream comparisons passed on this rerun and optional Baritone was skipped. The prior upstream timeout remains recorded above. A second `npm run check` and `npm test` run after the skill guide updates passed with **681/681** tests.

`bash lab/java-labs-ci team` passed 1/1 with `MULTIBOT_OK`. The rerun verified 11/11 tasks, 92/92 permanent cells, zero duplicate placements or foreign edits, worker and coordinator failover, both partial chest restarts, depleted-fact filtering and single-responder chat handoff. The final chest and shared ledger were empty, and the recipient had exactly three dirt.

## Mission completion pass — 2026-12-28 (goal evidence, restart, recovery, threats)

Branch: `feat/goal-evidence-restart` from `main` at `bcdd725`. The worktree was clean at start; personal profiles and running bots were not touched. Toolchain: Node.js `v26.13.1`, OpenJDK `27.0.1.1`, Minecraft Java 26.1 from the authorized local distribution. All worlds and profiles below were disposable `/tmp` laboratories with deterministic module providers.

### Mission 1 — completion and post-chat evidence

Commit `fa0e9c9` binds goal completion to structured criteria and operation identities:

- `src/completion.ts` parses compound orders into separate requirements (`Gather 32 oak logs and make a chest` and `Собери 32 дубовых бревна и сделай сундук` require both the logs and the chest), match construction receipts only to a verified `plan`/`project` identity whose text matches the requested goal, and match discovery receipts to the requested site/discovery subject (`Explore a cave` rejects `Explored nearby forest` and accepts a cave receipt). Structured durable receipts survive trailing provider failure notes; old unstructured receipts followed by stale evidence still fail. `src/runner.ts` records `operationId`/`taskId` on completed work/tasks and structured `project` identity for construction, so model-led goals, recognized Russian item orders and recovery review between execution and completion share the same evidence.
- `test/completion.test.ts`: 13/13 passed, including explicit regressions for the report's logs-only compound false positive, forest-vs-cave survey, generic 143/143 block count and finished hut vs watchtower, durable structured receipt after provider failure, exact `добудь 3 железной руды`, and previous-goal rejection.
- `test/natural-survival-evidence.ts`: post-chat progress now requires either an increase under the same task/work identity or a durable completion receipt carrying that identity (`operationId`/`taskId`). `test/natural-survival-evidence.test.ts` passes 5 regressions: a new farm pass with the same action name (startedAt 2 vs 1), a receipt with the wrong operation ID, and a durable receipt carrying the old operation ID (accepted).
- Ordinary runner fixture `LAB_TIMEOUT=260 bash lab/workshop-check --only --goal-evidence` exited **0** with `GOAL_EVIDENCE_ORDER_OK 3 task:1798452473996`, `GOAL_EVIDENCE_REJECTED_OK`, `GOAL_EVIDENCE_OPERATION_OK task:1798452495694`, `GOAL_EVIDENCE_RECOVERY_OK 32 1`, `GOAL_EVIDENCE_OK`. It runs the exact Russian `добудь 3 железной руды` order through the runner (local plan, 3 raw iron, structured task receipt), then a model-led `Gather 32 oak logs and make a chest` goal that rejects a logs-only completion while no chest exists, executes the chest craft operation with durable task identity, injects a provider outage during completion review while retaining the goal/inventory, and accepts completion only after recovery.
- `npm run check` passed; full suite at this commit **686/686** passed in 66.4s. Existing planner-recovery fixture remains in the short Java lab suite.

### Mission 2 — fresh-world restart and recovery

Commits `3d071d4`, `4b9173d`, `7b7099d` add the separate restart and interruption evidence.

**Normal-difficulty fresh-world restart** (`test/natural-restart.ts`, selector `NATURAL_SCENARIO=restart`):

Command:
```sh
NATURAL_SCENARIO=restart NATURAL_TIMEOUT=1800 bash lab/natural-check
```
Observed log `/tmp/natural-restart-run.log`, exit code **0**, `NATURAL_RESTART_OK`:

- Fresh seed-1567 normal-generation, normal-difficulty Java 26.1 world; no assisted scout, subject teleport, stocked inventory, time change or injected damage. Ordinary runner (`src/main.ts run restart`) surveyed/claimed site base `[69,72,94]`, marker `[67,72,96]`, oak, plan `5x7 stepped`.
- Durable building checkpoint recorded at `progressBefore:35` of `143` blocks, remaining `108`, scaffold ledger `1`, independent observer verified `35` permanent placements (`NATURAL_RESTART_CHECKPOINT`).
- Old runner PID `403469` stopped with SIGTERM and its PID/control files closed; the same temporary profile and world started as PID `406508`. After reconnect `sameGoal:true`, `sameSite:true`, `samePlan:true`, `sameCheckpoint:true`, independent observer still saw all `35` prior placements with `lostPlacements:[]`, and scaffold ledger had resumed (`scaffoldAfter:2`).
- New measurable result after reconnect: `NATURAL_RESTART_RESUMED` `progressBefore:35`, `progressAfter:54`, remaining `89`, observer verified `54` placements, runner emitted a new `HOME_PROGRESS 54/143` receipt. All criteria passed (`stopReason:"restart-verified"`, `outstanding:[]`, elapsed 410s). This scenario is separate from the uninterrupted-hour survival run and is exposed as `natural-restart` in `lab/java-labs-ci long`.

**Moving water drops, partial pickup and expiry** (`test/water-recovery-lab.ts`, `--water-recovery`):

Command `LAB_TIMEOUT=240 bash lab/workshop-check --only --water-recovery`, exit code **0**, `WATER_RECOVERY_OK`:

- Production `collectWaterDrops` with a real Mineflayer client recovered a diamond stack of 2 while a fixture nudged the real item entity through pool positions (`moves:8`, strategy `wade`, `WATER_RECOVERY_MOVING_OK`, accounting initial 2/recovered 2/missing 0/expired 0).
- Limited inventory partial pickup (35 full stone stacks plus a 60/64 diamond stack): drop of 10 diamonds recovered 4, `missing:6`, `expired:0`, `partial:true`; after freeing slots the remaining 6 were recovered (`WATER_RECOVERY_REMAINDER_OK`, initial 6/recovered 6). An `Age:5985s` iron-ingot drop expired before reach (`WATER_RECOVERY_EXPIRED_OK`, initial 5/recovered 0/missing 0/expired 5).
- Runner death in a water pool with the mining task active recovered drops through the enhanced `HomesteadBot.collectDropsNear` water fallback (including `WATER_DROPS` accounting and manual shallow-water movement when pathfinder rejects a wade waypoint). `WATER_RECOVERY_DEATH_OK` shows the same task id `1798454808353`, before progress `0/2 raw_iron`, recovered `iron_ingot:2`, inventory restored (`diamond:5`, `iron_ingot:2`, pickaxe/bread/torch). Original work resumed and completed with the same task identity: `WATER_RECOVERY_RESUME_OK task:1798454808353`, `2/2 raw_iron`, diamonds 5 and iron 2 retained.
- Accounting regression added to `test/water-pickup.test.ts`; focused water/skill tests pass.

**Bounded natural-hour mine recovery failure** (`test/mine-recovery-lab.ts`, `--mine-recovery`):

Command `LAB_TIMEOUT=200 bash lab/workshop-check --only --mine-recovery`, exit code **0**:

- `MINE_RECOVERY_FAILURE_OK {"failures":["path noPath"],"recovered":0,"missingObserved":{"diamond":6,"iron_ingot":3},"attempts":1,"retryAt":...,"work":"farm"}`: a sealed bedrock chamber death retained the bounded retry record and `path noPath` recovery failure, with the carried diamonds/iron still absent after respawn.
- The runner did not stay blocked on the unreachable grave; it resumed useful work from the durable farm checkpoint and emitted `MINE_RECOVERY_RESUME_OK` with `operationId:"work:farm:1798455292786"` and `complete: Harvested 20, replanted 20, baked 6, skipped 0, stored 0`, health 20.

**Focused threat interruptions during work** (`test/threat-interruption-lab.ts`, `--threat-interruptions`):

Command `LAB_TIMEOUT=220 bash lab/workshop-check --only --threat-interruptions`, exit code **0**, `THREAT_INTERRUPTIONS_OK`:

- Ranged skeleton during real block digging: reaction `303ms`, resume `3064ms` (`THREAT_RANGED_OK`).
- Creeper during real block digging: reaction `371ms`, resume `2932ms` (`THREAT_CREEPER_OK`).
- Drowning/water emergency during real block digging (oxygen 3, health 20): reaction `12516ms`, resume `1054ms` (`THREAT_WATER_OK`).
- Observed `failedRoutes:[]`, `warpReasons:[]`; all three used the production guard/reflex path with a real Minecraft client and completed work with a verified cobblestone inventory delta.

The existing B62 survival run already recorded the food reserve through the next mining expedition (`reserveThroughTrip: bread:1,totalFood:4,minDuringTrip:0,end:1`) and remains the food-reserve evidence. `lab/java-labs-ci short` now includes `--goal-evidence`, `--water-recovery`, `--mine-recovery` and `--threat-interruptions`; `lab/README.md` documents the new modes and the separate restart command.

## Mission completion pass — 2026-12-28 (natural house, renewable supplies, team exchange)

Branch `feat/goal-evidence-restart` continued from `f1d346b`. Worktree started clean; personal profiles, credentials and running bots were not touched. Toolchain: Node.js `v26.13.1`, OpenJDK `27.0.1.1`, Minecraft Java 26.1 from the authorized local distribution. All worlds and profiles below were disposable `/tmp` laboratories driven by deterministic module/fixture providers unless explicitly noted.

### Mission 3 — permanent house from natural supplies

Commits `3122da4` (procurement and exact drop recovery) and `911b57e` (safety-reflex interruption handling), with fixture wiring in `ed13003`:

- `src/workshop.ts` now procures a planned house's raw bill from the authorized world: reviewed forest logs, exposed quarry cobblestone/coal and sand, plus charcoal fallback when an accessible furnace and carried log exist and no coal remains. Chest deposits and withdrawals compare both chest and open-window carried counts, so a stored load or reconnect cannot be mistaken for a failed transfer. Canopy log drops wait for gravity, search item entities by dropped item identity, walk to their actual ground column and require the full harvested count; a slice deadline no longer skips pickup. Exhausted timber falls back to other missing raw stock instead of hiding cobblestone needs. Transient safety-guard pauses and externally consumed pending stock are reconciled without losing the build journal; while controlled house work holds a material, the fall-clutch reflex keeps fall controls but does not place a disposable block (`allowBlockClutch` option in `src/reflex.ts`/`src/defense.ts`), preventing held-item changes or stray blocks inside the structure.
- `test/house-design.test.ts` covers absent preferred timber substitution/refusal and full-inventory stack/room decisions. `test/house-access.test.ts` covers occupied feet/head and hazardous-ground stand refusal. `test/house-build.test.ts` covers interrupted placement with externally consumed stock reconciliation. `test/reflex.test.ts` covers disabling fall-clutch placement while preserving stop controls.
- `test/workshop-lab.ts --timber` was strengthened to four five-log canopy trees and exact collection of all twenty logs (80 wood units). Command `LAB_PORT=25680 LAB_TIMEOUT=180 bash lab/workshop-check --only --timber` exited **0** (`TIMBER_OK [["oak_log",19],["oak_planks",4]]`, log `/tmp/timber-final2.log`).

Fresh-world house command:
```sh
NATURAL_HOUSE_TIMEOUT=3000 LAB_TIMEOUT=3300 bash lab/workshop-check --only --natural-house
```
Observed `/tmp/natural-house-final.log`, exit code **0**, `NATURAL_HOUSE_OK`:

- Survey, design and preview offered 2 owner-preferred options and selected an original 7x9 oak `cottage` (336 cells; raw bill `cobblestone:170`, `oak_log:99`, `coal:1`; accent none). The fixture verified preview PNGs/layers, schedule JSON and strict world matching after building at origin `[-18,-60,-12]`, rotation 180.
- Controlled client interruption at `72/336` placements with empty temporary ledger; reconnect kept the same plan/site/journal and resumed to `120/336` (`NATURAL_HOUSE_INTERRUPT`, `NATURAL_HOUSE_RESUMED {"before":72,"after":120,"samePlan":true,"temporary":0}`).
- Final strict result: `cells:336`, `matching:336`, `temporary:0`, journal verified `336`, pending `undefined`, missing/conflicts/mismatched all 0, elapsed `2468s`. Procurement observed `cut oak_log`, 20 `TREE_DONE` records across the 24-tree resource field (four extra trees were available as natural margin), cobblestone collections of 4–17 blocks (including sixteen-block batches), crafted planks/slabs/stairs/fences/doors/chests/barrels/crafting table and stored-item withdrawals. No `TREE_FAILED` or `TREE_DROP_LOST` occurred. The run also survived repeated `safe_block` edge guard interruptions (23 logged threat notices) without aborting or corrupting placement.
- Deterministic tests exercised absent preferred timber, obstructed stands and inventory pressure; no separate multi-hour human-style stress fixture for those three cases was run beyond the focused unit regressions and the live build's own inventory/safety pressure.

### Mission 4 — broader acquisition and renewable supplies

**Renewable cycle** (commit `21c9d7c`, `test/renewable-lab.ts`, `src/survival.ts` unplanted diagnostic):

Command `LAB_PORT=25680 LAB_TIMEOUT=120 bash lab/workshop-check --only --renewable-cycle`, exit code **0**, log `/tmp/renewable.log`:

- Carrots on hydrated farmland (`moisture=7`) were harvested and replanted: `RENEWABLE_CARROT_FIRST_OK {"harvested":4,"replanted":4,"skipped":0,"deltas":{"carrot":11},"reserve":13}`.
- Random-tick regrowth was bounded with `gamerule random_tick_speed 1000` and `tick unfreeze` in open noon light on grass/sky-exposed plots; no bonemeal or growth command was used. A summoned creeper interrupted the second pass: `RENEWABLE_CARROT_SECOND_OK {"growthMs":12252,"reactionMs":152,"resumeMs":7939,"retriedAfterThreat":true,"harvested":3,"replanted":4,"reserve":22,"skipped":3,...}`. The bot remained on the dry plot stand between harvests.
- Oak sapling planted with retained reserve grew by natural random ticks in `4222ms`, yielded 2 real oak logs, and was replanted with reserve 1 (`RENEWABLE_TIMBER_OK`). Depleted sapling reserve and blocked/obstructed plot errors were asserted without consuming retained saplings. Final marker `RENEWABLE_CYCLE_OK {"food":"carrot","secondHarvest":true,"threatHandled":true,"timberSaplingReplanted":true}`.

**Amata onboarding and random travel** (commit `81917ca`, `test/amata-fixture.test.ts`):

- Disposable in-process Amata-compatible fixture passed within the final suite: register code sequence (4 distinct icons), login reuse of saved sequence on reconnect, rejection of unconfirmed random travel, confirmed `/rtp` transition (>64 blocks), and `shouldStartRandomTravel` skipping random travel when a saved landing zone or an established home exists. Unit tests ran as part of `npm test` (694/694); no live external Amata server was claimed.

**Real-provider owner order (open blocker):** no authorized model/provider endpoint, model identifier, or credential environment variable was configured in this session (only unrelated environment variables were present; personal `profiles/` state and credentials were left untouched and `opencode` CLI was not used as a test provider). The real-provider multi-stage owner order was therefore not attempted; its prerequisite is an authorized provider configuration/credential supplied by the owner. No coverage by recipe type/version is claimed beyond local deterministic station/field-smelt/order fixtures.

### Mission 5 — live team verification

**Direct member exchange fixture** (commit `2b7b6f0`, wired by `ed13003`, `test/team-exchange-lab.ts`):

Command `LAB_PORT=25680 LAB_TIMEOUT=180 bash lab/workshop-check --only --team-exchange`, exit code **0**, log `/tmp/team-exchange2.log`, `TEAM_EXCHANGE_OK`:

- Accepted exchange offer `exchange-live` owned by `LabBeta`; competing acceptance by `LabRival` rejected (`offer already accepted`).
- Destination inventory began completely full (`capacity 0` for planks); a zero-movement retryable failure (`destination inventory full`) kept the same transfer intent open. Clearing one dirt stack raised capacity to 64, then both real Minecraft clients physically tossed and picked up their legs (`oak_planks 2` Alpha→Beta, `cobblestone 1` Beta→Alpha).
- After physical movement, the team was halted to quarantine both open transfers and the provider client was disconnected and reconnected with the same username/inventory. A restarted `TeamBoard` connection saw both transfers `review`; a mismatched receipt delta was rejected before settlement; exact physical before/after receipts reconciled both as `confirmed` (`planks` 2, `cobble` 1). Server authoritative entity data agreed: `LabAlpha {oak_planks:0, cobblestone:1}`, `LabBeta {oak_planks:2, cobblestone:0}`; shared stock ledger remained untouched because both endpoints were members.
- The exchange used existing transfer intents and receipts in two legs (not a new single-transaction exchange or loan-repayment API). Atomic exchange/loan repayment remains unimplemented, and no claim of atomicity is made.

**Existing team regressions and remaining blockers:** `docs/multi-bot.md` and `lab/README.md` document the new fixture; `lab/java-labs-ci team` now runs it after `lab/multi-bot-check`. Existing unit regressions for offers/loans/exchanges, competing stock claims, transfer expiry/reconciliation, concurrent chat arbitration, stale reply tokens, expiry and handoff pass in the final suite. Live model-backed team replies and a team-level provider-failure recovery case were not rerun because the same authorized real-provider prerequisite is missing; the existing live multi-bot fixture uses deterministic reply text and its earlier chest/worker-death failover evidence remains the baseline. Legacy village migration remains conditional on a supported state format and was not implemented.

### Final verification

`npm run check` passed. `npm test` passed **694/694** in 74.0s (log `/tmp/npm-test-final5.log`), including the new house-build stock-reconciliation and reflex-clutch regressions. Java lab selectors were syntax-checked (`bash -n lab/workshop-check lab/java-labs-ci lab/multi-bot-check`).

- `bash lab/java-labs-ci short` at revision `7f8e963` exited **0**, `passed:10`, `failed:0` (log `/tmp/java-short-final2.log`, Minecraft 26.1, Java 27.0.1.1, Node v26.13.1). All ten cases passed: house-navigation, work-dispatch, goal-evidence, water-recovery, mine-recovery, threat-interruptions, renewable-cycle, natural-smoke (`elapsedSeconds:248`, `stopReason:"smoke-progress"`, claimed site and 2/143 progress), planner-recovery and owned-benchmark. In owned-benchmark every required CraftMind case passed; the optional upstream comparison `collectblock.logs.tall` timed out after 11.1s (as before, the case remains classified by its required cases). The first short attempt exposed two fixture-flakiness issues rather than production regressions: water-recovery passed standalone (`/tmp/water-rerun-short.log`, `WATER_RECOVERY_OK`), and threat-interruptions after skeleton knockback now walks to the dropped cobblestone before pickup (commit `7f8e963`, `/tmp/threat-rerun-short2.log`, `THREAT_INTERRUPTIONS_OK`: ranged reaction 279ms/resume 3097ms, creeper 248ms/3382ms, water 12535ms/1421ms, `failedRoutes:[]`, `warpReasons:[]`). The full short rerun then passed 10/10.
- `bash lab/java-labs-ci team` at revision `7f8e963` exited **0**, `passed:2`, `failed:0` (log `/tmp/java-team-final.log`): `team-failover` `lab/multi-bot-check` produced `MULTIBOT_OK` with 11/11 tasks, 92/92 cells, 0 duplicate placements, 0 foreign edits, coordinator failover, both chest partial restarts, knowledge depletion and single-responder chat handoff; `team-exchange` produced `TEAM_EXCHANGE_OK` with the same capacity/competing-claim/reconnect exact-settlement results recorded above.

No remote/manual Java workflow run was claimed. Unresolved items are the real-provider multi-stage owner order, provider-backed team replies/recovery, atomic exchange/loan repayment if added, and the optional legacy village migration case.
