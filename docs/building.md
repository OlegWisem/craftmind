# Building

A normal `build` task uses the procedural cabin builder. The planner selects the width, length, wood, roof shape, and a compatible site, then collects and places the blocks using checked skills. A homestead bootstraps a small base and bed before its broader survival workshop is available.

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
