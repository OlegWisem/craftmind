import { runtimePath } from "./runtime-state.ts";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { Vec3 } from "vec3";
import { air, inside, type Box, type Point } from "./world.ts";
import type { Land } from "./land.ts";

export type BlockState = Record<string, string>;
export type BlueprintCell = {
  at: Point;
  name: string;
  state: BlockState;
  phase: string;
};
export type Blueprint = {
  format: number;
  front: string;
  bounds: { size: [number, number, number]; min: Point; max: Point };
  mainDoorLower: Point[];
  phaseCounts: Record<string, number>;
  blockCount: number;
  blockCounts: Record<string, number>;
  cells: BlueprintCell[];
};
export type HouseProject = {
  id: string;
  /** Block names come from the design generator and are used as they are. */
  generated?: boolean;
  title?: string;
  priority?: string;
  sections?: { wall: Point[]; beam: Point[] };
  survivalOverrides?: { at: Point; from: string; name: string; state?: BlockState }[];
  status: string;
  phase: string;
  blueprint: string;
  materials?: string;
  plan?: string;
  sourceBlockCount?: number;
  size: [number, number, number];
  replaceOldCabin?: boolean;
  keepExteriorDecoration?: boolean;
  simplifyInteriorAndRareItems?: boolean;
  palette: {
    wood: {
      preferred: string;
      alternative: string;
      selected: string | null;
      /** Owner-approved accessible analogue when preferred woods are unavailable. */
      analogApproved?: boolean;
      analogNote?: string;
    };
    wall: string;
    wallAlternative?: string;
    roof: {
      preferred: string;
      alternatives: string[];
      selected: string | null;
    };
    blockReplacements?: {
      wall?: Record<string, string>;
      roofVariants?: Record<string, Record<string, string>>;
      interior?: Record<string, string>;
    };
  };
  plot: {
    marker: Point;
    knownHorizontalBounds: [number, number, number, number];
    /** Optional wider construction envelope (e.g. house parts overhanging the
     * claim or a second doubled claim block). Defaults to the claim bounds. */
    buildBounds?: [number, number, number, number];
    front?: string;
    roadObservedZ?: number[];
    candidateOrigin: Point;
    candidateBounds?: Box;
    candidateMainDoorLower?: Point[];
    confirmedOrigin: Point | null;
    rotation?: number;
    expansionAllowedIfFreeAndAffordable?: boolean;
    candidateMarkerAccessAt?: Point;
  };
  requirementsBeforeDemolition?: string[];
  stages?: { id: string; status: string; sourceCells?: number }[];
  procurementTargets?: Record<string, number>;
  execution?: Record<string, unknown>;
  survey?: Record<string, unknown>;
  stocktake?: Record<string, unknown>;
  /**
   * Documented survival-safe replacements for blueprint decorations that
   * cannot be placed as extracted from the creative save. The original
   * blueprint stays untouched; enabling this preserves the planned positions.
   */
  survivalVariants?: {
    enabled: boolean;
    daylightDetectorToWoodSlab?: boolean;
    unsupportedBushToWood?: boolean;
    floatingRoseUpperToWood?: boolean;
    note?: string;
  };
  [key: string]: unknown;
};

export type CompiledCell = BlueprintCell & {
  local: Point;
  state: BlockState;
  phase: string;
};
export type HouseLayout = {
  project: HouseProject;
  blueprint: Blueprint;
  origin: Point;
  rotation: number;
  size: [number, number, number];
  bounds: Box;
  cells: CompiledCell[];
  mainDoorLower: Point[];
  palette: {
    wood: string;
    wall: string;
    roof: string;
  };
};

const WOOD_PARTS =
  "stairs|slab|trapdoor|shelf|fence|fence_gate|planks|pressure_plate|sign|wall_sign|door|log|wood";
const FACING = ["north", "east", "south", "west"] as const;
const CONNECTION = new Set(["north", "east", "south", "west"]);
const plants = new Set([
  "short_grass",
  "fern",
  "dead_bush",
  "dandelion",
  "poppy",
  "tall_grass",
  "sugar_cane",
  "vine",
  "snow",
]);

