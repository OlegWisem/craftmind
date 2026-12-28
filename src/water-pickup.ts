/**
 * Water-capable dropped-item pickup planning and execution.
 *
 * The planner is deterministic and only uses observed blocks and callbacks.
 * It never assumes an item in water is reachable: it evaluates safe dry
 * stands within pickup reach, shallow wading, bounded swimming with an exit
 * route and breath budget, a caller-provided boat adapter, or temporary
 * authorized bridge blocks. The executor verifies actual inventory deltas and
 * removes only bridge blocks it placed itself.
 */
import { Vec3 } from "vec3";
import { setTimeout as delay } from "node:timers/promises";
import pf from "mineflayer-pathfinder";
import { air, inside, type Box } from "./world.ts";

type Read = (point: Vec3) => string | undefined;

const WATER = /^(water|flowing_water|bubble_column)$/;
const FLOWING = /^(flowing_water)$/;
const HAZARDS =
  /^(lava|flowing_lava|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow|cactus|sweet_berry_bush|wither_rose)$/;
const PASSABLE_PLANTS =
  /^(short_grass|tall_grass|fern|large_fern|seagrass|tall_seagrass|kelp|kelp_plant|vine|snow|snow_layer|dead_bush|dandelion|poppy|azure_bluet|oxeye_daisy|cornflower|allium|blue_orchid|lily_of_the_valley|\w+_tulip|sunflower|lilac|rose_bush|peony|wildflowers|pink_petals|leaf_litter|short_dry_grass|tall_dry_grass)$/;
const UNSAFE_FLOOR =
  /^(water|flowing_water|lava|flowing_lava|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow|cactus|sweet_berry_bush|wither_rose)$/;
const BRIDGE_DEFAULT_NAMES = [
  "cobblestone",
  "dirt",
  "stone",
  "cobbled_deepslate",
  "oak_planks",
  "spruce_planks",
  "birch_planks",
  "sand",
  "gravel",
];

export type WaterCellInfo = {
  water: boolean;
  depth: number;
  flowing: boolean;
  hazard: boolean;
  floor?: string;
  standable: boolean;
  safe: boolean;
};

export type WaterPickupPlanName =
  | "dry-shore"
  | "wade"
  | "swim"
  | "boat"
  | "bridge"
  | "blocked";

export type WaterPickupPlan = {
  strategy: WaterPickupPlanName;
  route: Vec3[];
  /** Cells on `route` that require a temporary owned bridge block. */
  bridgeCells: Vec3[];
  waterCells: number;
  maxDepth: number;
  exitRoute: Vec3[];
  reasons: string[];
  assessment: {
    drop: Vec3;
    start: Vec3;
    depth: number;
    flowing: boolean;
    waterSteps: number;
    hasDryExit: boolean;
    breath?: number;
    health?: number;
    food?: number;
    threat: boolean;
  };
};

export type WaterPickupPlanInput = {
  drop: Vec3;
  position: Vec3;
  read: Read;
  allowed?: (point: Vec3) => boolean;
  canPlace?: (point: Vec3) => boolean;
  inventory?: Record<string, number>;
  health?: number;
  food?: number;
  breath?: number;
  hazardAt?: (point: Vec3) => boolean;
  threat?: boolean;
  waterAt?: (point: Vec3) => WaterCellInfo;
  maxDepth?: number;
  maxWaterSteps?: number;
  maxBridgeBlocks?: number;
  maxNodes?: number;
  allowSwim?: boolean;
  allowBoat?: boolean;
  allowBridge?: boolean;
  boatAvailable?: boolean;
  bridgeBlocks?: string[];
};

const DEFAULT_MAX_DEPTH = 4;
const DEFAULT_MAX_WATER_STEPS = 12;
const DEFAULT_MAX_BRIDGE_BLOCKS = 16;
const DEFAULT_MAX_NODES = 2500;
const DEFAULT_MIN_BREATH = 4;

function keyOf(point: Vec3) {
  return `${point.x},${point.y},${point.z}`;
}

function floorIn(point: Vec3) {
  return new Vec3(Math.floor(point.x), Math.floor(point.y), Math.floor(point.z));
}

function pickupCenter(point: Vec3) {
  return point;
}

/** Whether a standing or swimming position is close enough to collect a drop. */
export function withinPickupReach(point: Vec3, drop: Vec3) {
  const center = point.offset(0.5, 0.5, 0.5);
  // Stay inside the vanilla item pickup box instead of accepting a nearby
  // stand where the server never grants the item.
  return (
    Math.abs(center.x - drop.x) <= 1.1 &&
    Math.abs(center.z - drop.z) <= 1.1 &&
    Math.abs(center.y - drop.y) <= 1.65 &&
    center.distanceTo(drop) <= 2.4
  );
}

function isSolidName(name: string | undefined) {
  return (
    !!name &&
    !WATER.test(name) &&
    !air(name) &&
    !HAZARDS.test(name) &&
    !PASSABLE_PLANTS.test(name)
  );
}

function defaultWaterInfo(
  point: Vec3,
  read: Read,
  hazardAt?: (point: Vec3) => boolean,
  maxDepth = DEFAULT_MAX_DEPTH,
): WaterCellInfo {
  const feet = read(point);
  const head = read(point.offset(0, 1, 0));
  const hazard =
    !!hazardAt?.(point) ||
    HAZARDS.test(feet ?? "") ||
    HAZARDS.test(head ?? "");
  if (WATER.test(feet ?? "") || WATER.test(head ?? "")) {
    // Find the top of this water column and count its contiguous depth.
    let top = point.y;
    for (let i = 0; i < maxDepth + 4; i++) {
      const above = read(new Vec3(point.x, top + 1, point.z));
      if (!WATER.test(above ?? "")) break;
      top++;
    }
    let bottom = top - 1;
    let depth = 1;
    while (depth <= maxDepth + 2) {
      const below = read(new Vec3(point.x, bottom, point.z));
      if (!WATER.test(below ?? "")) break;
      bottom--;
      depth++;
    }
    const floorName = read(new Vec3(point.x, bottom, point.z));
    const flowing = FLOWING.test(feet ?? "") || FLOWING.test(head ?? "");
    const floor = isSolidName(floorName) ? floorName : undefined;
    const safe = !hazard && !flowing && depth <= maxDepth && !!floor;
    return {
      water: true,
      depth,
      flowing,
      hazard,
      ...(floor ? { floor } : {}),
      standable: false,
      safe,
    };
  }
  const floorName = read(point.offset(0, -1, 0));
  const feetOpen = air(feet ?? "") || PASSABLE_PLANTS.test(feet ?? "");
  const headOpen = air(head ?? "") || PASSABLE_PLANTS.test(head ?? "");
  const floorOk =
    isSolidName(floorName) && !UNSAFE_FLOOR.test(floorName ?? "");
  const standable = !hazard && feetOpen && headOpen && floorOk;
  return {
    water: false,
    depth: 0,
    flowing: false,
    hazard,
    ...(floorName ? { floor: floorName } : {}),
    standable,
    safe: standable,
  };
}

function availableBridgeBlock(
  inventory: Record<string, number> | undefined,
  names: string[],
) {
  return names.find((name) => (inventory?.[name] ?? 0) > 0);
}

