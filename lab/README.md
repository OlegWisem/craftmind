# Minecraft laboratory

The test suite can run with only Node.js. The optional integration fixtures require an installed Java runtime and a compatible Minecraft Java server JAR. Keep the JAR, Java server files, world saves, and EULA choice under the ignored `state/server/` directory. Obtain the server distribution from the official Minecraft download and accept its terms yourself. No public server connection is needed.

For `lab/workshop-check`, provide `state/server/server.jar`, the server's `versions/` and `libraries/` directories, `eula.txt` containing the accepted EULA setting, and a copy of `lab/server.properties`. Run the server once in its separate directory if extraction is required. The script starts an isolated flat instance and selects test cases with `--only`. The older server-specific experiments remain development fixtures; they are sensitive to protocol and server changes.

```sh
bash lab/workshop-check --only --provisions --route
```

Run `bash lab/workshop-check --only --work-dispatch` in its own fixture world to exercise the normal profile runner with a local model stub. This scenario checks a farm restart, a player reply during work, confirmed bread in both the backpack and pantry, a quantified mining order, and recovery of iron and gold after death.

The `--route` fixture checks collection of iron, coal and gold without digging nearby copper. The `--timber` fixture checks that the bot harvests a reviewed tree and collects its logs from the forest.

The headless Java GameTest launcher in `lab/house-vanilla` tests placement mechanics without a Minecraft network connection. Its source is separate from the live player and uses synthetic blueprint fixtures. Some experiments require additional configured project data. Never copy a live player's state into the repository to run a test.

`bash lab/reuse-check` runs paired local-world comparisons of CraftMind's collection, combat and walking paths against Mineflayer plugins (`test/reuse-lab.ts`) on a separate flat loopback server. It prints JSON results and never touches profile state. The MIT plugins needed by that comparison are pinned dev dependencies; the optional Baritone arm is skipped unless `@miner-org/mineflayer-baritone@4.7.0` is installed temporarily.

`bash lab/natural-check` starts a separate natural-generation world (seed 1567), runs a disposable homestead profile through the ordinary runner with a local deterministic model stub, and verifies survey, site claim and initial starter-cabin progress (the current smoke exits at 2/143 verified blocks). The world is peaceful; passive animals can spawn naturally so wool/bed materials can be gathered. It uses `NATURAL_TIMEOUT` (default 300 seconds) and prints `NATURAL_PROGRESS`/`NATURAL_RESULT`; the temporary world and profile stay under `/tmp`. For longer evidence runs set `NATURAL_TARGET_PROGRESS`, `NATURAL_REQUIRE_COMPLETE=1` and `NATURAL_METRICS_INTERVAL` (seconds).

`bash lab/station-check` starts an isolated flat 26.1 world on port `25683` and verifies real stonecutter auto recipe selection (protocol recipe-button scanning), smithing table netherite upgrade and brewing stand awkward potion flow through `src/stations.ts`; it prints `STONECUTTER_OK`/`SMITHING_OK`/`BREWING_OK`/`STATION_OK`.

`bash lab/multi-bot-check` starts an isolated flat 26.1 world on port `25684` and launches three independent real `src/team-agent.ts` processes plus an external owner client. It verifies shared plan tasks, gather -> deliver -> retrieve chest accounting, a 92-cell shared original waystation build with strict world verification, worker kill + coordinator failover + idempotent resume, shared knowledge provenance/validation/depletion with bounds isolation, and single-responder multi-party chat with bounded bot protocol chatter. Set `LAB_TIMEOUT` if the host is slow (default 300 seconds).
