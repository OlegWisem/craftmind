import { Vec3 } from "vec3";
import { air, inside, xyz, type Point, type Zone } from "./world.ts";

export type Read = (p: Vec3) => string | undefined;
export type Reason =
  | "outside-zone"
  | "protected"
  | "near-structure"
  | "unloaded"
  | "water"
  | "uneven-ground"
  | "unsuitable-ground"
  | "obstructed"
  | "no-wood-nearby";
export type Rules = {
  width: number;
  length: number;
  ground: RegExp;
  plants: Set<string>;
};
export type Trees = { wood: string; positions: Vec3[] }[];
export type Resource = { count: number; nearest: number | null; capped: boolean };
export type Candidate = {
  base: Point;
  marker: Point;
  wood: string;
  score: number;
  parts: {
    woodCount: number;
    woodDistance: number;
    travel: number;
    water: number;
    stone: number;
    preferred: number;
  };
};
export type SiteSurvey = {
  version: 1;
  at: number;
  center: Point;
  radius: number;
  // Columns sampled inside the radius; unknown ones were not loaded.
  coverage: { sampled: number; unknown: number };
  // Exposed blocks and visible animals only. Distances are straight lines:
  // no route to them has been proven.
  resources: Record<string, Resource>;
  candidates: Candidate[];
  rejected: Partial<Record<Reason, { count: number; example: Point }>>;
  chosen?: Candidate;
  palette: {
    wood?: string;
    stone?: "cobblestone";
    sand: boolean;
    clay: boolean;
    missing: string[];
    preferredUnavailable?: string;
  };
};
export type SurveyInput = {
  center: Vec3;
  radius: number;
  read: Read;
  rules: Rules;
  // Land protection: false for any cell the player may not change.
  allowed: (p: Vec3) => boolean;
  zone?: Zone;
  trees: Trees;
  finds: Record<string, Vec3[]>;
  cap: number;
  preferredWood?: string;
  now: number;
};

const padOffsets = [
  [-2, 2],
  [2, -2],
] as const;
// Keep clear of anything that looks built or farmed by someone.
const STRUCTURE_MARGIN = 3;

export function footprintProblem(
  origin: Vec3,
  input: Pick<SurveyInput, "read" | "rules" | "allowed" | "zone" | "finds">,
): Reason | undefined {
  const { read, rules, allowed, zone } = input;
  const pads = padOffsets.map(([x, z]) => origin.offset(x, 0, z));
  if (
    zone &&
    ![origin.offset(-8, -4, -8), origin.offset(8, 12, 8), pads[0]].every((p) =>
      inside(zone.build, p),
    )
  )
    return "outside-zone";
  const cells = [...pads];
  for (let dx = 0; dx < rules.width; dx++)
    for (let dz = 0; dz <= rules.length + 1; dz++)
      cells.push(origin.offset(dx, 0, dz));
  if (
    !cells.every((p) =>
      [-1, 0, 5].every((dy) => allowed(p.offset(0, dy, 0))),
    )
  )
    return "protected";
  if (
    (input.finds.structures ?? []).some(
      (s) =>
        Math.abs(s.y - origin.y) <= 6 &&
        s.x >= origin.x - STRUCTURE_MARGIN &&
        s.x < origin.x + rules.width + STRUCTURE_MARGIN &&
        s.z >= origin.z - STRUCTURE_MARGIN &&
        s.z <= origin.z + rules.length + 1 + STRUCTURE_MARGIN,
    )
  )
    return "near-structure";
  for (const p of cells) {
    const below = read(p.offset(0, -1, 0));
    if (below === undefined) return "unloaded";
    if (below === "water" || below === "lava") return "water";
    if (air(below)) return "uneven-ground";
    if (!rules.ground.test(below)) return "unsuitable-ground";
  }
  for (const p of cells) {
    const pad = pads.includes(p);
    for (let dy = 0; dy <= (pad ? 0 : 5); dy++) {
      const name = read(p.offset(0, dy, 0));
      if (name === undefined) return "unloaded";
      if (name === "water" || name === "lava") return "water";
      if (!air(name) && !(dy === 0 && rules.plants.has(name)))
        return "obstructed";
    }
  }
}

