import { Vec3 } from "vec3";
import { air, pos, xyz, type Point } from "./world.ts";
import type { CompiledCell, HouseLayout } from "./house.ts";
import { buildPlan, isSupportName } from "./house-build.ts";
import { acceptsLook, clickDelta, placementCandidates } from "./house-pose.ts";
import { temporaryCell } from "./house-scaffold.ts";
import type { Design } from "./house-design.ts";

/** Free ground kept around the house to walk on. */
export const APRON = 2;
// Hung or set down last: a door shuts the builder in, furniture is in the way.
export const late = (name: string) => /_door$|_bed$|^(chest|barrel|furnace|crafting_table)$/.test(name);
const isDoor = (name: string) => name.endsWith("_door");

export type Stage = {
  name: "lower" | "walls" | "loft" | "roof" | "furniture" | "door" | "clear";
  /** Cobblestone to put up before the stage, lowest first. */
  up: Point[];
  /** Cobblestone to take away before the stage, highest first. */
  down: Point[];
  includes: (cell: CompiledCell) => boolean;
  /** Where the builder may work from. A porch roof or wall top is a trap while
   * the walls go up: the next row cuts off the way back. */
  stand: (feet: Vec3) => boolean;
  /** Where `down` is dug from: the platform from indoors, not through a wall. */
  dig?: (feet: Vec3) => boolean;
};

function turned(design: Design, layout: HouseLayout) {
  const [sx, , sz] = design.blueprint.bounds.size;
  return ([x, y, z]: Point): Point => {
    const [ox, oy, oz] = layout.origin;
    const [rx, rz] = [[x, z], [sz - 1 - z, x], [sx - 1 - x, sz - 1 - z], [z, sx - 1 - x]][layout.rotation / 90];
    return [ox + rx, oy + y, oz + rz];
  };
}

/** The ground cell in front of the entrance. */
export const forecourt = (design: Design, layout: HouseLayout) => turned(design, layout)(design.approach);

/** Two solid flights beside the eaves. From their top the builder walks onto
 * the roof, whose stair courses carry it to the ridge. */
export function buildingSteps(design: Design, layout: HouseLayout): Point[] {
  const [sx, , sz] = design.blueprint.bounds.size;
  const turn = turned(design, layout), out: Point[] = [];
  const from = Math.floor(sz / 2) - 2;
  for (const x of [-1, sx])
    for (let i = 0; i < 4; i++)
      for (let y = 0; y <= i; y++) out.push(turn([x, y, from + i]));
  return out.sort((a, b) => a[1] - b[1]);
}

/** A platform two blocks high along the inside of the walls. A block is only
 * placed on a face the builder looks down on, so the upper wall rows cannot
 * be laid from the floor. The cell beside the door is the step up. */
export function wallDeck(design: Design, layout: HouseLayout): Point[] {
  const [x0, z0, x1, z1] = design.inner, door = design.blueprint.mainDoorLower[0][0];
  const taken = new Set(design.blueprint.cells.filter((c) => !late(c.name)).map((c) => c.at.join()));
  const turn = turned(design, layout), out: Point[] = [];
  for (const y of [1, 2])
    for (let x = x0; x <= x1; x++)
      for (let z = z0; z <= z1; z++) {
        if (x !== x0 && x !== x1 && z !== z0 && z !== z1) continue;
        if ((x === door && z === z0) || (y === 2 && x === door - 1 && z === z0)) continue;
        if (!taken.has([x, y, z].join())) out.push(turn([x, y, z]));
      }
  return out;
}

/** The deck is taken away from the end farthest from its step, so that the
 * builder always keeps the way down. */
function deckDown(deck: Point[], step: Point) {
  const steps = new Map([[step.join(), 0]]), queue = [step], floor = step[1];
  const columns = new Set(deck.map(([x, , z]) => [x, floor, z].join()));
  while (queue.length) {
    const [x, y, z] = queue.shift()!;
    for (const next of [[x + 1, y, z], [x - 1, y, z], [x, y, z + 1], [x, y, z - 1]] as Point[]) {
      if (steps.has(next.join()) || !columns.has(next.join())) continue;
      steps.set(next.join(), steps.get([x, y, z].join())! + 1);
      queue.push(next);
    }
  }
  const far = ([x, , z]: Point) => steps.get([x, floor, z].join()) ?? Infinity;
  return [...deck].sort((a, b) => b[1] - a[1] || far(b) - far(a));
}

