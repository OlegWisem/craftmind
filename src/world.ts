import { Vec3 } from "vec3";
import type { Decision, BrainModel } from "./brain.ts";
export type Point = [number, number, number];
export type Box = [number, number, number, number, number, number];
export type Zone = {
  build: Box;
  mine: Box;
  travel: Box;
  home: Point;
  dimension: string;
};
export type Config = {
  host: string;
  port: number;
  version: string;
  username: string;
  persona: string;
  zone: Zone | null;
  talk: boolean;
  reviewMinutes: number;
  dailyCalls: number;
  model?: BrainModel;
  dashboardPort: number;
  login: null | { title: string; items: string[] };
};
export function zoneAround(
  center: Point,
  surface: number,
  dimension: string,
  floor: number,
  top: number,
) {
  const [x, y, z] = center;
  const box = (radius: number, lower: number, upper: number): Box => [
    x - radius,
    Math.max(floor, lower),
    z - radius,
    x + radius,
    Math.min(top, upper),
    z + radius,
  ];
  return {
    travel: box(256, floor, top),
    mine: box(192, floor, top),
    build: box(128, surface - 48, surface + 64),
    home: [x, y, z] as Point,
    dimension,
  } satisfies Zone;
}
export const pos = (p: Point) => new Vec3(...p);
export const xyz = (v: Vec3): Point => [
  Math.floor(v.x),
  Math.floor(v.y),
  Math.floor(v.z),
];
export function inside(b: Box, v: Vec3) {
  const [x, y, z] = xyz(v);
  return (
    x >= b[0] && y >= b[1] && z >= b[2] && x <= b[3] && y <= b[4] && z <= b[5]
  );
}
export function check(c: Config) {
  if (
    !/^\w{3,16}$/.test(c.username) ||
    ![c.reviewMinutes, c.dailyCalls, c.port, c.dashboardPort].every(
      (v) => Number.isSafeInteger(v) && v > 0,
    ) ||
    c.reviewMinutes < 15 ||
    typeof c.talk !== "boolean"
  )
    throw Error("config");
  const z = c.zone;
  if (!z) return;
  for (const b of [z.mine, z.build, z.travel]) {
    if (
      b.length !== 6 ||
      !b.every(Number.isSafeInteger) ||
      b.slice(0, 3).some((n, i) => n > b[i + 3]) ||
      !inside(z.travel, pos([b[0], b[1], b[2]])) ||
      !inside(z.travel, pos([b[3], b[4], b[5]]))
    )
      throw Error("zone bounds");
  }
  if (
    !z.dimension ||
    z.home.length !== 3 ||
    !z.home.every(Number.isSafeInteger) ||
    !inside(z.travel, pos(z.home)) ||
    inside(z.mine, pos(z.home)) ||
    [0, 1, 2].every(
      (i) => z.mine[i] <= z.build[i + 3] && z.build[i] <= z.mine[i + 3],
    )
  )
    throw Error("home or overlapping zones");
}
export type Cell = { at: Point; name: string };
export function house(base: Point, d: Decision, timber = false) {
  const blocks: Cell[] = [];
  const [x, y, z] = base,
    w = d.width,
    l = d.length,
    mid = (w - 1) / 2;
  for (let h = 0; h <= (d.roof === "flat" ? 4 : 5); h++) {
    for (let i = 0; i < w; i++)
      for (let k = 0; k < l; k++) {
        const side = i === 0 || i === w - 1,
          end = k === 0 || k === l - 1;
        let name = d.wood + "_planks";
        if (h === 0) name = timber ? d.wood + "_planks" : "cobblestone";
        else if (h < 4) {
          if (!(side || end) || (k === 0 && i === mid && h < 3)) continue;
          if (side && end) name = d.wood + "_log";
        } else if (h === 5 && (side || end)) continue;
        blocks.push({ at: [x + i, y + h, z + k], name });
      }
  }
  return blocks;
}
export function buildStage(
  todo: Cell[],
  access: Cell[],
  baseY: number,
  timber: boolean,
) {
  if (!timber) return [...todo, ...access];
  if (!todo.length) return [];
  const y = todo[0].at[1];
  const layer = todo.filter((cell) => cell.at[1] === y);
  return y === baseY ? layer : [...layer, ...access];
}
export function materials(cells: Cell[]) {
  const m: Record<string, number> = {};
  for (const { name } of cells) m[name] = (m[name] ?? 0) + 1;
  return m;
}
export const ground = new Set([
  "grass_block",
  "dirt",
  "stone",
  "sand",
  "gravel",
  "podzol",
  "coarse_dirt",
]);
export const air = (s?: string) => s === "air" || s === "cave_air";
type Read = (p: Vec3) => string | undefined;
export function sites(
  zone: Zone,
  center: Vec3,
  width: number,
  length: number,
  read: Read,
) {
  const options: { at: Point; score: number }[] = [];
  const cache = new Map<string, string | undefined>();
  const lookup = (v: Vec3) => {
    const k = v.toString();
    if (!cache.has(k)) cache.set(k, read(v));
    return cache.get(k);
  };
  const [cx, cy, cz] = xyz(center);
  for (
    let x = Math.max(cx - 16, zone.build[0] + 1);
    x <= Math.min(cx + 16, zone.build[3] - width);
    x += 2
  )
    for (
      let z = Math.max(cz - 16, zone.build[2] + 2);
      z <= Math.min(cz + 16, zone.build[5] - length);
      z += 2
    )
      for (let y = cy - 2; y <= cy + 2; y++) {
        const v = new Vec3(x, y, z);
        if (
          !inside(zone.build, v) ||
          !inside(zone.build, v.offset(width - 1, 5, length)) ||
          !inside(zone.travel, v.offset(width - 1, 0, length + 1))
        )
          continue;
        if (
          zone.home[0] >= x &&
          zone.home[0] < x + width &&
          zone.home[2] >= z &&
          zone.home[2] < z + length
        )
          continue;
        let free = true,
          water = 0;
        outer: for (let i = -1; i <= width; i++)
          for (let k = -1; k <= length + 1; k++) {
            const p = v.offset(i, 0, k);
            if (!ground.has(lookup(p.offset(0, -1, 0)) ?? "")) {
              free = false;
              break outer;
            }
            for (let h = 0; h < 6; h++)
              if (!air(lookup(p.offset(0, h, 0)))) {
                free = false;
                break outer;
              }
          }
        if (!free) continue;
        for (const dx of [-5, width + 4])
          for (let dz = 0; dz < length; dz++)
            if (lookup(v.offset(dx, -1, dz)) === "water") water++;
        options.push({
          at: xyz(v),
          score: water * 4 - v.distanceTo(pos(zone.home)),
        });
      }
  return options.sort((a, b) => b.score - a.score).slice(0, 5);
}
export function diff(cells: Cell[], read: Read) {
  const todo: Cell[] = [],
    conflict: Cell[] = [],
    unknown: Cell[] = [];
  for (const cell of cells) {
    const name = read(pos(cell.at));
    if (!name) unknown.push(cell);
    else if (air(name)) todo.push(cell);
    else if (name !== cell.name) conflict.push(cell);
  }
  return { todo, conflict, unknown };
}

// An outside staircase keeps the builder on solid ground all the way to the roof.
export function stairs([x, y, z]: Point, d: Decision, timber = false) {
  const result: Cell[] = [];
  for (let h = 0; h < 4; h++)
    for (let dx = h; dx < 4; dx++)
      result.push({
        at: [x + dx, y + h, z + d.length],
        name: timber ? d.wood + "_planks" : "cobblestone",
      });
  return result;
}
