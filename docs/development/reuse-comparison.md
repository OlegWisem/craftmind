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

## Not yet compared/integrated

The remaining reuse-plan items need their own local benchmarks before adoption: Mindcraft's scripted-challenge harness and mock model (partly covered by this harness and `lab/workshop-check`), Voyager/MineBot verified skill libraries and knowledge cards, a registry-backed acquisition/crafting planner (`recipesAll`/`minecraft-data`) replacing static lists in `brain.ts`/`house-production.ts`, and the armor-manager best-armor helper. The next pass should benchmark those on fresh natural worlds and on arbitrary item orders before changing production code.