export function buildStages(design: Design, layout: HouseLayout): Stage[] {
  const deck = wallDeck(design, layout), steps = buildingSteps(design, layout);
  const step = turned(design, layout)([design.blueprint.mainDoorLower[0][0] - 1, 1, design.inner[1]]);
  const turn = turned(design, layout), [doorX, , doorZ] = design.blueprint.mainDoorLower[0];
  const area = (from: Point, to: Point) => {
    const [a, b] = [turn(from), turn(to)];
    return (p: Vec3) => [0, 2].every((i) => {
      const v = Math.floor(i ? p.z : p.x);
      return v >= Math.min(a[i], b[i]) && v <= Math.max(a[i], b[i]);
    });
  };
  const flat = ([x0, z0, x1, z1]: Design["inner"]) => area([x0, 0, z0], [x1, 0, z1]);
  const indoors = flat(design.inner), base = flat(design.outline);
  const entry = area([doorX, 0, 0], [doorX, 0, doorZ]);
  // Not on the ledge in front of the panels: posts and chimney close it off.
  const low = (p: Vec3) => {
    const height = p.y - layout.origin[1];
    return indoors(p) ? height < 3.6 : height < 1.6 && (!base(p) || entry(p));
  };
  // A builder who steps into a ladder climbs instead of walking on.
  const ladders = new Set(layout.cells.filter((c) => c.name === "ladder").map((c) => c.at.join()));
  const off = (test: (p: Vec3) => boolean) => (p: Vec3) => !ladders.has(xyz(p.floored()).join()) && test(p);
  const anywhere = () => true;
  // The roof closes over the loft; a builder left up there could not get out.
  const cover = new Map<string, number>();
  for (const { at: [x, y, z] } of layout.cells) cover.set([x, z].join(), Math.max(y, cover.get([x, z].join()) ?? y));
  const open = (p: Vec3) => !indoors(p) || p.y < layout.origin[1] + 3.6 ||
    p.y > (cover.get([Math.floor(p.x), Math.floor(p.z)].join()) ?? -Infinity);
  const height = (c: CompiledCell) => c.at[1] - layout.origin[1];
  // An upper floor takes the headroom above the platform, so it follows the walls.
  const loft = (c: CompiledCell) => height(c) > 3 && indoors(pos(c.at));
  const stages: Stage[] = [
    { name: "lower", up: [], down: [], includes: (c) => !late(c.name) && height(c) <= 2, stand: low },
    { name: "walls", up: deck, down: [], includes: (c) => !late(c.name) && c.phase !== "roof" && !loft(c), stand: low },
    { name: "loft", up: [], down: [], includes: (c) => !late(c.name) && c.phase !== "roof", stand: low },
    { name: "roof", up: steps, down: [], includes: (c) => !late(c.name), stand: open },
    { name: "furniture", up: [], down: deckDown(deck, step), includes: (c) => !isDoor(c.name), stand: low, dig: (p) => indoors(p) && low(p) },
    { name: "door", up: [], down: [], includes: () => true, stand: low },
    { name: "clear", up: [], down: [...steps].sort((a, b) => b[1] - a[1]), includes: () => true, stand: anywhere },
  ];
  return stages.map((stage) => ({ ...stage, stand: off(stage.stand) }));
}

const soft = /^(wall_torch|torch|ladder)$/;
const poorFloor = /_fence$|_pane$|_door$/;

export type StageRecord = {
  name: string;
  blocks: number;
  items: Record<string, number>;
  /** Temporary blocks put up and taken away before the stage. */
  up: number;
  down: number;
  /** Where the builder can work from, relative to the origin. */
  stands: Point[];
};
export type BuildOrder = "sections" | "layers";

export const scheduleProblems = (design: Design, layout: HouseLayout) => dryRun(design, layout).problems;

/** Dry run of the whole job: every block needs a reachable place to stand,
 * a face to click and the right viewing direction at the time it is due.
 * Reports the blocks that could not be laid and what each stage takes.
 * `plain` tries the same house without stages and temporary blocks. */
