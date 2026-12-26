# CraftMind reliability implementation plan

This is the next implementation pass for the [development mission](mission.md). The starting point is `a53c228`. The review reran type checking and all 615 tests, then ran `lab/reuse-check` on Minecraft Java 26.1. All five CraftMind cases passed. The paired comparison reported eight successes and one upstream timeout. The remainder of the evidence is in [result.md](result.md).

The deliverable is a feature branch with independently reviewed commits, working local reproductions, and a results report. The first outcome is a strictly verified starter cabin. The second is sustained solo survival through the ordinary profile runner. The third is a repeatable check for the common failures observed while getting there.

## Paste into OpenCode

```text
Work in this CraftMind checkout. Read AGENTS.md and docs/development/reliability-plan.md first. Execute the plan in order. Start with Step 0, then A1. Create a feature branch, reproduce the two natural-lab bugs, fix the harness, add the regression checks and run the strict seed-1567 scenario. Continue through the remaining steps using their stated acceptance criteria and existing executors. Ship code and local commits, and record actual evidence in docs/development/result.md after each step. If an environment dependency blocks a live check, record the command, error and remaining criterion, then continue with independent work. Use only disposable local profiles and worlds. Keep personal profiles, credentials and running bots out of this work. Push only if I explicitly ask.
```

## Order of work

| Step | First action | Gate for the next dependent step |
| --- | --- | --- |
| 0. Baseline | Check the branch, toolchain and lab prerequisites | Current revision and available evidence recorded |
| A. Strict starter cabin | Correct the natural lab's stop condition and timeout handling | A real strict run reaches the cabin, door, bed, respawn and scaffold criteria |
| B. Solo survival | Add a separate normal-difficulty hour mode | Verified hour and separate restart scenario, or a reproduced gameplay blocker with a focused regression |
| C. Provider failure | Extend the normal runner fixture with a controlled failing provider | Existing work survives the outage, and a current valid plan resumes |
| D. Regression checks | Make CraftMind's comparison failures fail the benchmark | Repeatable short gate and a runnable long workflow where Java is provisioned |
| E. Shared executors and chest recovery | Trace one duplicated operation and instrument one chest handoff | No duplicate physical movement or ledger posting after a proven interruption |

A1 and D1 are independent. C can use the prepared workshop fixture while A or B is blocked by natural gameplay. D2 can be prepared from the short labs once their exit contracts are stable. Do the scoped executor cleanup and team work after the solo path has evidence. If B is blocked by an unavailable environment, independent team tests may still run and should be reported at their actual evidence level.

## 0. Baseline and working branch

1. Read [AGENTS.md](../../AGENTS.md), the [mission](mission.md), the current [result](result.md), and the sections of [field notes](field-notes.md) and [research](research.md) relevant to the next step. Use this plan for implementation order. Use the mission for the full acceptance criteria.
2. Record `git status --short --branch`, `git rev-parse --short HEAD`, `node --version` and `java -version`. Start a new feature branch from the current revision, or continue an existing branch for this plan. Preserve local changes from other work.
3. Use Node 26 and the locked dependencies. Run `npm ci` if dependencies are missing or stale, then `npm run check` and `npm test`. Record the observed count. The baseline count of 615 is a reference. Distinguish a child-process permission failure from a failing assertion by reproducing the affected case.
4. Check whether the operator-provided `state/server/server.jar`, `versions/`, `libraries/`, accepted `eula.txt` and `server.properties` are available as described in [lab/README.md](../../lab/README.md). Check that Java and an isolated loopback listener can run. Reuse an authorized installation even if these paths are symlinks. Keep mutable world and profile state in the fixture's temporary directory.
5. Append a compact implementation section to [result.md](result.md). Record the baseline, the next task and any pre-existing blocker. After each verified step record the exact revision, command, scenario conditions, exit code, observed evidence and unresolved criterion. Commit related code and evidence together. Stage only owned files and run `git diff --check` before each commit.

Use the existing profile runner, leases, work and game-state journals. Preserve existing CLI names and default lab behavior unless a step explicitly changes it. Running an existing lab with a prepared world is valid evidence for its mechanics. The normal-world hour is separate evidence. Report synthetic profiles, counts and reasons in aggregate. Keep credentials, raw conversations, worlds, traces and runtime state outside commits.

## A. Finish and verify the starter cabin

### A1. Make the natural lab stop for the right reason

