import { Vec3 } from "vec3";
import { air, inside, type Box, type Point } from "./world.ts";
import { permitted, type Land } from "./land.ts";
import { APRON } from "./house-schedule.ts";

type Read = (p: Vec3) => string | undefined;

/** Natural ground to level a plot: cells to dig, highest first, and holes to
 * fill, lowest first. */
export type Ground = { cut: Point[]; fill: Point[] };

const footing = /^(grass_block|dirt|coarse_dirt|podzol|rooted_dirt|stone|andesite|diorite|granite|sandstone|(\w+_)?terracotta)$/;
export const weeds = /^(short_grass|tall_grass|fern|large_fern|dead_bush|dandelion|poppy|azure_bluet|oxeye_daisy|cornflower|allium|blue_orchid|lily_of_the_valley|\w+_tulip|sunflower|lilac|rose_bush|peony|wildflowers|pink_petals|leaf_litter|bush|firefly_bush|short_dry_grass|tall_dry_grass|snow)$/;
/** Only plain earth and rock may be dug; ores and anything made stay. */
export const natural = /^(grass_block|dirt|coarse_dirt|podzol|rooted_dirt|mycelium|moss_block|sand|red_sand|gravel|stone|andesite|diorite|granite|sandstone|(\w+_)?terracotta)$/;
const fluid = /^(water|lava|bubble_column|kelp\w*|\w*seagrass)$/;
const loose = /^(sand|red_sand|gravel)$/;
const sides = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]];
export const wet = (p: Vec3, read: Read) => sides.some(([x, y, z]) => fluid.test(read(p.offset(x, y, z)) ?? ""));

const maxCut = 2, maxFill = 2;
/** More digging than this is not worth it; another plot will do. */
export const maxWork = 150;

/** Checks plots of one height. Columns are remembered, since neighbouring
 * plots share nearly all of them. */
export function groundSurvey(read: Read, land: Land, travel: Box, avoid: Box[]) {
  const columns = new Map<string, Ground | string>();
  const column = (x: number, z: number, y0: number, y1: number, own: boolean): Ground | string => {
    const cut: Point[] = [], fill: Point[] = [];
    const usable = (p: Vec3, change: boolean) => inside(travel, p) && permitted(land, p, "home") &&
      ((!own && !change) || permitted(land, p, "estate"));
    for (let d = 1; ; d++) {
      const p = new Vec3(x, y0 - d, z), name = read(p);
      if (!usable(p, false)) return "not permitted";
      if (name === undefined) return "unloaded";
      if (footing.test(name)) break;
      if (d > maxFill || !(air(name) || weeds.test(name))) return "uneven ground";
      if (!usable(p, true)) return "not permitted";
      if (wet(p, read)) return "water";
      fill.unshift([x, y0 - d, z]);
    }
    for (let y = own ? y1 : y0 + 2; y >= y0; y--) {
      const p = new Vec3(x, y, z), name = read(p);
      if (!usable(p, false)) return "not permitted";
      if (name === undefined) return "unloaded";
      if (air(name) || (y <= y0 + maxCut && weeds.test(name))) continue;
      if (y >= y0 + maxCut || !natural.test(name)) return "obstructed";
      if (!usable(p, true)) return "not permitted";
      if (wet(p, read)) return "water";
      cut.push([x, y, z]);
    }
    return { cut, fill };
  };
  const at = (x: number, z: number, y0: number, y1: number, own: boolean) => {
    const key = [x, z, y0, y1, own].join();
    let found = columns.get(key);
    if (found === undefined) columns.set(key, found = column(x, z, y0, y1, own));
    return found;
  };
  return (box: Box): Ground | string => {
    const [x0, y0, z0, x1, y1, z1] = box;
    const wide: Box = [x0 - APRON, y0, z0 - APRON, x1 + APRON, y1, z1 + APRON];
    if (avoid.some((a) => [0, 1, 2].every((i) => wide[i] <= a[i + 3] && wide[i + 3] >= a[i]))) return "occupied";
    const cut: Point[] = [], fill: Point[] = [];
    for (let x = wide[0]; x <= wide[3]; x++)
      for (let z = wide[2]; z <= wide[5]; z++) {
        const found = at(x, z, y0, y1, x >= x0 && x <= x1 && z >= z0 && z <= z1);
        if (typeof found === "string") return found;
        cut.push(...found.cut);
        fill.push(...found.fill);
        if (cut.length + fill.length > maxWork) return "too much earthwork";
      }
    // Loose ground beside the plot would slide in, and there must be a way in.
    let entrance = false;
    const beside = (x: number, z: number) => {
      const name = (dy: number) => read(new Vec3(x, y0 + dy, z)) ?? "";
      const clear = (dy: number) => air(name(dy)) || weeds.test(name(dy));
      for (const dy of [-1, 0, 1]) if (footing.test(name(dy - 1)) && clear(dy) && clear(dy + 1)) entrance = true;
      return cut.length > 0 && [0, 1].some((dy) => loose.test(name(dy)));
    };
    for (let x = wide[0]; x <= wide[3]; x++) if (beside(x, wide[2] - 1) || beside(x, wide[5] + 1)) return "loose ground";
    for (let z = wide[2]; z <= wide[5]; z++) if (beside(wide[0] - 1, z) || beside(wide[3] + 1, z)) return "loose ground";
    if (!entrance) return "no way in";
    return { cut: cut.sort((a, b) => b[1] - a[1]), fill: fill.sort((a, b) => a[1] - b[1]) };
  };
}