/**
 * Plan the safest feasible way to collect a drop in or near water.
 * Priority: dry stand > shallow wade > boat when supported > bounded swim with
 * a dry exit route > permitted temporary bridge > blocked.
 */
export function planWaterPickup(input: WaterPickupPlanInput): WaterPickupPlan {
  const drop = input.drop.clone();
  const start = floorIn(input.position);
  const allowed = input.allowed ?? (() => true);
  const maxDepth = input.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxWaterSteps = input.maxWaterSteps ?? DEFAULT_MAX_WATER_STEPS;
  const maxBridge = input.maxBridgeBlocks ?? DEFAULT_MAX_BRIDGE_BLOCKS;
  const maxNodes = input.maxNodes ?? DEFAULT_MAX_NODES;
  const minBreath = DEFAULT_MIN_BREATH;
  const reasons: string[] = [];
  const info = (point: Vec3): WaterCellInfo => {
    if (!allowed(point)) return {
      water: false, depth: 0, flowing: false, hazard: false,
      standable: false, safe: false,
    };
    return (
      input.waterAt?.(point) ??
      defaultWaterInfo(point, input.read, input.hazardAt, maxDepth)
    );
  };
  const blocked = (reason: string): WaterPickupPlan => ({
    strategy: "blocked",
    route: [],
    bridgeCells: [],
    waterCells: 0,
    maxDepth: 0,
    exitRoute: [],
    reasons: [...reasons, reason],
    assessment: {
      drop,
      start,
      depth: 0,
      flowing: false,
      waterSteps: 0,
      hasDryExit: false,
      breath: input.breath,
      health: input.health,
      food: input.food,
      threat: !!input.threat,
    },
  });

  if (!allowed(drop)) return blocked("drop_outside_authorized_bounds");
  const dropBlock = readInfo(input, info, drop, maxDepth);
  if (dropBlock.hazard || HAZARDS.test(input.read(drop) ?? ""))
    return blocked("drop_in_hazard");
  if (input.threat) return blocked("threat_near_drop");
  if (input.health !== undefined && input.health <= 0)
    return blocked("incapacitated");
  const startInfo = info(start);
  if (!startInfo.safe && !startInfo.water)
    return blocked("unsafe_start");

  const withinBounds = (point: Vec3) =>
    allowed(point) &&
    Math.abs(point.x - start.x) <= 24 &&
    Math.abs(point.z - start.z) <= 24 &&
    point.y >= start.y - 12 &&
    point.y <= start.y + 12;

  type Node = {
    point: Vec3;
    info: WaterCellInfo;
  };
  const neighbors = (point: Vec3, source: WaterCellInfo): Vec3[] => {
    const out: Vec3[] = [];
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      for (const dy of [0, 1, -1]) {
        if (dy > 0 && !source.water) {
          // Jumping to a higher dry block needs clear headroom above source.
          const head = input.read(point.offset(0, 2, 0));
          if (!air(head ?? "") && !PASSABLE_PLANTS.test(head ?? "")) continue;
        }
        if (dy < 0 && source.water) {
          // Free descent through water is allowed; otherwise only one block
          // down to a lower stand.
        }
        const q = point.offset(dx, dy, dz);
        if (!withinBounds(q)) continue;
        out.push(q);
      }
    }
    return out;
  };

  const search = (
    goalPredicate: (point: Vec3, cell: WaterCellInfo) => boolean,
    options: {
      allowWater: boolean;
      allowFlow: boolean;
      requireDryEnd?: boolean;
      bridge?: boolean;
    },
  ) => {
    type Entry = {
      point: Vec3;
      cost: number;
      waterSteps: number;
      maxDepthSeen: number;
      flowing: boolean;
      depth: number;
      bridge: Map<string, Vec3>;
    };
    const queue: Entry[] = [];
    const best = new Map<string, number>();
    const startCost = 0;
    best.set(keyOf(start), startCost);
    queue.push({
      point: start,
      cost: startCost,
      waterSteps: 0,
      maxDepthSeen: startInfo.depth,
      flowing: startInfo.flowing,
      depth: startInfo.depth,
      bridge: new Map(),
    });
    let bestGoal:
      | {
          entry: Entry;
          parent: Map<string, string | null>;
        }
      | undefined;
    const parents = new Map<string, string | null>();
    parents.set(keyOf(start), null);
    while (queue.length && best.size <= maxNodes) {
      queue.sort((a, b) => a.cost - b.cost);
      const current = queue.shift()!;
      if (current.cost > (best.get(keyOf(current.point)) ?? Infinity))
        continue;
      const currentInfo = info(current.point);
      if (goalPredicate(current.point, currentInfo)) {
        bestGoal = { entry: current, parent: parents };
        break;
      }
      for (const q of neighbors(current.point, currentInfo)) {
        const cell = info(q);
        if (cell.hazard) continue;
        const isBridgeCell = !cell.standable && cell.water;
        if (!cell.standable && !cell.water) continue;
        if (cell.water) {
          if (!options.allowWater && !options.bridge) continue;
          if (cell.flowing && !options.allowFlow) continue;
          if (cell.depth > maxDepth) continue;
          if (options.bridge && !cell.standable) {
            if (!input.canPlace?.(q)) continue;
          }
        }
        if (options.requireDryEnd && goalPredicate(q, cell) && !cell.standable)
          continue;
        const nextWaterSteps = current.waterSteps + (cell.water ? 1 : 0);
        if (nextWaterSteps > maxWaterSteps) continue;
        if (cell.water && cell.flowing) continue;
        const bridge = new Map(current.bridge);
        if (options.bridge && isBridgeCell) {
          if (!input.canPlace?.(q)) continue;
          bridge.set(keyOf(q), q);
          if (bridge.size > maxBridge) continue;
        }
        const stepCost = cell.water ? (options.bridge ? 3 : 2) : 1;
        const cost = current.cost + stepCost;
        const existing = best.get(keyOf(q));
        if (existing !== undefined && existing <= cost) continue;
        best.set(keyOf(q), cost);
        if (!parents.has(keyOf(q))) parents.set(keyOf(q), keyOf(current.point));
        else {
          // Update the path parent when the improved route arrives.
          parents.set(keyOf(q), keyOf(current.point));
        }
        queue.push({
          point: q,
          cost,
          waterSteps: nextWaterSteps,
          maxDepthSeen: Math.max(current.maxDepthSeen, cell.depth),
          flowing: current.flowing || cell.flowing,
          depth: cell.depth,
          bridge,
        });
      }
    }
    if (!bestGoal) return undefined;
    const route: Vec3[] = [];
    let cursor: string | null = keyOf(bestGoal.entry.point);
    const parent = bestGoal.parent;
    while (cursor) {
      const [x, y, z] = cursor.split(",").map(Number);
      route.unshift(new Vec3(x, y, z));
      cursor = parent.get(cursor) ?? null;
    }
    return { entry: bestGoal.entry, route };
  };

  const dryExitFrom = (goalPoint: Vec3): Vec3[] | undefined => {
    const reverseStart = floorIn(goalPoint);
    const queue: Vec3[] = [reverseStart];
    const prev = new Map<string, string | null>([[keyOf(reverseStart), null]]);
    let dryKey: string | undefined;
    for (let i = 0; i < queue.length && i < 250 && !dryKey; i++) {
      const p = queue[i];
      const cell = info(p);
      if (cell.standable && withinBounds(p)) {
        dryKey = keyOf(p);
        break;
      }
      for (const q of neighbors(p, cell)) {
        const qc = info(q);
        if (
          qc.hazard ||
          (!qc.standable && !qc.water) ||
          (qc.water && (qc.flowing || qc.depth > maxDepth))
        )
          continue;
        const k = keyOf(q);
        if (prev.has(k)) continue;
        prev.set(k, keyOf(p));
        queue.push(q);
      }
    }
    if (!dryKey) return undefined;
    const exit: Vec3[] = [];
    let cursor: string | null = dryKey;
    while (cursor) {
      const [x, y, z] = cursor.split(",").map(Number);
      exit.unshift(new Vec3(x, y, z));
      cursor = prev.get(cursor) ?? null;
    }
    return exit;
  };

  const dryGoal = (point: Vec3, cell: WaterCellInfo) =>
    cell.standable && withinPickupReach(point, drop);
  const dry = search(dryGoal, { allowWater: false, allowFlow: false });
  if (dry) {
    return {
      strategy: "dry-shore",
      route: dry.route,
      bridgeCells: [],
      waterCells: 0,
      maxDepth: 0,
      exitRoute: dry.route.slice().reverse(),
      reasons: ["safe_dry_stand"],
      assessment: {
        drop,
        start,
        depth: 0,
        flowing: false,
        waterSteps: 0,
        hasDryExit: true,
        breath: input.breath,
        health: input.health,
        food: input.food,
        threat: false,
      },
    };
  }

  const shallowGoal = (point: Vec3, cell: WaterCellInfo) =>
    (cell.standable || (cell.water && cell.depth <= 1)) &&
    withinPickupReach(point, drop);
  const shallow = search(shallowGoal, {
    allowWater: true,
    allowFlow: false,
  });
  if (shallow && shallow.entry.maxDepthSeen <= 1) {
    const firstWater = shallow.route.findIndex((p) => info(p).water);
    let exitRoute =
      firstWater > 0
        ? shallow.route.slice(0, firstWater + 1).reverse()
        : firstWater === 0
          ? (dryExitFrom(shallow.route.at(-1)!) ?? []).slice().reverse()
          : shallow.route.slice().reverse();
    if (!exitRoute) exitRoute = [];
    const exitEnd = exitRoute.at(-1);
    const hasDryExit =
      !!exitEnd && !!exitEnd && info(exitEnd).standable;
    if (hasDryExit) {
      return {
        strategy: "wade",
        route: shallow.route,
        bridgeCells: [],
        waterCells: shallow.entry.waterSteps,
        maxDepth: shallow.entry.maxDepthSeen,
        exitRoute,
        reasons: ["safe_shallow_wade"],
        assessment: {
          drop,
          start,
          depth: shallow.entry.maxDepthSeen,
          flowing: shallow.entry.flowing,
          waterSteps: shallow.entry.waterSteps,
          hasDryExit,
          breath: input.breath,
          health: input.health,
          food: input.food,
          threat: false,
        },
      };
    }
    reasons.push("no_safe_dry_exit");
  }

  const waterGoal = (point: Vec3, cell: WaterCellInfo) =>
    (cell.standable || cell.water) && withinPickupReach(point, drop);
  const water = search(waterGoal, {
    allowWater: true,
    allowFlow: false,
  });
  const boatAvailable =
    input.allowBoat !== false &&
    !!input.boatAvailable &&
    !!availableBridgeBlock(input.inventory, [
      "oak_boat",
      "spruce_boat",
      "birch_boat",
      "jungle_boat",
      "acacia_boat",
      "dark_oak_boat",
      "mangrove_boat",
      "cherry_boat",
      "pale_oak_boat",
      "bamboo_raft",
    ]);
  if (water && boatAvailable) {
    const firstWater = water.route.findIndex((p) => info(p).water);
    const exitRoute =
      firstWater < 0
        ? water.route.slice().reverse()
        : water.route.slice(0, firstWater + 1).reverse();
    return {
      strategy: "boat",
      route: water.route,
      bridgeCells: [],
      waterCells: water.entry.waterSteps,
      maxDepth: water.entry.maxDepthSeen,
      exitRoute,
      reasons: ["boat_available_for_water_route"],
      assessment: {
        drop,
        start,
        depth: water.entry.maxDepthSeen,
        flowing: water.entry.flowing,
        waterSteps: water.entry.waterSteps,
        hasDryExit: firstWater >= 0,
        breath: input.breath,
        health: input.health,
        food: input.food,
        threat: false,
      },
    };
  }
  const enoughBreath =
    input.breath === undefined ||
    input.breath >= minBreath + Math.min(4, water?.entry.waterSteps ?? 0);
  if (
    water &&
    input.allowSwim !== false &&
    enoughBreath &&
    water.entry.maxDepthSeen <= maxDepth &&
    water.route.some((p) => info(p).water)
  ) {
    const firstWater = water.route.findIndex((p) => info(p).water);
    let exitRoute: Vec3[] =
      firstWater > 0
        ? water.route.slice(0, firstWater + 1).reverse()
        : firstWater === 0
          ? (dryExitFrom(water.route.at(-1)!) ?? []).slice().reverse()
          : water.route.slice().reverse();
    if (!exitRoute) exitRoute = [];
    const exitEnd = exitRoute.at(-1);
    const hasDryExit = !!exitEnd && info(exitEnd).standable;
    if (hasDryExit && exitRoute.length) {
      return {
        strategy: "swim",
        route: water.route,
        bridgeCells: [],
        waterCells: water.entry.waterSteps,
        maxDepth: water.entry.maxDepthSeen,
        exitRoute,
        reasons: ["bounded_swim_with_exit"],
        assessment: {
          drop,
          start,
          depth: water.entry.maxDepthSeen,
          flowing: water.entry.flowing,
          waterSteps: water.entry.waterSteps,
          hasDryExit,
          breath: input.breath,
          health: input.health,
          food: input.food,
          threat: false,
        },
      };
    }
    reasons.push("no_safe_dry_exit");
  } else if (water && input.allowSwim !== false && !enoughBreath) {
    reasons.push("insufficient_breath");
  }

  const bridgeBlock = availableBridgeBlock(
    input.inventory,
    input.bridgeBlocks ?? BRIDGE_DEFAULT_NAMES,
  );
  if (input.allowBridge !== false && bridgeBlock && input.canPlace) {
    const bridge = search(waterGoal, {
      allowWater: true,
      allowFlow: false,
      bridge: true,
    });
    if (bridge && bridge.entry.bridge.size > 0 && bridge.entry.bridge.size <= maxBridge) {
      const cells = bridge.route.filter((p) => bridge.entry.bridge.has(keyOf(p)));
      const end = bridge.route.at(-1)!;
      const exitRoute = [start];
      return {
        strategy: "bridge",
        route: bridge.route,
        bridgeCells: cells,
        waterCells: bridge.entry.waterSteps,
        maxDepth: bridge.entry.maxDepthSeen,
        exitRoute,
        reasons: [`temporary_bridge_${bridgeBlock}`],
        assessment: {
          drop,
          start,
          depth: bridge.entry.maxDepthSeen,
          flowing: bridge.entry.flowing,
          waterSteps: bridge.entry.waterSteps,
          hasDryExit: info(end).standable || exitRoute.length > 0,
          breath: input.breath,
          health: input.health,
          food: input.food,
          threat: false,
        },
      };
    }
    if (bridge) reasons.push("bridge_too_long_or_unavailable");
  } else if (input.allowBridge !== false && !bridgeBlock) {
    reasons.push("missing_bridge_block");
  }

  if (water && input.allowSwim !== false) reasons.push("water_route_unsafe");
  if (!reasons.length) reasons.push("no_safe_route_to_drop");
  return blocked(reasons.at(-1)!);
}