export function loadBlueprint(file: string): Blueprint {
  if (!existsSync(file)) throw Error("blueprint missing " + file);
  const data = JSON.parse(readFileSync(file, "utf8")) as Blueprint;
  if (
    !Array.isArray(data.cells) ||
    data.cells.length !== data.blockCount ||
    !data.bounds ||
    !Array.isArray(data.bounds.size) ||
    data.bounds.size.length !== 3
  )
    throw Error("invalid blueprint " + file);
  for (const cell of data.cells) {
    if (
      !Array.isArray(cell.at) ||
      cell.at.length !== 3 ||
      !cell.at.every(Number.isSafeInteger) ||
      typeof cell.name !== "string" ||
      !cell.name ||
      !["lower", "upper", "roof"].includes(cell.phase)
    )
      throw Error("invalid blueprint cell");
  }
  return data;
}

export function loadHouseProject(file = runtimePath("house-project.json")) {
  if (!existsSync(file)) throw Error("house project missing");
  const project = JSON.parse(readFileSync(file, "utf8")) as HouseProject;
  if (
    !project ||
    typeof project.id !== "string" || !project.id.trim() ||
    !project.palette ||
    !project.plot ||
    !Array.isArray(project.plot.candidateOrigin) ||
    !Array.isArray(project.plot.knownHorizontalBounds)
  )
    throw Error("invalid house project");
  return project;
}

export function saveHouseProject(
  project: HouseProject,
  file = runtimePath("house-project.json"),
) {
  const temporary = file + ".tmp";
  writeFileSync(temporary, JSON.stringify(project, null, 2) + "\n", {
    mode: 0o600,
  });
  renameSync(temporary, file);
}

export function normalizeRotation(rotation: unknown): number {
  const value = Number(rotation ?? 0);
  if (![0, 90, 180, 270].includes(value))
    throw Error("house rotation must be 0, 90, 180 or 270");
  return value;
}

function rotateFacing(value: string, steps: number) {
  const index = FACING.indexOf(value as (typeof FACING)[number]);
  return index < 0 ? value : FACING[(index + steps) % 4];
}

export function rotateState(state: BlockState, rotation: number): BlockState {
  const steps = (normalizeRotation(rotation) / 90) | 0;
  if (!steps) return { ...state };
  const out: BlockState = {};
  for (const [key, value] of Object.entries(state)) {
    if (key === "facing" || key === "face") {
      out[key] =
        key === "face" && !["north", "east", "south", "west"].includes(value)
          ? value
          : rotateFacing(value, steps);
    } else if (CONNECTION.has(key)) {
      out[rotateFacing(key, steps)] = value;
    } else if (key === "axis" && steps % 2 === 1) {
      out[key] = value === "x" ? "z" : value === "z" ? "x" : value;
    } else if (key === "rotation" && /^\d+$/.test(value)) {
      out[key] = String((Number(value) + 4 * steps) % 16);
    } else out[key] = value;
  }
  return out;
}

export function paletteSelection(project: HouseProject) {
  if (project.generated)
    return {
      wood: project.palette.wood.preferred,
      wall: project.palette.wall,
      roof: project.palette.roof.preferred,
    };
  const wood = project.palette.wood;
  const selectedWood = wood.selected ?? wood.preferred;
  const darkAllowed = wood.analogApproved === true
    ? ["spruce", "dark_oak", "oak", "jungle", "birch", "acacia", "mangrove", "cherry"]
    : ["spruce", "dark_oak"];
  if (!darkAllowed.includes(selectedWood))
    throw Error("unsupported dark wood " + selectedWood);
  const wall = project.palette.wall;
  if (!["polished_diorite", "white_concrete"].includes(wall))
    throw Error("unsupported wall " + wall);
  const roof = project.palette.roof.selected ?? project.palette.roof.preferred;
  const allowedRoofs = [
    project.palette.roof.preferred,
    ...(project.palette.roof.alternatives ?? []),
  ];
  if (!allowedRoofs.includes(roof))
    throw Error("unsupported roof " + roof);
  return { wood: selectedWood, wall, roof };
}

