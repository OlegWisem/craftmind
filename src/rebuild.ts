import { Vec3 } from "vec3";
import { house, pos, type Point } from "./world.ts";
import type { Decision } from "./brain.ts";

export type BuildCell = { at: Point; name: string; phase: string };

// A compact 7x7 cottage on the old 5x7 site: keeps the existing floor, door,
// chests, furnaces, marker and torches; replaces walls and roof with a larger
// base, log corner posts, glass windows, a projecting porch and a stepped
// gable roof with cobblestone trim and overhangs.
export function newCabin(
  base: Point,
  wood: string,
  oldWood = wood,
): BuildCell[] {
  const ox = base[0] - 1,
    oy = base[1],
    oz = base[2];
  const cx = ox + 3;
  const log = wood + "_log",
    plank = wood + "_planks",
    floor = oldWood + "_planks",
    door = oldWood + "_door";
  const cells = new Map<string, BuildCell>();
  const put = (x: number, y: number, z: number, name: string, phase: string) => {
    const at: Point = [x, y, z];
    const key = at.join(",");
    const old = cells.get(key);
    if (old) {
      if (old.name !== name || old.phase !== phase)
        throw Error("overlapping house cell " + key);
      return;
    }
    cells.set(key, { at, name, phase });
  };
  // Retained floor, extended one block to the west and east.
  for (let x = ox; x <= ox + 6; x++)
    for (let z = oz; z <= oz + 6; z++) put(x, oy, z, floor, "floor");
  // Walls: 3 blocks above the floor, cobblestone base, log corners.
  for (let y = oy + 1; y <= oy + 3; y++)
    for (let x = ox; x <= ox + 6; x++)
      for (let z = oz; z <= oz + 6; z++) {
        const side = x === ox || x === ox + 6;
        const end = z === oz || z === oz + 6;
        if (!side && !end) continue;
        if (side && end) {
          put(x, y, z, log, "walls");
          continue;
        }
        const doorway = x === cx && z === oz && y <= oy + 2;
        if (doorway) continue;
        const window =
          y >= oy + 2 &&
          ((side && z === oz + 3) ||
            (z === oz && (x === ox + 1 || x === ox + 5)));
        put(
          x,
          y,
          z,
          window ? "glass" : y === oy + 1 ? "cobblestone" : plank,
          "walls",
        );
      }
  put(cx, oy + 1, oz, door, "door");
  put(cx, oy + 2, oz, door, "door");
  // Projecting porch with its own roof, supported by two stone posts.
  for (const x of [ox + 1, ox + 5])
    for (let y = oy; y <= oy + 3; y++)
      put(x, y, oz - 2, "cobblestone", "porch");
  for (let z = oz - 2; z <= oz - 1; z++)
    for (let x = cx - 2; x <= cx + 2; x++)
      put(x, oy + 4, z, plank, "porch-roof");
  // Stepped gable roof, solid so every layer rests on the one below.
  for (let i = 0; i <= 3; i++) {
    const w = 3 - i,
      y = oy + 4 + i;
    for (let x = cx - w; x <= cx + w; x++)
      for (let z = oz; z <= oz + 6; z++)
        put(x, y, z, "cobblestone", "roof");
  }
  for (const x of [ox - 1, ox + 7])
    for (let z = oz; z <= oz + 6; z++)
      put(x, oy + 4, z, "cobblestone", "eaves");
  for (let x = cx - 3; x <= cx + 3; x++)
    put(x, oy + 4, oz + 7, "cobblestone", "eaves");
  return [...cells.values()];
}

export function bill(cells: { name: string }[]) {
  const items: Record<string, number> = {};
  for (const { name } of cells) items[name] = (items[name] ?? 0) + 1;
  return items;
}

// Only count stocks already in hand. Demolition drops may be lost.
export function renovationNeeds(
  missing: { name: string }[],
  wood: string,
  count: (name: string) => number,
): Record<string, number> {
  void wood;
  const materials = bill(missing);
  for (const [name, blocks] of Object.entries(materials)) {
    const match = /^([a-z_]+)_planks$/.exec(name);
    if (!match) continue;
    const logs = match[1] + "_log";
    const short = Math.max(0, blocks - count(name));
    // Reserve the structural posts before converting the remaining logs.
    if (short > 0) materials[logs] = (materials[logs] ?? 0) + Math.ceil(short / 4);
    delete materials[name];
  }
  const needs: Record<string, number> = {};
  for (const [name, blocks] of Object.entries(materials)) {
    const items = name.endsWith("_door") ? Math.ceil(blocks / 2) : blocks;
    const deficit = items - count(name);
    if (deficit > 0) needs[name] = deficit;
  }
  return needs;
}

// Build bottom-up; within each roof layer work from the supported perimeter
// inward. Returns cells in a placement order that never floats.
export function buildOrder(cells: BuildCell[]) {
  const phaseRank: Record<string, number> = {
    floor: 0,
    walls: 1,
    door: 2,
    porch: 3,
    roof: 4,
    eaves: 5,
    "porch-roof": 6,
  };
  const roofYs = cells.filter((c) => c.phase === "roof").map((c) => c.at[1]);
  const firstRoof = roofYs.length ? Math.min(...roofYs) : -1;
  const layer = cells.filter((c) => c.phase === "roof" && c.at[1] === firstRoof);
  const minX = Math.min(...layer.map((c) => c.at[0])),
    maxX = Math.max(...layer.map((c) => c.at[0])),
    minZ = Math.min(...layer.map((c) => c.at[2])),
    maxZ = Math.max(...layer.map((c) => c.at[2]));
  const edgeDistance = (c: BuildCell) =>
    Math.min(
      c.at[0] - minX,
      maxX - c.at[0],
      c.at[2] - minZ,
      maxZ - c.at[2],
    );
  return [...cells].sort((a, b) => {
    if (a.at[1] !== b.at[1]) return a.at[1] - b.at[1];
    const pa = phaseRank[a.phase] ?? 9,
      pb = phaseRank[b.phase] ?? 9;
    if (pa !== pb) return pa - pb;
    if (a.phase === "roof" && a.at[1] === firstRoof) {
      const da = edgeDistance(a),
        db = edgeDistance(b);
      if (da !== db) return da - db;
    }
    if (a.phase === "porch-roof" && a.at[2] !== b.at[2])
      return b.at[2] - a.at[2];
    return a.at[0] - b.at[0] || a.at[2] - b.at[2];
  });
}

export function rebuildPlan(
  oldBase: Point,
  oldPlan: Decision,
  wood: string,
): { plan: BuildCell[]; remove: { at: Point; name: string }[] } {
  const oldWood = oldPlan.wood || wood;
  const plan = newCabin(oldBase, wood, oldWood);
  if (oldWood !== wood) {
    const [bx, , bz] = oldBase;
    for (const cell of plan)
      if (cell.phase === "floor") {
        const [x, , z] = cell.at;
        const onOldFloor =
          x >= bx &&
          x < bx + oldPlan.width &&
          z >= bz &&
          z < bz + oldPlan.length;
        if (!onOldFloor) cell.name = wood + "_planks";
      }
  }
  const keep = new Map(
    plan.map((c) => [pos(c.at).toString(), c.name] as const),
  );
  const old = house(oldBase, oldPlan, true);
  const remove = old.filter((c) => {
    const at = pos(c.at);
    return keep.get(at.toString()) !== c.name;
  });
  return { plan, remove };
}
