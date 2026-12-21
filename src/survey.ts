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
  | "no-wood-nearby"
  | "unreachable";
export type Rules = {
  width: number;
  length: number;
  ground: RegExp;
  plants: Set<string>;
};
export type Trees = { wood: string; positions: Vec3[] }[];
// "unknown" is unloaded terrain or an unfinished search, never a refusal.
export type Reachable = boolean | "unknown";
export type Verdicts = Record<string, { at: Vec3; reachable: Reachable }[]>;
export type Prove = (
  target: Vec3,
  kind: "block" | "site",
  timeoutMs: number,
) => Promise<Reachable>;
export type Resource = {
  count: number;
  nearest: number | null;
  capped: boolean;
  // Nearest few, one per column, for route checks and refreshes.
  positions?: Point[];
  reachable?: Reachable;
  checkedAt?: number;
};
export type Candidate = {
  base: Point;
  marker: Point;
  wood: string;
  score: number;
  reachable?: Reachable;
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
  // Exposed blocks and visible animals only. Distances are straight lines;
  // only `reachable: true` means that a route was found.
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
    unreachable?: string[];
    preferredUnavailable?: string;
  };
  refreshedAt?: number;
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
  verdicts?: Verdicts;
  // Number of sites returned.
  keep?: number;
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

const KEPT_TARGETS = 4;
const ROUTED = /(_log|^stone|^sand|^clay|^water)$/;

function columns(center: Vec3, list: Vec3[]) {
  const nearest = new Map<string, Vec3>();
  for (const p of [...list].sort((a, b) => a.distanceTo(center) - b.distanceTo(center)))
    if (!nearest.has(p.x + "," + p.z)) nearest.set(p.x + "," + p.z, p);
  return [...nearest.values()];
}

export function resourceSummary(
  input: Pick<SurveyInput, "center" | "trees" | "finds" | "cap" | "now" | "verdicts">,
) {
  const { center, cap, now } = input;
  const resources: Record<string, Resource> = {};
  const add = (name: string, list: Vec3[]) => {
    const entry: Resource = (resources[name] = {
      count: list.length,
      nearest: list.length
        ? Math.round(Math.min(...list.map((p) => p.distanceTo(center))))
        : null,
      capped: list.length >= cap,
      checkedAt: now,
    });
    if (!ROUTED.test(name) || !list.length) return;
    const targets = columns(center, list);
    entry.positions = targets.slice(0, KEPT_TARGETS).map(xyz);
    const checked = input.verdicts?.[name];
    if (!checked) return;
    // Absent only when every place it was seen at has been ruled out.
    entry.reachable = checked.some((v) => v.reachable === true)
      ? true
      : !entry.capped &&
          checked.length === targets.length &&
          checked.every((v) => v.reachable === false)
        ? false
        : "unknown";
  };
  for (const { wood, positions } of input.trees) add(wood + "_log", positions);
  for (const [name, list] of Object.entries(input.finds)) add(name, list);
  return resources;
}

function paletteOf(resources: Record<string, Resource>) {
  const usable = (name: string) =>
    !!resources[name]?.count && resources[name].reachable !== false;
  const unreachable = Object.entries(resources)
    .filter(([, r]) => r.reachable === false)
    .map(([name]) => name);
  return {
    stone: usable("stone") ? ("cobblestone" as const) : undefined,
    sand: usable("sand"),
    clay: usable("clay"),
    missing: Object.entries(resources)
      .filter(([name, r]) => !r.count && name !== "structures")
      .map(([name]) => name),
    unreachable: unreachable.length ? unreachable : undefined,
  };
}

