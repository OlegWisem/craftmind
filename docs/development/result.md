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
| 0. Repository audit and baseline | Partial. Dependency install, type check, unit suite, contributor diff review, normal runner and lab exercises performed. | Complete a source-wide operation and concurrency audit and register every finding with its reproduction. |
| 1. Survey and resources | Partial. `survey.ts`, `site-routes.ts`, `survey-store.ts` and the normal homestead path now survey and persist site/resource evidence. The fixture chose reachable birch and excluded an inaccessible acacia resource and unavailable sand. Natural terrain exposed startup and forest-access defects that were addressed in the integration. A restarted profile progressed on its saved claimed site. | Implement/configure verified random travel in the Amata-compatible adapter. Verify established-home restart and additional terrain/resource cases. Keep unknown route evidence distinct from confirmed supplies throughout planning. |
| 2. Original design | Substantial. Three generated styles, research guidance, two synthetic example renders, material and geometry checks, rotated layouts, model option selection and preview files. A generated cottage was built and strictly checked in a local survival fixture. | Verify model-driven selection of an actual preview and the complete natural-world survey-to-built-house pipeline. |
| 3. Construction sequence and access | Partial. Phase schedule, stand simulation, ground preparation, temporary platforms, strict verification and journal handling. Full prepared-material cottage completion recorded below. Regression tests cover interrupted permanent and temporary placements. | Exercise the full interruption matrix in real gameplay, including scaffold removal, inventory pressure, dynamic obstructions and recovery after process restart. Complete gathering and construction from natural survival resources. |
| 4. Attention, movement, defense and chat | Partial. Contributor added chat-origin validation, reply-window and guard-close fixes. Navigation mechanics now have a real Java fixture. | Integrate the common supervisor across all operations, centralize warp decisions and run the complete combat/chat/interrupt matrix with latency and warp metrics. |
| 5. Item and death recovery | Partial. Improved low-pocket item pickup and durable death record. | Confirm exact recovered and missing quantities for loose death drops, including moving water drops and full inventory. The vanilla runner currently reports recovery after calling `collectDropsNear`. Its outcome needs verified item accounting. |
| 6. General crafting and resource acquisition | Partial. Existing production recipes and registry validation, ore/progression fixtures and house supply planning are available. | The task schema still uses a resource enumeration in `brain.ts`. General registry recipe planning, resource missions beyond that list, the per-station recipe coverage report and the complete realistic expedition are outstanding. |
| 7. Renewable farms | Partial. Existing wheat, irrigation, hunting and food policies are usable through the workshop. | Demonstrate a sustainable second renewable food source, timber replant/harvest cycle, other family coverage and the unaccelerated food/resource cycle in a longer natural-world run. |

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
