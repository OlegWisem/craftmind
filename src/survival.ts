import { Vec3 } from "vec3";
import pf from "mineflayer-pathfinder";
import { setTimeout as delay } from "node:timers/promises";
import {
  Skills,
  canMine,
  food,
  runControlAction,
  supervisorForBot,
  withControlLease,
} from "./skills.ts";
import {
  ControlStaleError,
  type ControlLease,
  type ControlSupervisor,
} from "./supervisor.ts";
import { air, inside, pos, xyz, type Point, type Zone } from "./world.ts";
import { durable, isNight, pantryTransfer } from "./survival-policy.ts";
import { oreForPick } from "./route-ore.ts";
import { remaining } from "./progression.ts";
import type { Store } from "./store.ts";

const { goals } = pf;
const up = new Vec3(0, 1, 0);
const plants = new Set([
  "short_grass", "tall_grass", "fern", "large_fern",
  "snow", "leaf_litter", "wildflowers", "pink_petals", "bush", "firefly_bush",
  "short_dry_grass", "tall_dry_grass", "azure_bluet", "oxeye_daisy", "cornflower",
  "allium", "blue_orchid", "lily_of_the_valley", "brown_mushroom", "red_mushroom",
  "red_tulip", "orange_tulip", "white_tulip", "pink_tulip", "sunflower", "lilac",
  "rose_bush", "peony", "dead_bush", "dandelion", "poppy",
]);
const soil = new Set(["grass_block", "dirt", "farmland"]);
export const quarryOreDrops: Record<string, string> = {
  coal_ore: "coal",
  deepslate_coal_ore: "coal",
  copper_ore: "raw_copper",
  deepslate_copper_ore: "raw_copper",
  iron_ore: "raw_iron",
  deepslate_iron_ore: "raw_iron",
};
const quarryDrops: Record<string, string> = {
  ...quarryOreDrops,
  stone: "cobblestone",
  deepslate: "cobbled_deepslate",
  andesite: "andesite",
  granite: "granite",
  diorite: "diorite",
  dirt: "dirt",
  grass_block: "dirt",
};

export type CropName = "wheat" | "carrot" | "potato" | "beetroot";
export type CropDefinition = {
  id: CropName;
  name: CropName;
  block: string;
  seed: string;
  produce: string;
  /** Item consumed by one planting; equal to produce for root crops. */
  replant: string;
  age: number;
  /** Extra seed item dropped by the mature block when distinct from produce. */
  seedDrop?: string;
};
export const CROPS: Record<CropName, CropDefinition> = {
  wheat: {
    id: "wheat",
    name: "wheat",
    block: "wheat",
    seed: "wheat_seeds",
    produce: "wheat",
    replant: "wheat_seeds",
    age: 7,
    seedDrop: "wheat_seeds",
  },
  carrot: {
    id: "carrot",
    name: "carrot",
    block: "carrots",
    seed: "carrot",
    produce: "carrot",
    replant: "carrot",
    age: 7,
  },
  potato: {
    id: "potato",
    name: "potato",
    block: "potatoes",
    seed: "potato",
    produce: "potato",
    replant: "potato",
    age: 7,
  },
  beetroot: {
    id: "beetroot",
    name: "beetroot",
    block: "beetroots",
    seed: "beetroot_seeds",
    produce: "beetroot",
    replant: "beetroot_seeds",
    age: 7,
    seedDrop: "beetroot_seeds",
  },
};
export const CROP_LIST: CropDefinition[] = Object.values(CROPS);
export const CROP_BLOCKS = new Set(CROP_LIST.map((crop) => crop.block));
/** Root crops are preferred over wheat when wheat seed/food stock is low. */
export const ROOT_CROP_PRIORITY: CropName[] = [
  "potato",
  "carrot",
  "beetroot",
];
const cropAliases: Record<string, CropDefinition> = {
  wheat: CROPS.wheat,
  wheat_seeds: CROPS.wheat,
  carrot: CROPS.carrot,
  carrots: CROPS.carrot,
  potato: CROPS.potato,
  potatoes: CROPS.potato,
  beetroot: CROPS.beetroot,
  beetroots: CROPS.beetroot,
  beetroot_seeds: CROPS.beetroot,
};
export function cropFor(name?: string | null): CropDefinition | undefined {
  return name ? cropAliases[name.toLowerCase()] : undefined;
}
export function cropDefinition(
  crop?: CropDefinition | CropName | string | null,
): CropDefinition | undefined {
  if (!crop) return undefined;
  if (typeof crop === "string") return cropFor(crop);
  return crop;
}

export type CropPlanReason =
  | "existing"
  | "root-seed"
  | "wheat-seed"
  | "reserve";
export type CropPlan = {
  crop: CropDefinition;
  name: CropName;
  id: CropName;
  block: string;
  seed: string;
  produce: string;
  replant: string;
  age: number;
  reason: CropPlanReason;
  /** Planting stock for the selected crop before reserving seed. */
  available: number;
  /** Minimum seed/produce stock kept back for the next planting. */
  reserve: number;
  /** Per-crop reserve kept from the supplied stock. */
  reserves: Record<CropName, number>;
  /** Stock that may be consumed without touching the reserve. */
  plantable: number;
  /** Plot cap supplied by the caller, or plantable when omitted. */
  plots: number;
  /** Plantings this plan allows after applying both stock and plot caps. */
  sow: number;
  existing: number;
  foodStock: number;
};
export type ChooseFoodCropInput = {
  availableSeeds?:
    | Record<string, number>
    | ReadonlyArray<{ name: string; count: number }>;
  existingCrops?:
    | Record<string, number>
    | ReadonlyArray<
        string | { name?: string; block?: string; crop?: string; count?: number }
      >;
  foodStock?:
    | number
    | Record<string, number>
    | ReadonlyArray<{ name: string; count: number }>;
  plots?: number;
  reserve?: number;
};

function normalizeStock(
  input:
    | Record<string, number>
    | ReadonlyArray<{ name: string; count: number }>
    | undefined,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (Array.isArray(input)) {
    for (const item of input) {
      if (!item || typeof item.name !== "string") continue;
      const count = Number(item.count);
      if (!Number.isFinite(count) || count <= 0) continue;
      const key = item.name.toLowerCase();
      out[key] = (out[key] ?? 0) + count;
    }
  } else if (input) {
    for (const [name, value] of Object.entries(input)) {
      const count = Number(value);
      if (Number.isFinite(count) && count > 0)
        out[name.toLowerCase()] = count;
    }
  }
  return out;
}
function seedCount(stock: Record<string, number>, crop: CropDefinition) {
  const keys = [crop.replant, crop.name, crop.block];
  for (const key of keys) if (Object.hasOwn(stock, key)) return stock[key];
  return 0;
}
function normalizeExistingCrops(
  input: ChooseFoodCropInput["existingCrops"],
): Record<CropName, number> {
  const out: Record<CropName, number> = {
    wheat: 0,
    carrot: 0,
    potato: 0,
    beetroot: 0,
  };
  const add = (name: string | undefined, count: number) => {
    const crop = cropFor(name);
    if (crop && Number.isFinite(count) && count > 0)
      out[crop.name] += count;
  };
  if (Array.isArray(input)) {
    for (const entry of input) {
      if (typeof entry === "string") add(entry, 1);
      else if (entry && typeof entry === "object")
        add(entry.block ?? entry.name ?? entry.crop, Number(entry.count ?? 1));
    }
  } else if (input) {
    for (const [name, value] of Object.entries(input))
      add(name, Number(value));
  }
  return out;
}
function normalizeFoodStock(input: ChooseFoodCropInput["foodStock"]) {
  if (typeof input === "number")
    return Number.isFinite(input) ? Math.max(0, input) : 0;
  if (Array.isArray(input))
    return input.reduce(
      (sum, item) => sum + (Number.isFinite(Number(item.count)) ? Math.max(0, Number(item.count)) : 0),
      0,
    );
  if (input)
    return Object.values(input).reduce(
      (sum, value) =>
        sum + (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0),
      0,
    );
  return 0;
}

/** Pick a crop for the next planting while keeping at least one seed/produce
 * for replanting. Existing crops win first (unless wheat lacks seed stock and
 * a root crop is plantable), then root seeds, then wheat seeds. */
