# Development mission integration review — 2026-12-23

## Status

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
- A sustained renewable farm/food cycle was not reached in this run; food came from gathered/hunted natural items. The full unaccelerated completion and food-cycle acceptance item therefore remains open and is recorded in `mission.md`.

The bounded smoke (`NATURAL_TIMEOUT=300 bash lab/natural-check`) passes (`NATURAL_OK`, 2/143 starter-cabin blocks immediately after survey/claim under the fast-exit target) and remains only a quick scout/site/claim/starter-progress check, not a completion claim.

## Reliability implementation pass — 2026-12-26

### Step 0 — Baseline

- Branch: `feat/reliability-plan` created from `a53c228` (`main`).
- Initial worktree preserved `docs/development/reliability-plan.md` (untracked) and the mission link change in `docs/development/mission.md`; both are included with this baseline record.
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
