import type { Point } from "./world.ts";
import type { BlockState, Blueprint, BlueprintCell } from "./house.ts";
import { brightness, contrast } from "./house-preview.ts";

export const styles = ["timber", "hall", "cottage"] as const;
export type Style = (typeof styles)[number];
/** What to build. Only these choices are open to the owner or the model. */
export type Brief = {
  style: Style;
  width: number;
  depth: number;
  wood: string;
  accent?: string;
  stone: boolean;
  glass: boolean;
  bed: boolean;
};
export type Roles = {
  frame: string;
  wall: string;
  floor: string;
  base: Family;
  roof: Family;
  trim: Family;
  window: string;
};
type Family = { block: string; stairs: string; slab: string };
export type Design = {
  version: 1;
  brief: Brief;
  roles: Roles;
  blueprint: Blueprint;
  stations: Record<string, Point>;
  /** Floor area between the walls: x and z from, x and z to. */
  inner: [number, number, number, number];
  /** Outline of the base, in the same order. */
  outline: [number, number, number, number];
  /** Air cells inside the house a player can stand in. */
  room: Point[];
  /** Where the entry path starts, outside on the ground. */
  approach: Point;
};

export const houseWoods = ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak"];
const EAVE = 4;
const wooden = (wood: string): Family => ({
  block: wood + "_planks", stairs: wood + "_stairs", slab: wood + "_slab",
});
const cobble: Family = {
  block: "cobblestone", stairs: "cobblestone_stairs", slab: "cobblestone_slab",
};

export const sizes: Record<Style, { width: number[]; depth: number[] }> = {
  timber: { width: [9], depth: [9, 11, 13] },
  hall: { width: [9], depth: [11, 13] },
  cottage: { width: [7], depth: [9, 11] },
};

export function checkBrief(brief: Brief): Brief {
  if (!styles.includes(brief.style)) throw Error("unknown house style");
  const size = sizes[brief.style];
  if (!size.width.includes(brief.width) || !size.depth.includes(brief.depth))
    throw Error("unsupported house size for " + brief.style);
  for (const wood of [brief.wood, brief.accent])
    if (wood !== undefined && !houseWoods.includes(wood))
      throw Error("unsupported house wood");
  return brief;
}

export function materialRoles(brief: Brief): Roles {
  const woods = [...new Set([brief.wood, brief.accent ?? brief.wood])];
  const wall = [...woods].map((w) => w + "_planks")
    .sort((a, b) => brightness(b) - brightness(a))[0];
  const roof = [...woods.map(wooden), ...(brief.stone ? [cobble] : [])]
    .sort((a, b) => contrast(b.block, wall) - contrast(a.block, wall))[0];
  const base = brief.stone ? cobble : wooden(brief.wood);
  return {
    frame: brief.wood + "_log",
    wall,
    floor: brief.wood + "_planks",
    base,
    roof,
    trim: roof === cobble ? wooden(brief.wood) : base,
    window: brief.glass ? "glass_pane" : brief.wood + "_fence",
  };
}

/** Local axes: x across, z from the front (north) to the back, y=0 on top of
 * the retained ground. The floor is raised one block, so nothing is dug. */