export function chooseFoodCrop(
  input: ChooseFoodCropInput,
): CropPlan | null {
  const stock = normalizeStock(input.availableSeeds);
  const existing = normalizeExistingCrops(input.existingCrops);
  const foodStock = normalizeFoodStock(input.foodStock);
  const reserve = Math.max(0, Math.floor(Number(input.reserve ?? 1)));
  const make = (
    crop: CropDefinition,
    reason: CropPlanReason,
  ): CropPlan => {
    const available = seedCount(stock, crop);
    const plantable = Math.max(0, available - reserve);
    const plots =
      input.plots === undefined
        ? plantable
        : Math.max(0, Math.floor(Number(input.plots) || 0));
    const sow = Math.min(plantable, plots);
    const reserves = {} as Record<CropName, number>;
    for (const item of CROP_LIST) {
      const count = seedCount(stock, item);
      reserves[item.name] = count > 0 ? Math.min(reserve, count) : 0;
    }
    return {
      crop,
      name: crop.name,
      id: crop.id,
      block: crop.block,
      seed: crop.seed,
      produce: crop.produce,
      replant: crop.replant,
      age: crop.age,
      reason,
      available,
      reserve,
      reserves,
      plantable,
      plots,
      sow,
      existing: existing[crop.name],
      foodStock,
    };
  };
  const rootCandidate = ROOT_CROP_PRIORITY.map((name) => CROPS[name]).find(
    (crop) => seedCount(stock, crop) - reserve > 0,
  );
  const wheatCandidate =
    seedCount(stock, CROPS.wheat) - reserve > 0 ? CROPS.wheat : undefined;
  const cropPriority = (name: CropName) => {
    const index = ROOT_CROP_PRIORITY.indexOf(name);
    return index < 0 ? ROOT_CROP_PRIORITY.length + 1 : index + 1;
  };
  const existingCrops = CROP_LIST.filter(
    (crop) => existing[crop.name] > 0,
  ).sort(
    (a, b) =>
      existing[b.name] - existing[a.name] ||
      cropPriority(a.name) - cropPriority(b.name),
  );
  for (const crop of existingCrops) {
    // Do not lock the next planting to wheat when its seed stock is missing
    // and a root crop can safely be planted instead.
    if (
      crop.name === "wheat" &&
      seedCount(stock, crop) - reserve <= 0 &&
      rootCandidate
    )
      continue;
    return make(crop, "existing");
  }
  if (rootCandidate) return make(rootCandidate, "root-seed");
  if (wheatCandidate) return make(wheatCandidate, "wheat-seed");
  for (const crop of [
    ...ROOT_CROP_PRIORITY.map((name) => CROPS[name]),
    CROPS.wheat,
  ]) {
    if (seedCount(stock, crop) > 0) return make(crop, "reserve");
  }
  return null;
}

export type CropTally = {
  harvested: number;
  replanted: number;
  skipped: number;
  gained: number;
};
export type TendCropOptions = {
  crop?: CropDefinition | CropName | string;
  edible?: number;
  foodStock?:
    | number
    | Record<string, number>
    | ReadonlyArray<{ name: string; count: number }>;
  clearPlant?: (p: Vec3) => Promise<void>;
  log?: (kind: string, message: string) => void;
  /** Craft bread when no crop work happened and wheat/edible thresholds allow. */
  bake?: boolean;
  /** Seed/produce units kept back from planting. Defaults to one. */
  reserve?: number;
  halted?: () => boolean;
  /** Explicit supervisor override for standalone calls. */
  supervisor?: ControlSupervisor;
};
export type TendCropResult = CropTally & {
  crafted: number;
  baked: number;
  unplanted: number;
  changed: boolean;
  /** Actual inventory deltas for crop produce/seed/replant items. */
  deltas: Record<string, number>;
  byCrop: Record<CropName, CropTally>;
};

export type Homestead = {
  shelter: Point;
  farm: Point[];
  bench: Point;
  chest: Point;
  furnace: Point;
  quarry: Point;
  orchard?: Point[];
};

export function shelterCells(at: Point) {
  const center = pos(at),
    wall: Vec3[] = [],
    roof: Vec3[] = [];
  for (let x = -1; x <= 1; x++)
    for (let z = -1; z <= 1; z++) {
      roof.push(center.offset(x, 2, z));
      if ((x !== 0 || z !== 0) && (x !== 0 || z !== -1))
        for (let y = 0; y < 2; y++) wall.push(center.offset(x, y, z));
    }
  return [...wall, ...roof];
}

export function quarrySteps(p: Point) {
  const start = pos(p);
  return Array.from({ length: 14 }, (_, step) =>
    Array.from({ length: 3 }, (_, head) => start.offset(0, head - step, -step)),
  );
}

export function quarrySupports(origin: Point) {
  return new Set(
    quarrySteps(origin).map(([feet]) => feet.minus(up).toString()),
  );
}
export function checkHomestead(h: Homestead, z: Zone) {
  const points = [
    ...shelterCells(h.shelter),
    pos(h.shelter),
    pos(h.shelter).offset(-2, 0, 0),
    pos(h.shelter).offset(0, 0, -1),
    pos(h.bench),
    pos(h.chest),
    pos(h.furnace),
    ...h.farm.map(pos),
  ];
  if (
    h.farm.length < 3 ||
    h.farm.length > 32 ||
    points.some((p) => !inside(z.build, p)) ||
    new Set(points.map(String)).size !== points.length ||
    h.orchard?.some((p) => !inside(z.mine, pos(p))) ||
    quarrySteps(h.quarry)
      .flat()
      .some((p) => !inside(z.mine, p)) ||
    !inside(z.travel, pos(h.shelter).offset(0, 0, -2))
  )
    throw Error("homestead geometry");
}

