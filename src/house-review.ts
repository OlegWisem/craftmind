import type { BlueprintCell } from "./house.ts";
import { compileHouse, type HouseProject } from "./house.ts";
import { scheduleProblems } from "./house-schedule.ts";
import { buildBill, buildPlan, supportFrontier } from "./house-build.ts";
import { houseRecipes, productionBill } from "./house-production.ts";
import { walkable, type Design } from "./house-design.ts";
import { contrast } from "./house-preview.ts";
import type { Point } from "./world.ts";

type Registry = {
  blocksByName: Record<string, { states?: { name: string; type: string; num_values: number; values?: (string | number)[] }[] }>;
};
const steps: Point[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const away: Record<string, Point> = { north: [0, 0, 1], south: [0, 0, -1], west: [1, 0, 0], east: [-1, 0, 0] };
const add = (a: Point, b: Point) => a.map((v, i) => v + b[i]) as Point;
const thin = /_door$|torch$|^ladder$|_fence$|_pane$|_bed$|_slab$|_stairs$/;

export function legalState(cell: BlueprintCell, registry: Registry) {
  const block = registry.blocksByName[cell.name];
  if (!block) return "unknown block " + cell.name;
  for (const [key, value] of Object.entries(cell.state)) {
    const state = block.states?.find((s) => s.name === key);
    if (!state) return cell.name + " has no state " + key;
    const values = state.type === "bool" ? ["true", "false"]
      : (state.values ?? Array.from({ length: state.num_values }, (_, i) => i)).map(String);
    if (!values.includes(value)) return cell.name + " cannot have " + key + "=" + value;
  }
}

/** Air inside must not touch the open: monsters use any gap. */
function leaks(design: Design) {
  const [sx, sy, sz] = design.blueprint.bounds.size;
  const solid = new Set(design.blueprint.cells
    .filter((c) => !/torch$|^ladder$|_bed$/.test(c.name)).map((c) => c.at.join()));
  const seen = new Set<string>();
  const queue = design.room.filter((p) => !solid.has(p.join())).slice(0, 1);
  while (queue.length) {
    const p = queue.pop()!;
    if (solid.has(p.join()) || seen.has(p.join())) continue;
    if (p.some((v, i) => v < 0 || v >= [sx, sy, sz][i])) return true;
    seen.add(p.join());
    for (const d of steps) queue.push(add(p, d));
  }
  return false;
}

const testProject = (rotation: number, origin: Point): HouseProject => ({
  id: "design-check", status: "draft", phase: "design", blueprint: "", size: [1, 1, 1], generated: true,
  palette: { wood: { preferred: "", alternative: "", selected: null }, wall: "", roof: { preferred: "", alternatives: [], selected: null } },
  plot: { marker: [0, 0, 0], knownHorizontalBounds: [0, 0, 0, 0], candidateOrigin: origin, confirmedOrigin: null, rotation },
});

export function rawMaterials(design: Design) {
  const layout = compileHouse(testProject(0, [0, 0, 0]), design.blueprint);
  const items = buildBill(layout);
  const { brief } = design;
  return { items, raw: productionBill(items, {}, houseRecipes(brief.wood, brief.accent)).raw };
}

/** Every reason this design must not be built; an empty list means valid. */
const schedules = new Map<string, string[]>();
/** The dry run depends on the shape only, so other woods reuse its result. */
function scheduled(design: Design) {
  const { style, width, depth, stone, glass, bed } = design.brief;
  const key = [style, width, depth, stone, glass, bed, design.blueprint.blockCount].join();
  let known = schedules.get(key);
  if (!known) schedules.set(key, known = scheduleProblems(design, compileHouse(testProject(0, [0, 0, 0]), design.blueprint)));
  return known;
}

export function designProblems(design: Design, registry: Registry, obtainable?: (raw: string) => boolean): string[] {
  const problems: string[] = [];
  const { blueprint, stations, brief } = design;
  const at = new Map<string, BlueprintCell>();
  const [sx, sy, sz] = blueprint.bounds.size;
  for (const cell of blueprint.cells) {
    if (at.has(cell.at.join())) problems.push("overlapping cell " + cell.at);
    at.set(cell.at.join(), cell);
    if (cell.at.some((v, i) => v < 0 || v >= [sx, sy, sz][i])) problems.push("cell outside bounds " + cell.at);
    const bad = legalState(cell, registry);
    if (bad) problems.push(bad);
  }
  for (const cell of blueprint.cells) {
    if (/^(wall_torch|ladder)$/.test(cell.name)) {
      const back = at.get(add(cell.at, away[cell.state.facing]).join());
      if (!back || thin.test(back.name)) problems.push(cell.name + " without a wall at " + cell.at);
    }
    if (/_(pane|fence)$/.test(cell.name))
      for (const side of ["north", "south", "east", "west"]) {
        const [x, y, z] = away[side];
        const next = at.get(add(cell.at, [-x, y, -z]).join());
        const joins = !!next && (next.name === cell.name || !thin.test(next.name));
        if (String(joins) !== cell.state[side]) problems.push("wrong " + side + " connection at " + cell.at);
      }
  }
  // The compiler refuses such cells, so stop at a readable list.
  if (problems.length) return [...new Set(problems)];
  // Turned houses must stand up too; the executor places the turned states.
  for (const rotation of [0, 90, 180, 270]) {
    const layout = compileHouse(testProject(rotation, [0, 0, 0]), blueprint);
    const plan = buildPlan(layout);
    const { remaining } = supportFrontier(layout, {
      readAt: (p) => ({ name: p[1] < 0 ? "grass_block" : "air", state: {} }),
    }, plan);
    if (remaining.length) problems.push("unsupported at " + rotation + " degrees: " + remaining[0].name + " " + remaining[0].local);
    const door = layout.cells.find((c) => c.at.join() === layout.mainDoorLower[0]?.join());
    if (!door?.name.endsWith("_door")) problems.push("main door missing at " + rotation);
  }
  if (problems.length) return [...new Set(problems)];
  problems.push(...scheduled(design));
  const reached = new Set(walkable(design).map(String));
  if (!reached.has(String(blueprint.mainDoorLower[0]))) problems.push("entry cannot be walked");
  for (const [name, p] of Object.entries(stations))
    if (!steps.some((d) => reached.has(String(add(p, d))))) problems.push("cannot reach " + name);
  for (const name of ["furnace", "crafting", "chest", ...(brief.bed ? ["bed"] : [])])
    if (!stations[name]) problems.push("missing " + name);
  if (brief.style === "hall" && !design.room.some((p) => p[1] > 4)) problems.push("loft cannot be reached");
  if (design.room.filter((p) => p[1] === 1).length < 12) problems.push("room too small");
  if (leaks(design)) problems.push("house is not enclosed");
  if (obtainable)
    for (const raw of Object.keys(rawMaterials(design).raw))
      if (!obtainable(raw)) problems.push("no source of " + raw);
  return [...new Set(problems)];
}

export type Score = { score: 0 | 1 | 2; why: string };
/** Measured part of the rubric in docs/design/medieval.md. It ranks valid
 * designs; it does not replace looking at the preview. */
export function reviewDesign(design: Design): Record<string, Score> {
  const { cells, bounds } = design.blueprint, { roles } = design;
  const grade = (value: number, ok: number, good: number, why: string): Score => ({
    score: value >= good ? 2 : value >= ok ? 1 : 0, why,
  });
  const roof = cells.filter((c) => c.phase === "roof" && /_stairs$/.test(c.name));
  const roofHeight = Math.max(...roof.map((c) => c.at[1])) - 3;
  const ratio = roofHeight / 4;
  // How many distinct planes the front has, seen straight on.
  const [w, h] = bounds.size;
  const planes = new Set<number>();
  for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) {
    const z = Math.min(...cells.filter((c) => c.at[0] === x && c.at[1] === y).map((c) => c.at[2]));
    if (Number.isFinite(z)) planes.add(z);
  }
  const cover = contrast(roles.wall, roles.roof.block);
  const frame = contrast(roles.wall, roles.frame);
  const windows = cells.filter((c) => c.name === roles.window && c.at[1] <= 3).length;
  const floor = design.room.filter((p) => p[1] === 1).length;
  const kinds = Object.keys(rawMaterials(design).raw).length;
  const round = (n: number) => n.toFixed(2);
  return {
    silhouette: grade(-Math.abs(ratio - 1.25), -0.75, -0.4, "roof to wall height " + round(ratio)),
    depth: grade(planes.size, 3, 5, planes.size + " front planes"),
    palette: grade(Math.min(cover, frame), 0.12, 0.2, "roof contrast " + round(cover) + ", frame contrast " + round(frame)),
    rhythm: grade(windows, 6, 8, windows + " window cells"),
    interior: grade(floor, 12, 20, floor + " walkable floor cells"),
    supply: grade(-kinds, -9, -7, kinds + " raw materials"),
  };
}
export const totalScore = (review: Record<string, Score>) =>
  Object.values(review).reduce((n, r) => n + r.score, 0);