**Edit first.** [lab/natural-check](../../lab/natural-check) and [test/natural-world-lab.ts](../../test/natural-world-lab.ts). Production homestead code is outside this first fix. The review found that the saved 1,200-second-budget run stopped roughly 14½ minutes after the player joined. Its last home state was `running` at `143/143` with `respawn: false`. Use the old loop predicate to reproduce the early stop with synthetic state before spending time on another long run.

- In the TypeScript polling loop, separate the smoke and strict exit decisions. Smoke requires a persisted chosen site and confirmed claim with progress at or above the requested threshold. Strict requires those conditions, a finished job and completion evidence from A2. A running job at `143/143` must stay in the loop. A finished job below the requested threshold also stays unaccepted. Treat `blocked`, early runner exit by code or signal, and expiry as explicit terminal reasons. Keep final assertions as a second check.
- In the shell launcher, assign the timeout default before the arithmetic that uses it. With `set -u`, the current command-local assignment does not supply the value to the shell's expansion of the outer timeout. Validate positive integral timeout values, pass the same budget to the child, and retain separate grace for fixture teardown. Bound Java shutdown and collect the child before releasing the lab lock.
- Test the decision with a small deterministic helper in the existing test style, or a scripted fixture that runs the actual decision. Exercise `claimed + 143/143 + running`, finished below the threshold, finished with unfinished evidence, accepted finish, unclaimed site and deadline failure. Reproduce the shell expansion failure before fixing it and exercise both an unset timeout and an explicit timeout after the fix.
- Emit one final `NATURAL_RESULT` with scenario, budget, elapsed time, stop reason, current phase and outstanding criteria. Keep `NATURAL_OK` for the successful smoke path. Use a distinct strict marker such as `NATURAL_STRICT_OK` only after A2 passes. Close the child and observer in failure as well as success.

| Observed state | Smoke outcome | Strict outcome |
| --- | --- | --- |
| Claimed, target reached, job still running | Accept initial progress | Keep observing |
| Claimed, target reached, done, but door, bed, respawn or cleanup still unverified | Accept initial progress | Keep observing or report the concrete strict blocker |
| Claim missing or threshold not reached | Keep observing | Keep observing |
| Claimed, target reached, done, with every strict observation | Accept initial progress | Accept completion |
| Deadline, terminal block or child exit before acceptance | Fail with its reason | Fail with its reason |

### A2. Use world evidence in strict mode

The starter cabin uses `house()`, `stairs()` and `diff()` in [src/world.ts](../../src/world.ts), `Home.job` in [src/homestead.ts](../../src/homestead.ts), and the build branch of `Skills.step()` in [src/skills.ts](../../src/skills.ts). Import that geometry into the lab. Read `job.base`, `job.plan` and the timber flag from the saved home so the observer derives the actual plan. The door is a separate finalization step. The advanced blueprint path already has `verifyHouse()` in [src/house-build.ts](../../src/house-build.ts).

| Criterion | How to check it |
| --- | --- |
| Survey and claim | Confirm the saved chosen site, route evidence and a matching claimed home in the active dimension. Missing survey evidence is a specific failure. |
| Permanent blocks | Use a read-only Mineflayer observer in the isolated lab to load and inspect each planned cell against the generated cabin. Count missing, mismatched and unloaded separately. Keep polling if the observer has yet to load a chunk. |
| Door and bed | Verify both halves, matching type and facing and correct relative positions. Derive the timber door from the same plan offsets as `HomesteadBot.run()`; use the recorded bed location. |
| Scaffold cleanup | Require an empty `job.scaffold` ledger and verify the external stairs cells are clear or restored to their recorded baseline. Retain the distinct expected permanent geometry. Missing observations or a foreign block on a scaffold cell are blockers for reconciliation, never permission to dig. |
| Respawn | Require the saved respawn flag backed by the adapter's genuine server acknowledgment. Then do one labelled respawn probe after shelter and bed verification, in a disposable strict run or its companion case. Confirm the same profile/dimension returned near the verified bed. To rule out a coincident world spawn, the assisted fixture can move global spawn to a separately verified safe location after bed binding and before the probe. Require a clear distance margin between the two areas. Keep this controlled probe separate from survival deaths and leave natural-hour conditions untouched. |

Let the observer read and move as needed inside the fixture. The observer never edits the subject's building, gives materials, or changes the runner's inventory. Reuse the lab client cleanup pattern. Keep pre-existing ownership data when resuming older state. `Skills.step()` already dismantles recorded stairs after the permanent cells match. If it stalls, capture the failing stand, collision or ownership check before changing it.