export class Survival {
  skills: Skills;
  home: Homestead;
  db: Store;
  blocked = new Map<string, number>();
  surveyed = new Map<string, number>();
  lowStockUntil = 0;
  lightingRetry = 0;
  maintenanceDue = 0;
  action = "";
  /** Explicit supervisor override for standalone Survival calls. */
  supervisor?: ControlSupervisor;
  constructor(
    skills: Skills,
    home: Homestead,
    db: Store,
    supervisor?: ControlSupervisor,
  ) {
    this.skills = skills;
    this.home = home;
    this.db = db;
    this.supervisor = supervisor;
    skills.workbench = pos(home.bench);
    skills.furnaceSite = pos(home.furnace);
    skills.radius = 32;
    const supports = quarrySupports(home.quarry);
    skills.canHarvestAt = (p) => !supports.has(p.toString());
    skills.choosePlanks = (quantity) => this.stockWood(quantity) + "_planks";
    skills.b.pathfinder.movements.allowSprinting = false;
    skills.relocateFor = (item) => this.explore(item);
    skills.preferredQuarry = async () => {
      if ((this.blocked.get("quarry") ?? 0) > Date.now()) return false;
      try {
        return await this.quarry();
      } catch (e) {
        if (e instanceof ControlStaleError) throw e;
        this.blocked.set("quarry", Date.now() + 60000);
        this.db.log("quarry_error", String(e));
        return false;
      }
    };
  }
  get bot() {
    return this.skills.b;
  }
  private withControl<T>(
    category: string,
    label: string,
    run: (lease?: ControlLease) => Promise<T>,
  ): Promise<T> {
    const supervisor =
      this.supervisor ?? this.skills.supervisor ?? supervisorForBot(this.bot);
    return withControlLease(this.bot, supervisor, run, { category, label });
  }
  read = (p: Vec3) => this.skills.read(p);
  get center() {
    return pos(this.home.shelter);
  }
  get door() {
    return this.center.offset(0, 0, -1);
  }
  get outside() {
    return this.center.offset(0, 0, -2);
  }
  get inside() {
    const feet = this.bot.entity.position.floored();
    return (
      feet.x === this.center.x &&
      feet.z === this.center.z &&
      feet.y === this.center.y
    );
  }
  get secure() {
    return (
      shelterCells(this.home.shelter).every(
        (p) => this.read(p) === "oak_planks",
      ) &&
      this.read(this.door) === "oak_door" &&
      this.read(this.door.plus(up)) === "oak_door"
    );
  }
  get night() {
    return isNight(this.bot.time.timeOfDay);
  }
  get edible() {
    return this.bot.inventory
      .items()
      .filter((i) => food.has(i.name))
      .reduce((n, i) => n + i.count, 0);
  }
  get cropCount() {
    return this.home.farm.filter((p) => !!cropFor(this.read(pos(p)))).length;
  }
  get cropCounts() {
    const counts: Record<CropName, number> = {
      wheat: 0,
      carrot: 0,
      potato: 0,
      beetroot: 0,
    };
    for (const p of this.home.farm) {
      const crop = cropFor(this.read(pos(p)));
      if (crop) counts[crop.name]++;
    }
    return counts;
  }
  get seedCount() {
    return CROP_LIST.reduce(
      (total, crop) => total + this.skills.count(crop.seed),
      0,
    );
  }
  status() {
    return {
      action: this.action,
      shelter: this.secure,
      inside: this.inside,
      sown: this.cropCount,
      crops: this.cropCounts,
      plots: this.home.farm.length,
      foodItems: this.edible,
      time: this.bot.time.timeOfDay,
    };
  }
  private woodCache?: {
    until: number;
    trees: { wood: string; logs: number; roots: Point[] }[];
  };
  stockWood(quantity: number) {
    const s = this.skills;
    const available = (w: string) =>
      s.count(w + "_planks") + 4 * s.count(w + "_log");
    const ready = ["oak", "acacia", "birch", "spruce", "dark_oak"].find(
      (w) => available(w) >= quantity,
    );
    if (ready) return ready;
    if (!this.woodCache || this.woodCache.until < Date.now()) {
      this.woodCache = {
        until: Date.now() + 60000,
        trees: this.timberSurvey(),
      };
    }
    const trees = this.woodCache.trees.filter((t) => t.roots.length);
    return (
      trees.sort(
        (a, b) => b.roots.length - a.roots.length || b.logs - a.logs,
      )[0]?.wood ?? "oak"
    );
  }
  timberSurvey() {
    const b = this.bot,
      s = this.skills;
    const [x, y, z, x2, y2, z2] = s.z.mine;
    const center = new Vec3((x + x2) / 2, (y + y2) / 2, (z + z2) / 2).floored();
    const radius = Math.ceil(center.distanceTo(new Vec3(x2, y2, z2)));
    return ["oak", "birch", "spruce", "acacia", "dark_oak"]
      .map((wood) => {
        const logs = b.findBlocks({
          matching: b.registry.blocksByName[wood + "_log"].id,
          point: center,
          maxDistance: radius,
          count: 300,
          useExtraInfo: (block) => inside(s.z.mine, block.position),
        });
        const roots = logs.filter((p) =>
          ["dirt", "grass_block", "podzol"].includes(
            this.read(p.offset(0, -1, 0)) ?? "",
          ),
        );
        return {
          wood,
          logs: logs.length,
          roots: roots.map(xyz).slice(0, 8),
          nearest: logs
            .sort(
              (a, c) =>
                a.distanceTo(b.entity.position) -
                c.distanceTo(b.entity.position),
            )
            .slice(0, 3)
            .map(xyz),
        };
      })
      .filter((row) => row.logs);
  }
  async explore(item: string) {
    return this.withControl("move", "explore", async (lease) => {
    const s = this.skills,
      box = s.z.mine,
      here = this.bot.entity.position;
    const points: Vec3[] = [];
    for (let x = box[0] + 4; x < box[3]; x += 14)
      for (let z = box[2] + 4; z < box[5]; z += 14) {
        if (
          (this.surveyed.get(item + x + "," + z) ?? 0) > Date.now() ||
          here.distanceTo(new Vec3(x, here.y, z)) < 7
        )
          continue;
        points.push(new Vec3(x, here.y, z));
      }
    const p = points.sort((a, b) => a.distanceTo(here) - b.distanceTo(here))[0];
    if (!p) throw Error("survey exhausted: " + item);
    // GoalNearXZ permits the route to follow the terrain. Never edit blocks to get there.
    this.surveyed.set(item + p.x + "," + p.z, Date.now() + 5 * 60000);
    await runControlAction(
      this.bot,
      () => s.go(new goals.GoalNearXZ(p.x, p.z, 5)),
      { cleanup: "control" },
    );
    lease?.check();
    this.db.log("survey", item + " " + p.x + " " + p.z);
    });
  }
  quarrySurvey() {
    return quarrySteps(this.home.quarry).map(([p]) => [
      xyz(p),
      ...[-2, -1, 0, 1, 2].map((d) => this.read(p.offset(0, d, 0))),
    ]);
  }
  async repairStairs() {
    return this.withControl("use", "repair-stairs", async (lease) => {
    const b = this.bot,
      s = this.skills;
    const steps = quarrySteps(this.home.quarry);
    const feet = b.entity.position;
    for (let i = steps.length - 2; i > 0; i--) {
      const target = steps[i][0].minus(up);
      const stand = steps[i + 1][0];
      if (
        !air(this.read(target)) ||
        feet.distanceTo(target) > 4.4 ||
        !air(this.read(stand))
      )
        continue;
      if (
        !inside(s.z.mine, target) ||
        b.blockAt(stand.minus(up))?.boundingBox !== "block"
      )
        continue;
      const item = b.inventory
        .items()
        .find((it) => it.name === "dirt" || it.name === "cobblestone");
      if (!item) throw Error("need a block for the quarry steps");
      if (!feet.floored().equals(stand))
        await runControlAction(
          b,
          () => s.go(new goals.GoalBlock(...xyz(stand))),
          { cleanup: "control" },
        );
      await runControlAction(b, () => delay(250), { cleanup: "control" });
      s.check();
      lease?.check();
      const support = b.blockAt(target.minus(up));
      if (
        !b.entity.position.floored().equals(stand) ||
        support?.boundingBox !== "block" ||
        !air(this.read(target))
      )
        throw Error("quarry repair blocked");
      await runControlAction(b, () => b.equip(item, "hand"), {
        cleanup: "use",
      });
      s.check();
      lease?.check();
      await runControlAction(b, () => b.placeBlock(support, up), {
        cleanup: "use",
      });
      if (this.read(target) !== item.name)
        throw Error("stair repair not confirmed");
      this.db.log("repair", target.toString());
      return true;
    }
    return false;
    });
  }
  async quarry() {
    return this.withControl("dig", "quarry", async (lease) => {
    const s = this.skills,
      b = this.bot,
      steps = quarrySteps(this.home.quarry);
    const start = pos(this.home.quarry).offset(0, 0, 1);
    if (this.read(start) == null) {
      await s.go(new goals.GoalNear(...xyz(start), 2));
      return true;
    }
    const cuttable = new Set([
      "stone",
      "andesite",
      "granite",
      "diorite",
      "dirt",
      "grass_block",
      "deepslate",
      "coal_ore",
      "copper_ore",
      "iron_ore",
      "deepslate_coal_ore",
      "deepslate_copper_ore",
      "deepslate_iron_ore",
    ]);
    for (let i = 0; i < steps.length; i++) {
      const segment = steps[i];
      if (
        segment.every(
          (p) => air(this.read(p)) || plants.has(this.read(p) ?? ""),
        )
      )
        continue;
      if (!segment.every((p) => this.read(p) != null))
        throw Error("quarry chunk unloaded");
      const stand = i > 0 ? steps[i - 1][0] : start;
      if (
        !inside(s.z.travel, stand) ||
        s.read(stand) === "water" ||
        !s.read(stand.minus(up))
      )
        throw Error("quarry entrance obstructed");
      await runControlAction(
        b,
        () => s.go(new goals.GoalBlock(...xyz(stand))),
        { cleanup: "control" },
      );
      await runControlAction(b, () => delay(260), { cleanup: "control" });
      s.check();
      lease?.check();
      if (!b.entity.position.floored().equals(stand))
        throw Error("quarry footing unavailable");
      if (await pickup(this.skills, "cobblestone", stand)) return true;
      // Cut top down from the previous tread. Refuse fluids, unsupported material,
      // and the floor supporting the player.
      const target = [...segment]
        .reverse()
        .find((p) => !air(this.read(p)) && !plants.has(this.read(p) ?? ""))!;
      const block = b.blockAt(target);
      if (
        !block ||
        !cuttable.has(block.name) ||
        [up, new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, -1)].some(
          (d) =>
            ["water", "lava", "gravel", "sand"].includes(
              this.read(target.plus(d)) ?? "",
            ),
        )
      )
        throw Error("unsafe quarry face " + target);
      const loot = quarryDrops[block.name];
      const oreLoot = quarryOreDrops[block.name];
      const requiresPick =
        !!loot &&
        (block.name.endsWith("_ore") ||
          ["stone", "deepslate", "andesite", "granite", "diorite"].includes(
            block.name,
          ));
      const harvests = (item: { name: string; type: number }) =>
        typeof block.canHarvest === "function"
          ? block.canHarvest(item.type)
          : loot
            ? canMine(loot, item.name)
            : true;
      const items = b.inventory.items();
      const usablePick = (item: (typeof items)[number]) =>
        item.name.endsWith("_pickaxe") &&
        durable(item) &&
        (!loot || canMine(loot, item.name)) &&
        harvests(item);
      const best = b.pathfinder?.bestHarvestTool?.(block);
      let tool =
        items.find(usablePick) ??
        (best && usablePick(best) ? best : undefined);
      if (!tool && !requiresPick) {
        tool =
          best && durable(best) && harvests(best)
            ? best
            : best && typeof block.canHarvest !== "function"
              ? best
              : undefined;
      }
      if (requiresPick && !tool)
        throw Error("better pickaxe required for " + block.name);
      if (tool)
        await runControlAction(b, () => b.equip(tool, "hand"), {
          cleanup: "use",
        });
      s.check();
      lease?.check();
      const held = b.heldItem ?? tool;
      if (
        requiresPick &&
        (!held ||
          (typeof block.canHarvest === "function" && !block.canHarvest(held.type)) ||
          (loot && !canMine(loot, held.name)))
      )
        throw Error("better pickaxe required for " + block.name);
      if (!b.canDigBlock(block) || this.read(target) !== block.name)
        throw Error("quarry face unreachable");
      const digTarget = oreLoot
        ? oreForPick(block, held ?? undefined)
        : block;
      await runControlAction(b, () => b.dig(digTarget, true, "raycast"), {
        cleanup: "dig",
      });
      const complete =
        this.bot.blockAt(segment[0].minus(up))?.boundingBox === "block" &&
        segment.every((p) => air(this.read(p)));
      if (loot && (oreLoot || complete)) {
        await pickup(this.skills, loot, target).catch((error) => {
          if (error instanceof ControlStaleError) throw error;
          return false;
        });
      }
      this.db.log("quarry", block.name + " " + target);
      return true;
    }
    return false;
    });
  }
  async doorState(open: boolean) {
    return this.withControl("use", "door", async (lease) => {
    const b = this.bot,
      s = this.skills;
    const block = b.blockAt(this.door);
    if (block?.name !== "oak_door") throw Error("missing shelter door");
    if (block.getProperties().open === open) return;
    if (b.entity.position.distanceTo(this.door) > 4)
      await s.approach(this.door, 3);
    s.check();
    lease?.check();
    await runControlAction(b, () => b.activateBlock(block), {
      cleanup: "use",
    });
    await runControlAction(b, () => delay(240), { cleanup: "use" });
    if (b.blockAt(this.door)?.getProperties().open !== open)
      throw Error("door did not move");
    });
  }
  async crossDoor(destination: Vec3) {
    return this.withControl("move", "cross-door", async (lease) => {
    const b = this.bot,
      s = this.skills;
    const start = b.entity.position.floored();
    if (![this.center, this.outside, this.door].some((p) => p.equals(start)))
      throw Error("door crossing start is outside corridor");
    if (b.blockAt(this.door)?.getProperties().open !== true)
      throw Error("door is closed");
    const target = destination.offset(0.5, 0, 0.5);
    for (let ticks = 0; ticks < 40; ticks++) {
      s.check();
      lease?.check();
      const p = b.entity.position;
      if (p.distanceTo(target) < 0.3) return;
      if (
        Math.abs(p.x - target.x) > 0.48 ||
        Math.abs(p.y - target.y) > 0.2 ||
        p.distanceTo(target) > 2.8
      )
        throw Error("door corridor obstructed");
      await runControlAction(b, () => b.lookAt(target.offset(0, 1.62, 0), true), {
        cleanup: "control",
      });
      s.check();
      lease?.check();
      b.setControlState("forward", true);
      try {
        await runControlAction(b, () => delay(60), { cleanup: "control" });
      } finally {
        b.setControlState("forward", false);
      }
    }
    throw Error("door crossing stalled");
    });
  }
  async enter() {
    return this.withControl("use", "enter", async (lease) => {
    const s = this.skills;
    const entering = !this.inside;
    if (entering) {
      if (!this.bot.entity.position.floored().equals(this.door))
        await s.go(new goals.GoalBlock(...xyz(this.outside)));
      lease?.check();
      await this.doorState(true);
      await this.crossDoor(this.center);
      if (!this.inside) throw Error("shelter entry failed");
    }
    await this.doorState(false);
    if (entering) this.db.log("shelter_enter", "door closed");
    });
  }
  async leave() {
    return this.withControl("use", "leave", async (lease) => {
    await this.doorState(true);
    await this.crossDoor(this.outside);
    lease?.check();
    if (this.inside) throw Error("shelter exit failed");
    await this.doorState(false);
    this.db.log("shelter_exit", "door closed");
    });
  }
  async clearPlant(p: Vec3) {
    return this.withControl("dig", "clear-plant", async (lease) => {
    const block = this.bot.blockAt(p);
    if (!block || !plants.has(block.name)) return;
    if (!inside(this.skills.z.build, p) && !inside(this.skills.z.mine, p))
      throw Error("outside work area");
    if (!this.bot.canDigBlock(block))
      await this.skills.go(new goals.GoalNear(...xyz(p), 2));
    this.skills.check();
    lease?.check();
    if (this.read(p) === block.name)
      await runControlAction(this.bot, () => this.bot.dig(block, true), {
        cleanup: "dig",
      });
    });
  }
  async buildShelter() {
    return this.withControl("use", "build-shelter", async (lease) => {
    const s = this.skills;
    for (const p of [
      this.center,
      this.door,
      ...shelterCells(this.home.shelter),
    ]) {
      if (plants.has(this.read(p) ?? "")) return this.clearPlant(p);
    }
    const remaining = shelterCells(this.home.shelter).filter(
      (p) => this.read(p) !== "oak_planks",
    ).length;
    if (
      s.count("oak_log") * 4 + s.count("oak_planks") <
        remaining +
          (this.read(pos(this.home.bench)) === "crafting_table" ? 6 : 10) &&
      !s.count("oak_door")
    )
      return s.collect("oak_log");
    if (remaining && s.count("oak_log") && s.count("oak_planks") < remaining)
      return s.craft("oak_planks");
    const next = shelterCells(this.home.shelter).find(
      (p) => this.read(p) !== "oak_planks",
    );
    if (next) {
      if (!s.count("oak_planks")) return s.craft("oak_planks");
      if (next.y === this.center.y + 2) {
        const step = this.center.offset(-2, 0, 0);
        if (air(this.read(step)) || plants.has(this.read(step) ?? "")) {
          await this.clearPlant(step);
          await s.place(step, "oak_planks");
          return;
        }
        const first = this.center.offset(-1, 2, 0);
        if (air(this.read(first))) {
          await s.go(new goals.GoalBlock(...xyz(step.plus(up))));
          await runControlAction(this.bot, () => delay(250), {
            cleanup: "control",
          });
          lease?.check();
          await s.place(first, "oak_planks");
          return;
        }
      }
      // The centre block of the roof needs the neighbouring roof placed first.
      const placeable = shelterCells(this.home.shelter).filter(
        (p) =>
          this.read(p) !== "oak_planks" &&
          air(this.read(p)) &&
          [
            up.scaled(-1),
            new Vec3(0, 0, 1),
            new Vec3(0, 0, -1),
            new Vec3(1, 0, 0),
            new Vec3(-1, 0, 0),
          ].some((d) => this.bot.blockAt(p.plus(d))?.boundingBox === "block"),
      );
      const target = placeable
        .sort(
          (a, b) =>
            a.y - b.y ||
            a.distanceTo(this.bot.entity.position) -
              b.distanceTo(this.bot.entity.position),
        )
        .find((p) => (this.blocked.get(p.toString()) ?? 0) <= Date.now());
      if (!target) throw Error("shelter volume is obstructed");
      try {
        await s.place(target, "oak_planks");
      } catch (e) {
        this.blocked.set(target.toString(), Date.now() + 12000);
        throw e;
      }
      return;
    }
    if (!s.count("oak_door")) return s.craft("oak_door");
    await s.go(new goals.GoalBlock(...xyz(this.outside)));
    lease?.check();
    await s.place(this.door, "oak_door");
    this.db.log("shelter", "built");
    });
  }
  async seeds() {
    return this.withControl("dig", "seeds", async (lease) => {
    const s = this.skills;
    const p = this.bot
      .findBlocks({
        matching: (b) => plants.has(b.name),
        count: 200,
        maxDistance: 27,
      })
      .find(
        (p) =>
          (inside(s.z.mine, p) || inside(s.z.build, p)) &&
          (this.blocked.get(p.toString()) ?? 0) <= Date.now(),
      );
    if (!p) return this.explore("wheat_seeds");
    try {
      await this.clearPlant(p);
      await pickup(this.skills, "wheat_seeds", p);
      lease?.check();
    } catch (e) {
      if (e instanceof ControlStaleError) throw e;
      lease?.check();
      this.blocked.set(p.toString(), Date.now() + 30000);
      throw e;
    }
    });
  }
  async farm() {
    return this.withControl("dig", "farm", async (lease) => {
    const s = this.skills,
      plots = this.home.farm.map(pos);
    const result = await tendCrop(s, plots, {
      crop: "mixed",
      edible: this.edible,
      clearPlant: (p) => this.clearPlant(p),
      log: (k, v) => this.db.log(k, v),
      bake: true,
      reserve: 1,
    });
    lease?.check();
    if (result.changed) return true;
    const empty = plots.some(
      (p) =>
        soil.has(this.read(p.minus(up)) ?? "") &&
        (air(this.read(p)) || plants.has(this.read(p) ?? "")),
    );
    if (
      empty &&
      this.cropCount < Math.min(6, plots.length) &&
      Date.now() > this.lowStockUntil
    ) {
      await this.seeds();
      return true;
    }
    return false;
    });
  }
  async ironWork() {
    return this.withControl("use", "iron-work", async (lease) => {
    const s = this.skills,
      b = this.bot;
    if (
      this.night ||
      b.time.timeOfDay >= 9500 ||
      b.health < 18 ||
      b.food < 16 ||
      this.edible < 2 ||
      b.inventory.emptySlotCount() < 5 ||
      s.threat() ||
      (this.blocked.get("iron") ?? 0) > Date.now()
    )
      return false;
    const worn = (slot: "head" | "torso" | "legs" | "feet") =>
      b.inventory.slots[b.getEquipmentDestSlot(slot)]?.name;
    const items = b.inventory.items();
    const count = (name: string) =>
      items.filter((i) => i.name === name && durable(i)).length;
    try {
      for (const slot of ["head", "torso", "legs", "feet"] as const) {
        const part = {
          head: "helmet",
          torso: "chestplate",
          legs: "leggings",
          feet: "boots",
        }[slot];
        const piece = items.find((i) => i.name === "iron_" + part);
        if (!piece || worn(slot)?.match(/^(iron|netherite|diamond)_/)) continue;
        this.action = "equipping armor";
        s.check();
        lease?.check();
        await runControlAction(b, () => b.equip(piece, slot), {
          cleanup: "use",
        });
        if (worn(slot) !== piece.name) throw Error("armor unconfirmed");
        this.db.log("equip", piece.name);
        return true;
      }
      const target = remaining(count, worn).find(([name]) =>
        name.startsWith("iron_"),
      );
      if (!target) return false;
      const [name, cost, slot] = target;
      const ingots = s.count("iron_ingot"),
        raw = s.count("raw_iron");
      if (ingots >= cost) {
        this.action = "crafting " + name;
        const sticks = name.endsWith("_sword") ? 1 : 2;
        if (!slot && s.count("stick") < sticks) {
          await s.craft("stick");
          return true;
        }
        await s.craft(name);
        if (s.count(name) > 0) this.db.log("upgrade", name);
        return true;
      }
      const pending = this.db.get("ironPending", false);
      const pick = items.some(
        (i) =>
          /^(stone|iron|diamond|netherite)_pickaxe$/.test(i.name) && durable(i),
      );
      // Finish the exposed vein before walking back. If it runs out,
      // process the partial haul instead of searching indefinitely.
      if (pick && !pending && raw + ingots < cost) {
        this.action = "looking for exposed iron";
        try {
          await s.collect("raw_iron", true);
          if (s.count("raw_iron") > raw) this.db.log("ore", "raw_iron");
          return true;
        } catch (e) {
          if (!raw || !String(e).includes("no accessible exposed")) throw e;
          s.check();
        }
      }
      if (raw || pending) {
        this.action = "smelting iron";
        const furnace = pos(this.home.furnace);
        if (this.read(furnace) !== "furnace") {
          if (plants.has(this.read(furnace) ?? ""))
            await this.clearPlant(furnace);
          if (!air(this.read(furnace))) throw Error("occupied furnace site");
          if (!s.count("furnace")) await s.craft("furnace");
          else await s.place(furnace, "furnace");
          return true;
        }
        // Keep track of a final ingot left in the furnace at dusk.
        this.db.set("ironPending", true);
        await s.smelt("iron_ingot", "raw_iron", true);
        if (s.count("iron_ingot") > ingots) {
          this.db.log("smelt", "iron_ingot");
          this.db.set("ironPending", false);
        }
        return true;
      }
      return false;
    } catch (e) {
      if (e instanceof ControlStaleError) throw e;
      lease?.check();
      s.check();
      const absent = String(e).includes("no accessible exposed");
      if (String(e).includes("empty furnace"))
        this.db.set("ironPending", false);
      this.blocked.set("iron", Date.now() + (absent ? 120000 : 60000));
      this.db.log(
        absent ? "survey" : "iron_error",
        absent ? "no accessible iron" : String(e),
      );
      return false;
    }
    });
  }
  async keepTools() {
    return this.withControl("use", "keep-tools", async (lease) => {
    const s = this.skills,
      b = this.bot;
    for (const tool of ["stone_pickaxe", "stone_axe"]) {
      if (!b.inventory.items().some((i) => i.name === tool && durable(i))) {
        await s.craft(tool);
        lease?.check();
        return true;
      }
    }
    return false;
    });
  }
  async stash(protectedItems: Set<string>) {
    return this.withControl("window", "stash", async (lease) => {
    const b = this.bot,
      s = this.skills;
    if (b.inventory.emptySlotCount() >= 7) return false;
    const site = pos(this.home.chest);
    const items = b.inventory
      .items()
      .filter(
        (i) =>
          !protectedItems.has(i.name) &&
          !food.has(i.name) &&
          !CROP_LIST.some(
            (crop) => i.name === crop.seed || i.name === crop.produce,
          ) &&
          !i.name.endsWith("_log") &&
          !i.name.endsWith("_planks") &&
          !i.name.endsWith("_sapling") &&
          ![
            "cobblestone",
            "raw_iron",
            "iron_ingot",
            "wheat",
            "wheat_seeds",
            "beetroot_seeds",
            "stick",
            "coal",
            "torch",
          ].includes(i.name) &&
          (!/_(axe|pickaxe|hoe|sword|shovel|helmet|leggings|boots|chestplate)$/.test(
            i.name,
          ) ||
            !durable(i)),
      );
    if (!items.length) return false;
    if (this.read(site) !== "chest") {
      if (!s.count("chest")) await s.craft("chest");
      else {
        await this.clearPlant(site);
        await s.place(site, "chest");
      }
      return true;
    }
    await s.approach(site, 3);
    s.check();
    lease?.check();
    const window = await runControlAction(
      b,
      () => b.openContainer(b.blockAt(site)!),
      {
        cleanup: "window",
        onLate: (w: any) => {
          try {
            w?.close?.();
          } catch {}
        },
      },
    );
    try {
      const item = items[0];
      await runControlAction(
        b,
        () => window.deposit(item.type, item.metadata, item.count),
        { cleanup: "window" },
      );
      this.db.log("stash", item.name + " " + item.count);
    } finally {
      try {
        window.close();
      } catch {}
    }
    return true;
    });
  }
  async replant() {
    return this.withControl("use", "replant", async (lease) => {
    const b = this.bot,
      s = this.skills;
    const saplings = new Set([
      "oak_sapling",
      "acacia_sapling",
      "birch_sapling",
      "spruce_sapling",
    ]);
    const seeds = b.inventory.items().find((i) => saplings.has(i.name));
    if (!seeds) {
      const dropped = b.nearestEntity(
        (e) =>
          e.name === "item" &&
          saplings.has(e.getDroppedItem()?.name ?? "") &&
          inside(s.z.mine, e.position) &&
          e.position.distanceTo(b.entity.position) < 12,
      );
      if (
        !dropped ||
        (this.blocked.get(String(dropped.position.floored())) ?? 0) > Date.now()
      )
        return false;
      this.blocked.set(String(dropped.position.floored()), Date.now() + 15000);
      return pickup(
        this.skills,
        dropped.getDroppedItem()!.name,
        dropped.position,
      );
    }
    const place = this.home.orchard
      ?.map(pos)
      .find(
        (p) =>
          (air(this.read(p)) || plants.has(this.read(p) ?? "")) &&
          ["grass_block", "dirt"].includes(this.read(p.minus(up)) ?? ""),
      );
    if (!place) return false;
    await this.clearPlant(place);
    await s.approach(place.minus(up));
    lease?.check();
    await runControlAction(b, () => b.equip(seeds, "hand"), {
      cleanup: "use",
    });
    s.check();
    lease?.check();
    const block = b.blockAt(place.minus(up));
    if (!block || !air(this.read(place))) return false;
    await runControlAction(b, () => b.activateBlock(block, up), {
      cleanup: "use",
    });
    await runControlAction(b, () => delay(230), { cleanup: "use" });
    if (this.read(place) !== seeds.name) throw Error("sapling not planted");
    this.db.log("replant", String(place));
    return true;
    });
  }
  async light() {
    return this.withControl("use", "light", async (lease) => {
    const s = this.skills,
      b = this.bot,
      site = pos(this.home.furnace);
    if (this.read(this.center) === "torch") return false;
    if (s.count("torch")) {
      await s.go(new goals.GoalBlock(...xyz(this.outside)));
      await this.doorState(true);
      try {
        await s.place(this.center, "torch");
      } finally {
        if (s.guard()) await this.doorState(false);
      }
      this.db.log("light", "shelter");
      return true;
    }
    if (s.count("charcoal") || s.count("coal")) {
      await s.craft("torch");
      return true;
    }
    if (this.read(site) !== "furnace") {
      if (s.count("furnace")) {
        await this.clearPlant(site);
        await s.place(site, "furnace");
      } else await s.craft("furnace");
      return true;
    }
    if (!s.count("oak_log")) {
      await s.collect("oak_log");
      return true;
    }
    if (!s.count("oak_planks")) {
      await s.craft("oak_planks");
      return true;
    }
    await s.approach(site, 3);
    s.check();
    lease?.check();
    const furnace = await runControlAction(
      b,
      () => b.openFurnace(b.blockAt(site)!),
      {
        cleanup: "window",
        onLate: (f: any) => {
          try {
            void f?.close?.();
          } catch {}
        },
      },
    );
    try {
      if (
        (furnace.outputItem() && furnace.outputItem()?.name !== "charcoal") ||
        (furnace.inputItem() && furnace.inputItem()?.name !== "oak_log")
      )
        return false;
      if (furnace.outputItem()?.name === "charcoal") {
        await runControlAction(b, () => furnace.takeOutput(), {
          cleanup: "window",
        });
        this.db.log("smelt", "charcoal");
        return true;
      }
      if (!furnace.inputItem())
        await runControlAction(
          b,
          () => furnace.putInput(b.registry.itemsByName.oak_log.id, null, 1),
          { cleanup: "window" },
        );
      if (!furnace.fuelItem() && !furnace.fuel)
        await runControlAction(
          b,
          () =>
            furnace.putFuel(b.registry.itemsByName.oak_planks.id, null, 1),
          { cleanup: "window" },
        );
      this.lightingRetry = Date.now() + 12000;
    } finally {
      try {
        await furnace.close();
      } catch {}
    }
    return false;
    });
  }
  private reserveFull = new Map<string, number>();
  // Only visit the dedicated chest when a transfer is plausible. Always read
  // its actual contents before moving items, including after a reconnect.
  async pantry(recover: boolean) {
    return this.withControl("window", "pantry", async (lease) => {
    const s = this.skills,
      b = this.bot,
      site = pos(this.home.chest);
    if (this.night || s.threat()) return false;
    const plots = this.home.farm.length;
    const key = recover ? "restock" : "reserve";
    const items = (["bread", "wheat_seeds"] as const).filter((name) =>
      recover
        ? pantryTransfer(name, s.count(name), 1, plots) < 0
        : this.reserveFull.get(name) !== b.time.day &&
          pantryTransfer(name, s.count(name), 0, plots) > 0,
    );
    if (!items.length || (this.blocked.get(key) ?? 0) > Date.now())
      return false;
    if (this.read(site) !== "chest" && (recover || !s.count("chest")))
      return false;
    this.action = recover ? "fetching supplies" : "storing reserves";
    this.blocked.set(key, Date.now() + 60000);
    try {
      if (this.read(site) !== "chest") {
        if (
          plants.has(this.read(site) ?? "") &&
          air(this.read(site.plus(up)))
        ) {
          await this.clearPlant(site);
          s.check();
          if (this.night) return false;
        }
        if (!air(this.read(site)) || !air(this.read(site.plus(up))))
          return false;
        await s.place(site, "chest");
        this.db.log("pantry", "placed chest");
        this.blocked.delete(key);
        return true;
      }
      await s.approach(site, 3);
      s.check();
      lease?.check();
      const block = b.blockAt(site);
      if (
        this.night ||
        block?.name !== "chest" ||
        block.getProperties().type !== "single"
      )
        return false;
      const window = await runControlAction(
        b,
        () => b.openContainer(block),
        {
          cleanup: "window",
          onLate: (w: any) => {
            try {
              w?.close?.();
            } catch {}
          },
        },
      );
      try {
        for (const name of items) {
          s.check();
          lease?.check();
          if (this.night) return false;
          const stored = () =>
            window
              .containerItems()
              .filter((i) => i.name === name)
              .reduce((n, i) => n + i.count, 0);
          // Mineflayer copies window inventory into bot.inventory only on close.
          const carried = () =>
            window
              .items()
              .filter((i) => i.name === name)
              .reduce((n, i) => n + i.count, 0);
          const before = carried(),
            stock = stored();
          const amount = pantryTransfer(name, before, stock, plots);
          if (!recover && !amount) this.reserveFull.set(name, b.time.day);
          if (!amount || Math.sign(amount) !== (recover ? -1 : 1)) continue;
          const id = b.registry.itemsByName[name].id;
          if (recover)
            await runControlAction(b, () => window.withdraw(id, null, -amount), {
              cleanup: "window",
            });
          else
            await runControlAction(b, () => window.deposit(id, null, amount), {
              cleanup: "window",
            });
          if (stored() !== stock + amount || carried() !== before - amount)
            throw Error("unconfirmed transfer: " + name);
          this.reserveFull.delete(name);
          this.db.log(
            "pantry",
            name + " change " + amount + " stored " + stored(),
          );
          this.blocked.delete(key);
          return true;
        }
      } finally {
        try {
          window.close();
        } catch {}
      }
    } catch (e) {
      if (e instanceof ControlStaleError) throw e;
      lease?.check();
      s.check();
      this.db.log("pantry_error", String(e));
    }
    return false;
    });
  }

  async inspectOrchard() {
    return this.withControl("move", "inspect-orchard", async (lease) => {
    const s = this.skills,
      b = this.bot;
    const sites = this.home.orchard?.map(pos);
    if (
      !sites?.length ||
      this.night ||
      !Number.isInteger(b.time.day) ||
      b.time.day < 0 ||
      b.time.timeOfDay >= 9500 ||
      b.health < 18 ||
      b.food < 16 ||
      !this.edible ||
      this.db.get<number>("orchardDay", -1) === b.time.day
    )
      return false;
    this.action = "checking orchard";
    const day = b.time.day;
    const site = sites[day % sites.length];
    const goal = new goals.GoalNear(...xyz(site), 3);
    try {
      if (!(await s.reachable(goal, true))) throw Error("no dry route");
      s.check();
      lease?.check();
      if (this.night || s.threat()) return false;
      await s.go(goal);
      s.check();
      lease?.check();
      if (this.night || s.threat()) return false;
      await runControlAction(b, () => b.lookAt(site.offset(0.5, 0.5, 0.5)), {
        cleanup: "control",
      });
      const trees = this.timberSurvey();
      this.woodCache = { until: Date.now() + 300000, trees };
      this.db.set("orchardReport", {
        day,
        sites: sites.map((p) => ({ point: xyz(p), block: this.read(p) })),
        trees,
      });
      this.db.log(
        "orchard",
        "day " + day + " " + sites.map((p) => this.read(p)).join(", "),
      );
    } catch (e) {
      if (e instanceof ControlStaleError) throw e;
      lease?.check();
      s.check();
      this.db.log("orchard_error", String(e));
    }
    this.db.set("orchardDay", day);
    return true;
    });
  }
  async work(hasJob: boolean, supplies: Set<string>) {
    return this.withControl("use", "survival", async (lease) => {
    const s = this.skills,
      b = this.bot;
    s.wood = "oak";
    // Restore health before resuming the interrupted task. One action per tick
    // keeps survival, maintenance and jobs from competing for the client.
    if ((b.food <= 15 || (b.health < 20 && b.food < 18)) && this.edible) {
      this.action = "eat";
      if (await s.eat()) this.db.log("eat", "food " + b.food);
      return true;
    }
    if (
      b.entity.position.y < this.home.quarry[1] &&
      Math.abs(b.entity.position.x - this.home.quarry[0]) < 4
    ) {
      this.action = "repairing stairs";
      if (await this.repairStairs()) return true;
    }
    if (this.night) {
      this.action = "sheltering";
      if (this.secure) {
        await this.enter();
        await runControlAction(b, () => delay(900), { cleanup: "control" });
      } else if (b.entity.position.distanceTo(pos(s.z.home)) > 2)
        await s.home();
      return true;
    }
    if (this.inside && this.secure) {
      if (b.health <= 10 && b.food >= 17) {
        this.action = "recovering";
        await runControlAction(b, () => delay(1000), { cleanup: "control" });
        return true;
      }
      this.action = "leaving shelter";
      await this.leave();
      return true;
    }
    if (!this.secure) {
      this.action = "building shelter";
      if (plants.has(this.read(pos(this.home.bench)) ?? "")) {
        await this.clearPlant(pos(this.home.bench));
        return true;
      }
      await this.buildShelter();
      return true;
    }
    if (
      (!hasJob || b.food <= 10) &&
      (!this.edible ||
        (!this.seedCount && this.cropCount < this.home.farm.length)) &&
      (await this.pantry(true))
    )
      return true;
    if (Date.now() > this.lowStockUntil) {
      try {
        this.action = "tending wheat";
        if (await this.farm()) return true;
      } catch (e) {
        if (e instanceof ControlStaleError) throw e;
        lease?.check();
        s.check();
        this.lowStockUntil = Date.now() + 15000;
        this.db.log("farm_error", String(e));
      }
    }
    if (b.food <= 10 && !this.edible) {
      this.action = "waiting for harvest";
      await runControlAction(b, () => delay(2000), { cleanup: "control" });
      return true;
    }
    this.action = "inventory";
    if (await this.stash(supplies)) return true;
    if (hasJob && b.food >= 13 && Date.now() < this.maintenanceDue) {
      this.action = "";
      return false;
    }
    if (Date.now() > this.lightingRetry && !supplies.has("cobblestone")) {
      try {
        this.action = "lighting shelter";
        if (await this.light()) return true;
      } catch (e) {
        if (e instanceof ControlStaleError) throw e;
        lease?.check();
        s.check();
        this.lightingRetry = Date.now() + 30000;
        this.db.log("light_error", String(e));
      } finally {
        if (hasJob && b.food >= 13) this.maintenanceDue = Date.now() + 6000;
      }
    }
    if (hasJob) {
      this.action = "";
      return false;
    }
    if (
      b.time.timeOfDay >= 11400 &&
      b.entity.position.distanceTo(this.outside) > 4 &&
      (this.blocked.get("dusk") ?? 0) <= Date.now()
    ) {
      this.action = "returning before sunset";
      this.blocked.set("dusk", Date.now() + 30000);
      await s.home();
      return true;
    }
    // Leave enough daylight for the trip back from the quarry.
    if (b.time.timeOfDay >= 11000) {
      this.action = "";
      return false;
    }
    this.action = "replanting";
    if (await this.replant()) return true;
    this.action = "maintaining tools";
    if (await this.keepTools()) return true;
    this.action = "stocking";
    const timber = this.stockWood(32) + "_log";
    const logs = b.inventory
      .items()
      .filter((i) => i.name.endsWith("_log"))
      .reduce((total, i) => total + i.count, 0);
    for (const [item, target] of [
      [timber, 8],
      ["cobblestone", 16],
    ] as const) {
      const current = item === timber ? logs : s.count(item);
      if (current >= target || (this.blocked.get(item) ?? 0) > Date.now())
        continue;
      try {
        const before = s.count(item);
        await s.collect(item);
        if (s.count(item) > before)
          this.db.log("stock", item + " " + s.count(item));
        return true;
      } catch (error) {
        if (error instanceof ControlStaleError) throw error;
        lease?.check();
        s.check();
        this.blocked.set(item, Date.now() + 30000);
        this.db.log("stock_error", item + " " + String(error));
      }
    }
    if (
      !this.night &&
      b.time.timeOfDay < 11000 &&
      b.food >= 15 &&
      b.health >= 16 &&
      !s.threat()
    ) {
      if (await this.pantry(false)) return true;
      if (!this.night && (await this.inspectOrchard())) return true;
      if (await this.ironWork()) return true;
    }
    this.action = "";
    return false;
    });
  }
}

