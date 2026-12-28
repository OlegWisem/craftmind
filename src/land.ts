import { runtimePath } from "./runtime-state.ts";
import { Vec3 } from "vec3";
import { inside, air, type Box } from "./world.ts";
import { readFileSync, existsSync } from "node:fs";

type Read = (p: Vec3) => string | undefined;
export type Land = {
  protected: Box[];
  forest: Box[];
  estate: Box[];
  quarry: Box[];
  bounds?: { build: Box; mine: Box };
};
export function land(file = runtimePath("land.json")): Land {
  if (!existsSync(file))
    return { protected: [], forest: [], estate: [], quarry: [] };
  const data = JSON.parse(readFileSync(file, "utf8"));
  for (const key of ["protected", "forest", "estate", "quarry"]) {
    if (
      !Array.isArray(data[key]) ||
      !data[key].every(
        (box: number[]) =>
          Array.isArray(box) &&
          box.length === 6 &&
          box.every(Number.isSafeInteger) &&
          box.slice(0, 3).every((v, i) => v <= box[i + 3]),
      )
    )
      throw Error("bad land file " + key);
  }
  if (data.bounds) {
    for (const key of ["build","mine"]) {
      const box = data.bounds[key];
      if (!Array.isArray(box) || box.length!==6 || !box.every(Number.isSafeInteger) || !box.slice(0,3).every((v:number,i:number)=>v<=box[i+3])) throw Error("bad land bounds " + key);
    }
  }
  return data;
}
export function permitted(
  l: Land,
  p: Vec3,
  use: keyof Omit<Land, "protected" | "bounds"> | "tunnel" | "home",
) {
  if (l.protected.some((box) => inside(box, p))) return false;
  if (l.bounds && !inside(use === "home" || use === "estate" ? l.bounds.build : l.bounds.mine,p)) return false;
  return (
    use === "tunnel" || use === "home" || l[use].some((box) => inside(box, p))
  );
}
export const rock =
  /^(stone|tuff|deepslate|granite|diorite|andesite|calcite|dirt|gravel|dripstone_block|ancient_debris|basalt|smooth_basalt|blackstone|clay|mud|(\w+_)?terracotta|(\w+_)?sandstone|(?:deepslate_)?(?:iron|coal|copper|diamond|gold|lapis|redstone|emerald)_ore)$/;
export const soil =
  /^(grass_block|dirt|podzol|rooted_dirt|coarse_dirt|mycelium)$/;
// Blocks that should not be used as a standing/pickup support even if the
// client reports a collision box (liquids, fire, damaging or sinking blocks).
export const unsafeStand =
  /^(water|lava|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow|cactus|sweet_berry_bush|wither_rose)$/;
const wild =
  /^(sand|red_sand|vine|fern|short_grass|tall_grass|short_dry_grass|tall_dry_grass|dead_bush|bush|firefly_bush|sweet_berry_bush|cactus|sugar_cane|grass_block|bamboo|cocoa|podzol|rooted_dirt|coarse_dirt|moss_block|moss_carpet|pale_moss_block|pale_moss_carpet|water|snow|snow_layer|dandelion|poppy|leaf_litter|clay|mud|packed_mud|(\w+_)?terracotta|(\w+_)?sandstone|[a-z_]+_(log|leaves|sapling))$/;
const made =
  /^(?!(?:pale_)?moss_carpet$)(.*(_planks|_stairs|_slab|_fence|_fence_gate|_door|_trapdoor|_wall|_sign|_bed|_wool|_carpet|_concrete|_glazed_terracotta|glass|glass_pane|bricks|_button|_pressure_plate|_banner|lantern|torch|rail)|stripped_.*|cobblestone|chest|trapped_chest|barrel|furnace|bookshelf|ladder|farmland|dirt_path|hay_block)$/;
/** Whether someone's building stands around a tree of this height. */
export function builtNear(
  read: Read,
  root: Vec3,
  height: number,
  own: (p: Vec3) => boolean = () => false,
) {
  for (let y = -1; y <= height + 1; y++)
    for (let x = -2; x <= 2; x++)
      for (let z = -2; z <= 2; z++) {
        const p = root.offset(x, y, z);
        if (made.test(read(p) ?? "") && !own(p)) return true;
      }
  return false;
}
/** Whether other logs stand two blocks from this trunk. Under a shared crown a
 * log pillar cannot be told from a tree, before or after the tree is felled. */