export function mapBlock(
  name: string,
  project: HouseProject,
): { name: string; state: BlockState } {
  if (project.generated) return { name, state: {} };
  const palette = paletteSelection(project);
  const replacements = project.palette.blockReplacements ?? {};
  let next = name;
  if (/^stripped_spruce_(wood|log)$/.test(name)) {
    next = name.replace("spruce", palette.wood);
  } else if (
    new RegExp(`^(?:spruce|dark_oak)_(?:${WOOD_PARTS})$`).test(name)
  ) {
    next = name.replace(/^(?:spruce|dark_oak)_/, palette.wood + "_");
  }
  if (next === "white_terracotta") next = palette.wall;
  else if (next in (replacements.wall ?? {})) next = replacements.wall![next];
  const roofVariants = replacements.roofVariants ?? {};
  if (next in (roofVariants[palette.roof] ?? {}))
    next = roofVariants[palette.roof][next];
  if (next in (replacements.interior ?? {}))
    next = replacements.interior![next];
  return { name: next, state: {} };
}

export function compileHouse(
  project: HouseProject,
  blueprint: Blueprint,
  originOverride?: Point,
): HouseLayout {
  const rotation = normalizeRotation(project.plot.rotation ?? 0);
  const origin = originOverride ?? project.plot.confirmedOrigin ?? project.plot.candidateOrigin;
  if (
    !Array.isArray(origin) ||
    origin.length !== 3 ||
    !origin.every(Number.isSafeInteger)
  )
    throw Error("invalid house origin");
  const [sx, sy, sz] = blueprint.bounds.size;
  const steps = (rotation / 90) | 0;
  const [width, depth] = steps % 2 ? [sz, sx] : [sx, sz];
  const mapLocal = ([x, y, z]: Point): Point => {
    if (![x, y, z].every(Number.isSafeInteger) ||
        x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz)
      throw Error("house cell outside blueprint bounds");
    const [rx, rz] = [
      [x, z],
      [sz - 1 - z, x],
      [sx - 1 - x, sz - 1 - z],
      [z, sx - 1 - x],
    ][steps];
    return [origin[0] + rx, origin[1] + y, origin[2] + rz];
  };
  const cells: CompiledCell[] = blueprint.cells.map((cell) => {
    const mapped = mapBlock(cell.name, project);
    let state = rotateState(cell.state ?? {}, rotation);
    let name = mapped.name;
    const variant = project.survivalVariants?.enabled === true;
    if (variant && mapped.name === "daylight_detector" &&
        project.survivalVariants?.daylightDetectorToWoodSlab !== false) {
      // The detected properties are not needed in a wooden ceiling; the
      // agreed interior simplification uses a top wooden slab at the same
      // position, attached to the beam above.
      name = paletteSelection(project).wood + "_slab";
      state = { type: "top", waterlogged: "false" };
    } else if (variant && mapped.name === "sweet_berry_bush" &&
        project.survivalVariants?.unsupportedBushToWood !== false) {
      // These facade bushes float beside the wall without a support below in
      // the creative save. A dark palette planks block keeps the silhouette
      // under the lever and is placeable against the wall in survival.
      name = paletteSelection(project).wood + "_planks";
      state = {};
    } else if (variant && mapped.name === "rose_bush" &&
        state.half === "upper" &&
        project.survivalVariants?.floatingRoseUpperToWood !== false) {
      // Only the upper half of this interior rose bush exists in the save;
      // survival places both halves from one item. Keep the position with a
      // slim dark wood accent instead.
      name = paletteSelection(project).wood + "_planks";
      state = {};
    }
    return {
      at: mapLocal(cell.at),
      local: cell.at,
      name,
      state,
      phase: cell.phase,
    };
  });
  const seen = new Set<string>();
  for (const cell of cells) {
    const key = cell.at.join(",");
    if (seen.has(key)) throw Error("duplicate house cell " + key);
    seen.add(key);
  }
  const palette = paletteSelection(project);
  return {
    project,
    blueprint,
    origin,
    rotation,
    size: [width, sy, depth],
    bounds: [
      origin[0],
      origin[1],
      origin[2],
      origin[0] + width - 1,
      origin[1] + sy - 1,
      origin[2] + depth - 1,
    ],
    cells,
    mainDoorLower: blueprint.mainDoorLower.map(mapLocal),
    palette,
  };
}

