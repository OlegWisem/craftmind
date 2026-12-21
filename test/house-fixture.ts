import type { HouseProject } from "../src/house.ts";
export function houseFixture(): HouseProject {
  return {
    id: "block-mechanics", title: "Construction test", status: "planned", phase: "construction",
    blueprint: "test/fixtures/block-mechanics.json", size: [14,21,16], replaceOldCabin: true,
    simplifyInteriorAndRareItems: true,
    sections: {wall:[[4,6,3],[5,6,3],[4,7,3],[5,7,3]],beam:[[5,0,6],[6,0,6],[7,0,6],[8,0,6]]},
    palette: {
      wood: { preferred: "spruce", alternative: "dark_oak", selected: "spruce" },
      wall: "polished_diorite", roof: { preferred: "cobbled_deepslate", selected: "cobbled_deepslate", alternatives: ["deepslate_bricks","polished_blackstone_bricks"] },
      blockReplacements: {
        roofVariants: { cobbled_deepslate: { polished_blackstone_bricks: "cobbled_deepslate", polished_blackstone_brick_stairs: "cobbled_deepslate_stairs", polished_blackstone_brick_slab: "cobbled_deepslate_slab", polished_blackstone_button: "stone_button" }, cobblestone: { polished_blackstone_bricks: "cobblestone", polished_blackstone_brick_stairs: "cobblestone_stairs", polished_blackstone_brick_slab: "cobblestone_slab" } },
        interior: {},
      },
    },
    plot: { marker: [-144,63,134], knownHorizontalBounds: [-152,126,-136,142], candidateOrigin: [-150,64,127], confirmedOrigin: null, rotation: 0 },
    execution: { importedExecutorReady: true },
  };
}