function readInfo(
  input: WaterPickupPlanInput,
  info: (point: Vec3) => WaterCellInfo,
  drop: Vec3,
  maxDepth: number,
): WaterCellInfo {
  // Prefer the caller's observer for the exact drop cell when available.
  if (input.waterAt) return input.waterAt(drop.floored());
  return defaultWaterInfo(
    drop.floored(),
    input.read,
    input.hazardAt,
    maxDepth,
  );
}

export type WaterDropEntity = {
  id?: number;
  name?: string;
  isValid?: boolean;
  position: Vec3;
  getDroppedItem?: () => { name?: string; count?: number } | undefined;
};

export type WaterPickupSkillsLike = {
  b: WaterPickupBotLike;
  z?: {
    travel?: Box;
    build?: Box;
    dimension?: string;
  };
  supervisor?: unknown;
  check?: () => void;
  read?: (point: Vec3) => string | undefined;
  count?: (item: string) => number;
  go?: (goal: unknown, timeoutMs?: number) => Promise<void>;
  walkGoalWithLease?: (
    goal: unknown,
    check: () => void,
    options?: unknown,
    label?: string,
  ) => Promise<void>;
  place?: (point: Vec3, name: string, expected?: string) => Promise<void>;
  canChange?: (point: Vec3) => boolean;
  eat?: () => Promise<boolean>;
};