export function designHouse(input: Brief): Design {
  const brief = checkBrief(input);
  const { width: W, depth: D } = brief;
  const roles = materialRoles(brief);
  const mid = (W - 1) / 2;
  // Timber houses carry a proud frame with the panels set back one block.
  const t = brief.style === "timber" ? 1 : 0;
  const jetty = brief.style === "hall";
  const x1 = W - 1 - t, z1 = D - 1 - t;
  const front = jetty ? -1 : t;
  const cells = new Map<string, BlueprintCell>();
  const put = (x: number, y: number, z: number, name: string, state: BlockState = {}) => {
    cells.set([x, y, z].join(), {
      at: [x, y, z], name, state,
      phase: y > EAVE ? "roof" : y === EAVE ? "upper" : "lower",
    });
  };
  const free = (x: number, y: number, z: number) => !cells.has([x, y, z].join());
  const log = (x: number, y: number, z: number, axis = "y") =>
    put(x, y, z, roles.frame, { axis });
  const stair = (x: number, y: number, z: number, family: Family, facing: string, half = "bottom") =>
    put(x, y, z, family.stairs, { facing, half, shape: "straight", waterlogged: "false" });
  const slab = (x: number, y: number, z: number, family: Family, type = "bottom") =>
    put(x, y, z, family.slab, { type, waterlogged: "false" });
  const window = (x: number, y: number, z: number, along: "x" | "z") =>
    put(x, y, z, roles.window, {
      east: String(along === "x"), west: String(along === "x"),
      north: String(along === "z"), south: String(along === "z"), waterlogged: "false",
    });
  const roofY = (x: number) => EAVE + Math.min(x + 1, W - x);

  // Base and floor.
  for (let x = 0; x < W; x++)
    for (let z = 0; z < D; z++)
      put(x, 0, z, x <= t || z <= t || x >= x1 || z >= z1 ? roles.base.block : roles.floor);

  // Posts divide each long side into bays of three or four blocks.
  const bays = Math.round((D - 1) / 4);
  const posts = Array.from({ length: bays + 1 }, (_, i) => Math.round((i * (D - 1)) / bays));
  const frontPosts = W === 7 ? [0, 6] : t ? [0, 3, 5, 8] : [0, 2, 6, 8];

  const backPosts = W === 7 ? [0, 6] : [0, 2, 6, 8];

  // Wall panels and gables.
  const stoneHeight = brief.style === "hall" && brief.stone ? 1 : 0;
  for (const x of [t, x1])
    for (let z = t; z <= z1; z++)
      for (let y = 1; y < roofY(x); y++)
        put(x, y, z, y <= stoneHeight ? roles.base.block : roles.wall);
  for (const z of [t, z1])
    for (let x = t; x <= x1; x++)
      for (let y = 1; y < (jetty && z === t ? EAVE + 1 : roofY(x)); y++)
        put(x, y, z, y <= stoneHeight ? roles.base.block : roles.wall);
  if (jetty)
    for (let x = 0; x < W; x++)
      for (let y = EAVE + 1; y < roofY(x); y++) put(x, y, front, roles.wall);

  // Frame: posts, the wall plate ring and a king post in each gable.
  for (const z of posts) for (const x of [0, W - 1]) for (let y = 1; y < EAVE; y++) log(x, y, z);
  for (const [z, xs] of [[0, frontPosts], [D - 1, backPosts]] as const)
    for (const x of xs) for (let y = 1; y < EAVE; y++) log(x, y, z);
  for (let z = 0; z < D; z++) for (const x of [0, W - 1]) log(x, EAVE, z, "z");
  for (const z of [0, D - 1]) for (let x = 0; x < W; x++) log(x, EAVE, z, "x");
  // Upright corners give the beams of both directions a face to start from.
  for (const z of [0, D - 1]) for (const x of [0, W - 1]) log(x, EAVE, z);
  if (jetty) {
    for (let x = 0; x < W; x++) log(x, EAVE, -1, x === 0 || x === W - 1 ? "y" : "x");
    for (const x of frontPosts) stair(x, EAVE - 1, -1, wooden(brief.wood), "south", "top");
  }
  const gables: [number, number][] = [[jetty ? -1 : 0, front], [D - 1, z1]];
  for (const [outer, panel] of gables) {
    // Studs either side of a window, tied by a collar beam above it.
    for (const x of [mid - 2, mid + 2])
      for (let y = EAVE + 1; y < roofY(x); y++) log(x, y, outer);
    for (let x = mid - 1; x <= mid + 1; x++) log(x, EAVE + 3, outer, "x");
    for (let y = EAVE + 1; y <= EAVE + 2; y++)
      if (y === EAVE + 2) window(mid, y, panel, "x");
  }

  // Windows sit in the middle of each bay with a projecting sill.
  const sillX = t ? [0, W - 1] : [-1, W];
  const chimneyZ = posts[posts.length - 1] - 2;
  for (let i = 1; i < posts.length; i++) {
    const a = posts[i - 1], b = posts[i];
    const spots: number[] = [];
    for (let z = a + 1; z < b; z++) if (z > t && z < z1) spots.push(z);
    const centre = (a + b) / 2;
    const chosen = spots.filter((z) => Math.abs(z - centre) <= (spots.length > 3 ? 1 : 0.5));
    for (const [side, x] of [t, x1].entries()) {
      if (side === 1 && i === posts.length - 1) continue; // chimney bay
      for (const z of chosen) {
        window(x, 2, z, "z");
        slab(sillX[side], 1, z, wooden(brief.wood), "top");
      }
    }
  }
  for (const x of W === 7 ? [1, 5] : t ? [2, 6] : [1, 7]) window(x, 2, t, "x");
  for (const x of [mid - 1, mid, mid + 1]) window(x, 2, z1, "x");

  // Roof: walkable stair courses, contrasting verges and a slab ridge.
  const zFrom = jetty ? -2 : -1;
  for (let z = zFrom; z <= D; z++)
    for (let x = -1; x <= W; x++) {
      const verge = z === zFrom || z === D;
      const family = verge ? roles.trim : roles.roof;
      const y = roofY(x);
      if (x === mid) slab(x, y, z, roles.trim);
      else stair(x, y, z, family, x < mid ? "east" : "west");
    }

  // Entry.
  const door = brief.wood + "_door";
  const doorState = { facing: "south", hinge: "left", open: "false", powered: "false" };
  put(mid, 1, t, door, { ...doorState, half: "lower" });
  put(mid, 2, t, door, { ...doorState, half: "upper" });
  let approach: Point;
  if (jetty) {
    for (let x = mid - 1; x <= mid + 1; x++) stair(x, 0, -1, roles.base, "south");
    approach = [mid, 0, -2];
  } else {
    for (let x = mid - 1; x <= mid + 1; x++) {
      for (const z of [-1, -2]) {
        put(x, 0, z, roles.base.block);
        slab(x, 3, z, roles.trim);
      }
      stair(x, 0, -3, roles.base, "south");
    }
    for (const x of [mid - 1, mid + 1])
      for (const y of [1, 2])
        put(x, y, -2, brief.wood + "_fence", {
          north: "false", south: "false", east: "false", west: "false", waterlogged: "false",
        });
    approach = [mid, 0, -4];
  }

  // Chimney on the outside of the hearth bay.
  if (brief.stone) {
    // A broad hearth that narrows to a stack just below the ridge.
    for (let y = 0; y < roofY(mid); y++) put(W, y, chimneyZ, "cobblestone");
    for (const z of [chimneyZ - 1, chimneyZ + 1]) {
      for (let y = 0; y <= 2; y++) put(W, y, z, "cobblestone");
      stair(W, 3, z, cobble, z < chimneyZ ? "south" : "north");
    }
    for (let y = 1; y < EAVE; y++) if (t) put(W - 1, y, chimneyZ, "cobblestone");
  }

  // Rooms: work area by the hearth, storage opposite, bed at the back.
  const left = t + 1, right = x1 - 1, back = z1 - 1;
  const stations: Record<string, Point> = {};
  const station = (name: string, x: number, z: number, block: string, state: BlockState = {}) => {
    put(x, 1, z, block, state);
    stations[name] = [x, 1, z];
  };
  station("furnace", right, chimneyZ, "furnace", { facing: "west", lit: "false" });
  station("crafting", right, chimneyZ - 1, "crafting_table");
  station("chest", left, t + 3, "chest", { facing: "east", type: "single", waterlogged: "false" });
  station("barrel", left, t + 2, "barrel", { facing: "up", open: "false" });
  if (brief.bed) {
    put(left, 1, back - 1, "white_bed", { facing: "south", part: "foot", occupied: "false" });
    put(left, 1, back, "white_bed", { facing: "south", part: "head", occupied: "false" });
    stations.bed = [left, 1, back - 1];
  }
  const torch = (x: number, y: number, z: number, facing: string) =>
    put(x, y, z, "wall_torch", { facing });
  torch(mid - 1, 3, t + 1, "south");
  torch(mid, 3, back, "north");
  if (free(mid + 1, 2, t - 1)) torch(mid + 1, 2, t - 1, "north");

  // A hall has a sleeping loft under the back half of the roof.
  if (brief.style === "hall") {
    // The ladder hangs on a post away from the wall: headroom under the roof
    // slope starts two blocks in.
    const from = back - 3;
    for (let z = from; z <= back; z++)
      for (let x = left; x <= right; x++) put(x, EAVE, z, roles.floor);
    for (let y = 1; y < EAVE; y++) log(left + 1, y, from);
    for (let y = 1; y <= EAVE; y++)
      put(left + 2, y, from, "ladder", { facing: "east", waterlogged: "false" });
    torch(mid + 1, EAVE + 2, back, "north");
  }

  return finish(brief, roles, [...cells.values()], stations, approach, [mid, 1, t], [left, t + 1, right, back], [0, 0, W - 1, D - 1]);
}