export async function pickup(
  s: Skills,
  item: string,
  p: Vec3,
  supervisor?: ControlSupervisor,
) {
  const b = s.b;
  return await withControlLease(
    b,
    supervisor ?? s.supervisor ?? supervisorForBot(b),
    async (lease) => {
      const before = s.count(item);
      await runControlAction(b, () => delay(600), { cleanup: "control" });
      const drop = b.nearestEntity(
        (e) =>
          e.name === "item" &&
          e.getDroppedItem()?.name === item &&
          e.position.distanceTo(p) < 3 &&
          inside(s.z.travel, e.position),
      );
      if (drop) {
        const feet = drop.position.offset(0, 0.15, 0).floored();
        await runControlAction(
          b,
          () => s.go(new goals.GoalBlock(...xyz(feet))),
          { cleanup: "control" },
        );
        lease?.check();
        await runControlAction(b, () => delay(350), { cleanup: "control" });
      }
      return s.count(item) > before;
    },
    { category: "move", label: "pickup" },
  );
}

function cropMature(
  block: { name?: string; getProperties?: () => Record<string, unknown> } | null | undefined,
  crop: CropDefinition,
) {
  if (!block || block.name !== crop.block) return false;
  const age = Number(block.getProperties?.()?.age);
  return Number.isFinite(age) && age >= crop.age;
}

