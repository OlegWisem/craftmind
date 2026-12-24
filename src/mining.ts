import { Vec3 } from "vec3";
import type { Point } from "./world.ts";

// Only use this view for footing and surrounding terrain, never for deciding
// what to dig. An unrelated build or a replaced support stays visible.
export function mineFloorReader(
  read: (p: Vec3) => string | undefined, bridges: Point[],
) {
  return (p: Vec3) => {
    const name = read(p);
    if (name !== "cobblestone") return name;
    return bridges.some(([x, y, z]) => p.x === x && p.y === y && p.z === z)
      ? "stone" : name;
  };
}

const adjacent = [
  new Vec3(0, 1, 0), new Vec3(0, -1, 0),
  new Vec3(1, 0, 0), new Vec3(-1, 0, 0),
  new Vec3(0, 0, 1), new Vec3(0, 0, -1),
];

// Wider terrain scans allow nearby water. Read all six neighbours again
// directly before a dig, since walking and equipping can take several seconds.
export function mineFaceHazard(read: (p: Vec3) => string | undefined, target: Vec3) {
  for (const d of adjacent) {
    const name = read(target.plus(d));
    if (!name || name === "water" || name === "lava" ||
        (d.y === 1 && ["sand", "red_sand", "gravel"].includes(name)))
      return name ?? "unloaded";
  }
}

// A 1-wide, 2-high branch mine leaves the ceiling intact and exposes more
// ore per block mined than the old 3-high serpentine. Branches are spaced
// 3 blocks apart (two-block pillars). The Minecraft Wiki rates spacing 3
// as ~98% thorough while avoiding the wasted work of a one-block pillar.
export const branchSpacing = 3;
export const torchClearance = 6;
export const torchLightThreshold = 8;

export function mineCells(p: Vec3) {
  return [p, p.offset(0, 1, 0)];
}

/** A persisted staircase remains valid after its first step has been opened.
 * Requiring a natural block in path[1] rejected the saved route on the very
 * next mining slice, so every freshly chosen staircase was discarded after
 * one cut. Accept either untouched natural ground or an already passable
 * cell, while still rejecting protected or flooded steps. */
export function savedFreshStartValid(
  path: Vec3[],
  read: (p: Vec3) => string | undefined,
  options: {
    surface: boolean;
    protectedFloor: Set<string>;
    natural: RegExp;
    pass: (p: Vec3) => boolean;
    clear: (p: Vec3, surface: boolean) => boolean;
    directions: Vec3[];
  },
) {
  if (path.length < 2) return false;
  const cells = mineCells(path[1]);
  return cells.every((p) => {
    if (options.protectedFloor.has(p.toString())) return false;
    const name = read(p) ?? "";
    if (!options.pass(p)) {
      const ground =
        options.natural.test(name) ||
        (options.surface && name === "grass_block");
      if (!ground || !options.clear(p, options.surface)) return false;
    }
    return options.directions.every(
      (d) => !["water", "lava"].includes(read(p.plus(d)) ?? ""),
    );
  });
}

export type TorchSituation = {
  blockLight: number;
  skyLight: number;
  night: boolean;
  nearestTorch: number | null;
  floorSolid: boolean;
  alreadyTorch: boolean;
};

export function torchNeeded(x: TorchSituation) {
  if (!x.floorSolid || x.alreadyTorch) return false;
  if (x.nearestTorch !== null && x.nearestTorch <= torchClearance) return false;
  const light = Math.max(x.blockLight, x.night ? 0 : x.skyLight);
  return light < torchLightThreshold;
}

export type TorchPlacement = {
  cell: Vec3;
  support: Vec3;
  face: Vec3;
  wall: boolean;
};

/** Pick safe places for a tunnel torch. Wall torches come first, at head
 * height before feet height, so a descending staircase never mounts a torch
 * on the floor block it is about to mine. A floor torch is offered only as a
 * fallback on a support that is not reserved by the mining route. */
export function torchPlacements(
  feet: Vec3,
  options: {
    isOpen: (p: Vec3) => boolean;
    isFloorSolid: (p: Vec3) => boolean;
    isSupport: (p: Vec3) => boolean;
    reserved: (p: Vec3) => boolean;
  },
): TorchPlacement[] {
  const out: TorchPlacement[] = [];
  const sides = [
    new Vec3(1, 0, 0),
    new Vec3(-1, 0, 0),
    new Vec3(0, 0, 1),
    new Vec3(0, 0, -1),
  ];
  for (const dy of [1, 0]) {
    const cell = feet.offset(0, dy, 0);
    if (!options.isOpen(cell)) continue;
    for (const side of sides) {
      const support = cell.plus(side);
      if (options.reserved(support) || !options.isSupport(support)) continue;
      out.push({ cell, support, face: cell.minus(support), wall: true });
    }
  }
  const floor = feet.offset(0, -1, 0);
  if (
    options.isOpen(feet) &&
    options.isFloorSolid(floor) &&
    !options.reserved(floor)
  )
    out.push({
      cell: feet,
      support: floor,
      face: new Vec3(0, 1, 0),
      wall: false,
    });
  return out;
}