**Run the smoke and strict cases in separate fresh worlds.**

```sh
NATURAL_TARGET_PROGRESS=2 bash lab/natural-check
NATURAL_TIMEOUT=1800 NATURAL_TARGET_PROGRESS=143 NATURAL_REQUIRE_COMPLETE=1 NATURAL_METRICS_INTERVAL=60 bash lab/natural-check
```

Both use the seed-1567 assisted laboratory conditions for this stage. Label peaceful, fixed noon, scout landing, local model stub and any controlled probe in the report. When updating the earlier result, distinguish the configured 1,200-second budget from the observed early stop. Keep the saved progress and unfinished criteria as historical evidence.

### A3. Fix the first observed gameplay blocker and rerun

- **Door.** Start at `HomesteadBot.run()` and `placeStarterDoor()`. Verify the material, reachable stand, opening and two block states before changing geometry. An obstructed opening is a bounded blocker.
- **Bed.** Start at `bed()`, its `pendingBed` journal, `seekSheep()` and recipe acquisition. If sourcing stalls, try an allowed alternative with actual wool/bed acquisition. If the hands or blocks disagree after interruption, reconcile that state first. If vanilla binding fails with a valid pair, record the server message and its origin before adjusting adapter verification. Never set `respawn` from successful placement alone.
- **Owned stairs.** Start at the cleanup branch of `Skills.step()`. Check a safe stand, loaded block, permissions and verified removal. After a restart, an owned cell already empty can be reconciled, while a changed or unloaded cell remains unresolved until observed.
- Reduce the failure to a focused regression, fix the narrow production path, run `bash lab/workshop-check --only --house-navigation` if it affects movement or placement, and rerun strict seed 1567. Verify at least one restart after a recorded scaffold/door/bed checkpoint and confirm the same plan is resumed.

Done when the report contains the strict marker and independent observations for all five criteria. A count of 143, a raised timeout, or a saved `done` flag alone leaves A open.

## B. Run the ordinary bot from fresh survival to sustained work

**Entry points.** Build on [lab/natural-check](../../lab/natural-check) and [test/natural-world-lab.ts](../../test/natural-world-lab.ts). Use [test/work-dispatch-lab.ts](../../test/work-dispatch-lab.ts) for status polling, controlled restart, farm checks and quantified mining. The intended new selector is `NATURAL_SCENARIO=survival`. Keep the default assisted mode so A remains reproducible.

1. **Separate world rules.** For survival, start an untouched normal-generation Minecraft Java 26.1 world on normal difficulty with naturally advancing day/night and default growth, mobs and drops. Disable the assisted scout path entirely. Check both the shell's server settings and the TypeScript console commands, since both currently force peaceful behavior. Use seed 1567 first, then a different documented seed for a shorter initial-site rerun. No teleport, preset landing, stocked inventory, accelerated growth or time changes in the hour scenario.
2. **Exercise the ordinary main entry point.** Start a synthetic profile using `src/main.ts run <profile>`, vanilla adapter, `homestead`, enabled chat, and a deterministic module provider. Probe `sendLive(..., "__state")` for readiness and checkpoints. Use the existing mission schema and actual observations to choose farming, a quantified resource order and resumed project work. Give the stub no hidden world state and no authority to finish a mission without evidence. Read the zone from the fresh profile and observed spawn.
3. **Run one uninterrupted hour.** Start the hour clock once the real runner is connected in survival. Use a monotonic timer. Continue until both 60 minutes and the acceptance outcomes have been observed, or until a bounded overall deadline or diagnosed blocker. Allow setup and teardown in addition to the gameplay budget. The intended final command is shown below. This run neither stops the runner to test recovery nor injects damage. A natural death can count as a recovery opportunity if the mission genuinely resumes.
4. **Exercise controlled interruptions separately.** Use the prepared `--work-dispatch` case for a farm restart and exact bread/pantry accounting, then add a separate natural restart at a durable work checkpoint when practical. Wait for the old PID and control files to close before restarting the same disposable profile and world. Check the same mission, same selected site, absolute mining target or remaining farm plots, preserved verified placements, and fresh measured progress. Send one synthetic addressed chat message during safe work and verify one reply and later progress on the same task. Put injected combat, threats, reach limits and death into separate focused fixtures if normal play fails to exercise them.