function placementItem(cell: CompiledCell): string[] {
  const { name, state } = cell;
  if (name.startsWith("potted_")) return ["flower_pot", name.slice(7)];
  if (name.endsWith("_wall_sign")) return [name.replace("_wall_sign", "_sign")];
  if (name.endsWith("_wall_banner"))
    return [name.replace("_wall_banner", "_banner")];
  if (name === "sweet_berry_bush") return ["sweet_berries"];
  if (name.endsWith("_door")) return [name];
  if (name.endsWith("_bed")) return [name];
  return [name];
}

/**
 * Convert blueprint block cells into real inventory items. Doors and beds
 * occupy two blocks per item; wall signs/banners, potted plants and berry
 * bushes also have different item names.
 */
export function billItems(cells: CompiledCell[]): Record<string, number> {
  const items: Record<string, number> = {};
  const add = (name: string, n = 1) => {
    items[name] = (items[name] ?? 0) + n;
  };
  // Key paired blocks by the lower half or the foot, even when a
  // fragment only contains the other half, or several beds share a level.
  const paired = new Set<string>();
  for (const cell of cells) {
    const [x, y, z] = cell.at;
    if (cell.name.endsWith("_door") || cell.name.endsWith("_bed")) {
      const head = cell.state.part === "head";
      const dx = head ? ({ east: 1, west: -1 }[cell.state.facing] ?? 0) : 0;
      const dz = head ? ({ south: 1, north: -1 }[cell.state.facing] ?? 0) : 0;
      const key = [cell.name, x - dx, y - Number(cell.state.half === "upper"), z - dz].join(",");
      if (!paired.has(key)) {
        paired.add(key);
        add(cell.name);
      }
      continue;
    }
    for (const item of placementItem(cell)) add(item);
  }
  return items;
}

// Build from low to high. Per-layer work starts with load-bearing blocks
// supported by the layer below, then walls, attachments and decoration.
export function buildOrder(cells: CompiledCell[]): CompiledCell[] {
  const decor =
    /^(torch|wall_torch|ladder|lever|button|.*_button|.*_sign|.*_banner|sweet_berry_bush|rose_bush|potted_.*|.*_pressure_plate|.*_carpet|daylight_detector|.*_bed|.*_door|.*_trapdoor|lever|chain|iron_chain|lantern|.*_lantern|.*_fence_gate|.*_fence|.*_wall|.*_pane|.*_stairs|.*_slab|.*_shelf|.*_gate|.*_pot|.*_bush|.*_sapling)$/;
  const rank = (cell: CompiledCell) => {
    const n = cell.name;
    if (/^(air)$/.test(n)) return 9;
    if (/_(door|bed)$/.test(n)) return 4;
    if (
      /_(sign|banner|button|pressure_plate|trapdoor|fence|fence_gate|chain|lantern|carpet|bush|sapling|pot|pane|shelf)$/.test(
        n,
      ) ||
      n.startsWith("potted_") ||
      n === "lever" ||
      n === "torch" ||
      n === "wall_torch" ||
      n === "ladder" ||
      n === "lantern"
    )
      return 6;
    if (/(stairs|slab|wall)$/.test(n)) return 3;
    if (decor.test(n)) return 6;
    return 1;
  };
  const phase = (p: string) => (p === "lower" ? 0 : p === "upper" ? 1 : 2);
  return [...cells].sort(
    (a, b) =>
      a.at[1] - b.at[1] ||
      phase(a.phase) - phase(b.phase) ||
      rank(a) - rank(b) ||
      a.at[0] - b.at[0] ||
      a.at[2] - b.at[2],
  );
}

export function materialDeficits(
  needs: Record<string, number>,
  stock: Record<string, number>,
) {
  const deficits: Record<string, number> = {};
  for (const [name, need] of Object.entries(needs).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const missing = need - (stock[name] ?? 0);
    if (missing > 0) deficits[name] = missing;
  }
  return deficits;
}

export function totalItems(items: Record<string, number>) {
  return Object.values(items).reduce((sum, n) => sum + n, 0);
}

