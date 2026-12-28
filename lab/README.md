# Minecraft laboratory

The test suite can run with only Node.js. The optional integration fixtures require an installed Java runtime and a compatible Minecraft Java server JAR. Keep the JAR, Java server files, world saves, and EULA choice under the ignored `state/server/` directory. Obtain the server distribution from the official Minecraft download and accept its terms yourself. No public server connection is needed.

For `lab/workshop-check`, provide `state/server/server.jar`, the server's `versions/` and `libraries/` directories, `eula.txt` containing the accepted EULA setting, and a copy of `lab/server.properties`. Run the server once in its separate directory if extraction is required. The script starts an isolated flat instance and selects test cases with `--only`. The older server-specific experiments remain development fixtures; they are sensitive to protocol and server changes.

```sh
bash lab/workshop-check --only --provisions --route
```

Run `bash lab/workshop-check --only --work-dispatch` in its own fixture world to exercise the normal profile runner with a local model stub. This scenario checks a farm restart, a player reply during work, confirmed bread in both the backpack and pantry, a quantified mining order, and recovery of iron and gold after death.

The `--planner-recovery` fixture forces transport failure, timeout and malformed output while preserving a saved mining quota. It checks the rejection of an unrelated completion receipt, stale responses after halt, and scheduling after recovery. `--goal-evidence` exercises the ordinary runner with the exact Russian three-iron order, then a compound model-led order that rejects partial logs-only evidence, completes its chest operation, survives a provider outage during completion review, and is accepted only after recovery. `--water-recovery` runs a real client through production water pickup for a moving drop in a pool, partial pickup with a full limited inventory, expiry accounting, and then a live runner death in water whose recovered drops resume the original mining task. `--mine-recovery` reproduces the bounded natural-hour mine recovery failure: a sealed-mine death keeps bounded `path noPath` retries and missing items, then the runner resumes verified farm progress from its durable operation identity. `--threat-interruptions` runs real block work through the production guard/reflex controller during skeleton, creeper and drowning-water interruptions and records reaction/resume latency plus route/warp diagnostics. `--natural-house` designs and previews owner-preferred cottage options from a survey, procures oak logs, stone/cobblestone and coal from real world resource fields through the campaign house executor, interrupts and reconnects the live client at a persisted checkpoint, and verifies the strict 336-cell permanent house with an empty temporary scaffold ledger. `--renewable-cycle` grows and harvests carrots twice through production crop tending with a creeper interruption, plants an oak sapling with retained reserve, grows it by natural random ticks, harvests real logs, replants a sapling, and checks depleted/blocked precise errors. The `--field-smelt` fixture verifies a bench, furnace load, finished ingot and tool craft underground after the runner proves a dry staircase exit.

The `--team-exchange` fixture runs two real Minecraft members and a board owner through an accepted exchange offer with a competing claim, a full destination inventory and retryable zero-movement failure, real toss/pickup of both legs, provider disconnect with quarantined transfers, a rejected mismatched receipt, and exact inventory reconciliation after reconnect.

The `--route` fixture checks collection of iron, coal and gold without digging nearby copper. The `--timber` fixture checks that the bot harvests four reviewed canopy trees and collects every log drop from the forest.

Run `bash lab/workshop-check --only --order-bootstrap` to check a three-ore order without a starting pickaxe or torches, using a prepared dry descent and ore gallery. Run `bash lab/workshop-check --only --mixed-composter` to verify that the runner crafts and places a composter with mixed wooden slabs while leaving stone slabs untouched.

The headless Java GameTest launcher in `lab/house-vanilla` tests placement mechanics without a Minecraft network connection. Its source is separate from the live player and uses synthetic blueprint fixtures. Some experiments require additional configured project data. Never copy a live player's state into the repository to run a test.

`bash lab/reuse-check` runs paired local-world comparisons of CraftMind's collection, combat and walking paths against Mineflayer plugins (`test/reuse-lab.ts`) on a separate flat loopback server. It prints JSON result lines and a `SUMMARY`, keeps every comparison running through cleanup, and exits nonzero when any of the five required CraftMind cases fails, times out or produces no result. Upstream/comparison failures and timeouts remain visible in the summary without being hidden; the optional Baritone arm is skipped unless `@miner-org/mineflayer-baritone@4.7.0` is installed temporarily. It never touches profile state.

## Natural world modes

Each command launches a disposable profile through `src/main.ts run <profile>` with the vanilla adapter and a deterministic module provider. The default seed is `1567` and the loopback port is `25682`. Set `NATURAL_SEED` or `NATURAL_PORT` to choose another. Use `NATURAL_CHECK_DRY_RUN=1` to validate settings without Java.