export function dryRun(design: Design, layout: HouseLayout, { order = "sections" as BuildOrder, plain = false } = {}) {
  const plan = buildPlan(layout), ground = layout.origin[1];
  // Cells are looked up millions of times, so they are kept by number and
  // what matters about a block is worked out once for its name.
  const number = (x: number, y: number, z: number) => ((y + 512) * 8192 + x + 4096) * 8192 + z + 4096;
  const cells = new Map<number, string>();
  const world = {
    has: ([x, y, z]: Point) => cells.has(number(x, y, z)),
    set: ([x, y, z]: Point, name: string) => cells.set(number(x, y, z), name),
    delete: ([x, y, z]: Point) => cells.delete(number(x, y, z)),
  };
  const remembered = <T>(work: (name: string) => T) => {
    const known = new Map<string, T>();
    return (name: string) => {
      if (!known.has(name)) known.set(name, work(name));
      return known.get(name)!;
    };
  };
  const passable = remembered((name) => air(name) || soft.test(name));
  const badFloor = remembered((name) => poorFloor.test(name));
  const support = remembered((name) => isSupportName(name));
  const read = (x: number, y: number, z: number) => y < ground ? "stone" : cells.get(number(x, y, z)) ?? "air";
  const [x0, , z0, x1, y1, z1] = layout.bounds;
  const clear = (x: number, y: number, z: number) => passable(read(x, y, z));
  let allowed: Stage["stand"] = () => true;
  const stand = (x: number, y: number, z: number) =>
    x >= x0 - APRON && x <= x1 + APRON && z >= z0 - APRON && z <= z1 + APRON && y >= ground && y <= y1 + 2 &&
    clear(x, y, z) && clear(x, y + 1, z) && !clear(x, y - 1, z) && !badFloor(read(x, y - 1, z)) &&
    allowed(new Vec3(x, y, z));
  const start = turned(design, layout)(design.approach);
  const reachable = () => {
    const seen = new Set<number>(), out: Point[] = [], queue: Point[] = [start];
    for (let i = 0; i < queue.length; i++) {
      const [x, y, z] = queue[i], key = number(x, y, z);
      if (seen.has(key)) continue;
      seen.add(key);
      if (!stand(x, y, z)) continue;
      out.push(queue[i]);
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        queue.push([x + dx, y, z + dz]);
        if (clear(x + dx, y + 1, z + dz)) queue.push([x + dx, y - 1, z + dz]);
        if (clear(x, y + 2, z)) queue.push([x + dx, y + 1, z + dz]);
      }
    }
    return out;
  };
  const eyes = ([x, y, z]: Point) => {
    const floor = read(x, y - 1, z);
    // Slabs and the front of a stair carry the builder half a block lower.
    const drops = /_slab$/.test(floor) ? [0.5] : /_stairs$/.test(floor) ? [0, 0.5] : [0];
    return drops.map((d) => new Vec3(x + 0.5, y - d + 1.27, z + 0.5));
  };
  const placeable = (cell: CompiledCell, also: Point[], stands: Point[]) => {
    const target = pos(cell.at);
    for (const pose of placementCandidates(cell)) {
      const anchor = target.minus(pose.dir);
      if (!support(read(anchor.x, anchor.y, anchor.z))) continue;
      const point = anchor.plus(clickDelta(pose));
      const from = stands.find((s) =>
        ![cell.at, ...also].some((p) => p[0] === s[0] && p[2] === s[2] && p[1] >= s[1] - 1 && p[1] <= s[1] + 1) &&
        Math.abs(s[0] - target.x) <= 3 && Math.abs(s[2] - target.z) <= 3 &&
        eyes(s).every((eye) => {
          const delta = point.minus(eye);
          return delta.norm() <= 4.3 && delta.norm() >= 0.45 && acceptsLook(pose, delta);
        }));
      if (from) return from;
    }
  };
  const problems: string[] = [], records: StageRecord[] = [];
  const lay = (stage: string, todo: CompiledCell[], record?: StageRecord) => {
    let left = todo;
    while (left.length) {
      const stands = reachable();
      const before = left.length;
      left = left.filter((cell) => {
        const pair = record ? plan.pairPrimary.get(plan.cells.indexOf(cell)) : undefined;
        const other = pair === undefined ? undefined : plan.cells[pair];
        const from = placeable(cell, other ? [other.at] : [], stands);
        if (!from) return true;
        if (record) {
          const { item } = plan.meta[plan.cells.indexOf(cell)], at = xyz(pos(from).minus(pos(layout.origin)));
          record.items[item] = (record.items[item] ?? 0) + 1;
          if (!record.stands.some((p) => p.join() === at.join())) record.stands.push(at);
        }
        world.set(cell.at, cell.name);
        if (other) world.set(other.at, other.name);
        return false;
      });
      if (left.length === before) break;
    }
    return left;
  };
  const report = (stage: string, left: CompiledCell[]) => {
    for (const cell of left) {
      problems.push(stage + ": no place to stand for " + cell.name + " " + cell.local);
      world.set(cell.at, cell.name);
    }
  };
  const whole: Stage = { name: "lower", up: [], down: [], includes: () => true, stand: () => true };
  for (const stage of plain ? [whole] : buildStages(design, layout)) {
    allowed = () => true;
    for (const at of stage.down) {
      const p = pos(at).offset(0.5, 0.5, 0.5);
      if (!reachable().some((s) => (stage.dig ?? stage.stand)(pos(s)) && !(s[0] === at[0] && s[2] === at[2] && s[1] === at[1] + 1) &&
        eyes(s).every((eye) => eye.offset(0, 0.35, 0).distanceTo(p) <= 4.3)))
        problems.push(stage.name + ": step cannot be removed " + at);
      world.delete(at);
    }
    allowed = stage.stand;
    for (const at of stage.up)
      if (world.has(at)) problems.push(stage.name + ": step overlaps the house " + at);
    report(stage.name + " steps", lay(stage.name, stage.up.map((at) => temporaryCell(layout, at))));
    const due = plan.cells.filter((c, i) => stage.includes(c) && !world.has(c.at) && !plan.meta[i].secondary);
    const record: StageRecord = { name: stage.name, blocks: due.length, items: {}, up: stage.up.length, down: stage.down.length, stands: [] };
    // Layer by layer, only what needs a later block to hold on to waits.
    const levels = order === "layers" ? [...new Set(due.map((c) => c.at[1]))].sort((a, b) => a - b) : [Infinity];
    let left: CompiledCell[] = [];
    for (const y of levels) left = lay(stage.name, [...left, ...due.filter((c) => y === Infinity || c.at[1] === y)], record);
    report(stage.name, left);
    records.push(record);
  }
  return { problems, stages: records };
}