export function crowded(read: Read, root: Vec3, height: number) {
  for (let y = 0; y <= height; y++)
    for (let x = -2; x <= 2; x++)
      for (let z = -2; z <= 2; z++)
        if (
          Math.max(Math.abs(x), Math.abs(z)) === 2 &&
          /_(log|wood)$/.test(read(root.offset(x, y, z)) ?? "")
        )
          return true;
  return false;
}
export function clearArea(read: Read, p: Vec3, l: Land, surface = false) {
  const r = surface ? 3 : 2;
  for (let x = -r; x <= r; x++)
    for (let z = -r; z <= r; z++)
      for (let y = -2; y <= 2; y++) {
        const v = p.offset(x, y, z),
          n = read(v);
        if (!n || !permitted(l, v, "tunnel")) return false;
        // Liquids two blocks away do not enter a 1×2 tunnel; the exact
        // six-face liquid check happens immediately before every dig.
        if (n === "water" || n === "lava") continue;
        if (
          air(n) ||
          rock.test(n) ||
          (!surface && (n === "torch" || n === "wall_torch")) ||
          (surface && wild.test(n))
        )
          continue;
        return false;
      }
  return true;
}
// Only isolated, vertical trees. Keep the stump supporting the trunk until last.
export function trunk(
  root: Vec3,
  name: string,
  read: Read,
  can: (p: Vec3) => boolean,
  natural: (p: Vec3) => boolean,
) {
  if (!soil.test(read(root.offset(0, -1, 0)) ?? "")) return [];
  const out: Vec3[] = [];
  for (let y = 0; y <= 5; y++) {
    const v = root.offset(0, y, 0);
    if (read(v) !== name) break;
    if (!can(v)) return [];
    out.unshift(v);
  }
  if (!out.length || out.length > 6 || !natural(out[0])) return [];
  for (let y = -1; y <= out.length + 1; y++)
    for (let x = -1; x <= 1; x++)
      for (let z = -1; z <= 1; z++) {
        const v = root.offset(x, y, z),
          n = read(v);
        if (!n || (/_(log|wood)$/.test(n) && !out.some((t) => t.equals(v))))
          return [];
      }
  return out;
}
export const directions = [
  new Vec3(1, 0, 0),
  new Vec3(-1, 0, 0),
  new Vec3(0, 0, 1),
  new Vec3(0, 0, -1),
];
export function cavePath(
  start: Vec3,
  read: Read,
  allowed: (p: Vec3) => boolean,
  visited: Set<string>,
  limit = 160,
) {
  const queue = [[start]],
    seen = new Set([start.toString()]);
  let best: Vec3[] = [],
    score = -Infinity;
  for (let i = 0; i < queue.length && i < limit; i++) {
    const path = queue[i],
      p = path.at(-1)!;
    if (path.length > 18) continue;
    for (const d of directions)
      for (const dy of [0, -1, 1]) {
        const v = p.plus(d).offset(0, dy, 0);
        if (seen.has(v.toString()) || !allowed(v)) continue;
        if (
          !rock.test(read(v.offset(0, -1, 0)) ?? "") ||
          !air(read(v)) ||
          !air(read(v.offset(0, 1, 0)))
        )
          continue;
        if (dy && !air(read((dy > 0 ? p : v).offset(0, 2, 0)))) continue;
        if (
          directions.some((f) =>
            ["water", "lava", "magma_block"].includes(read(v.plus(f)) ?? ""),
          )
        )
          continue;
        seen.add(v.toString());
        const route = [...path, v];
        queue.push(route);
        if (visited.has(v.toString())) continue;
        const ore = directions.some((f) =>
          [0, 1].some((y) =>
            /^(deepslate_)?(iron|diamond|coal)_ore$/.test(
              read(v.plus(f).offset(0, y, 0)) ?? "",
            ),
          ),
        );
        const open = directions.filter((f) => air(read(v.plus(f)))).length;
        const rank = (ore ? 100 : 0) + open * 3 - route.length;
        if ((ore || open >= 3) && rank > score) {
          best = route;
          score = rank;
        }
      }
  }
  return best;
}

export function denied(message: string) {
  return /(?:нельзя|запрещено|нет прав|не можешь|не можете).{0,55}(?:ломать|строить|разрушать|ставить блоки|участке|регионе)|(?:чужой участок|чужая территория|территория другого игрока|земля игрока)|you (?:cannot|can't) (?:break|build|place)|you (?:do not|don't) have permission to (?:break|build|place)/i.test(
    message,
  );
}