// New counts for an established home. The site decision is left alone.
export function refreshResources(
  saved: SiteSurvey,
  input: Pick<SurveyInput, "center" | "trees" | "finds" | "cap" | "now" | "read">,
): SiteSurvey {
  const resources = { ...saved.resources };
  for (const [name, next] of Object.entries(resourceSummary(input))) {
    const old = resources[name];
    // An unloaded column is not evidence that something is gone.
    if (
      !next.count &&
      old?.positions?.some(([x, y, z]) => input.read(new Vec3(x, y, z)) === undefined)
    )
      continue;
    if (old?.reachable !== undefined && String(old.positions) === String(next.positions))
      next.reachable = old.reachable;
    resources[name] = next;
  }
  return {
    ...saved,
    resources,
    palette: { ...saved.palette, ...paletteOf(resources) },
    refreshedAt: input.now,
  };
}

export async function surveyWithRoutes(
  input: SurveyInput,
  prove: Prove,
  {
    budgetMs = 15000,
    siteMs = 5000,
    probeMs = 1500,
    clock = Date.now,
  } = {},
): Promise<SiteSurvey> {
  const deadline = clock() + budgetMs;
  const check = async (at: Vec3, kind: "block" | "site", until: number) => {
    const left = Math.min(probeMs, until - clock());
    return left > 0 ? prove(at, kind, left) : ("unknown" as const);
  };
  const targets = [
    ...input.trees.map((t) => [t.wood + "_log", t.positions] as const),
    ...Object.entries(input.finds),
  ]
    .filter(([name]) => ROUTED.test(name))
    .map(([name, list]) => [name, columns(input.center, list).slice(0, KEPT_TARGETS)] as const);
  const verdicts: Verdicts = {};
  // The nearest of every resource first, so none takes the whole budget.
  for (let i = 0; i < KEPT_TARGETS; i++)
    for (const [name, list] of targets) {
      const checked = (verdicts[name] ??= []);
      if (!list[i]) continue;
      // Trees are all checked: a site must not count an enclosed one.
      if (!name.endsWith("_log") && checked.some((v) => v.reachable === true)) continue;
      checked.push({ at: list[i], reachable: await check(list[i], "block", deadline - siteMs) });
    }
  const survey = surveySite({ ...input, verdicts, keep: Infinity });
  const ranked = survey.candidates;
  const open: Candidate[] = [];
  let proven: Candidate | undefined;
  for (const site of ranked) {
    site.reachable = proven ? "unknown" : await check(new Vec3(...site.base), "site", deadline);
    if (site.reachable === false) {
      const entry = (survey.rejected.unreachable ??= { count: 0, example: site.base });
      entry.count++;
      continue;
    }
    if (site.reachable === true) proven = site;
    else open.push(site);
    if (proven && open.length >= 7) break;
  }
  survey.candidates = [...(proven ? [proven] : []), ...open].slice(0, 8);
  survey.chosen = survey.candidates[0];
  survey.palette.wood = survey.chosen?.wood;
  survey.palette.preferredUnavailable =
    input.preferredWood && survey.palette.wood !== input.preferredWood
      ? input.preferredWood
      : undefined;
  return survey;
}

export function surveySite(input: SurveyInput): SiteSurvey {
  const { center, radius, read, rules, preferredWood } = input;
  // Trees proven out of reach are not building material.
  const blocked = new Set(
    Object.values(input.verdicts ?? {})
      .flat()
      .filter((v) => v.reachable === false)
      .map((v) => String(v.at)),
  );
  const usableTrees = input.trees.map(({ wood, positions }) => ({
    wood,
    positions: positions.filter((p) => !blocked.has(String(p))),
  }));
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
          : woodFor(origin, usableTrees, preferredWood);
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

  const resources = resourceSummary(input);
  const chosen = candidates[0];
  return {
    version: 1,
    at: input.now,
    center: xyz(center),
    radius,
    coverage: { sampled, unknown: unknownColumns },
    resources,
    candidates: candidates.slice(0, input.keep ?? 8),
    rejected,
    chosen,
    palette: {
      wood: chosen?.wood,
      ...paletteOf(resources),
      preferredUnavailable:
        preferredWood && chosen?.wood !== preferredWood
          ? preferredWood
          : undefined,
    },
  };
}