```sh
NATURAL_SCENARIO=survival NATURAL_TIMEOUT=5400 NATURAL_METRICS_INTERVAL=60 bash lab/natural-check
bash lab/workshop-check --only --work-dispatch
bash lab/workshop-check --only --field-smelt
bash lab/workshop-check --only --order
```

| Outcome | Acceptance evidence |
| --- | --- |
| Establish a home | Natural site survey, claimed home, usable starter cabin and verified binding as in A. The controlled respawn probe may be separate. |
| Sustain food | Observe natural growth, harvest and replant the productive plots, then batch-bake bread or cook the chosen crop. Verify both consumed food and retained or stored surplus by actual item deltas. Record the food reserve through the next work trip. |
| Do a useful mining trip | Record the next objective and its material shortfall, then one trip with an absolute target such as 3 additional iron equivalents. Count picked-up ore, confirmed conversion and verified stored stock without double counting. Record why the trip ended and verify safe return. Walking, torches and broken blocks by themselves add zero yield. |
| Resume the main work | Verify a goal-specific milestone after maintenance, chat or a natural threat. Record the same goal and task identity through the interruption. On the separate restart run, require a net new receipt after rejoining. |
| Survive the whole window | At least 3,600 connected gameplay seconds in the same runner process. Record health/food lows and final values, deaths and recovery, failed paths, idle without useful work and any warp reason. A time limit reached with missing outcomes is an incomplete run. |

Log milestones from observed blocks, entity events, inventory and durable journals. Use `__state` for work, task, provider and health correlation, and the fixture observer for independent world checks. Where an event is currently missing, add one bounded machine-readable diagnostic rather than scraping chat or guessing from a repeated log substring. Record total and longest no-progress time excluding declared safe waiting, with waits reported separately. Use a short isolated real-provider run when an authorized provider is already available. Report model-backed planning separately from deterministic survival.

## C. Keep durable progress during a planner outage

**Read first.** In [src/runner.ts](../../src/runner.ts), follow `startPlanning()`, `requestRecovery()`, the review checkpoint, `runWork()` and `maintain()`. Then read [src/advisor.ts](../../src/advisor.ts), [src/mission.ts](../../src/mission.ts), [src/work-plan.ts](../../src/work-plan.ts) and the existing [work-dispatch fixture](../../test/work-dispatch-lab.ts). The runner already executes active work across slices. It already has local planning for some owner orders and a configured-project fallback. Preserve those paths.

1. Add a prepared fixture variant, for example `--planner-recovery` in `lab/workshop-check`. Reuse the existing module-provider harness and controlled test phases. Force an otherwise valid running task through a review or recovery checkpoint. Return a transport failure or abortable timeout, malformed JSON, and then a valid plan in separate measured calls. Script provider responses by request purpose so chat does not consume mission steps. Use an injected clock or a controlled fast fixture provider for bounded tests. Avoid reducing production backoff just to speed up the test.
2. Assert the existing work first. During outage or review, retain the goal, valid task/work and absolute quota. Allow maintenance through the existing safe checkpoints. Resume saved work from current observations. Clear or suspend an operation only for a documented blocker, owner change, or verified completion. When there is no active work, choose a local step only for recognized goals, persisted prerequisites or a configured project. For an unknown goal, show deferred planning and safe maintenance.
3. Ensure return from outage works. A delayed or stale reply after halt, death, goal replacement or epoch change cannot schedule an action. A new valid reply can schedule work once at a safe checkpoint. Malformed output and backoff do not mark the mission complete. A previous farm/skill receipt cannot complete an unrelated owner goal. Add a failing case and narrow fix if the current completion path accepts that.
4. Distinguish `provider unavailable`, `invalid plan`, `deferred/backoff`, `unsafe to resume` and `verified progress` through existing status or bounded events. Assert bounded attempts, chat and life behavior, work continuing during failure, and at least one new goal-specific receipt after recovery. Keep provider selection in the profile.

Verification is a targeted runner regression plus the real-client fixture and an unchanged `--work-dispatch` run. If the current implementation already passes a case, keep it and report the evidence instead of rewriting it.

## D. Make verification repeatable in CI

### D1. Gate CraftMind's own benchmark cases

In [test/reuse-lab.ts](../../test/reuse-lab.ts), `timed()` catches errors and retains a result object, and the script exits successfully even if an owned case fails. Keep every comparison running and print the summary after client cleanup. Use a typed classification for the five required CraftMind cases and the comparison cases. Exit nonzero if any required case fails or never produces a result. An absent optional Baritone run is skipped. Upstream timeouts remain visible in their own result lines and summary. Unit-test the exit decision with a missing case, own failure, upstream timeout and optional skip. Check the behavior through `bash lab/reuse-check` on Java 26.1.

