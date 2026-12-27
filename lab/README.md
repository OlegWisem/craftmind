# Minecraft laboratory

The test suite can run with only Node.js. The optional integration fixtures require an installed Java runtime and a compatible Minecraft Java server JAR. Keep the JAR, Java server files, world saves, and EULA choice under the ignored `state/server/` directory. Obtain the server distribution from the official Minecraft download and accept its terms yourself. No public server connection is needed.

For `lab/workshop-check`, provide `state/server/server.jar`, the server's `versions/` and `libraries/` directories, `eula.txt` containing the accepted EULA setting, and a copy of `lab/server.properties`. Run the server once in its separate directory if extraction is required. The script starts an isolated flat instance and selects test cases with `--only`. The older server-specific experiments remain development fixtures; they are sensitive to protocol and server changes.

```sh
bash lab/workshop-check --only --provisions --route
```

Run `bash lab/workshop-check --only --work-dispatch` in its own fixture world to exercise the normal profile runner with a local model stub. This scenario checks a farm restart, a player reply during work, confirmed bread in both the backpack and pantry, a quantified mining order, and recovery of iron and gold after death.

The `--route` fixture checks collection of iron, coal and gold without digging nearby copper. The `--timber` fixture checks that the bot harvests a reviewed tree and collects its logs from the forest.

Run `bash lab/workshop-check --only --order-bootstrap` to check a three-ore order without a starting pickaxe or torches, using a prepared dry descent and ore gallery. Run `bash lab/workshop-check --only --mixed-composter` to verify that the runner crafts and places a composter with mixed wooden slabs while leaving stone slabs untouched.

The headless Java GameTest launcher in `lab/house-vanilla` tests placement mechanics without a Minecraft network connection. Its source is separate from the live player and uses synthetic blueprint fixtures. Some experiments require additional configured project data. Never copy a live player's state into the repository to run a test.

`bash lab/reuse-check` runs paired local-world comparisons of CraftMind's collection, combat and walking paths against Mineflayer plugins (`test/reuse-lab.ts`) on a separate flat loopback server. It prints JSON result lines and a `SUMMARY`, keeps every comparison running through cleanup, and exits nonzero when any of the five required CraftMind cases fails, times out or produces no result. Upstream/comparison failures and timeouts remain visible in the summary without being hidden; the optional Baritone arm is skipped unless `@miner-org/mineflayer-baritone@4.7.0` is installed temporarily. It never touches profile state.

`bash lab/natural-check` starts a separate natural-generation world (seed 1567), runs a disposable homestead profile through the ordinary runner with a local deterministic model stub, and prints `NATURAL_PROGRESS`/`NATURAL_RESULT` in an isolated `/tmp` directory. Default assisted mode uses a peaceful world, fixed noon, a selected natural ground landing (recorded as fixture setup, never used in survival mode), and exits when the requested verified progress is reached (`NATURAL_TARGET_PROGRESS`, default 300s `NATURAL_TIMEOUT`). Set `NATURAL_REQUIRE_COMPLETE=1` for strict mode: a read-only spectator observer verifies the claimed surveyed site, all generated cabin blocks, door and bed geometry, scaffold cleanup, saved respawn acknowledgment and a controlled respawn probe, emitting `NATURAL_STRICT_OK` only when all criteria pass. `NATURAL_RESTART_AT=scaffold` exercises one controlled runner restart at a non-empty scaffold checkpoint and requires same-site/same-plan resume.

Set `NATURAL_SCENARIO=survival` for the ordinary normal-difficulty hour mode (`NATURAL_TIMEOUT=5400 NATURAL_METRICS_INTERVAL=60`). It uses normal world generation, natural day/night and mobs with no subject teleport, stocked inventory, time/growth/weather changes or injected damage; only the post-run read-only observer uses fixture position/gamemode commands. `NATURAL_SEED` selects the world seed (default 1567). It profiles a synthetic vanilla-adapter homestead profile, probes the runner with `__state`, and requires an observed home, natural food cycle, quantified mining trip and chat-resumed progress over a monotonic 3600-second connected window. For deterministic fast checks set `NATURAL_SCENARIO=assisted` (the default); `NATURAL_CHECK_DRY_RUN=1` validates and prints timeout/seed/difficulty settings without starting Java.

`NATURAL_PORT` selects a free loopback port for an independent natural lab (default `25682`). Separate runs use separate temporary worlds even when they take turns on the same port.

For a short unassisted survey on another seed, run `NATURAL_SCENARIO=survival NATURAL_SITE_ONLY=1 NATURAL_SEED=42 NATURAL_TIMEOUT=420 bash lab/natural-check`. `NATURAL_SITE_OK` requires the ordinary runner to reach and claim its route-proven site in the active dimension.

`bash lab/station-check` starts an isolated flat 26.1 world on port `25683` and verifies real stonecutter auto recipe selection (protocol recipe-button scanning), smithing table netherite upgrade and brewing stand awkward potion flow through `src/stations.ts`; it prints `STONECUTTER_OK`/`SMITHING_OK`/`BREWING_OK`/`STATION_OK`.

`bash lab/multi-bot-check` starts an isolated flat 26.1 world on port `25684` and launches three independent real `src/team-agent.ts` processes plus an external owner client. It verifies shared plan tasks, a gather -> deliver -> retrieve dirt chain whose delivery and retrieval both crash after the first observed chest chunk and resume on the same worker via durable checkpoints (with other-worker/generic-reconcile/reassign guards), a 92-cell shared original waystation build with strict world verification, worker kill + coordinator failover + idempotent resume, shared knowledge provenance/validation/depletion with bounds isolation, and single-responder multi-party chat with bounded bot protocol chatter. Set `LAB_TIMEOUT` if the host is slow (default 300 seconds).

## Java lab CI entry point

`bash lab/java-labs-ci <short|long|team>` runs the Java labs sequentially and prints one `LAB_CASE` JSON line per case plus a final bounded `LAB_SUMMARY` with revision, Minecraft/Node/Java versions, seed, provider kind, pass/fail counts, failure reasons and selected result lines. Every lab uses its own temporary `/tmp` world/profile directory and cleans up its own server/runner children; no worlds, logs or profiles are uploaded as artifacts.

- `short`: `--house-navigation`, `--work-dispatch`, natural smoke (`NATURAL_TARGET_PROGRESS=2`), `--planner-recovery`, and `lab/reuse-check`.
- `long`: strict natural cabin verification with scaffold restart, the normal-difficulty survival hour, and a short unassisted site survey on a distinct seed.
- `team`: `lab/multi-bot-check` (team failure/chest handoff scenarios).

Before starting any Java process the runner checks `state/server/server.jar`, `state/server/versions/`, `state/server/libraries/`, `state/server/eula.txt` with `eula=true`, `state/server/server.properties`, Java and Node 26. Missing prerequisites print `MISSING_PREREQUISITE: ...` to stderr and exit 2; they never report a pass. The server distribution must be obtained from the official Minecraft download and its EULA accepted by the operator; keep credentials and private profiles out of the lab directory.

`.github/workflows/java-labs.yml` exposes this runner through manual `workflow_dispatch` (`short`, `long`, `team`). Its jobs run only on trusted `main`/tag revisions on a protected `java-lab` environment self-hosted runner labelled `linux, craftmind-java-lab`, which must already provide Java, Node 26, npm dependencies and the authorized `state/server/` distribution/EULA described above. The regular hosted check workflow remains responsible for install, type checking and unit tests. Validate the workflow locally with a YAML parser and run the same `bash lab/java-labs-ci <mode>` commands locally; remote workflow execution is reported only after an actual trusted runner run is observed.
