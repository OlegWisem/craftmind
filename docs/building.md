# Building

A normal `build` task uses the procedural cabin builder. The planner selects the width, length, wood, roof shape, and a compatible site, then collects and places the blocks using checked skills. A homestead first surveys a reachable site in authorized land and prepares it after chunk loading. Remaining grown leaves or unloaded plot cells can block preparation. The starter job persists the plan and scaffold cells, then checks the door, both bed halves and the server's respawn acknowledgment. It can craft a bed from matching colored wool or dye wool to one color when materials permit. An explicit `white_wool` order requires white wool. The strict Java lab also checks that the player returns near that bed after a controlled death. [Cabin lab](../lab/README.md#natural-world-modes)

## The permanent house

An established homestead can generate a permanent house when the survival campaign chooses that work.

1. The site survey and the stock on hand decide which woods, stone and glass may be used.
2. `src/house-design.ts` generates complete plans in several styles and sizes. Plans that fail a geometry or supply check are dropped.
3. The configured model compares the remaining plans by style, materials, interior and cost, and answers with an option number. Without a model, the best review score wins.
4. An empty, authorized plot near the home is chosen, with the entrance facing the home. Level ground wins; otherwise the bot levels natural earth and rock on the plot first.
5. The bot withdraws, crafts or cuts what is missing and places the blocks. Every block is compared with the plan before the house counts as done.

The survival campaign starts this through its `plan-house` and `build` steps. A mission can use the `house` action. An existing `estate.json` project is continued as before.

Files in `state/<profile>/`:

| File | Content |
| --- | --- |
| `house-design.json` | Chosen brief, plot, rotation, status, current stage, counters and the temporary steps still standing |
| `house-schedule.json` | Earthwork, and for every stage its materials, temporary blocks and places to stand |
| `house-design-build.json` | Placement journal |
| `house-design.png` | Two isometric views and four elevations |
| `house-design-layers.png` | Plan of each layer |

Wishes go in the profile. Everything left out is decided from the survey:

```json
"house": { "style": "hall", "width": 9, "depth": 11, "wood": "spruce", "accent": "birch" }
```

Styles are `timber`, `hall` and `cottage`. A wood that was not seen nearby is not used. See [medieval design](design/medieval.md) for sizes, rules and sources.

`src/house-schedule.ts` divides the work into stages: lower walls, upper walls, loft, roof, furniture, door and clearing. The builder puts up a low platform inside for the upper walls and two flights of steps beside the eaves for the roof. Both are recorded and removed again. They are cobblestone, or planks where no stone was found. Before a plan is offered, a dry run checks that every block has a reachable place to stand and a face the builder can see.

A prepared-material cottage passed strict verification on Java 26.1. The end-to-end permanent build using only freshly gathered materials remains an acceptance case. [Verification report](development/result.md)

Levelling (`src/house-ground.ts`) digs at most two blocks above and fills at most two below the floor, up to 150 blocks in total. It covers the house and the two-block path around it. Small grown trees on the plot are felled; leaves a player placed are kept. Tall trees, ores, water, made blocks and sand beside a cut rule a plot out. Holes are filled with the dug earth, then with cobblestone.

Set `"order": "layers"` under `house` to finish each layer of a stage before the next one. The default, `sections`, also works upwards but keeps to the nearest wall.

Every slice of work starts by comparing the journal with the world. A block that has gone missing is laid again. A half door or bed and an unfinished placement of our own are taken out and laid again. A block the builder did not place is never dug: the rest of the house goes on around it, and the house stays unfinished until it is gone. Dug steps and earth are picked up; with a full inventory the bot stores goods before digging on.

When the design comes from the campaign (`house`), the same continuous order now also procures missing raw materials from the authorized world: logs through reviewed forest trees, cobblestone and coal from exposed quarry blocks, and sand where glass is selected. Missing coal may use a local charcoal fallback only when a carried log and an accessible furnace are available. Open-chest withdrawal and deposit receipts count both chest and carried sides from the open container window, so a reconnect or stored load cannot be misread as an unconfirmed transfer. Reconnecting the same profile keeps the saved plan, verified placement journal and owned temporary scaffold ledger; a full inventory stops placement with `inventory full` until goods are stored.

## Imported blueprints

The advanced construction engine supports a JSON blueprint of relative block coordinates, names, block-state properties, and phases (`lower`, `upper`, `roof`). It compiles a layout at a chosen origin and a 0/90/180/270-degree rotation, derives material requirements, and checks loaded blocks. The synthetic [block mechanics fixture](../test/fixtures/block-mechanics.json) illustrates the format.

Create a separate local project JSON whose `HouseProject` type is defined in `src/house.ts`:

- Choose a unique project `id` and `blueprint` path. Set `size` from the blueprint. Use a user-authorized base and confirmed origin.
- Select a palette and optional `blockReplacements` or explicit `survivalOverrides`. The palette system supports the construction executor's validated wood and material variants. Exceptional substitutions identify a local coordinate and source name.
- Set `plot.marker` to the actual verified home marker, `plot.knownHorizontalBounds` to the verified claim, and `plot.buildBounds` only if a larger authorized envelope exists. `confirmedOrigin` must reflect a surveyed site inside that envelope.
- For a replacement project, set `replaceOldCabin` after the owner approves replacement. Preserve storage, respawn, and building access. Select `phase: "construction"` and `execution.importedExecutorReady: true` only after surveying the site and reviewing the plan.
- Optional `sections.wall` and `sections.beam` specify relative coordinates for a material-procurement pilot. The corresponding wall surface and stripped-log beam must match the chosen palette.

Place the project under `profiles/` and set `project` in the relevant profile, or save the reviewed project as `state/<profile>/house-project.json` after creating the homestead. The runner makes the configured project available to the planning model. The AI can choose `house-report`, `house-build`, or broader workshop actions. Construction refuses an unconfirmed site and records durable placement and scaffold operations. Keep the actual project and blueprint local unless they are reusable assets you have permission to share.

The strict checker compares both block names and required states. A verified delivery or placement is counted once, and interrupted placements are reconciled before reuse. Complex blueprints can include blocks that have no obtainable survival recipe or require special support. Survey and validate those cases before committing to a large construction project.