export function housePlanReport(layout: HouseLayout) {
  const cells = layout.cells;
  const items = billItems(cells);
  const phases: Record<string, number> = {};
  for (const cell of cells)
    phases[cell.phase] = (phases[cell.phase] ?? 0) + 1;
  return {
    id: layout.project.id,
    origin: layout.origin,
    rotation: layout.rotation,
    size: layout.size,
    bounds: layout.bounds,
    palette: layout.palette,
    cells: cells.length,
    items: totalItems(items),
    phases,
    mainDoorLower: layout.mainDoorLower,
    itemNeeds: items,
  };
}

export function blocksSolid(name: string | undefined) {
  return !!name && !air(name) && !plants.has(name) && name !== "water" && name !== "lava";
}

export type SiteAnalysis = {
  loaded: boolean;
  unknown: number;
  matching: number;
  empty: number;
  conflict: number;
  oldCabin: number;
  obstacles: Record<string, number>;
  hazards: Record<string, number>;
  byPhase: Record<string, { matching: number; empty: number; conflict: number }>;
  terrain: {
    minSurface: number;
    maxSurface: number;
    surface: Record<number, number>;
    waterColumns: number;
    belowFloorSolid: number;
    belowFloorMissing: number;
  };
  protectedConflict: boolean;
  outsideClaimHorizontal: boolean;
  roadZ: number[];
  approachBlocked: number;
};

export function boxIntersects(a: Box, b: Box) {
  return (
    a[0] <= b[3] &&
    a[3] >= b[0] &&
    a[1] <= b[4] &&
    a[4] >= b[1] &&
    a[2] <= b[5] &&
    a[5] >= b[2]
  );
}

export type ObservedState = Record<string, string | boolean | number>;

// Growth, daylight, nearby leaves and players sleeping change these without
// a builder doing anything. Keep structural properties, including connections.
const transient = new Set(["age", "power", "distance", "occupied"]);
export function matchesHouseState(cell: CompiledCell, actual?: ObservedState) {
  return Object.entries(cell.state).every(([key, value]) =>
    transient.has(key) ||
    // Pressure plates, buttons, doors and trapdoors react to entities and
    // redstone around them. Levers are deliberately placed powered.
    (key === "powered" && cell.name !== "lever") ||
    (actual?.[key] != null && String(actual[key]) === value));
}

