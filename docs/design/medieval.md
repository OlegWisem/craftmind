# Medieval house design

How `src/house-design.ts` turns building advice into a survival-scale house, and how a design is judged. All geometry is generated here; no layout is taken from another builder.

## Techniques and where they are used

| Technique | In the generator |
| --- | --- |
| Raised stone base | A stone layer under the whole outline, with the floor level with it. The ground is kept, so nothing is dug. |
| Frame in front, wall set back | `timber` puts posts and beams on the outline and the wall panels one block behind them. |
| Upper storey that sticks out | `hall` projects the front gable by one block, on brackets. |
| Regular bays | Posts divide the long sides about every four blocks, with one window group and sill in each bay. |
| Dominant roof | Stairs rise one block per block. The roof is 1 to 1.25 times the height of the wall below it. |
| Overhang and contrasting edge | One block on all sides. The verge and ridge use the trim material. |
| Odd width | 7 or 9 blocks, so the ridge and the door share one centre line. |
| Separate material roles | Base, frame, wall, roof and trim. The lightest wood goes on the walls and the most contrasting material on the roof. |

## Choices open to the owner

The design brief is `style`, `width`, `depth`, `wood`, `accent`, `stone`, `glass` and `bed`. Any other value is refused. The AI may pick a brief; it cannot supply blocks or coordinates.

| Style | Size | Character |
| --- | --- | --- |
| `timber` | 9 x 9, 11 or 13 | Proud frame, recessed walls, covered porch |
| `hall` | 9 x 11 or 13 | Projecting gable, stone lower wall, ladder and sleeping loft |
| `cottage` | 7 x 9 or 11 | Compact, flush frame, covered porch |

Without sand, windows become fences. Without stone, the base is planks and there is no chimney.

## Checks before building

`designProblems` rejects a design for any of these: overlapping cells, unknown blocks or states, missing support in any of the four rotations, torches or ladders without a wall, wrong pane or fence connections, an entrance or station that cannot be walked to, an unreachable loft, a gap to the outside, a block the builder cannot reach at its stage, or a raw material with no source.

`reviewDesign` then scores valid designs from 0 to 2 for silhouette, depth, palette, rhythm, interior and supply. These are simple measurements for ranking. They do not show that a house looks good, so look at the preview as well.

## Sources

- [Blockwerk, medieval timber-frame house](https://blockwerkmc.de/en/builds/medieval-timber-frame-house/): read in full. It is a much larger build; the frame in front of recessed walls, projecting storeys, sills, one-block overhang and contrasting roof edge come from here.
- Search summaries of several beginner guides agreed on odd widths, a one-block roof overhang and a cobblestone base. Those pages were not read in full.
- The minecraft.net, Planet Minecraft and Instructables pages listed in `docs/development/research.md` did not load during this work and were not used. The video references were not watched.

## Examples

Synthetic previews from the generator, not pictures of a live world.

![Spruce and birch timber house](timber.png)

![Dark oak and oak hall](hall.png)