export type WaterPickupBotLike = {
  entity?: {
    position: Vec3;
    onGround?: boolean;
    isInWater?: boolean;
    breath?: number;
  };
  entities?: Record<string | number, unknown> | unknown[];
  inventory?: {
    items?: () => Array<{
      name?: string;
      count?: number;
      stackSize?: number;
    }>;
    emptySlotCount?: () => number;
  };
  oxygenLevel?: number;
  breath?: number;
  health?: number;
  food?: number;
  blockAt?: (point: Vec3, extraInfos?: boolean) => unknown;
  registry?: unknown;
  nearestEntity?: (filter: (entity: WaterDropEntity) => boolean) => WaterDropEntity | undefined;
  clearControlStates?: () => void;
  setControlState?: (control: string, state: boolean) => void;
  deactivateItem?: () => void;
  equip?: (item: unknown, destination?: string) => Promise<void>;
  placeBlock?: (reference: unknown, face: Vec3) => Promise<void>;
  dig?: (block: unknown, forceLook?: boolean) => Promise<void>;
  lookAt?: (point: Vec3, force?: boolean) => Promise<void>;
};

export type WaterPickupOptions = {
  radius?: number;
  maxDrops?: number;
  maxAttempts?: number;
  pickupWaitMs?: number;
  walkTimeoutMs?: number;
  pollMs?: number;
  maxDepth?: number;
  maxWaterSteps?: number;
  maxBridgeBlocks?: number;
  minHealth?: number;
  minFood?: number;
  minBreath?: number;
  check?: () => void;
  signal?: AbortSignal;
  lease?: { check?: () => void; signal?: AbortSignal };
  allowed?: (point: Vec3) => boolean;
  canPlace?: (point: Vec3) => boolean;
  waterAt?: (point: Vec3) => WaterCellInfo;
  hazardAt?: (point: Vec3) => boolean;
  threat?: () => boolean;
  getHealth?: () => number | undefined;
  getFood?: () => number | undefined;
  getBreath?: () => number | undefined;
  inventory?: () => Record<string, number>;
  emptySlots?: () => number;
  moveTo?: (point: Vec3, timeoutMs?: number) => Promise<void>;
  useBoat?: (drop: WaterDropEntity) => Promise<boolean>;
  placeBlock?: (point: Vec3, name: string) => Promise<boolean | void>;
  removeBlock?: (point: Vec3) => Promise<boolean | void>;
  bridgeBlocks?: string[];
  allowSwim?: boolean;
  allowBoat?: boolean;
  allowBridge?: boolean;
  drop?: WaterDropEntity;
  /** Restrict pickup to one dropped item name when supplied. */
  item?: string;
  now?: () => number;
};

export type WaterDropOutcome = {
  id?: number;
  item?: string;
  collected: boolean;
  partial: boolean;
  strategy?: WaterPickupPlanName;
  gained: Record<string, number>;
  /** Original quantity observed on the item entity before recovery. */
  initialCount: number;
  /** Quantity actually added to the inventory for this drop. */
  recoveredCount: number;
  /** Quantity still present/accounted as missing after this attempt. */
  missingCount: number;
  /** Quantity lost because the drop entity expired/disappeared uncollected. */
  expiredCount: number;
  reason?: string;
  attempts: number;
  elapsedMs: number;
};

export type WaterDropAccounting = {
  initial: Record<string, number>;
  recovered: Record<string, number>;
  missing: Record<string, number>;
  expired: Record<string, number>;
};

export type WaterPickupReceipt = {
  collected: boolean;
  collectedCount: number;
  gained: Record<string, number>;
  before: Record<string, number>;
  after: Record<string, number>;
  outcomes: WaterDropOutcome[];
  strategy?: WaterPickupPlanName;
  bridgePlaced: [number, number, number][];
  bridgeRemoved: [number, number, number][];
  bridgeLeftover: [number, number, number][];
  waterEntries: number;
  maxDepth: number;
  elapsedMs: number;
  accounting: WaterDropAccounting;
  reason?: string;
};

type DropInfo = {
  item: string;
  count: number;
  entity: WaterDropEntity;
};

const HOSTILE =
  /^(zombie|husk|drowned|skeleton|stray|bogged|spider|cave_spider|creeper|witch|pillager|vindicator|evoker|ravager|blaze|ghast|hoglin|zoglin|piglin_brute|warden)$/;

function entityDroppedItem(entity: unknown, fallbackName = "item"): DropInfo | undefined {
  if (!entity || typeof entity !== "object") return undefined;
  const e = entity as WaterDropEntity;
  if (e.name && e.name !== "item" && e.name !== "item_stack") return undefined;
  if (e.isValid === false) return undefined;
  const dropped = e.getDroppedItem?.();
  const item =
    dropped?.name ??
    (e as { item?: { name?: string } }).item?.name ??
    fallbackName;
  return {
    item,
    count: Math.max(1, Number(dropped?.count ?? 1) || 1),
    entity: e,
  };
}

