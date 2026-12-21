import { copyFileSync, existsSync } from "node:fs";
import { constants } from "node:fs";
import { rotateState, type HouseLayout, type BlockState } from "./house.ts";
import {
  loadBuildJournal, matchesBuildState, saveBuildJournal,
  type BuildPlan, type HouseBuildIO,
} from "./house-build.ts";

/** Changes to the survival copy only. Offsets refer to the unrotated source.
 * Do not change the generic importer or silently reinterpret an old index. */
export function previousSurvivalLayout(source: HouseLayout): HouseLayout {
  const { project, rotation } = source;
  if (!project.survivalVariants?.enabled ||
      !project.simplifyInteriorAndRareItems) return source;
  const cells = source.cells.map((c) => {
    const set = (name: string, state: BlockState = {}) => ({ ...c, name, state });
    // Any exceptional substitution is specified by the owner with a checked
    // source name and local coordinates, and follows blueprint rotation.
    const override = project.survivalOverrides?.find(entry => entry.at.join() === c.local.join() && entry.from === c.name);
    if (override) return set(override.name, rotateState(override.state ?? c.state, rotation));
    // Rare indoor ornaments, with the original positions and actual light.
    if (c.name === "waxed_exposed_copper_lantern") return set("lantern", c.state);
    if (c.name === "heavy_core" || c.name === "skeleton_skull" || c.name === "brewing_stand")
      return set("flower_pot");
    if (c.name === "potted_wither_rose") return set("potted_poppy");
    if (c.name === "potted_blue_orchid") return set("potted_dandelion");
    if (c.name === "waxed_copper_chain") return set("iron_chain", c.state);
    if (c.name === "waxed_exposed_lightning_rod") return set("lightning_rod", c.state);
    if (c.name === "exposed_copper_trapdoor") return set("copper_trapdoor", c.state);
    if (c.name === "gray_bed") return set("white_bed", c.state);
    if (project.palette.wood.analogApproved) {
      if (c.name === "pale_oak_slab") return set("birch_slab", c.state);
      if (c.name === "mangrove_slab") return set("jungle_slab", c.state);
      if (c.name === "mangrove_planks") return set("jungle_planks");
      if (c.name === "mangrove_trapdoor") return set("jungle_trapdoor", c.state);
    }
    return c;
  });
  return { ...source, cells };
}

/** Local materials for the old-generation cobblestone project. Do not edit
 * the import or silently substitute on a site using another palette. */
export function survivalLayout(source: HouseLayout): HouseLayout {
  const layout = previousSurvivalLayout(source);
  if (layout===source || layout.palette.roof!=="cobblestone" ||
    !layout.project.palette.wood.analogApproved) return layout;
  const wood=layout.palette.wood;
  const cells=layout.cells.map(c=>{
    const set=(name:string,state:BlockState={})=>({...c,name,state});
    switch(c.name){
      case "mud_brick_wall": return set("cobblestone_wall",c.state);
      case "mud_brick_stairs": return set(wood+"_stairs",c.state);
      case "mud_bricks": return set(wood+"_planks");
      case "bricks": return set("granite");
      case "brick_stairs": return set("granite_stairs",c.state);
      case "loom": case "cartography_table": return set("crafting_table");
      case "anvil": return set("stone_bricks");
      case "waxed_copper_grate": return set("glass");
      case "gray_stained_glass_pane": case "white_stained_glass_pane": return set("glass_pane",c.state);
      case "shroomlight": return set("lantern",{hanging:"true",waterlogged:"false"});
      case "gray_wall_banner": return set(wood+"_wall_sign",{facing:c.state.facing,waterlogged:"false"});
      case "pale_moss_carpet": case "yellow_carpet": return set(wood+"_pressure_plate",{powered:"false"});
      case "white_wool": return set("polished_diorite");
      case "chiseled_bookshelf": return set("crafting_table");
      case "decorated_pot": return set("composter");
      case "potted_dead_bush": return set("barrel",{facing:"up",open:"false"});
      case "flowering_azalea_leaves": return set(wood+"_fence");
      case "flower_pot": case "potted_poppy": case "potted_dandelion": case "potted_jungle_sapling":
        return set("lantern",{hanging:String(c.name==="potted_jungle_sapling"),waterlogged:"false"});
    }
    return c;
  });
  return {...layout,cells};
}

/** Upgrade only from the exact previous layout for this same site and palette.
 * Validate the physical blocks before the first write, including both halves.
 * An interrupted placement must be reconciled by its original executor first. */
export function migrateBuildJournal(
  previous: BuildPlan, plan: BuildPlan, file: string,
  io: Pick<HouseBuildIO, "read" | "allowed">,
) {
  if (!existsSync(file) || previous.hash === plan.hash) return;
  let old;
  try {
    loadBuildJournal(plan, file);
    return;
  } catch (error) {
    if (String(error) !== "Error: house plan changed") throw error;
    old = loadBuildJournal(previous, file);
  }
  if (old.pending) throw Error("finish original pending operation before migration");
  const dest = new Map(plan.cells.map((c,i) => [c.at.join(","),i]));
  if (previous.cells.length !== dest.size || previous.cells.some((c) => !dest.has(c.at.join(","))))
    throw Error("house geometry changed");
  const verified = old.verified.map((i) => {
    const before = previous.cells[i], index = dest.get(before.at.join(","))!;
    const after = plan.cells[index], current = io.read(after);
    if (!current || !io.allowed(after) || before.name !== after.name ||
        !matchesBuildState(before,current.name,current.state) ||
        !matchesBuildState(after,current.name,current.state))
      throw Error("house migration conflict at " + before.local.join(","));
    return index;
  }).sort((a,b) => a-b);
  const backup = file + "." + previous.hash + ".bak";
  if (!existsSync(backup)) copyFileSync(file, backup, constants.COPYFILE_EXCL);
  saveBuildJournal(file, { hash: plan.hash, verified });
  return verified.length;
}