export function analyzeSite(
  layout: HouseLayout,
  read: (p: Vec3) => string | undefined,
  land: Land,
  oldBlocks: Map<string, string> = new Map(),
  properties?: (p: Vec3) => ObservedState | undefined,
): SiteAnalysis {
  const [x1, y1, z1, x2, y2, z2] = layout.bounds;
  const planned = new Set(layout.cells.map((c) => new Vec3(...c.at).toString()));
  const result: SiteAnalysis = {
    loaded: true,
    unknown: 0,
    matching: 0,
    empty: 0,
    conflict: 0,
    oldCabin: 0,
    obstacles: {},
    hazards: {},
    byPhase: {
      lower: { matching: 0, empty: 0, conflict: 0 },
      upper: { matching: 0, empty: 0, conflict: 0 },
      roof: { matching: 0, empty: 0, conflict: 0 },
    },
    terrain: {
      minSurface: Number.POSITIVE_INFINITY,
      maxSurface: Number.NEGATIVE_INFINITY,
      surface: {},
      waterColumns: 0,
      belowFloorSolid: 0,
      belowFloorMissing: 0,
    },
    protectedConflict: false,
    outsideClaimHorizontal: false,
    roadZ: [],
    approachBlocked: 0,
  };
  const bump = (obj: Record<string, number>, key: string) => {
    obj[key] = (obj[key] ?? 0) + 1;
  };
  for (const cell of layout.cells) {
    const p = new Vec3(...cell.at);
    const actual = read(p);
    const entry = result.byPhase[cell.phase];
    if (actual === undefined) {
      result.loaded = false;
      result.unknown++;
      continue;
    }
    if (oldBlocks.get(p.toString()) === actual) {
      result.oldCabin++;
      result.empty++;
      entry.empty++;
    } else if (actual === cell.name &&
        (!properties || matchesHouseState(cell, properties(p)))) {
      result.matching++;
      entry.matching++;
    } else if (air(actual) || (plants.has(actual) && actual !== cell.name)) {
      result.empty++;
      entry.empty++;
    } else {
      result.conflict++;
      entry.conflict++;
      if (actual === "water" || actual === "lava") bump(result.hazards, actual);
      else bump(result.obstacles, actual);
    }
  }
  for (let x = x1; x <= x2; x++)
    for (let z = z1; z <= z2; z++) {
      let surface = Number.NEGATIVE_INFINITY;
      let water = false;
      for (let y = y1 - 1; y >= y1 - 8; y--) {
        const name = read(new Vec3(x, y, z));
        if (name === undefined) {
          result.loaded = false;
          result.unknown++;
          break;
        }
        if (name === "water" || name === "lava") water = true;
        if (blocksSolid(name) && !oldBlocks.has(new Vec3(x, y, z).toString())) {
          surface = y;
          break;
        }
      }
      if (water) result.terrain.waterColumns++;
      if (surface > Number.NEGATIVE_INFINITY) {
        result.terrain.minSurface = Math.min(
          result.terrain.minSurface,
          surface,
        );
        result.terrain.maxSurface = Math.max(
          result.terrain.maxSurface,
          surface,
        );
        result.terrain.surface[surface] =
          (result.terrain.surface[surface] ?? 0) + 1;
      }
    }
  for (const cell of layout.cells.filter((c) => c.at[1] === y1)) {
    const below = read(new Vec3(cell.at[0], y1 - 1, cell.at[2]));
    if (below === undefined) result.loaded = false;
    else if (blocksSolid(below)) result.terrain.belowFloorSolid++;
    else result.terrain.belowFloorMissing++;
  }
  // Report every non-plan block in the full bounding volume (supports,
  // terrain above the candidate floor, neighbouring structures).
  for (let y = y1; y <= y2; y++)
    for (let z = z1; z <= z2; z++)
      for (let x = x1; x <= x2; x++) {
        const p = new Vec3(x, y, z);
        const key = p.toString();
        if (planned.has(key)) continue;
        const name = read(p);
        if (name === undefined) {
          result.loaded = false;
          result.unknown++;
          continue;
        }
        if (air(name) || plants.has(name)) continue;
        if (oldBlocks.get(key) === name) {
          result.oldCabin++;
          continue;
        }
        if (name === "water" || name === "lava") bump(result.hazards, name);
        else bump(result.obstacles, name);
      }
  result.protectedConflict = land.protected.some((box) =>
    boxIntersects(box, layout.bounds),
  );
  const claim = layout.project.plot.knownHorizontalBounds;
  result.outsideClaimHorizontal =
    x1 < claim[0] || z1 < claim[1] || x2 > claim[2] || z2 > claim[3];

  // Road and porch approach: inspect south of the main doors.
  const doorZ = Math.max(...layout.mainDoorLower.map((p) => p[2]));
  const doorX = layout.mainDoorLower.map((p) => p[0]);
  for (let z = z2 + 1; z <= z2 + 10; z++)
    for (const x of doorX) {
      const name = read(new Vec3(x, layout.origin[1] - 1, z));
      if (name === "black_concrete" || name === "black_concrete_powder")
        if (!result.roadZ.includes(z)) result.roadZ.push(z);
    }
  result.roadZ.sort((a, b) => a - b);
  for (const x of doorX) {
    for (let z = doorZ + 1; z <= z2 + 2; z++) {
      const ground = read(new Vec3(x, layout.origin[1] - 1, z));
      const feet = read(new Vec3(x, layout.origin[1], z));
      const head = read(new Vec3(x, layout.origin[1] + 1, z));
      if (
        ground === undefined ||
        !blocksSolid(ground) ||
        (feet !== undefined && !air(feet) && !plants.has(feet)) ||
        (head !== undefined && !air(head) && !plants.has(head))
      ) {
        result.approachBlocked++;
      }
    }
  }
  if (result.terrain.minSurface === Number.POSITIVE_INFINITY) {
    result.terrain.minSurface = 0;
    result.terrain.maxSurface = 0;
  }
  return result;
}