async function clearPlotPlant(
  s: Skills,
  p: Vec3,
  clearPlant?: (p: Vec3) => Promise<void>,
) {
  if (!plants.has(s.read(p) ?? "")) return;
  if (clearPlant) {
    await clearPlant(p);
    return;
  }
  const block = s.b.blockAt(p);
  if (block && s.b.canDigBlock(block)) {
    await runControlAction(s.b, () => s.b.dig(block, true), {
      cleanup: "dig",
    });
    await runControlAction(s.b, () => delay(150), { cleanup: "dig" });
  }
}

async function sowCropAt(
  s: Skills,
  p: Vec3,
  crop: CropDefinition,
  clearPlant: ((p: Vec3) => Promise<void>) | undefined,
  log: (kind: string, message: string) => void,
): Promise<"planted" | "crafted" | "no-seed"> {
  const b = s.b;
  if (s.count(crop.replant) <= 0) return "no-seed";
  if (plants.has(s.read(p) ?? "")) await clearPlotPlant(s, p, clearPlant);
  const ground = p.minus(up);
  await s.approach(ground);
  if (s.read(ground) !== "farmland") {
    const hoe = b.inventory
      .items()
      .find((i) => i.name.endsWith("_hoe") && durable(i));
    if (!hoe) {
      await s.craft(s.count("cobblestone") >= 2 ? "stone_hoe" : "wooden_hoe");
      return "crafted";
    }
    await runControlAction(b, () => b.equip(hoe, "hand"), {
      cleanup: "use",
    });
    s.check();
    const block = b.blockAt(ground);
    if (!block || !soil.has(block.name) || !air(s.read(p)))
      throw Error("plot changed");
    await runControlAction(b, () => b.activateBlock(block, up), {
      cleanup: "use",
    });
    await runControlAction(b, () => delay(220), { cleanup: "use" });
  }
  const seed = b.inventory.items().find((i) => i.name === crop.replant);
  if (!seed) return "no-seed";
  if (s.read(ground) !== "farmland") throw Error("ground was not tilled");
  await runControlAction(b, () => b.equip(seed, "hand"), {
    cleanup: "use",
  });
  s.check();
  if (!air(s.read(p))) throw Error("plot occupied");
  await runControlAction(b, () => b.activateBlock(b.blockAt(ground)!, up), {
    cleanup: "use",
  });
  await runControlAction(b, () => delay(230), { cleanup: "use" });
  if (s.read(p) !== crop.block) throw Error("seed not planted");
  log("sow", String(p));
  return "planted";
}