export function legacyMinePath(base: Vec3) {
  const entrance = base.offset(5, 0, -1);
  const path = [entrance];
  for (let i = 1; i <= 8; i++) path.push(entrance.offset(0, -i, i));
  for (const [dx, dz, length, dy = -1] of [
    [-1, 0, 5, 0],
    [0, 1, 2],
    [-1, 0, 9],
    [0, -1, 2],
    [-1, 0, 6],
    [-1, 0, 2],
    [-1, 0, 5, 0],
    [0, -1, 10],
    [1, 0, 9],
  ]) {
    for (let j = 0; j < length; j++) path.push(path.at(-1)!.offset(dx, dy, dz));
  }
  for (let i = 1; i <= 12; i++) path.push(path.at(-1)!.offset(0, 0, 1));
  for (let i = 1; i <= 16; i++) path.push(path.at(-1)!.offset(1, 0, 0));
  return path;
}

function eastWestLine(from: Vec3, toX: number) {
  const out: Vec3[] = [];
  const step = Math.sign(toX - from.x);
  if (!step) return out;
  for (let x = from.x + step; step > 0 ? x <= toX : x >= toX; x += step)
    out.push(new Vec3(x, from.y, from.z));
  return out;
}

function northSouthLine(from: Vec3, toZ: number) {
  const out: Vec3[] = [];
  const step = Math.sign(toZ - from.z);
  if (!step) return out;
  for (let z = from.z + step; step > 0 ? z <= toZ : z >= toZ; z += step)
    out.push(new Vec3(from.x, from.y, z));
  return out;
}

export type MinePlan = {
  legacy: Vec3[];
  gallery: Vec3[];
  branches: { entrance: Vec3; cells: Vec3[] }[];
};

export function minePlan(
  base: Vec3,
  tier: "legacy" | "iron" | "diamond" = "legacy",
): MinePlan {
  const legacy = legacyMinePath(base);
  if (tier === "legacy") return { legacy, gallery: [], branches: [] };
  const last = legacy.at(-1)!;
  if (tier === "iron") {
    // A spine and three-block-spaced crosscuts expressed relative to the
    // selected base. The executor checks the loaded terrain before every step.
    const east = base.x + 17;
    const north = base.z - 3;
    const gallery = [
      ...eastWestLine(last, east),
      ...northSouthLine(new Vec3(east, last.y, last.z), north),
    ];
    const branches: MinePlan["branches"] = [];
    const upper = new Set(legacy.filter(p => p.y > last.y).map(p=>p.toString()));
    for (let z = last.z - branchSpacing; z >= north; z -= branchSpacing) {
      const entrance = new Vec3(east, last.y, z);
      const cells: Vec3[] = [];
      for (const p of eastWestLine(entrance, base.x - 20)) {
        if ([1,2].some(dy=>upper.has(p.offset(0,dy,0).toString()))) break;
        cells.push(p);
      }
      if (cells.length) branches.push({ entrance, cells });
    }
    return { legacy, gallery, branches };
  }
  // The deeper diamond route stays deliberately conservative: descend
  // diagonally from the legacy drift, then extend as before. Water pockets
  // are checked cell by cell during execution.
  const gallery: Vec3[] = [];
  const line = (dx: number, dz: number, n: number, descend = false) => {
    for (let i = 0; i < n; i++)
      gallery.push((gallery.at(-1) ?? last).offset(dx, descend ? -1 : 0, dz));
  };
  gallery.push(last.offset(0, 0, 1));
  for (let i = 1; i <= 9; i++) gallery.push(gallery.at(-1)!.offset(-1, -1, 0));
  line(0, -1, 14);
  line(1, 0, 10);
  for (let i = 0; i < 4; i++) {
    line(0, 1, 3);
    line(i % 2 ? 1 : -1, 0, 24);
  }
  return { legacy, gallery, branches: [] };
}

export function mineRoute(
  base: Vec3,
  tier: "legacy" | "iron" | "diamond" = "legacy",
) {
  const plan = minePlan(base, tier);
  return [
    ...plan.legacy,
    ...plan.gallery,
    ...plan.branches.flatMap((branch) => branch.cells),
  ];
}

// A new staircase/gallery is built from a confirmed dry stand. Keep each
// step adjacent; a descending step is one block forward and one block down.
// A different direction is chosen when the current gallery reaches a limit.
export function freshMinePath(
  start: Vec3, direction: Vec3, level: number,
  allowed: (p: Vec3) => boolean, length = 28, levelStart = 2,
) {
  const path = [start];
  for (let i = 0; i < length; i++) {
    const here = path.at(-1)!;
    const next = here.plus(direction).offset(0, here.y > level && i >= levelStart ? -1 : 0, 0);
    if (![next.offset(0, -1, 0), ...mineCells(next),
      ...(next.y < here.y ? [next.offset(0, 2, 0)] : [])].every(allowed)) break;
    path.push(next);
  }
  return path;
}

export function miningLevel(tier: "iron" | "diamond", surface: number, floor: number) {
  return Math.max(floor + 6, Math.min(surface - 12, tier === "iron" ? 16 : floor + 6));
}