function woodFor(origin: Vec3, trees: Trees, preferred?: string) {
  const options = trees
    .filter((t) => t.positions.length)
    .map(({ wood, positions }) => ({
      wood,
      count: positions.filter((p) => p.distanceTo(origin) < 24).length,
      distance: Math.min(...positions.map((p) => p.distanceTo(origin))),
    }))
    .filter((t) => t.distance <= 35)
    .sort((a, b) => b.count - a.count || a.distance - b.distance);
  return options.find((t) => t.wood === preferred) ?? options[0];
}

export function surveySite(input: SurveyInput): SiteSurvey {
  const { center, radius, read, rules, preferredWood } = input;
  const candidates: Candidate[] = [];
  const rejected: SiteSurvey["rejected"] = {};
  const reject = (reason: Reason, at: Vec3) => {
    const entry = (rejected[reason] ??= { count: 0, example: xyz(at) });
    entry.count++;
  };
  const near = (list: Vec3[] | undefined, p: Vec3, range: number) =>
    (list ?? []).filter((v) => v.distanceTo(p) < range).length;
  for (let x = center.x - radius; x <= center.x + radius; x += 2)
    for (let z = center.z - radius; z <= center.z + radius; z += 2) {
      let found = false,
        unknown = false,
        why: { reason: Reason; at: Vec3 } | undefined;
      for (let y = center.y - 7; y <= center.y + 5; y++) {
        const origin = new Vec3(x, y, z);
        const below = read(origin.offset(0, -1, 0)),
          here = read(origin);
        if (below === undefined || here === undefined) unknown = true;
        // Only surface levels can hold a house; other heights say nothing.
        if (
          below === undefined ||
          air(below) ||
          here === undefined ||
          !(air(here) || rules.plants.has(here))
        )
          continue;
        let reason = footprintProblem(origin, input);
        const tree = reason
          ? undefined
          : woodFor(origin, input.trees, preferredWood);
        if (!reason && !tree) reason = "no-wood-nearby";
        if (reason || !tree) {
          why = { reason: reason!, at: origin };
          continue;
        }
        found = true;
        const parts = {
          woodCount: tree.count,
          woodDistance: tree.distance,
          travel: origin.distanceTo(center),
          water: near(input.finds.water, origin, 16) ? 3 : 0,
          stone: Math.min(16, near(input.finds.stone, origin, 24)) * 0.25,
          preferred: tree.wood === preferredWood ? 1000 : 0,
        };
        candidates.push({
          base: xyz(origin),
          marker: xyz(origin.offset(padOffsets[0][0], 0, padOffsets[0][1])),
          wood: tree.wood,
          score:
            parts.woodCount * 0.9 -
            parts.woodDistance -
            parts.travel * 0.45 +
            parts.water +
            parts.stone +
            parts.preferred,
          parts,
        });
      }
      if (!found) {
        if (why) reject(why.reason, why.at);
        else
          reject(
            unknown ? "unloaded" : "uneven-ground",
            new Vec3(x, center.y, z),
          );
      }
    }
  candidates.sort((a, b) => b.score - a.score);

  let sampled = 0,
    unknownColumns = 0;
  for (let x = -radius; x <= radius; x += 8)
    for (let z = -radius; z <= radius; z += 8) {
      sampled++;
      if (read(center.offset(x, 0, z)) === undefined) unknownColumns++;
    }

  const summary = (list: Vec3[]): Resource => ({
    count: list.length,
    nearest: list.length
      ? Math.round(Math.min(...list.map((p) => p.distanceTo(center))))
      : null,
    capped: list.length >= input.cap,
  });
  const resources: Record<string, Resource> = {};
  for (const { wood, positions } of input.trees)
    resources[wood + "_log"] = summary(positions);
  for (const [name, list] of Object.entries(input.finds))
    resources[name] = summary(list);

  const chosen = candidates[0];
  const stone = !!resources.stone?.count;
  return {
    version: 1,
    at: input.now,
    center: xyz(center),
    radius,
    coverage: { sampled, unknown: unknownColumns },
    resources,
    candidates: candidates.slice(0, 8),
    rejected,
    chosen,
    palette: {
      wood: chosen?.wood,
      stone: stone ? "cobblestone" : undefined,
      sand: !!resources.sand?.count,
      clay: !!resources.clay?.count,
      missing: Object.entries(resources)
        .filter(([name, r]) => !r.count && name !== "structures")
        .map(([name]) => name),
      preferredUnavailable:
        preferredWood && chosen?.wood !== preferredWood
          ? preferredWood
          : undefined,
    },
  };
}