async function harvestCropAt(
  s: Skills,
  p: Vec3,
  crop: CropDefinition,
  log: (kind: string, message: string) => void,
) {
  const b = s.b;
  let block = b.blockAt(p);
  if (!cropMature(block, crop)) throw Error("crop changed");
  if (!b.canDigBlock(block!)) {
    await s.go(new goals.GoalNear(...xyz(p), 2));
    s.check();
    block = b.blockAt(p);
    if (!cropMature(block, crop)) throw Error("crop changed");
    if (!b.canDigBlock(block!)) throw Error("crop out of reach");
  }
  const beforeProduce = s.count(crop.produce);
  const beforeSeed = s.count(crop.seed);
  await runControlAction(b, () => b.dig(block!, true), { cleanup: "dig" });
  if (s.count(crop.produce) <= beforeProduce)
    await pickup(s, crop.produce, p);
  if (crop.seed !== crop.produce && s.count(crop.seed) <= beforeSeed)
    await pickup(s, crop.seed, p);
  if (!air(s.read(p))) throw Error("harvest unconfirmed");
  log("harvest", String(p));
}

function fieldCropCounts(
  s: Skills,
  plots: Vec3[],
): Record<CropName, number> {
  const out: Record<CropName, number> = {
    wheat: 0,
    carrot: 0,
    potato: 0,
    beetroot: 0,
  };
  for (const p of plots) {
    const crop = cropFor(s.b.blockAt(p)?.name ?? s.read(p));
    if (crop) out[crop.name]++;
  }
  return out;
}