| Mode | Conditions and evidence | Success marker |
| --- | --- | --- |
| Assisted smoke | Peaceful, fixed noon and a scout-selected natural landing. Stops after confirming the surveyed claim and the requested `NATURAL_TARGET_PROGRESS`. | `NATURAL_OK` |
| Assisted strict | The observer checks all planned cabin cells, door and bed states, owned scaffold cleanup, respawn acknowledgment and return near the bed after a controlled death. `NATURAL_RESTART_AT=scaffold` requires the same site and plan to advance across a process restart. | `NATURAL_STRICT_OK` |
| Normal survival | Ordinary world generation, day/night, growth, mobs and drops. Uses the real subject spawn and no stocked inventory, subject teleport or injected damage. Requires a usable starter cabin, observed meals and surplus, quantified iron and safe return, a chat reply followed by work evidence and at least 3,600 connected seconds. | `NATURAL_SURVIVAL_OK` |
| Normal restart | Fresh normal-difficulty world and ordinary runner. Stops at a durable building checkpoint, waits for the old runner/control files to close, restarts the same profile and world, verifies the same goal/site/plan and preserved verified placements, then requires a new `HOME_PROGRESS` receipt with more verified placements. Separate from the survival hour. | `NATURAL_RESTART_OK` |
| Normal site only | Stops when the ordinary runner reaches and claims its route-proven site. | `NATURAL_SITE_OK` |

```sh
NATURAL_TARGET_PROGRESS=2 bash lab/natural-check
NATURAL_RESTART_AT=scaffold NATURAL_REQUIRE_COMPLETE=1 NATURAL_TARGET_PROGRESS=143 NATURAL_TIMEOUT=1800 bash lab/natural-check
NATURAL_SCENARIO=survival NATURAL_TIMEOUT=5400 NATURAL_METRICS_INTERVAL=60 bash lab/natural-check
NATURAL_SCENARIO=restart NATURAL_TIMEOUT=1800 bash lab/natural-check
NATURAL_SCENARIO=survival NATURAL_SITE_ONLY=1 NATURAL_SEED=42 NATURAL_TIMEOUT=420 bash lab/natural-check
```

Check the exit code and `NATURAL_RESULT`, including `stopReason` and `outstanding`. The hour can pass after a natural death when the process and connection survive and the other criteria are met. Gear recovery has its own counters. The strict controlled restart and respawn probe use separate fixtures. The result report records the open same-work identity and fresh survival restart checks. [Verification report](../docs/development/result.md#independent-reliability-review--2026-12-28)

`bash lab/station-check` starts an isolated flat 26.1 world on port `25683` and verifies real stonecutter auto recipe selection (protocol recipe-button scanning), smithing table netherite upgrade and brewing stand awkward potion flow through `src/stations.ts`; it prints `STONECUTTER_OK`/`SMITHING_OK`/`BREWING_OK`/`STATION_OK`.

`bash lab/multi-bot-check` starts an isolated flat 26.1 world on port `25684` and launches three independent real `src/team-agent.ts` processes plus an external owner client. It verifies shared plan tasks, a gather -> deliver -> retrieve dirt chain whose delivery and retrieval both crash after the first observed chest chunk and resume on the same worker via durable checkpoints (with other-worker/generic-reconcile/reassign guards), a 92-cell shared original waystation build with strict world verification, worker kill + coordinator failover + idempotent resume, shared knowledge provenance/validation/depletion with bounds isolation, and single-responder multi-party chat with bounded bot protocol chatter. Set `LAB_TIMEOUT` if the host is slow (default 300 seconds).

## Java lab CI entry point

`bash lab/java-labs-ci <short|long|team>` runs the Java labs sequentially and prints one `LAB_CASE` JSON line per case plus a final bounded `LAB_SUMMARY` with revision, Minecraft/Node/Java versions, seed, provider kind, pass/fail counts, failure reasons and selected result lines. Every lab uses its own temporary `/tmp` world/profile directory and cleans up its own server/runner children; no worlds, logs or profiles are uploaded as artifacts.

- `short`: `--house-navigation`, `--work-dispatch`, `--goal-evidence`, `--water-recovery`, `--mine-recovery`, `--threat-interruptions`, `--renewable-cycle`, natural smoke (`NATURAL_TARGET_PROGRESS=2`), `--planner-recovery`, and `lab/reuse-check`.
- `long`: strict natural cabin verification with scaffold restart, the separate normal-difficulty restart scenario, the normal-difficulty survival hour, and a short unassisted site survey on a distinct seed.
- `team`: `lab/multi-bot-check` (team failure/chest handoff scenarios) and `--team-exchange` (live two-member exchange with capacity pressure, competing claim rejection, provider disconnect and exact receipt reconciliation).

Before starting any Java process the runner checks `state/server/server.jar`, `state/server/versions/`, `state/server/libraries/`, `state/server/eula.txt` with `eula=true`, `state/server/server.properties`, Java and Node 26. Missing prerequisites print `MISSING_PREREQUISITE: ...` to stderr and exit 2; they never report a pass. The server distribution must be obtained from the official Minecraft download and its EULA accepted by the operator; keep credentials and private profiles out of the lab directory.

`.github/workflows/java-labs.yml` exposes this runner through manual `workflow_dispatch` (`short`, `long`, `team`). The workflow accepts `main` and tag refs and targets the `java-lab` environment on a self-hosted runner labelled `linux, craftmind-java-lab`. Restrict access to that environment and its runner to trusted revisions. Provision the authorized `state/server/` distribution and Java at `/usr/bin/java`. The workflow installs Node 26 and runs `npm ci`. The regular hosted check workflow remains responsible for install, type checking and unit tests. Validate the workflow locally with a YAML parser and run the same `bash lab/java-labs-ci <mode>` commands locally; remote workflow execution is reported only after an actual trusted runner run is observed.