Keep the benchmark assertions about observed outcomes. Retain wall-clock measurements as diagnostics. To justify a performance claim, repeat identical scenarios several times, record success rate, median successful runtime and timeout count, and report optional arms that ran. A single time or an upstream timeout should not be used as a CI timing threshold.

### D2. Add short and long workflow entry points

- Keep [.github/workflows/check.yml](../../.github/workflows/check.yml) as the ordinary hosted check for dependency install, type checking and tests. Add a separate workflow or reusable job for Java labs. First make it manually runnable with short and long modes. Restrict execution with provisioned infrastructure to trusted revisions. Document the expected runner/environment, Java version and authorized distribution/EULA setup in [lab/README.md](../../lab/README.md). Reuse the existing lab prerequisites. A triggered game job with a missing prerequisite must say what is missing and cannot report a pass.
- **Short.** In stable order run `--house-navigation`, `--work-dispatch`, the natural smoke and the owned-case benchmark. Include `--planner-recovery` once implemented. Add the station check when editing station code. Serialize cases that share a port, and use timeouts that cover server startup and cleanup. Capture the individual exit statuses and compact results.
- **Long.** Run strict cabin verification and the normal hour scenario using fresh directories, separately from PR gating. Run team failure scenarios on a separate dispatch or schedule once E passes. Add periodic execution only when the chosen runner and authorized Java environment are available. Cancel overlap by workflow/scenario where appropriate and allow each invoked lab to clean up its own child processes.
- Retain bounded summaries with revision, Minecraft and Node versions, seed, provider kind, mode, pass/fail, reason on failure and selected metrics. Keep mutable worlds, logs with credentials/private chat and private profiles out of artifacts. Validate workflow syntax and use exactly the same shell commands locally. Report remote execution only when an actual trusted workflow run has been observed.

## E. Reuse the proven executors and recover a chest handoff

### E1. Remove one duplicate only after tracing normal callers

Trace farm, mining and construction calls from `runner.ts` through `workshop.ts` and `HomesteadBot`, then compare the capability paths in `skill-adapter.ts` and `team-runtime.ts`. Make a short table in the report with each concrete entry point, current executor, permission/lease owner, persisted state and game receipt. Reuse an existing helper in the first case where the inventories, semantics and cancellation policy match. Chest transfer observation for the delivery and retrieval branches is a likely first candidate. Only share the comparable movement/receipt primitive. Team stock accounting and solo pantry accounting have distinct callers and state.

Preserve the solo runner, live `skill` command, prepared workshop labs, and separate `team-agent.ts` runtime. Run the focused regression before and after the extraction, then `npm run check`, `npm test` and the relevant fixture. When no safe duplicate is established, record the overlap and keep the existing boundary.

### E2. Verify and reconcile a partially moved chest task

**Current path.** [src/team-runtime.ts](../../src/team-runtime.ts) `performChestTransfer()` validates the registered single chest and observes both sides before returning evidence. [src/team.ts](../../src/team.ts) `completeTask()` posts delivery/retrieval stock after that evidence. A failed or expired task enters `review` with its reservations. [test/multi-bot-lab.ts](../../test/multi-bot-lab.ts) already demonstrates a placement failpoint and worker restart logic. Use the existing task chest lock. Creating a second independent transfer on that locked chest would contend with the task and risk posting the same movement twice.