function availableCropSeeds(s: Skills): Record<string, number> {
  const out: Record<string, number> = {};
  for (const crop of CROP_LIST) {
    for (const item of new Set([crop.seed, crop.replant])) {
      const count = s.count(item);
      if (count > 0) out[item] = Math.max(out[item] ?? 0, count);
    }
  }
  return out;
}

function emptyTally(): Record<CropName, CropTally> {
  return {
    wheat: { harvested: 0, replanted: 0, skipped: 0, gained: 0 },
    carrot: { harvested: 0, replanted: 0, skipped: 0, gained: 0 },
    potato: { harvested: 0, replanted: 0, skipped: 0, gained: 0 },
    beetroot: { harvested: 0, replanted: 0, skipped: 0, gained: 0 },
  };
}

export async function tendCrop(
  s: Skills,
  plots: Vec3[],
  options: TendCropOptions,
): Promise<TendCropResult>;
export async function tendCrop(
  s: Skills,
  plots: Vec3[],
  crop: CropDefinition | CropName | string,
  options?: TendCropOptions,
): Promise<TendCropResult>;
export async function tendCrop(
  s: Skills,
  plots: Vec3[],
  crop: CropDefinition | CropName | string,
  edible: number,
  clearPlant?: (p: Vec3) => Promise<void>,
  log?: (kind: string, message: string) => void,
  bake?: boolean,
): Promise<TendCropResult>;
export async function tendCrop(
  s: Skills,
  plots: Vec3[],
  cropOrOptions?:
    | CropDefinition
    | CropName
    | string
    | TendCropOptions,
  arg2?:
    | number
    | TendCropOptions
    | ((p: Vec3) => Promise<void>),
  arg3?:
    | ((p: Vec3) => Promise<void>)
    | ((kind: string, message: string) => void),
  arg4?:
    | ((kind: string, message: string) => void)
    | boolean,
  arg5?: boolean,
): Promise<TendCropResult> {
  const b = s.b;
  let options: TendCropOptions = {};
  if (typeof cropOrOptions === "string") options.crop = cropOrOptions;
  else if (cropOrOptions && typeof cropOrOptions === "object") {
    if ("block" in cropOrOptions && "seed" in cropOrOptions)
      options.crop = cropOrOptions as CropDefinition;
    else options = { ...(cropOrOptions as TendCropOptions) };
  }
  if (typeof arg2 === "number") {
    options.edible = arg2;
    if (typeof arg3 === "function")
      options.clearPlant = arg3 as (p: Vec3) => Promise<void>;
    if (typeof arg4 === "function")
      options.log = arg4 as (kind: string, message: string) => void;
    if (typeof arg4 === "boolean") options.bake = arg4;
    if (typeof arg5 === "boolean") options.bake = arg5;
  } else if (typeof arg2 === "function") {
    options.clearPlant = arg2 as (p: Vec3) => Promise<void>;
    if (typeof arg3 === "function")
      options.log = arg3 as (kind: string, message: string) => void;
    if (typeof arg4 === "boolean") options.bake = arg4;
    if (typeof arg5 === "boolean") options.bake = arg5;
  } else if (arg2 && typeof arg2 === "object") {
    options = { ...options, ...arg2 };
  }
  return await withControlLease(
    b,
    options.supervisor ?? s.supervisor ?? supervisorForBot(b),
    async (lease) => {
  s.check();
  lease?.check();
  if (
    plots.some(
      (p) => !inside(s.z.build, p) || !inside(s.z.build, p.minus(up)),
    )
  )
    throw Error("field outside plot");
  let explicit: CropDefinition | undefined;
  if (options.crop) {
    const requested = String(
      typeof options.crop === "string" ? options.crop : options.crop.name,
    ).toLowerCase();
    if (requested !== "mixed" && requested !== "auto") {
      explicit =
        typeof options.crop === "string"
          ? cropDefinition(options.crop)
          : options.crop;
      if (!explicit) throw Error("unknown crop: " + String(options.crop));
    }
  }
  const clearPlant = options.clearPlant;
  const log = options.log ?? (() => {});
  const reserve = Math.max(0, Math.floor(options.reserve ?? 1));
  const bake = options.bake ?? false;
  const trackedCrops = explicit ? [explicit] : CROP_LIST;
  const trackedItems = new Set<string>();
  for (const crop of trackedCrops) {
    trackedItems.add(crop.seed);
    trackedItems.add(crop.produce);
    trackedItems.add(crop.replant);
  }
  const before = new Map<string, number>();
  for (const item of trackedItems) before.set(item, s.count(item));
  const result: TendCropResult = {
    harvested: 0,
    replanted: 0,
    skipped: 0,
    gained: 0,
    crafted: 0,
    baked: 0,
    unplanted: 0,
    changed: false,
    deltas: {},
    byCrop: emptyTally(),
  };
  let changed = false;
  const ordered = [...plots].sort((a, c) => {
    const blockA = b.blockAt(a);
    const blockC = b.blockAt(c);
    const cropA = cropFor(blockA?.name ?? s.read(a));
    const cropC = cropFor(blockC?.name ?? s.read(c));
    const matureA = cropA && cropMature(blockA, cropA) ? 1 : 0;
    const matureC = cropC && cropMature(blockC, cropC) ? 1 : 0;
    return (
      matureC - matureA ||
      a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position)
    );
  });
  for (const p of ordered) {
    if (options.halted?.()) break;
    lease?.check();
    const raw = b.blockAt(p);
    const name = s.read(p) ?? raw?.name ?? "air";
    const crop = cropFor(raw?.name ?? name);
    if (crop) {
      if (explicit && crop.name !== explicit.name) {
        result.skipped++;
        result.byCrop[crop.name].skipped++;
        continue;
      }
      if (!cropMature(raw, crop)) {
        result.skipped++;
        result.byCrop[crop.name].skipped++;
        continue;
      }
      try {
        await harvestCropAt(s, p, crop, log);
        result.harvested++;
        result.byCrop[crop.name].harvested++;
        changed = true;
      } catch (error) {
        if (error instanceof ControlStaleError) throw error;
        lease?.check();
        result.skipped++;
        result.byCrop[crop.name].skipped++;
        continue;
      }
      if (s.count(crop.replant) > reserve) {
        try {
          const sown = await sowCropAt(s, p, crop, clearPlant, log);
          if (sown === "planted") {
            result.replanted++;
            result.byCrop[crop.name].replanted++;
            changed = true;
          } else if (sown === "crafted") {
            result.crafted++;
            changed = true;
          } else result.unplanted++;
        } catch (error) {
          if (error instanceof ControlStaleError) throw error;
          lease?.check();
          result.unplanted++;
          log(
            "unplanted",
            `${crop.name} ${p}: ${(error instanceof Error ? error.message : String(error)).slice(0, 140)}`,
          );
        }
      } else result.unplanted++;
      continue;
    }
    if (!air(name) && !plants.has(name)) {
      result.skipped++;
      continue;
    }
    const groundName = s.read(p.minus(up)) ?? "";
    if (!soil.has(groundName)) {
      result.skipped++;
      continue;
    }
    let selected: CropDefinition | undefined = explicit;
    if (!selected) {
      const stockNow = availableCropSeeds(s);
      const existing = fieldCropCounts(s, plots);
      const foodStock = options.foodStock ?? options.edible ?? 0;
      let plan = chooseFoodCrop({
        availableSeeds: stockNow,
        existingCrops: existing,
        foodStock,
        plots: 1,
        reserve,
      });
      if (!plan || plan.plantable <= 0) {
        plan = chooseFoodCrop({
          availableSeeds: stockNow,
          existingCrops: {},
          foodStock,
          plots: 1,
          reserve,
        });
      }
      if (!plan || plan.plantable <= 0) {
        result.skipped++;
        continue;
      }
      selected = plan.crop;
    }
    if (s.count(selected.replant) <= reserve) {
      result.skipped++;
      result.byCrop[selected.name].skipped++;
      continue;
    }
    try {
      const sown = await sowCropAt(s, p, selected, clearPlant, log);
      if (sown === "planted") {
        result.replanted++;
        result.byCrop[selected.name].replanted++;
        changed = true;
      } else if (sown === "crafted") {
        result.crafted++;
        changed = true;
      } else {
        result.skipped++;
        result.byCrop[selected.name].skipped++;
      }
    } catch (error) {
      if (error instanceof ControlStaleError) throw error;
      lease?.check();
      result.skipped++;
      result.byCrop[selected.name].skipped++;
    }
  }
  if (
    !changed &&
    bake &&
    s.count("wheat") >= 3 &&
    Number(options.edible ?? 0) < 16
  ) {
    const beforeBread = s.count("bread");
    await s.craft("bread");
    lease?.check();
    if (s.count("bread") > beforeBread) {
      log("bread", "crafted");
      result.baked = s.count("bread") - beforeBread;
      changed = true;
    }
  }
  result.changed = changed;
  for (const item of trackedItems) {
    const delta = s.count(item) - (before.get(item) ?? 0);
    if (delta !== 0) result.deltas[item] = delta;
  }
  const produceItems = new Set(trackedCrops.map((crop) => crop.produce));
  for (const crop of trackedCrops) {
    const gained = Math.max(0, result.deltas[crop.produce] ?? 0);
    result.byCrop[crop.name].gained = gained;
  }
  for (const item of produceItems)
    result.gained += Math.max(0, result.deltas[item] ?? 0);
  return result;
    },
    { category: "dig", label: "tend-crop" },
  );
}