function inventoryFromBot(bot: WaterPickupBotLike): {
  counts: Record<string, number>;
  emptySlots?: number;
  stacks: Array<{ name: string; count: number; stackSize: number }>;
  enumerable: boolean;
} {
  const counts: Record<string, number> = {};
  const stacks: Array<{ name: string; count: number; stackSize: number }> = [];
  try {
    const items = bot.inventory?.items?.();
    if (Array.isArray(items)) {
      for (const item of items) {
        if (!item || typeof item.name !== "string") continue;
        const count = Math.max(0, Number(item.count ?? 0));
        if (!count) continue;
        counts[item.name] = (counts[item.name] ?? 0) + count;
        stacks.push({
          name: item.name,
          count,
          stackSize: Math.max(1, Number(item.stackSize ?? 64)),
        });
      }
      const emptySlots =
        typeof bot.inventory?.emptySlotCount === "function"
          ? bot.inventory.emptySlotCount()
          : undefined;
      return {
        counts,
        ...(typeof emptySlots === "number" ? { emptySlots } : {}),
        stacks,
        enumerable: true,
      };
    }
  } catch {
    // Fall through to a non-enumerable count adapter.
  }
  return { counts, stacks, enumerable: false };
}

function normalizeInventory(
  raw: Record<string, number>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, value] of Object.entries(raw)) {
    const count = Number(value);
    if (Number.isFinite(count) && count > 0) out[name] = count;
  }
  return out;
}

function deltaBetween(
  before: Record<string, number>,
  after: Record<string, number>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const d = (after[name] ?? 0) - (before[name] ?? 0);
    if (d !== 0) out[name] = d;
  }
  return out;
}

function isHostileThreat(
  bot: WaterPickupBotLike,
  position: Vec3,
  radius = 9,
) {
  const list = Array.isArray(bot.entities)
    ? bot.entities
    : Object.values(bot.entities ?? {});
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const e = raw as {
      name?: string;
      isValid?: boolean;
      position?: Vec3;
      entity?: { position?: Vec3 };
    };
    if (e.isValid === false && e.isValid !== undefined) continue;
    const p = e.position ?? e.entity?.position;
    if (!p || typeof p.distanceTo !== "function") continue;
    if (HOSTILE.test(e.name ?? "") && p.distanceTo(position) <= radius)
      return true;
  }
  return false;
}

function defaultAllowed(
  skills: WaterPickupSkillsLike,
  options: WaterPickupOptions,
) {
  if (options.allowed) return options.allowed;
  const travel = skills.z?.travel;
  return (point: Vec3) => !travel || inside(travel, point);
}

function defaultRead(skills: WaterPickupSkillsLike): Read {
  if (skills.read) return skills.read;
  return (point) => {
    try {
      const block = skills.b.blockAt?.(point, false) as
        | { name?: string }
        | undefined;
      return block?.name;
    } catch {
      return undefined;
    }
  };
}

function currentInventory(
  skills: WaterPickupSkillsLike,
  options: WaterPickupOptions,
  trackedNames: string[] = [],
) {
  if (options.inventory) {
    const raw = options.inventory();
    const counts = normalizeInventory(raw);
    const bots = inventoryFromBot(skills.b);
    return {
      counts,
      stacks: bots.stacks,
      emptySlots:
        options.emptySlots?.() ??
        bots.emptySlots ??
        (() => {
          const tracked = trackedNames.filter(
            (n) => (counts[n] ?? 0) % 64 !== 0,
          );
          return Object.keys(counts).length < 36 || tracked.length > 0
            ? 1
            : 0;
        })(),
    };
  }
  const bots = inventoryFromBot(skills.b);
  if (bots.enumerable) {
    return {
      counts: bots.counts,
      stacks: bots.stacks,
      emptySlots:
        options.emptySlots?.() ??
        bots.emptySlots ??
        (bots.stacks.length < 36 ? 1 : 0),
    };
  }
  const counts: Record<string, number> = {};
  if (typeof skills.count === "function") {
    for (const name of trackedNames) {
      const count = skills.count(name);
      if (Number.isFinite(count) && count > 0) counts[name] = count;
    }
  }
  return {
    counts,
    stacks: [],
    emptySlots: options.emptySlots?.() ?? 1,
  };
}

function hasRoomFor(
  skills: WaterPickupSkillsLike,
  options: WaterPickupOptions,
  item: string,
  inventory: ReturnType<typeof currentInventory>,
) {
  if ((inventory.emptySlots ?? 0) > 0) return true;
  const matching = inventory.stacks.find(
    (stack) => stack.name === item && stack.count < stack.stackSize,
  );
  if (matching) return true;
  // A caller supplying only an inventory map may still have a partial stack;
  // only refuse when the map explicitly fills all 36 slots with full stacks.
  if (!inventory.stacks.length && Object.keys(inventory.counts).length < 9)
    return true;
  return false;
}

function dropList(
  skills: WaterPickupSkillsLike,
  center: Vec3,
  radius: number,
  allowed: (point: Vec3) => boolean,
  explicit?: WaterDropEntity,
): DropInfo[] {
  if (explicit) {
    const info = entityDroppedItem(explicit);
    return info ? [info] : [];
  }
  const bot = skills.b;
  const list = Array.isArray(bot.entities)
    ? bot.entities
    : Object.values(bot.entities ?? {});
  const out: DropInfo[] = [];
  for (const raw of list) {
    const info = entityDroppedItem(raw);
    if (!info) continue;
    if (
      info.entity.position.distanceTo(center) <= radius &&
      allowed(info.entity.position)
    )
      out.push(info);
  }
  if (!out.length && typeof bot.nearestEntity === "function") {
    for (let i = 0; i < 8; i++) {
      const entity = bot.nearestEntity((candidate) => {
        const info = entityDroppedItem(candidate);
        return (
          !!info &&
          !out.some((o) => o.entity === candidate) &&
          candidate.position.distanceTo(center) <= radius &&
          allowed(candidate.position)
        );
      });
      if (!entity) break;
      const info = entityDroppedItem(entity);
      if (!info || out.some((o) => o.entity === entity)) break;
      out.push(info);
    }
  }
  out.sort(
    (a, b) =>
      a.entity.position.distanceTo(skills.b.entity?.position ?? center) -
      b.entity.position.distanceTo(skills.b.entity?.position ?? center),
  );
  return out;
}

async function waitBounded(
  ms: number,
  check: () => void,
  pollMs = 50,
  signal?: AbortSignal,
) {
  const deadline = Date.now() + Math.max(0, ms);
  while (Date.now() < deadline) {
    check();
    if (signal?.aborted) throw new Error("aborted");
    await delay(Math.min(pollMs, Math.max(1, deadline - Date.now())));
  }
  check();
}

/**
 * Collect dropped items around `center`, including drops submerged in water.
 * Every collected outcome requires a positive observed inventory delta.
 */