function finish(
  brief: Brief, roles: Roles, raw: BlueprintCell[],
  stations: Record<string, Point>, approach: Point, door: Point, inner: Design["inner"], outline: Design["inner"],
): Design {
  const min = [0, 1, 2].map((i) => Math.min(...raw.map((c) => c.at[i]))) as Point;
  const max = [0, 1, 2].map((i) => Math.max(...raw.map((c) => c.at[i]))) as Point;
  const shift = (p: Point) => p.map((v, i) => v - min[i]) as Point;
  const flat = (a: Design["inner"]) => a.map((v, i) => v - min[i % 2 ? 2 : 0]) as Design["inner"];
  const cells = raw.map((c) => ({ ...c, at: shift(c.at) }));
  const count = (key: "name" | "phase") => {
    const out: Record<string, number> = {};
    for (const c of cells) out[c[key]] = (out[c[key]] ?? 0) + 1;
    return out;
  };
  const size = max.map((v, i) => v - min[i] + 1) as Point;
  const design: Design = {
    version: 1, brief, roles,
    blueprint: {
      format: 1, front: "north",
      bounds: { size, min: [0, 0, 0], max: size.map((v) => v - 1) as Point },
      mainDoorLower: [shift(door)],
      phaseCounts: count("phase"), blockCount: cells.length, blockCounts: count("name"), cells,
    },
    stations: Object.fromEntries(Object.entries(stations).map(([k, p]) => [k, shift(p)])),
    inner: flat(inner), outline: flat(outline),
    room: [], approach: shift(approach),
  };
  design.room = walkable(design).filter(([, , z]) => z > shift(door)[2]);
  return design;
}