export async function tendWheat(
  s: Skills,
  plots: Vec3[],
  edible: number,
  clearPlant: (p: Vec3) => Promise<void>,
  log: (kind: string, message: string) => void,
  bake = true,
  supervisor?: ControlSupervisor,
) {
  const b = s.b;
  return await withControlLease(
    b,
    supervisor ?? s.supervisor ?? supervisorForBot(b),
    async (lease) => {
  const crop = CROPS.wheat;
  s.check();
  lease?.check();
  if (
    plots.some((p) => !inside(s.z.build, p) || !inside(s.z.build, p.minus(up)))
  )
    throw Error("field outside plot");
  const nearby = [...plots].sort(
    (a, c) => a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position),
  );
  async function sow(p: Vec3) {
    if (!s.count("wheat_seeds")) return false;
    const sown = await sowCropAt(s, p, crop, clearPlant, log);
    return sown !== "no-seed";
  }
  const ripe = nearby.find(
    (p) =>
      b.blockAt(p)?.name === "wheat" &&
      Number(b.blockAt(p)?.getProperties().age) === 7,
  );
  if (ripe) {
    if (!b.canDigBlock(b.blockAt(ripe)!))
      await s.go(new goals.GoalNear(...xyz(ripe), 2));
    s.check();
    lease?.check();
    const block = b.blockAt(ripe);
    if (block?.name !== "wheat" || Number(block.getProperties().age) !== 7)
      return false;
    const beforeProduce = s.count(crop.produce);
    const beforeSeed = s.count(crop.seed);
    await runControlAction(b, () => b.dig(block, true), { cleanup: "dig" });
    if (s.count(crop.produce) <= beforeProduce)
      await pickup(s, crop.produce, ripe);
    if (s.count(crop.seed) <= beforeSeed)
      await pickup(s, crop.seed, ripe);
    if (!air(s.read(ripe))) throw Error("harvest unconfirmed");
    log("harvest", String(ripe));
    if (s.count("wheat_seeds")) await sow(ripe);
    return true;
  }
  if (bake && s.count("wheat") >= 3 && edible < 16) {
    const before = s.count("bread");
    await s.craft("bread");
    lease?.check();
    if (s.count("bread") > before) log("bread", "crafted");
    return s.count("bread") > before;
  }
  const vacant = nearby.filter(
    (p) =>
      soil.has(s.read(p.minus(up)) ?? "") &&
      (air(s.read(p)) || plants.has(s.read(p) ?? "")),
  );
  const empty =
    vacant.find((p) => s.read(p.minus(up)) === "farmland") ?? vacant[0];
  if (empty && s.count("wheat_seeds")) return sow(empty);
  return false;
    },
    { category: "dig", label: "tend-wheat" },
  );
}