export async function collectWaterDrops(
  skills: WaterPickupSkillsLike,
  center: Vec3,
  options: WaterPickupOptions = {},
): Promise<WaterPickupReceipt> {
  const started = (options.now ?? Date.now)();
  const bot = skills.b;
  const read = defaultRead(skills);
  const allowed = defaultAllowed(skills, options);
  const canPlace =
    options.canPlace ??
    ((p: Vec3) => allowed(p) && skills.canChange?.(p) !== false);
  const radius = Math.max(1, options.radius ?? 12);
  const maxDrops = Math.max(1, Math.min(32, options.maxDrops ?? 8));
  const maxAttempts = Math.max(1, Math.min(6, options.maxAttempts ?? 3));
  const pickupWaitMs = Math.max(0, options.pickupWaitMs ?? 2200);
  const walkTimeoutMs = Math.max(250, options.walkTimeoutMs ?? 12000);
  const pollMs = Math.max(10, options.pollMs ?? 80);
  const minHealth = options.minHealth ?? 10;
  const minFood = options.minFood ?? 6;
  const minBreath = options.minBreath ?? DEFAULT_MIN_BREATH;
  const now = options.now ?? Date.now;
  const bridgePlaced: Vec3[] = [];
  const bridgeRemoved: Vec3[] = [];
  const bridgeLeftover: Vec3[] = [];
  let waterEntries = 0;
  let observedMaxDepth = 0;
  let lastStrategy: WaterPickupPlanName | undefined;
  let blockedReason: string | undefined;
  let activeBridgeRoute: Vec3[] | undefined;
  let bridgeAtShore = true;

  const check = () => {
    skills.check?.();
    options.check?.();
    options.lease?.check?.();
    if (options.signal?.aborted) throw new Error("water pickup aborted");
    if (options.lease?.signal?.aborted)
      throw new Error("water pickup lease ended");
  };
  const safeCall = <T>(fn: () => T, fallback?: T): T | undefined => {
    try {
      return fn();
    } catch {
      return fallback;
    }
  };
  const health = () =>
    options.getHealth?.() ??
    (typeof bot.health === "number" ? bot.health : undefined);
  const food = () =>
    options.getFood?.() ??
    (typeof bot.food === "number" ? bot.food : undefined);
  const breath = () =>
    options.getBreath?.() ??
    (typeof bot.oxygenLevel === "number"
      ? bot.oxygenLevel
      : typeof bot.breath === "number"
        ? bot.breath
        : bot.entity?.breath);
  const threatNow = () => {
    if (options.threat?.()) return true;
    const pos = bot.entity?.position;
    return !!pos && isHostileThreat(bot, pos);
  };
  // Low food stops risky water work; callers can eat/resupply before retrying.
  const hydrate = () => {};
  const manualWaterStep = async (point: Vec3) => {
    if (typeof bot.setControlState !== "function" || typeof bot.lookAt !== "function")
      throw Error("manual water movement unavailable");
    const target = point.offset(0.5, 0, 0.5);
    const end = Date.now() + Math.min(walkTimeoutMs, 6500);
    try {
      while (Date.now() < end) {
        check();
        const at = bot.entity?.position;
        if (!at) throw Error("player position unavailable");
        const dx = target.x - at.x;
        const dz = target.z - at.z;
        const dy = target.y - at.y;
        if (Math.hypot(dx, dz) <= 0.4 && Math.abs(dy) <= 1.5) return;
        await bot.lookAt(new Vec3(target.x, at.y + 1.25, target.z), true).catch(
          () => {},
        );
        bot.setControlState!("forward", true);
        const wet =
          !!bot.entity?.isInWater ||
          WATER.test(read(at.floored()) ?? "");
        bot.setControlState!("jump", dy > 0.4 || wet);
        await delay(60);
      }
      throw Error("manual water movement stalled");
    } finally {
      bot.setControlState?.("forward", false);
      bot.setControlState?.("jump", false);
      bot.setControlState?.("sprint", false);
    }
  };
  const moveTo = async (point: Vec3) => {
    check();
    if (options.moveTo) {
      await options.moveTo(point, walkTimeoutMs);
      return;
    }
    if (skills.go) {
      try {
        await skills.go(
          new pf.goals.GoalNear(point.x + 0.5, point.y, point.z + 0.5, 0.5),
          walkTimeoutMs,
        );
      } catch (error) {
        const at = bot.entity?.position;
        const targetWater = WATER.test(read(point) ?? "");
        const inWater =
          !!at &&
          (!!bot.entity?.isInWater ||
            WATER.test(read(at.floored()) ?? ""));
        if (targetWater || inWater) {
          try {
            await manualWaterStep(point);
            return;
          } catch (manualError) {
            throw Error(
              `${error instanceof Error ? error.message : String(error)} at water waypoint ` +
                `${point.x},${point.y},${point.z} from ` +
                `${at ? `${Math.floor(at.x)},${Math.floor(at.y)},${Math.floor(at.z)}` : "unknown"}; ` +
                `${manualError instanceof Error ? manualError.message : String(manualError)}`,
            );
          }
        }
        throw Error(
          `${error instanceof Error ? error.message : String(error)} at water waypoint ` +
            `${point.x},${point.y},${point.z} from ` +
            `${at ? `${Math.floor(at.x)},${Math.floor(at.y)},${Math.floor(at.z)}` : "unknown"}`,
        );
      }
      return;
    }
    if (skills.walkGoalWithLease) {
      await skills.walkGoalWithLease(
        new pf.goals.GoalNear(point.x + 0.5, point.y, point.z + 0.5, 0.5),
        check,
        { timeoutMs: walkTimeoutMs },
        "water-pickup",
      );
      return;
    }
    throw new Error("no movement adapter available");
  };
  const placeCell = async (point: Vec3, name: string) => {
    check();
    if (options.placeBlock) {
      const result = await options.placeBlock(point, name);
      return result !== false;
    }
    if (skills.place) {
      await skills.place(point, name);
      return true;
    }
    return false;
  };
  const removeCell = async (point: Vec3) => {
    check();
    if (options.removeBlock) {
      const result = await options.removeBlock(point);
      return result !== false;
    }
    const block = bot.blockAt?.(point, false) as
      | { name?: string; dig?: unknown }
      | undefined;
    if (block && typeof bot.dig === "function") {
      await bot.dig(block, true);
      return true;
    }
    return false;
  };
  const rollbackBridge = async () => {
    for (const cell of bridgePlaced.slice().reverse()) {
      if (!bridgeRemoved.some((p) => p.equals(cell))) {
        try {
          check();
          const removed = await removeCell(cell);
          if (removed) bridgeRemoved.push(cell.clone());
          else bridgeLeftover.push(cell.clone());
        } catch {
          bridgeLeftover.push(cell.clone());
        }
      }
    }
    for (const cell of bridgePlaced) {
      if (
        !bridgeRemoved.some((p) => p.equals(cell)) &&
        !bridgeLeftover.some((p) => p.equals(cell))
      )
        bridgeLeftover.push(cell.clone());
    }
  };

  const initialInv = currentInventory(skills, options);
  const before = { ...initialInv.counts };
  const outcomes: WaterDropOutcome[] = [];
  let collectedCount = 0;
  let gainedTotal: Record<string, number> = {};
  const drops = dropList(
    skills,
    center,
    radius,
    allowed,
    options.drop,
  )
    .filter((drop) => !options.item || drop.item === options.item)
    .slice(0, maxDrops);

  try {
    if (!drops.length) {
      blockedReason = "no_drops_in_range";
    } else {
      for (const candidate of drops) {
        const outcomeStarted = now();
        const entity = candidate.entity;
        const id = entity.id;
        const item = candidate.item;
        let attempts = 0;
        let collected = false;
        let partial = false;
        let outcomeReason: string | undefined;
        let outcomeStrategy: WaterPickupPlanName | undefined;
        let gainedForDrop: Record<string, number> = {};
        const tracked = () => {
          const current = currentInventory(skills, options, [item]);
          const delta = deltaBetween(outcomeBefore, current.counts);
          const gained: Record<string, number> = {};
          for (const [name, count] of Object.entries(delta))
            if (count > 0) gained[name] = count;
          return { current, gained };
        };
        const invCheck = currentInventory(skills, options, [item]);
        let outcomeBefore = { ...invCheck.counts };
        if (!hasRoomFor(skills, options, item, invCheck)) {
          outcomes.push({
            ...(id === undefined ? {} : { id }),
            item,
            collected: false,
            partial: false,
            gained: {},
            initialCount: candidate.count,
            recoveredCount: 0,
            missingCount: candidate.count,
            expiredCount: 0,
            reason: "inventory_full",
            attempts: 0,
            elapsedMs: now() - outcomeStarted,
          });
          blockedReason = "inventory_full";
          continue;
        }
        while (attempts < maxAttempts && !collected) {
          attempts++;
          check();
          const h = health();
          const f = food();
          if (h !== undefined && h < minHealth) {
            outcomeReason = "health_too_low";
            break;
          }
          if (f !== undefined && f < minFood) {
            hydrate();
            outcomeReason = "food_too_low";
            break;
          }
          if ((entity as { isValid?: boolean }).isValid === false) {
            const { gained } = tracked();
            if (Object.keys(gained).length) {
              collected = true;
              gainedForDrop = gained;
            } else outcomeReason = "drop_gone";
            break;
          }
          if (threatNow()) {
            outcomeReason = "threat";
            break;
          }
          const dropPos = entity.position.clone();
          const plan = planWaterPickup({
            drop: dropPos,
            position: bot.entity?.position ?? dropPos,
            read,
            allowed,
            canPlace,
            inventory: currentInventory(skills, options, [item]).counts,
            health: h,
            food: f,
            breath: breath(),
            hazardAt: options.hazardAt,
            waterAt: options.waterAt,
            threat: false,
            maxDepth: options.maxDepth,
            maxWaterSteps: options.maxWaterSteps,
            maxBridgeBlocks: options.maxBridgeBlocks,
            allowSwim: options.allowSwim,
            allowBoat: options.allowBoat,
            allowBridge: options.allowBridge,
            boatAvailable: !!options.useBoat,
            bridgeBlocks: options.bridgeBlocks,
          });
          lastStrategy = plan.strategy;
          outcomeStrategy = plan.strategy;
          if (plan.strategy === "blocked") {
            outcomeReason = plan.reasons.at(-1) ?? "no_safe_route";
            break;
          }
          if (plan.strategy === "boat") {
            if (!options.useBoat) {
              outcomeReason = "boat_adapter_unavailable";
              break;
            }
            check();
            const ok = await options.useBoat(entity);
            if (!ok) {
              outcomeReason = "boat_failed";
              break;
            }
          } else if (plan.strategy === "bridge") {
            const bridgeName = availableBridgeBlock(
              currentInventory(skills, options, [item]).counts,
              options.bridgeBlocks ?? BRIDGE_DEFAULT_NAMES,
            );
            if (!bridgeName) {
              outcomeReason = "missing_bridge_block";
              break;
            }
            let placedOk = true;
            for (const cell of plan.bridgeCells) {
              if (!allowed(cell) || !canPlace(cell)) {
                placedOk = false;
                outcomeReason = "bridge_cell_unauthorized";
                break;
              }
              const placed = await placeCell(cell, bridgeName).catch(() => false);
              if (!placed || read(cell) !== bridgeName) {
                placedOk = false;
                outcomeReason = "bridge_place_failed";
                break;
              }
              bridgePlaced.push(cell.clone());
            }
            if (!placedOk) {
              await rollbackBridge();
              break;
            }
            activeBridgeRoute = plan.route;
            try {
              for (const point of plan.route.slice(1)) {
                check();
                await moveTo(point);
              }
              bridgeAtShore = false;
            } catch {
              outcomeReason = "bridge_route_failed";
              for (const point of plan.route.slice(0, -1).reverse()) {
                try {
                  await moveTo(point);
                } catch {}
              }
              bridgeAtShore = true;
              activeBridgeRoute = undefined;
              await rollbackBridge();
              break;
            }
          } else {
            // Dry-shore, wade or swim: verify breath and safety before each
            // water waypoint, and keep an explicit dry exit stand.
            if (
              plan.strategy !== "dry-shore" &&
              plan.waterCells > 0 &&
              breath() !== undefined &&
              (breath() as number) < minBreath
            ) {
              outcomeReason = "breath_too_low";
              break;
            }
            let abortedWater = false;
            const exitStand = plan.exitRoute.at(-1);
            for (let i = 1; i < plan.route.length; i++) {
              check();
              const point = plan.route[i];
              const cell = options.waterAt?.(point) ??
                defaultWaterInfo(point, read, options.hazardAt, options.maxDepth ?? DEFAULT_MAX_DEPTH);
              if (cell.water) {
                if (waterEntries === 0 || !plan.route[i - 1] || !(options.waterAt?.(plan.route[i - 1]) ?? defaultWaterInfo(plan.route[i - 1], read, options.hazardAt, options.maxDepth ?? DEFAULT_MAX_DEPTH)).water)
                  waterEntries++;
                observedMaxDepth = Math.max(observedMaxDepth, cell.depth);
                if (cell.flowing || cell.hazard) {
                  abortedWater = true;
                  outcomeReason = cell.flowing ? "hazardous_current" : "hazard_in_water";
                  break;
                }
                const b = breath();
                if (b !== undefined && b < minBreath) {
                  abortedWater = true;
                  outcomeReason = "breath_too_low";
                  break;
                }
                const hp = health();
                if (hp !== undefined && hp < minHealth) {
                  abortedWater = true;
                  outcomeReason = "health_too_low";
                  break;
                }
                if (threatNow()) {
                  abortedWater = true;
                  outcomeReason = "threat";
                  break;
                }
              }
              await moveTo(point);
            }
            if (abortedWater) {
              if (exitStand && plan.exitRoute.length > 1) {
                try {
                  for (const point of plan.exitRoute.slice(1)) {
                    check();
                    await moveTo(point);
                  }
                } catch {}
              }
              break;
            }
          }

          // Wait for the actual server pickup; moving drops are refreshed from
          // their entity position each poll.
          const deadline = now() + pickupWaitMs;
          let moved = false;
          const lastPos = entity.position.clone();
          while (now() <= deadline) {
            check();
            const { gained } = tracked();
            if (gained[item] !== undefined || Object.keys(gained).length) {
              gainedForDrop = gained;
              collected = true;
              partial = (entity as { isValid?: boolean }).isValid !== false;
              break;
            }
            if ((entity as { isValid?: boolean }).isValid === false) {
              outcomeReason = "entity_gone_without_inventory_delta";
              break;
            }
            if (entity.position.distanceTo(lastPos) > 1.5) moved = true;
            if (threatNow()) {
              outcomeReason = "threat";
              break;
            }
            await delay(pollMs);
          }
          if (
            collected &&
            (plan.strategy === "wade" || plan.strategy === "swim")
          ) {
            const exit = plan.exitRoute.at(-1);
            if (
              exit &&
              defaultWaterInfo(
                exit,
                read,
                options.hazardAt,
                options.maxDepth ?? DEFAULT_MAX_DEPTH,
              ).standable
            ) {
              try {
                await moveTo(exit);
              } catch {}
            }
          }
          if (plan.strategy === "bridge" && activeBridgeRoute) {
            let returned = false;
            try {
              for (const point of activeBridgeRoute.slice(0, -1).reverse()) {
                check();
                await moveTo(point);
              }
              returned = true;
            } catch {}
            if (returned) {
              bridgeAtShore = true;
              activeBridgeRoute = undefined;
              await rollbackBridge();
            }
          }
          if (collected) break;
          if (!outcomeReason) outcomeReason = "pickup_unverified";
          if (moved) continue;
          // Try another bounded attempt/replan if the drop is still present.
        }
        if (collected) {
          collectedCount++;
          for (const [name, count] of Object.entries(gainedForDrop))
            gainedTotal[name] = (gainedTotal[name] ?? 0) + count;
        }
        const recoveredCount = Math.min(
          candidate.count,
          Math.max(0, Number(gainedForDrop[item] ?? 0) || 0),
        );
        const entityGone = (entity as { isValid?: boolean }).isValid === false;
        // Once a collected entity is gone, the server consumed the stack. A
        // stale client-side stack count must not be reported as expired loot.
        const initialCount =
          collected && entityGone ? recoveredCount : candidate.count;
        const remainingCount = Math.max(0, initialCount - recoveredCount);
        const entityExpired =
          entityGone ||
          outcomeReason === "drop_gone" ||
          outcomeReason === "entity_gone_without_inventory_delta";
        const expiredCount =
          remainingCount > 0 && entityExpired ? remainingCount : 0;
        const missingCount = remainingCount - expiredCount;
        outcomes.push({
          ...(id === undefined ? {} : { id }),
          item,
          collected,
          partial,
          ...(outcomeStrategy ? { strategy: outcomeStrategy } : {}),
          gained: gainedForDrop,
          initialCount,
          recoveredCount,
          missingCount,
          expiredCount,
          ...(outcomeReason && !collected ? { reason: outcomeReason } : {}),
          attempts,
          elapsedMs: now() - outcomeStarted,
        });
        if (!collected) blockedReason = outcomeReason ?? blockedReason;
        if (collected && options.signal?.aborted) break;
      }
    }
  } finally {
    // Bridge blocks are always temporary and only our own verified cells are
    // removed. If the bot is still on the bridge, try to walk back to shore
    // before dismantling; never remove a block underneath the player first.
    if (bridgePlaced.length) {
      if (!bridgeAtShore && activeBridgeRoute) {
        try {
          for (const point of activeBridgeRoute.slice(0, -1).reverse()) {
            check();
            await moveTo(point);
          }
          bridgeAtShore = true;
        } catch {}
      }
      if (bridgeAtShore) {
        const active = bridgePlaced.filter(
          (p) =>
            !bridgeRemoved.some((r) => r.equals(p)) &&
            !bridgeLeftover.some((r) => r.equals(p)) &&
            read(p) &&
            (options.bridgeBlocks ?? BRIDGE_DEFAULT_NAMES).includes(read(p)!),
        );
        for (const cell of active.reverse()) {
          try {
            check();
            const removed = await removeCell(cell);
            if (removed) bridgeRemoved.push(cell.clone());
            else bridgeLeftover.push(cell.clone());
          } catch {
            bridgeLeftover.push(cell.clone());
          }
        }
      } else {
        for (const cell of bridgePlaced) {
          if (
            !bridgeRemoved.some((r) => r.equals(cell)) &&
            !bridgeLeftover.some((r) => r.equals(cell))
          )
            bridgeLeftover.push(cell.clone());
        }
      }
    }
    try {
      bot.clearControlStates?.();
      bot.deactivateItem?.();
    } catch {}
  }
  const finalInventory = currentInventory(skills, options, [
    ...Object.keys(before),
    ...drops.map((d) => d.item),
  ]);
  const gained = deltaBetween(before, finalInventory.counts);
  for (const [name, count] of Object.entries(gained)) if (count > 0) gainedTotal[name] = Math.max(gainedTotal[name] ?? 0, count);
  const elapsedMs = now() - started;
  const accounting: WaterDropAccounting = {
    initial: {},
    recovered: {},
    missing: {},
    expired: {},
  };
  for (const outcome of outcomes) {
    const item = outcome.item ?? "item";
    accounting.initial[item] =
      (accounting.initial[item] ?? 0) + outcome.initialCount;
    if (outcome.recoveredCount)
      accounting.recovered[item] =
        (accounting.recovered[item] ?? 0) + outcome.recoveredCount;
    if (outcome.missingCount)
      accounting.missing[item] =
        (accounting.missing[item] ?? 0) + outcome.missingCount;
    if (outcome.expiredCount)
      accounting.expired[item] =
        (accounting.expired[item] ?? 0) + outcome.expiredCount;
  }
  return {
    collected: collectedCount > 0,
    collectedCount,
    gained: gainedTotal,
    before,
    after: finalInventory.counts,
    outcomes,
    ...(lastStrategy ? { strategy: lastStrategy } : {}),
    bridgePlaced: bridgePlaced.map((p) => [p.x, p.y, p.z] as [number, number, number]),
    bridgeRemoved: bridgeRemoved.map((p) => [p.x, p.y, p.z] as [number, number, number]),
    bridgeLeftover: bridgeLeftover.map((p) => [p.x, p.y, p.z] as [number, number, number]),
    waterEntries,
    maxDepth: observedMaxDepth,
    elapsedMs,
    accounting,
    ...(blockedReason && !collectedCount ? { reason: blockedReason } : {}),
  };
}

/** Pickup stands near a drop that are dry, safe and within pickup reach. */
export function dryPickupStands(
  drop: Vec3,
  read: Read,
  allowed: (point: Vec3) => boolean,
  from?: Vec3,
): Vec3[] {
  const q = floorIn(drop);
  const out: Vec3[] = [];
  const seen = new Set<string>();
  for (const dy of [0, -1, 1]) {
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const p = q.offset(dx, dy, dz);
        if (!allowed(p) || !withinPickupReach(p, drop)) continue;
        const info = defaultWaterInfo(p, read);
        if (!info.standable) continue;
        const k = keyOf(p);
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(p);
      }
    }
  }
  out.sort((a, b) => {
    const da = from ? a.distanceTo(from) : 0;
    const db = from ? b.distanceTo(from) : 0;
    return da - db || pickupCenter(a).distanceTo(drop) - pickupCenter(b).distanceTo(drop);
  });
  return out;
}