1. Add a bounded typed checkpoint to the chest task record, stored before the first physical move under the current task token and epoch. Store direction, chest ID, worker, item identity, total target and both opening counts. For the first version exercise simple stackable commodities. Respect metadata/variant identity when measuring or moving items. Old tasks without checkpoints keep the explicit legacy review path, with no inferred movement.
2. Keep the same controller lease around the container session, including observation, operation and close. Count both sides under the registered chest lock immediately before movement. Check authority, task token, destination capacity and current source. Move in bounded chunks using the existing container API. Add a fixture-controlled callback after the first observed chunk and before durable completion. Keep it inactive for ordinary agents. Capture intent before mutation so the original worker can reconcile after a crash even if the operation returned no receipt.
3. For a resumed delivery compute `chestNow - chestBefore` and `carriedBefore - carriedNow`. For a retrieval compute `chestBefore - chestNow` and `carriedNow - carriedBefore`. Accept only equal integer deltas in `[0, quantity]`, from the same chest and worker with current permissions and observed inventories. State the verified moved amount and remaining amount in review. Inconclusive, unloaded, foreign-edited or mismatched state stays quarantined with its holds. It cannot authorize a second physical move.
4. Resume the same authorized worker with a fresh fenced ticket and the existing chest/stock hold. Keep the pending review exclusive through that transition. Check normal halt, member eligibility and bounds. Move only the verified remainder. For a full prior movement, finish with no new container operation. Validate the final cumulative receipt and post the ledger exactly once using the existing task completion transaction, then release the holds. Keep the original reservation as the conservative ledger hold for unfinished work. Guard existing generic review/reassign paths for journaled chest tasks so they cannot discard the checkpoint, post from free-form evidence or send the untouched full quantity to another worker.
5. Verify one live partial retrieval, then the converse delivery path. Example fixture shape: a ledger and chest with 3 units, an empty recipient, and a forced restart after 1 unit moves. In review another worker cannot claim that chest. Resume the original recipient, confirm 2 remaining, finish with 3 in the recipient, 0 in the chest, 0 in the ledger and no reservations. Replay the old completion and demonstrate zero further changes. Also test zero movement/full inventory, full movement before acknowledgment, wrong worker, stale token and inconsistent deltas. At least the successful partial case must cross a real process boundary in the Java lab.

| Evidence at review | Next transition |
| --- | --- |
| Both deltas zero, original worker and chest still valid | Resume under a fresh ticket if capacity allows. Keep the same quantity and hold. |
| Both deltas equal a positive amount below the target | Resume only the difference under the same held reservation. |
| Both deltas equal the target | Commit the verified completion once with zero additional movement. |
| Worker, identity or delta disagrees, or either side cannot be read | Keep the task in review. Report the unresolved receipt and preserve its holds. |

Keep failover of building and shared knowledge/chat arbitration in `lab/multi-bot-check`. Report unresolved team work separately, including direct drops/trades, loans, model-generated multi-party dialogue and legacy migration. Those capabilities can follow proven chest recovery.

## How this covers the original mission

| Mission milestone | This pass and the remaining closure criterion |
| --- | --- |
| 0. Audit and reproducible baseline | Steps 0 and D produce revision-pinned commands and evidence. Record any other static audit gap in the report. |
| 1. Survey and resources | A checks site/route identity. B adds unassisted survey and a second seed. For remaining adapter coverage, drive the existing Amata adapter through local onboarding menu, delayed travel, rejected travel and established-home reconnect. Only a verified dimension/position transition counts. |
| 2. Original design | After the starter path is stable, run `--site-survey` and `--plan-house` and use the surveyed permanent blueprint in a fresh natural continuation. Record palette, rotation, preview review, geometry and usable access. An available authorized model can choose between generated designs in a separate test. |
| 3. Construction and access | A and B cover starter completion and checkpoint recovery. Then run one permanent house from gathered materials with the existing schedule and `verifyHouse()`. Test a changed stand and inventory pressure separately, checking bounds, scaffolds, authorized removals and strict state matches. |
| 4. Attention, movement, defense and chat | B and C cover chat, maintained work and current leases. Add isolated interruptions for ranged threat, creeper and shelter/night where the hour did not exercise them. Record time to safe action, response time, receipt after resume and warp reason. |
| 5. Item and death recovery | Use the grave assertions in `--work-dispatch` first. For remaining water coverage add a live fixture with an authorized water exit, moving recoverable drops, partial inventory capacity and a recovery retry. Check restored, missing and expired quantities and cleanup of any owned bridge. |
| 6. Crafting and acquisition | B covers productive yield and field work. Run `lab/station-check` and one owner-requested registered item with a multistage chain. Record ingredient alternatives, real fuel/output, version and remaining coverage. Use existing recipe/crafting/station executors. |
| 7. Renewable farms | B covers the first natural food cycle. Run a focused unaccelerated second food source and a sapling/wood cycle with actual replenishment. Choose a missed food source or depleted supply from observed failures before adding a new farm family. |
| 8. Multi-bot | E covers scoped chest recovery and preserves existing build and chat arbitration evidence. Extend after this pass to shared expeditions, model-backed chat and transfers that require a physical runtime adapter. Keep solo runner integration and legacy migration separate until contracts are verified. |

Keep the mission open wherever an original acceptance criterion is still pending. For the next agent, record the first unresolved step, its exact repro, the last verified milestone and the next smallest change supported by evidence.