const passable = /^(ladder|wall_torch|torch)$|_door$/;
const topOf = (c?: BlueprintCell) =>
  !c || passable.test(c.name) ? 0 : /_slab$/.test(c.name) && c.state.type === "bottom" ? 0.5 : 1;

/** Feet cells reachable from the approach with steps of one block, through
 * the door and up ladders. Ground level outside counts as floor. */
export function walkable(design: Design): Point[] {
  const at = new Map(design.blueprint.cells.map((c) => [c.at.join(), c]));
  const [sx, sy, sz] = design.blueprint.bounds.size;
  const get = (x: number, y: number, z: number) => at.get([x, y, z].join());
  const open = (x: number, y: number, z: number) => topOf(get(x, y, z)) === 0;
  const floor = (x: number, y: number, z: number) =>
    y === 0 || get(x, y, z)?.name === "ladder" ||
    (topOf(get(x, y - 1, z)) > 0 && !/_fence$/.test(get(x, y - 1, z)!.name));
  const stand = (x: number, y: number, z: number) =>
    x >= -1 && z >= -1 && x <= sx && z <= sz && y >= 0 && y <= sy &&
    open(x, y, z) && open(x, y + 1, z) && floor(x, y, z);
  const seen = new Map<string, Point>();
  const queue: Point[] = [design.approach];
  while (queue.length) {
    const [x, y, z] = queue.shift()!;
    if (seen.has([x, y, z].join()) || !stand(x, y, z)) continue;
    seen.set([x, y, z].join(), [x, y, z]);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      queue.push([x + dx, y, z + dz], [x + dx, y - 1, z + dz]);
      if (open(x, y + 2, z)) queue.push([x + dx, y + 1, z + dz]);
    }
    if (get(x, y, z)?.name === "ladder") queue.push([x, y + 1, z]);
    if (get(x, y - 1, z)?.name === "ladder") queue.push([x, y - 1, z]);
  }
  return [...seen.values()];
}
