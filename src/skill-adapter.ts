/**
 * HomesteadBot/Skills adapter for the deterministic skill executor.
 *
 * Capability handlers call existing verified bot operations and only return a
 * receipt after observing the real inventory/block/position delta or service
 * evidence. Unsupported interactions are deliberately left unresolved so the
 * executor fails with a typed `missing_capability` error instead of faking
 * success.
 */

import { Vec3 } from "vec3";
import pf from "mineflayer-pathfinder";
import {
  SkillRegistry,
  type SkillParams,
  type SkillParamScalar,
  type SkillState,
} from "./skill-library.ts";
import {
  SkillExecutionError,
  executeSkill,
  handlersFromAdapter,
  requiredCapabilities,
  type SkillCapabilityAdapter,
  type SkillCapabilityHandler,
  type SkillCapabilityResult,
  type SkillExecutionContext,
  type SkillExecutionOutcome,
  type SkillExecutorOptions,
  type SkillStepContext,
} from "./skill-executor.ts";
import {
  collectWaterDrops,
  type WaterPickupOptions,
} from "./water-pickup.ts";
import {
  runControlAction,
  runWithControlLease,
  supervisorForBot,
  withControlLease,
} from "./skills.ts";
import {
  FarmingError,
  breedAnimals,
  fishBatch,
  harvestStalkCrop,
  harvestSweetBerryBush,
  planRenewableFarms,
  plantStalkCrop,
  plantSweetBerries,
  replantSaplings,
  shearSheep,
} from "./farming.ts";
import { CURRENT_VERSION } from "./recipes.ts";
import type { ControlSupervisor } from "./supervisor.ts";
import {
  StationError,
  useBrewingStand,
  useSmithingTable,
  useStonecutter,
  type BrewingOptions,
  type PotionSpec,
  type SmithingOptions,
  type StationName,
  type StationOptions,
  type StonecutterOptions,
} from "./stations.ts";
import {
  air,
  house,
  inside,
  pos,
  type Cell,
  type Point,
  type Zone,
} from "./world.ts";

const { goals } = pf;

const ITEM_PATTERN = /^[a-z0-9][a-z0-9_:-]{0,63}$/;
const MAX_ERROR_LENGTH = 300;
const DEFAULT_MAX_WALK_MS = 30000;
const DEFAULT_MAX_RECOVERY_RADIUS = 12;
const DEFAULT_MAX_BUILD_SECONDS = 10;
const MAX_WALK_REACH = 6;
const MAX_INSPECT_REACH = 6.5;

/** Capability ids resolved by `createHomesteadSkillAdapter`. */
export const HOMESTEAD_SKILL_CAPABILITIES: readonly string[] = Object.freeze([
  "walk",
  "move",
  "dig",
  "collect",
  "pickup",
  "craft",
  "smelt",
  "furnace",
  "open_station",
  "stonecutter",
  "smithing",
  "brewing",
  "place",
  "inspect",
  "survey",
  "recover_drops",
  "water_pickup",
  "fish",
  "breed_animals",
  "shear_animals",
  "replant_saplings",
  "sweet_berries",
  "stalk_crop",
  "farm_plan",
  "build_starter_step",
]);

export interface HomesteadSkillBotLike {
  entity?: { position?: Vec3 } | unknown;
  inventory?: { items?: () => unknown } | unknown;
  registry?: unknown;
  entities?: unknown;
  blockAt?: (point: Vec3, extraInfos?: boolean) => unknown;
  findBlocks?: (options: any) => unknown;
  nearestEntity?: (filter: (entity: any) => boolean) => unknown;
  openFurnace?: (block: any) => Promise<unknown>;
  game?: { dimension?: string } | unknown;
  health?: number;
  food?: number;
  time?: { timeOfDay?: number } | unknown;
}

export interface HomesteadSkillZone {
  build?: Zone["build"];
  mine?: Zone["mine"];
  travel?: Zone["travel"];
  home?: Point;
  dimension?: string;
}

export interface HomesteadSkillsLike {
  b?: HomesteadSkillBotLike;
  z?: HomesteadSkillZone;
  wood?: string;
  workbench?: Vec3;
  furnaceSite?: Vec3;
  skipped?: Map<string, number>;
  supervisor?: ControlSupervisor;
  stationSites?: Partial<Record<StationName, unknown>>;
  stations?: Partial<Record<StationName, unknown>>;
  stonecutterSite?: unknown;
  smithingTableSite?: unknown;
  brewingStandSite?: unknown;
  check?: () => void;
  read?: (point: Vec3) => string | undefined;
  count?: (item: string) => number;
  go?: (
    goal: any,
    timeoutMs?: number,
    searchMs?: number,
  ) => Promise<void>;
  walkGoalWithLease?: (goal: any, check: () => void) => Promise<void>;
  reachable?: (
    goal: any,
    dry?: boolean,
    timeoutMs?: number,
  ) => Promise<boolean>;
  approach?: (point: Vec3, reach?: number) => Promise<void>;
  collect?: (item: string, exposedOnly?: boolean) => Promise<void>;
  collectMany?: (
    item: string,
    count: number,
    exposedOnly?: boolean,
  ) => Promise<number>;
  craft?: (name: string) => Promise<void>;
  smelt?: (
    output: string,
    input?: string,
    ownedBatch?: boolean,
  ) => Promise<void>;
  place?: (point: Vec3, name: string, expected?: string) => Promise<void>;
  canChange?: (point: Vec3) => boolean;
  threat?: () => boolean;
}

export interface HomesteadHomeStateLike {
  site?: { base?: Point; marker?: Point; wood?: string };
  job?: { plan?: unknown; status?: string; progress?: string };
  claimed?: boolean;
  respawn?: boolean;
  timber?: boolean;
  bed?: Point;
  pendingBed?: { at?: Point; name?: string };
  workbenchAt?: Point;
}

export interface HomesteadHomeLike {
  bot?: HomesteadSkillBotLike;
  ready?: () => boolean;
  halted?: boolean;
  read?: (point: Vec3) => string | undefined;
  load?: () => HomesteadHomeStateLike;
  walk?: (
    skills: any,
    goal: any,
    timeoutMs?: number,
    searchMs?: number,
  ) => Promise<void>;
  collectDropsNear?: (
    center: Vec3,
    radius?: number,
    safe?: () => boolean,
    allowed?: (point: Vec3) => boolean,
  ) => Promise<{ gained?: number; remaining?: number } | void>;
  run?: (seconds: number, continuous?: boolean) => Promise<void>;
  timber?: (
    skills: any,
    home: any,
    species?: string,
  ) => Promise<void>;
  halt?: () => void;
}

export type StationPositionLike =
  | Vec3
  | Point
  | readonly [number, number, number];

export interface HomesteadSkillAdapterOptions {
  home: HomesteadHomeLike;
  skills: HomesteadSkillsLike;
  id?: string;
  maxWalkMs?: number;
  maxRecoveryRadius?: number;
  maxBuildSeconds?: number;
  /**
   * Optional station position catalogue or resolver. Explicit skill params
   * (station/stationPosition/x/y/z/stationX/Y/Z) take precedence; otherwise
   * this catalogue, Skills station properties, or a bounded world scan are
   * used to locate the station block.
   */
  stationSites?:
    | Partial<Record<StationName, StationPositionLike>>
    | ((
        station: StationName,
        params: SkillParams,
      ) => StationPositionLike | undefined);
  stationOptions?: StationOptions;
  stonecutterOptions?: Omit<StonecutterOptions, "check" | "signal" | "lease">;
  smithingOptions?: Omit<SmithingOptions, "check" | "signal" | "lease">;
  brewingOptions?: Omit<BrewingOptions, "check" | "signal" | "lease">;
  /** Defaults for bounded water drop recovery; request params may override
   * limits but cancellation, signals and leases always come from the executor. */
  waterOptions?: Partial<
    Omit<WaterPickupOptions, "check" | "signal" | "lease">
  >;
  /** Optional adapter-owned cleanup invoked once by `close()`. */
  onClose?: () => void | Promise<void>;
}

export interface HomesteadSkillAdapter extends SkillCapabilityAdapter {
  readonly id: string;
  readonly closed: boolean;
  resolve(capabilityId: string): SkillCapabilityHandler | undefined;
  close(): Promise<void>;
}

export interface RunHomesteadSkillArgs {
  home: HomesteadHomeLike;
  skills: HomesteadSkillsLike;
  registry?: SkillRegistry;
  skillId: string;
  state?: SkillExecutionContext | SkillState;
  options?: SkillExecutorOptions;
  adapterOptions?: Omit<HomesteadSkillAdapterOptions, "home" | "skills">;
}

class AdapterInputError extends Error {}

function fail(message: string): never {
  throw new AdapterInputError(message);
}

function bounded(message: string, max = MAX_ERROR_LENGTH): string {
  const text = message.replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  return max > 3 ? `${text.slice(0, max - 3)}...` : text.slice(0, max);
}

function errorMessage(error: unknown): string {
  try {
    if (error instanceof Error) return bounded(error.message || error.name);
    if (typeof error === "string") return bounded(error);
    if (error && typeof error === "object" && "message" in error) {
      const value = (error as { message?: unknown }).message;
      if (typeof value === "string") return bounded(value);
    }
    return bounded(String(error));
  } catch {
    return "operation failed";
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function asVec3(value: unknown): Vec3 | undefined {
  if (value instanceof Vec3) return new Vec3(value.x, value.y, value.z);
  if (Array.isArray(value) && value.length >= 3) {
    const [x, y, z] = value;
    if (finiteNumber(x) && finiteNumber(y) && finiteNumber(z))
      return new Vec3(x, y, z);
    return undefined;
  }
  if (value && typeof value === "object") {
    const record = value as { x?: unknown; y?: unknown; z?: unknown };
    if (
      finiteNumber(record.x) &&
      finiteNumber(record.y) &&
      finiteNumber(record.z)
    )
      return new Vec3(record.x, record.y, record.z);
  }
  return undefined;
}

function paramString(params: SkillParams, key: string): string | undefined {
  const value = params[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string")
    fail(`parameter "${key}" must be a string`);
  const text = value.trim();
  if (!text) fail(`parameter "${key}" must not be empty`);
  if (text.length > 64) fail(`parameter "${key}" is too long`);
  return text;
}

function itemParam(
  params: SkillParams,
  key: string,
  required = false,
): string | undefined {
  const value = paramString(params, key);
  if (value === undefined) {
    if (required) fail(`parameter "${key}" is required`);
    return undefined;
  }
  if (!ITEM_PATTERN.test(value))
    fail(`parameter "${key}" must be an item or block id`);
  return value;
}

function tokenParam(
  params: SkillParams,
  key: string,
  required = false,
): string | undefined {
  const value = paramString(params, key);
  if (value === undefined) {
    if (required) fail(`parameter "${key}" is required`);
    return undefined;
  }
  if (!ITEM_PATTERN.test(value))
    fail(`parameter "${key}" contains an invalid identifier`);
  return value;
}

function numberParam(
  params: SkillParams,
  key: string,
  fallback?: number,
): number | undefined {
  const value = params[key];
  if (value === undefined) return fallback;
  if (!finiteNumber(value)) fail(`parameter "${key}" must be a finite number`);
  return value;
}

function booleanParam(
  params: SkillParams,
  key: string,
  fallback = false,
): boolean {
  const value = params[key];
  if (value === undefined) return fallback;
  if (typeof value !== "boolean")
    fail(`parameter "${key}" must be boolean`);
  return value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function stringListParam(params: SkillParams, key: string): string[] {
  const value = params[key];
  if (value === undefined) return [];
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry): entry is string => typeof entry === "string")
    .filter((entry) => ITEM_PATTERN.test(entry))
    .slice(0, 16);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function parseCoordinateString(value: string): Vec3 | undefined {
  const parts = value.split(",").map((part) => part.trim());
  if (parts.length !== 3) return undefined;
  const numbers = parts.map((part) => Number(part));
  if (!numbers.every((number) => Number.isFinite(number))) return undefined;
  return new Vec3(numbers[0]!, numbers[1]!, numbers[2]!);
}

function stationPointValue(value: unknown, label: string): Vec3 | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") {
    const parsed = parseCoordinateString(value);
    if (parsed) return parsed;
    throw new StationError(
      "invalid_request",
      `${label} must be an x,y,z coordinate string`,
      { parameter: label },
    );
  }
  const point = asVec3(value);
  if (point) return point;
  throw new StationError(
    "invalid_request",
    `${label} must be a three-number station position`,
    { parameter: label },
  );
}

function stationItemParam(
  params: SkillParams,
  keys: readonly string[],
  label: string,
  required: boolean,
): string | undefined {
  for (const key of keys) {
    const raw = params[key];
    if (raw === undefined) continue;
    if (typeof raw !== "string" || !raw.trim())
      throw new StationError(
        "invalid_request",
        `${label} parameter "${key}" must be a non-empty string`,
        { parameter: key },
      );
    const value = raw.trim();
    if (!ITEM_PATTERN.test(value))
      throw new StationError(
        "invalid_request",
        `${label} parameter "${key}" must be an item or block id`,
        { parameter: key },
      );
    return value;
  }
  if (required)
    throw new StationError(
      "invalid_request",
      `${label} requires parameter "${keys[0]}"`,
      { parameter: keys[0] },
    );
  return undefined;
}

function stationIntegerParam(
  params: SkillParams,
  keys: readonly string[],
  label: string,
  min: number,
  max: number,
  required: boolean,
): number | undefined {
  for (const key of keys) {
    const raw = params[key];
    if (raw === undefined) continue;
    if (
      !finiteNumber(raw) ||
      !Number.isInteger(raw) ||
      raw < min ||
      raw > max
    )
      throw new StationError(
        "invalid_request",
        `${label} parameter "${key}" must be an integer from ${min} to ${max}`,
        { parameter: key },
      );
    return raw;
  }
  if (required)
    throw new StationError(
      "invalid_request",
      `${label} requires parameter "${keys[0]}"`,
      { parameter: keys[0] },
    );
  return undefined;
}

interface ParsedStationOptionParams {
  timeoutMs?: number;
  openTimeoutMs?: number;
  actionTimeoutMs?: number;
  brewTimeoutMs?: number;
  pollMs?: number;
  settleMs?: number;
  scanTimeoutMs?: number;
  scanMaxIndex?: number;
  recipeIndex?: number;
  fuelItem?: string;
}

function parseStationOptionParams(
  params: SkillParams,
  allowed: { recipeIndex?: boolean; fuelItem?: boolean; scan?: boolean } = {},
): ParsedStationOptionParams {
  const result: ParsedStationOptionParams = {};
  const numericOptions = [
    ["timeoutMs", "timeoutMs", false],
    ["openTimeoutMs", "openTimeoutMs", false],
    ["actionTimeoutMs", "actionTimeoutMs", false],
    ["brewTimeoutMs", "brewTimeoutMs", false],
    ["pollMs", "pollMs", true],
    ["settleMs", "settleMs", false],
    ["scanTimeoutMs", "scanTimeoutMs", false],
  ] as const;
  for (const [paramKey, optionKey, positive] of numericOptions) {
    const raw = params[paramKey];
    if (raw === undefined) continue;
    if (
      !finiteNumber(raw) ||
      (positive ? raw <= 0 : raw < 0)
    )
      throw new StationError(
        "invalid_request",
        `station option "${paramKey}" must be a ${positive ? "positive" : "non-negative"} finite number`,
        { option: paramKey },
      );
    result[optionKey] = raw;
  }
  if (allowed.recipeIndex) {
    const raw =
      params.recipeIndex !== undefined
        ? params.recipeIndex
        : params.recipe_index;
    if (raw !== undefined) {
      if (!finiteNumber(raw) || !Number.isInteger(raw) || raw < 0)
        throw new StationError(
          "invalid_request",
          'station option "recipeIndex" must be a non-negative integer',
          { option: "recipeIndex" },
        );
      result.recipeIndex = raw;
    }
  }
  if (allowed.scan) {
    const raw = params.scanMaxIndex;
    if (raw !== undefined) {
      if (
        !finiteNumber(raw) ||
        !Number.isInteger(raw) ||
        raw < 0 ||
        raw > 4095
      )
        throw new StationError(
          "invalid_request",
          'station option "scanMaxIndex" must be an integer from 0 to 4095',
          { option: "scanMaxIndex" },
        );
      result.scanMaxIndex = raw;
    }
  }
  if (allowed.fuelItem) {
    const fuel = stationItemParam(
      params,
      ["fuelItem", "fuel_item"],
      "brewing fuel",
      false,
    );
    if (fuel !== undefined) result.fuelItem = fuel;
  }
  return result;
}

interface ValidatedStationReceipt {
  record: Record<string, unknown>;
  delta: Record<string, number>;
  consumed: Record<string, number>;
  produced: Record<string, number>;
  position: [number, number, number];
}

function validateStationReceiptMap(
  raw: unknown,
  label: string,
  station: StationName,
  requirePositive: boolean,
): Record<string, number> {
  if (!isRecord(raw))
    throw new StationError(
      "output_unverified",
      `${station} receipt ${label} must be a plain item map`,
      { station, field: label },
    );
  const result: Record<string, number> = {};
  for (const [item, value] of Object.entries(raw)) {
    if (!ITEM_PATTERN.test(item))
      throw new StationError(
        "output_unverified",
        `${station} receipt ${label} contains an invalid item name`,
        { station, field: label },
      );
    if (!finiteNumber(value) || !Number.isInteger(value) || value === 0)
      throw new StationError(
        "output_unverified",
        `${station} receipt ${label} contains an invalid count for ${item}`,
        { station, field: label, item },
      );
    if (requirePositive && value < 0)
      throw new StationError(
        "output_unverified",
        `${station} receipt ${label} contains a negative count for ${item}`,
        { station, field: label, item },
      );
    result[item] = value;
  }
  return result;
}

function validateStationBaseReceipt(
  raw: unknown,
  station: StationName,
  expectedPosition: Vec3,
): ValidatedStationReceipt {
  if (!isRecord(raw))
    throw new StationError(
      "output_unverified",
      `${station} returned an invalid station receipt`,
      { station },
    );
  if (raw.station !== station)
    throw new StationError(
      "output_unverified",
      `${station} receipt reports station ${String(raw.station)}`,
      { station },
    );
  if (typeof raw.windowType !== "string" || !raw.windowType.trim())
    throw new StationError(
      "output_unverified",
      `${station} receipt is missing windowType`,
      { station },
    );
  const rawPosition = raw.position;
  if (
    !Array.isArray(rawPosition) ||
    rawPosition.length !== 3 ||
    !rawPosition.every(finiteNumber)
  )
    throw new StationError(
      "output_unverified",
      `${station} receipt is missing a valid position`,
      { station },
    );
  const position: [number, number, number] = [
    rawPosition[0] as number,
    rawPosition[1] as number,
    rawPosition[2] as number,
  ];
  if (
    Math.abs(position[0] - expectedPosition.x) > 1e-6 ||
    Math.abs(position[1] - expectedPosition.y) > 1e-6 ||
    Math.abs(position[2] - expectedPosition.z) > 1e-6
  )
    throw new StationError(
      "output_unverified",
      `${station} receipt position does not match the requested station`,
      { station },
    );
  const delta = validateStationReceiptMap(
    raw.inventoryDelta,
    "inventoryDelta",
    station,
    false,
  );
  if (Object.keys(delta).length === 0)
    throw new StationError(
      "output_unverified",
      `${station} receipt reported no inventory delta`,
      { station },
    );
  const consumed = validateStationReceiptMap(
    raw.consumed,
    "consumed",
    station,
    true,
  );
  const produced = validateStationReceiptMap(
    raw.produced,
    "produced",
    station,
    true,
  );
  return { record: raw, delta, consumed, produced, position };
}

function expectedPotionOutput(value: string): {
  item: string;
  variant?: string;
} {
  if (value === "water_bottle") return { item: "potion", variant: "water" };
  if (value === "awkward_potion") return { item: "potion", variant: "awkward" };
  return { item: value };
}

interface InventoryObservation {
  counts: Record<string, number>;
  complete: boolean;
}

function readBotInventory(bot: HomesteadSkillBotLike | undefined): Record<string, number> | undefined {
  const inventory = bot?.inventory as { items?: () => unknown } | undefined;
  if (!inventory || typeof inventory.items !== "function") return undefined;
  try {
    const raw = inventory.items();
    if (
      !raw ||
      typeof (raw as Iterable<unknown>)[Symbol.iterator] !== "function"
    )
      return undefined;
    const counts: Record<string, number> = {};
    for (const entry of raw as Iterable<unknown>) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as { name?: unknown; count?: unknown };
      if (
        typeof item.name !== "string" ||
        !ITEM_PATTERN.test(item.name) ||
        !finiteNumber(item.count) ||
        item.count <= 0
      )
        continue;
      counts[item.name] =
        (counts[item.name] ?? 0) + Math.trunc(item.count);
    }
    return counts;
  } catch {
    return undefined;
  }
}

function observeInventory(
  home: HomesteadHomeLike,
  skills: HomesteadSkillsLike,
  ctx: SkillStepContext,
  extraNames: Iterable<string> = [],
): InventoryObservation | undefined {
  const full =
    readBotInventory(skills.b) ?? readBotInventory(home.bot);
  if (full !== undefined) return { counts: full, complete: true };
  if (typeof skills.count === "function") {
    const names = new Set<string>();
    for (const key of Object.keys(ctx.state.inventory ?? {}))
      if (ITEM_PATTERN.test(key)) names.add(key);
    for (const key of Object.keys(ctx.initialState.inventory ?? {}))
      if (ITEM_PATTERN.test(key)) names.add(key);
    for (const name of extraNames) if (ITEM_PATTERN.test(name)) names.add(name);
    if (names.size === 0) return undefined;
    const counts: Record<string, number> = {};
    let observed = false;
    for (const name of names) {
      try {
        const count = skills.count(name);
        if (!finiteNumber(count)) continue;
        counts[name] = Math.max(0, Math.trunc(count));
        observed = true;
      } catch {
        // Ignore individual count failures; a partial observation is still
        // useful only when at least one candidate could be read.
      }
    }
    if (!observed) return undefined;
    return { counts, complete: false };
  }
  return undefined;
}

function countOf(counts: Record<string, number>, item: string): number {
  return counts[item] ?? 0;
}

function inventoryDiff(
  before: Record<string, number>,
  after: Record<string, number>,
): Record<string, number> {
  const delta: Record<string, number> = {};
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  for (const name of [...names].sort()) {
    const change = countOf(after, name) - countOf(before, name);
    if (change !== 0) delta[name] = change;
  }
  return delta;
}

function changedSummary(
  delta: Record<string, number>,
  max = 12,
): string[] {
  return Object.entries(delta)
    .slice(0, max)
    .map(([item, change]) => `${item}:${change > 0 ? "+" : ""}${change}`);
}

function positiveDeltaTotal(delta: Record<string, number>): number {
  return Object.values(delta).reduce(
    (sum, change) => sum + Math.max(0, change),
    0,
  );
}

function totalCount(counts: Record<string, number>): number {
  return Object.values(counts).reduce(
    (sum, count) => sum + Math.max(0, count),
    0,
  );
}

function getBot(
  home: HomesteadHomeLike,
  skills: HomesteadSkillsLike,
): HomesteadSkillBotLike | undefined {
  return skills.b ?? home.bot;
}

function botPosition(
  home: HomesteadHomeLike,
  skills: HomesteadSkillsLike,
): Vec3 | undefined {
  const bot = getBot(home, skills);
  const entity = bot?.entity as { position?: unknown } | undefined;
  return asVec3(entity?.position);
}

function readBlock(
  home: HomesteadHomeLike,
  skills: HomesteadSkillsLike,
  point: Vec3,
): string | undefined {
  const readers: Array<{
    receiver: unknown;
    fn: ((point: Vec3) => string | undefined) | undefined;
  }> = [
    { receiver: home, fn: home.read },
    { receiver: skills, fn: skills.read },
  ];
  for (const { receiver, fn } of readers) {
    if (typeof fn !== "function") continue;
    try {
      const value = fn.call(receiver, point);
      if (typeof value === "string" && value.length > 0) return value;
    } catch {
      // Try the next observation source.
    }
  }
  const bot = getBot(home, skills);
  if (typeof bot?.blockAt === "function") {
    try {
      const block = bot.blockAt.call(bot, point, false);
      if (
        block &&
        typeof block === "object" &&
        typeof (block as { name?: unknown }).name === "string"
      )
        return (block as { name: string }).name;
    } catch {
      // Unknown block.
    }
  }
  return undefined;
}

function loadHomeState(
  home: HomesteadHomeLike,
): HomesteadHomeStateLike | undefined {
  if (typeof home.load !== "function") return undefined;
  try {
    const value = home.load();
    if (value && typeof value === "object")
      return value as HomesteadHomeStateLike;
  } catch {
    // No saved home state available.
  }
  return undefined;
}

function homeZoneBox(
  skills: HomesteadSkillsLike,
  zone: "build" | "mine" | "travel",
): Zone["build"] | undefined {
  const value = skills.z?.[zone];
  if (!Array.isArray(value) || value.length !== 6) return undefined;
  return value.every((entry) => finiteNumber(entry))
    ? (value as Zone["build"])
    : undefined;
}

function insideZone(
  skills: HomesteadSkillsLike,
  point: Vec3,
  zone: "build" | "mine" | "travel",
): boolean {
  const box = homeZoneBox(skills, zone);
  return box ? inside(box, point) : true;
}

function dimensionAllowed(
  skills: HomesteadSkillsLike,
  home: HomesteadHomeLike,
): boolean {
  const expected = skills.z?.dimension;
  if (!expected) return true;
  const bot = getBot(home, skills);
  const actual =
    bot?.game && typeof bot.game === "object"
      ? (bot.game as { dimension?: unknown }).dimension
      : undefined;
  return actual === undefined || actual === expected;
}

function entityValues(bot: HomesteadSkillBotLike | undefined): unknown[] | undefined {
  const raw = bot?.entities;
  if (!raw || typeof raw !== "object") return undefined;
  if (Array.isArray(raw)) return raw;
  try {
    return Object.values(raw as Record<string, unknown>);
  } catch {
    return undefined;
  }
}

function droppedItemName(entity: unknown): string | undefined {
  if (!entity || typeof entity !== "object") return undefined;
  const record = entity as {
    getDroppedItem?: () => unknown;
    droppedItem?: unknown;
    itemName?: unknown;
  };
  try {
    const dropped =
      typeof record.getDroppedItem === "function"
        ? record.getDroppedItem()
        : record.droppedItem;
    if (
      dropped &&
      typeof dropped === "object" &&
      typeof (dropped as { name?: unknown }).name === "string"
    )
      return (dropped as { name: string }).name;
  } catch {
    // Fall through to optional explicit itemName.
  }
  if (typeof record.itemName === "string") return record.itemName;
  return undefined;
}

interface DropTarget {
  entity: unknown;
  id: unknown;
  position: Vec3;
  itemName?: string;
}

function findNearestDrop(
  home: HomesteadHomeLike,
  skills: HomesteadSkillsLike,
  expectedItem: string | undefined,
  maxDistance: number,
): DropTarget | undefined {
  const bot = getBot(home, skills);
  if (!bot) return undefined;
  const origin = botPosition(home, skills);
  const travel = homeZoneBox(skills, "travel");
  const consider = (entity: unknown): DropTarget | undefined => {
    if (!entity || typeof entity !== "object") return undefined;
    const record = entity as {
      name?: unknown;
      isValid?: unknown;
      position?: unknown;
      id?: unknown;
    };
    if (record.name !== "item" || record.isValid === false) return undefined;
    const point = asVec3(record.position);
    if (!point) return undefined;
    if (travel && !inside(travel, point)) return undefined;
    const itemName = droppedItemName(entity);
    if (expectedItem && itemName && itemName !== expectedItem)
      return undefined;
    if (origin && origin.distanceTo(point) > maxDistance) return undefined;
    return { entity, id: record.id, position: point, itemName };
  };
  const entities = entityValues(bot);
  const candidates: DropTarget[] = [];
  if (entities) {
    for (const entity of entities) {
      const target = consider(entity);
      if (target) candidates.push(target);
    }
  } else if (typeof bot.nearestEntity === "function") {
    try {
      const nearest = bot.nearestEntity((entity) => !!consider(entity));
      if (nearest) {
        const target = consider(nearest);
        if (target) candidates.push(target);
      }
    } catch {
      // No entity query available.
    }
  }
  candidates.sort((a, c) => {
    if (!origin) return 0;
    return origin.distanceTo(a.position) - origin.distanceTo(c.position);
  });
  return candidates[0];
}

function findNearestBlock(
  home: HomesteadHomeLike,
  skills: HomesteadSkillsLike,
  names: readonly string[] | ((name: string) => boolean),
  maxDistance: number,
  options: { exposed?: boolean; zone?: "build" | "mine" | "travel" } = {},
): Vec3 | undefined {
  const bot = getBot(home, skills);
  if (!bot) return undefined;
  const origin = botPosition(home, skills);
  const allowedPos = (point: Vec3): boolean => {
    if (options.zone && !insideZone(skills, point, options.zone))
      return false;
    return true;
  };
  const nameMatches = (name: string | undefined): boolean => {
    if (!name) return false;
    return typeof names === "function" ? names(name) : names.includes(name);
  };
  const exposedAt = (point: Vec3): boolean => {
    if (!options.exposed) return true;
    const directions = [
      new Vec3(0, 1, 0),
      new Vec3(0, -1, 0),
      new Vec3(1, 0, 0),
      new Vec3(-1, 0, 0),
      new Vec3(0, 0, 1),
      new Vec3(0, 0, -1),
    ];
    return directions.some((direction) => {
      const neighbor = readBlock(home, skills, point.plus(direction));
      return neighbor !== undefined && air(neighbor);
    });
  };

  if (typeof bot.findBlocks === "function") {
    const registry = bot.registry as
      | { blocksByName?: Record<string, { id?: unknown }> }
      | undefined;
    const byName = registry?.blocksByName;
    if (byName) {
      const wanted =
        typeof names === "function"
          ? Object.keys(byName).filter((name) => names(name))
          : names;
      const matching: number[] = [];
      for (const name of wanted) {
        const id = byName[name]?.id;
        if (finiteNumber(id)) matching.push(id);
      }
      if (matching.length > 0) {
        let found: unknown[] = [];
        try {
          found = bot.findBlocks({
            matching,
            maxDistance,
            count: 32,
            useExtraInfo: (block: unknown) => {
              const record = block as { position?: unknown } | undefined;
              const point = asVec3(record?.position);
              if (!point) return true;
              return allowedPos(point) && exposedAt(point);
            },
          }) as unknown[];
        } catch {
          try {
            found = bot.findBlocks({
              matching,
              maxDistance,
              count: 32,
            }) as unknown[];
          } catch {
            found = [];
          }
        }
        const points = (Array.isArray(found) ? found : [])
          .map((entry) => asVec3(entry))
          .filter((entry): entry is Vec3 => !!entry)
          .map((entry) => entry.floored())
          .filter((point) => {
            if (!allowedPos(point)) return false;
            const actual = readBlock(home, skills, point);
            if (actual !== undefined && !nameMatches(actual)) return false;
            return exposedAt(point);
          });
        points.sort((a, c) =>
          origin ? origin.distanceTo(a) - origin.distanceTo(c) : 0,
        );
        if (points[0]) return points[0];
      }
    }
  }

  // Bounded local scan fallback for simple bots/fixtures without findBlocks.
  if (!origin) return undefined;
  const radius = Math.min(6, Math.max(1, Math.floor(maxDistance)));
  const base = origin.floored();
  const candidates: Vec3[] = [];
  for (let dx = -radius; dx <= radius; dx++)
    for (let dz = -radius; dz <= radius; dz++)
      for (let dy = -4; dy <= 6; dy++) {
        const point = base.offset(dx, dy, dz);
        if (!allowedPos(point)) continue;
        const name = readBlock(home, skills, point);
        if (!nameMatches(name)) continue;
        if (options.exposed && !exposedAt(point)) continue;
        candidates.push(point);
      }
  candidates.sort((a, c) => origin.distanceTo(a) - origin.distanceTo(c));
  return candidates[0];
}

function resolveFurnaceSite(
  home: HomesteadHomeLike,
  skills: HomesteadSkillsLike,
): Vec3 | undefined {
  const direct = asVec3(skills.furnaceSite);
  if (direct) return direct;
  return findNearestBlock(home, skills, ["furnace"], 16, { zone: "build" });
}

function resolveWorkbenchSite(
  home: HomesteadHomeLike,
  skills: HomesteadSkillsLike,
): Vec3 | undefined {
  const direct = asVec3(skills.workbench);
  if (direct) return direct;
  const state = loadHomeState(home);
  const saved = asVec3(state?.workbenchAt);
  if (saved) return saved;
  return findNearestBlock(home, skills, ["crafting_table"], 16, {
    zone: "build",
  });
}

function resolveBedSite(
  home: HomesteadHomeLike,
  skills: HomesteadSkillsLike,
): Vec3 | undefined {
  const state = loadHomeState(home);
  const saved =
    asVec3(state?.bed) ?? asVec3(state?.pendingBed?.at);
  if (saved) return saved;
  const base = asVec3(state?.site?.base);
  if (base) return new Vec3(base.x + 2, base.y + 1, base.z + 4);
  return findNearestBlock(home, skills, (name) => name.endsWith("_bed"), 12, {
    zone: "build",
  });
}

function blueprintCells(
  home: HomesteadHomeLike,
): { cells: Cell[]; base: Point; timber: boolean } | undefined {
  const state = loadHomeState(home);
  const rawBase = state?.site?.base;
  if (
    !Array.isArray(rawBase) ||
    rawBase.length < 3 ||
    !rawBase.slice(0, 3).every(finiteNumber)
  )
    return undefined;
  const base: Point = [
    rawBase[0]! as number,
    rawBase[1]! as number,
    rawBase[2]! as number,
  ];
  const rawPlan = state?.job?.plan;
  if (!rawPlan || typeof rawPlan !== "object") return undefined;
  const plan = rawPlan as Record<string, unknown>;
  if (
    typeof plan.width !== "number" ||
    !Number.isInteger(plan.width) ||
    plan.width <= 0 ||
    typeof plan.length !== "number" ||
    !Number.isInteger(plan.length) ||
    plan.length <= 0 ||
    typeof plan.wood !== "string" ||
    !/^[a-z0-9_]+$/.test(plan.wood) ||
    typeof plan.roof !== "string"
  )
    return undefined;
  try {
    const cells = house(
      base,
      rawPlan as Parameters<typeof house>[1],
      state?.timber === true,
    );
    return { cells, base, timber: state?.timber === true };
  } catch {
    return undefined;
  }
}

function nextBlueprintCell(
  home: HomesteadHomeLike,
  skills: HomesteadSkillsLike,
): Cell | undefined {
  const blueprint = blueprintCells(home);
  if (!blueprint) return undefined;
  const origin = botPosition(home, skills);
  const pending: Cell[] = [];
  let readable = 0;
  for (const cell of blueprint.cells) {
    if (!insideZone(skills, pos(cell.at), "build")) continue;
    const name = readBlock(home, skills, pos(cell.at));
    if (name === undefined) continue;
    readable++;
    if (air(name)) pending.push(cell);
  }
  if (readable === 0) return undefined;
  pending.sort((a, c) => {
    if (!origin) return 0;
    return (
      origin.distanceTo(pos(a.at)) - origin.distanceTo(pos(c.at))
    );
  });
  return pending[0];
}

function isSolidSupport(
  home: HomesteadHomeLike,
  skills: HomesteadSkillsLike,
  point: Vec3,
): boolean {
  const bot = getBot(home, skills);
  if (typeof bot?.blockAt === "function") {
    try {
      const block = bot.blockAt.call(bot, point, false);
      if (block && typeof block === "object") {
        const record = block as { boundingBox?: unknown; name?: unknown };
        if (typeof record.boundingBox === "string")
          return record.boundingBox === "block";
        if (typeof record.name === "string")
          return solidName(record.name);
      }
    } catch {
      // Fall back to string observation.
    }
  }
  const name = readBlock(home, skills, point);
  return name !== undefined && solidName(name);
}

function solidName(name: string): boolean {
  if (!name || air(name)) return false;
  return !/^(water|flowing_water|lava|flowing_lava|fire|soul_fire|.*_sign|.*_button|.*_torch|.*_sapling|.*_flower|dandelion|poppy|short_grass|tall_grass|fern|large_fern|vine|dead_bush|.*_carpet|snow)$/.test(
    name,
  );
}

function blueprintHasSupport(
  home: HomesteadHomeLike,
  skills: HomesteadSkillsLike,
  point: Vec3,
): boolean {
  const directions = [
    new Vec3(0, -1, 0),
    new Vec3(0, 1, 0),
    new Vec3(1, 0, 0),
    new Vec3(-1, 0, 0),
    new Vec3(0, 0, 1),
    new Vec3(0, 0, -1),
  ];
  return directions.some((direction) =>
    isSolidSupport(home, skills, point.plus(direction)),
  );
}

interface ExecutionState {
  blueprintCell?: Cell;
  placedCell?: Cell;
  lastPlaced?: { point: Vec3; item: string; expected: string };
  baselineCounts?: Record<string, number>;
  baselineComplete: boolean;
}

function rememberBaseline(
  execState: ExecutionState,
  observation: InventoryObservation,
): void {
  if (!execState.baselineCounts) {
    execState.baselineCounts = { ...observation.counts };
    execState.baselineComplete = observation.complete;
    return;
  }
  if (execState.baselineComplete) return;
  if (!observation.complete) execState.baselineComplete = false;
  for (const [item, count] of Object.entries(observation.counts)) {
    if (!(item in execState.baselineCounts))
      execState.baselineCounts[item] = count;
  }
}

function baselineFor(
  execState: ExecutionState,
  item: string,
  ctx: SkillStepContext,
): number | undefined {
  if (execState.baselineCounts) {
    if (item in execState.baselineCounts)
      return execState.baselineCounts[item] ?? 0;
    if (execState.baselineComplete) return 0;
  }
  const initial = ctx.initialState.inventory;
  if (initial && item in initial) return initial[item] ?? 0;
  return undefined;
}

function parseProgress(
  state: HomesteadHomeStateLike | undefined,
): { blocks?: number; total?: number; status?: string; raw?: string } {
  const raw = state?.job?.progress;
  const status = state?.job?.status;
  if (typeof raw !== "string")
    return typeof status === "string" ? { status } : {};
  const match = /^(\d+)(?:\s*\/\s*(\d+))?/.exec(raw.trim());
  const result: { blocks?: number; total?: number; status?: string; raw?: string } = {
    raw: bounded(raw, 80),
  };
  if (typeof status === "string") result.status = bounded(status, 40);
  if (match) {
    result.blocks = Number.parseInt(match[1]!, 10);
    if (match[2]) result.total = Number.parseInt(match[2], 10);
  }
  return result;
}

function checkZoneAndDimension(
  home: HomesteadHomeLike,
  skills: HomesteadSkillsLike,
  point: Vec3 | undefined,
  zone: "build" | "mine" | "travel" = "travel",
): void {
  if (!dimensionAllowed(skills, home))
    fail("player dimension does not match the authorized skill zone");
  if (point && !insideZone(skills, point, zone))
    fail(`target ${point.toString()} is outside the authorized ${zone} zone`);
}

function moveGoalNear(point: Vec3, range: number): unknown {
  return new goals.GoalNear(point.x, point.y, point.z, range);
}

function createInventoryTools(
  home: HomesteadHomeLike,
  skills: HomesteadSkillsLike,
) {
  const observe = (
    ctx: SkillStepContext,
    extraNames: Iterable<string> = [],
  ) => observeInventory(home, skills, ctx, extraNames);
  const requireObserve = (
    ctx: SkillStepContext,
    extraNames: Iterable<string>[] = [],
    error = "inventory observation unavailable",
  ): InventoryObservation => {
    const names: string[] = [];
    for (const list of extraNames) for (const name of list) names.push(name);
    const observation = observe(ctx, names);
    if (!observation) fail(error);
    return observation;
  };
  return { observe, requireObserve };
}

export function createHomesteadSkillAdapter(
  options: HomesteadSkillAdapterOptions,
): HomesteadSkillAdapter {
  if (!options || typeof options !== "object")
    throw new TypeError("createHomesteadSkillAdapter requires options");
  const { home, skills } = options;
  if (!home || typeof home !== "object" || !skills || typeof skills !== "object")
    throw new TypeError(
      "createHomesteadSkillAdapter requires home and skills objects",
    );
  const adapterId =
    typeof options.id === "string" && options.id.trim()
      ? options.id.trim()
      : "homestead-skill-adapter";
  const maxWalkMs = clamp(
    finiteNumber(options.maxWalkMs)
      ? Math.floor(options.maxWalkMs)
      : DEFAULT_MAX_WALK_MS,
    250,
    120000,
  );
  const maxRecoveryRadius = clamp(
    finiteNumber(options.maxRecoveryRadius)
      ? Math.floor(options.maxRecoveryRadius)
      : DEFAULT_MAX_RECOVERY_RADIUS,
    1,
    32,
  );
  const maxBuildSeconds = clamp(
    finiteNumber(options.maxBuildSeconds)
      ? Math.floor(options.maxBuildSeconds)
      : DEFAULT_MAX_BUILD_SECONDS,
    1,
    60,
  );
  let closed = false;
  let closePromise: Promise<void> | undefined;
  let executions = new WeakMap<object, ExecutionState>();
  const inventory = createInventoryTools(home, skills);

  const stateFor = (ctx: SkillStepContext): ExecutionState => {
    let state = executions.get(ctx.lease);
    if (!state) {
      state = { baselineComplete: false };
      executions.set(ctx.lease, state);
      ctx.onCleanup(() => {
        executions.delete(ctx.lease);
      });
    }
    return state;
  };

  const assertActive = (ctx: SkillStepContext): void => {
    if (closed) fail("Skill adapter is closed");
    ctx.check();
    if (typeof skills.check === "function") skills.check();
    if (!dimensionAllowed(skills, home))
      fail("player dimension does not match the authorized skill zone");
  };

  const farmingRun = async <T>(
    ctx: SkillStepContext,
    bot: unknown,
    category: "use" | "dig",
    label: string,
    run: (control: {
      check: () => void;
      signal: AbortSignal;
      lease: unknown;
    }) => Promise<T>,
  ): Promise<T> => {
    assertActive(ctx);
    const supervisor =
      skills.supervisor ??
      supervisorForBot(bot as Parameters<typeof supervisorForBot>[0]);
    return withControlLease(
      bot as Parameters<typeof withControlLease>[0],
      supervisor,
      async (lease) => {
        assertActive(ctx);
        const effective = lease ?? ctx.lease;
        const signal = lease
          ? AbortSignal.any([ctx.signal, lease.signal])
          : ctx.signal;
        const check = () => {
          assertActive(ctx);
          effective?.check?.();
        };
        return runWithControlLease(
          bot as Parameters<typeof runWithControlLease>[0],
          effective as Parameters<typeof runWithControlLease>[1],
          () => run({ check, signal, lease: effective }),
          { cleanup: category === "dig" ? "dig" : "use" },
        );
      },
      { category, label, owner: "skills" },
    );
  };

  const farmingCommon = (
    ctx: SkillStepContext,
    edit: boolean,
    control: { check: () => void; signal: AbortSignal; lease: unknown },
  ) => {
    const travel = homeZoneBox(skills, "travel");
    const allowed = (point: Vec3) => {
      if (travel && !inside(travel, point)) return false;
      if (edit && typeof skills.canChange === "function") {
        try {
          if (skills.canChange(point) === false) return false;
        } catch {
          return false;
        }
      }
      return true;
    };
    const isSafe = (_point: Vec3, role: string) => {
      if (closed || ctx.signal.aborted || home.halted === true) return false;
      if (typeof home.ready === "function") {
        try {
          if (!home.ready()) return false;
        } catch {
          return false;
        }
      }
      if (
        (role === "stand" || role === "water" || role === "animal") &&
        typeof skills.threat === "function"
      ) {
        try {
          if (skills.threat()) return false;
        } catch {
          return false;
        }
      }
      return true;
    };
    return {
      control: {
        check: control.check,
        signal: control.signal,
        lease: control.lease as any,
      },
      safety: { allowed, isSafe },
    };
  };

  const farmingActor = (
    bot: unknown,
    control: { check: () => void; signal: AbortSignal; lease: unknown },
  ) => ({
    bot: bot as any,
    skills: skills as any,
    check: control.check,
    signal: control.signal,
    lease: control.lease as any,
  });

  const rememberObservation = (
    execState: ExecutionState,
    observation: InventoryObservation,
  ): void => {
    rememberBaseline(execState, observation);
  };

  const wrap = (
    run: (
      params: SkillParams,
      ctx: SkillStepContext,
    ) => Promise<SkillCapabilityResult> | SkillCapabilityResult,
  ): SkillCapabilityHandler => {
    return async (params, ctx) => {
      if (closed) return { ok: false, error: "Skill adapter is closed" };
      try {
        assertActive(ctx);
        const result = await run(params, ctx);
        if (ctx.signal.aborted) ctx.check();
        if (closed) return { ok: false, error: "Skill adapter is closed" };
        return result;
      } catch (error) {
        if (ctx.signal.aborted) {
          // Let the executor convert the abort reason into a typed cancelled
          // or timeout outcome rather than disguising it as step_failed.
          ctx.check();
        }
        if (error instanceof SkillExecutionError) throw error;
        if (error instanceof StationError) {
          const details: Record<string, string> = {
            stationError: error.code,
          };
          if (typeof error.details?.reason === "string")
            details.stationReason = error.details.reason;
          throw new SkillExecutionError(
            "step_failed",
            `${error.code}: ${error.message}`,
            {
              stepIndex: ctx.stepIndex,
              capability: ctx.step.capability,
              details,
            },
          );
        }
        if (error instanceof FarmingError) {
          const details: Record<string, string> = {
            farmingError: error.code,
          };
          if (typeof error.details?.reason === "string")
            details.farmingReason = error.details.reason;
          throw new SkillExecutionError(
            "step_failed",
            `${error.code}: ${error.message}`,
            {
              stepIndex: ctx.stepIndex,
              capability: ctx.step.capability,
              details,
            },
          );
        }
        if (error instanceof AdapterInputError || error instanceof Error)
          return { ok: false, error: errorMessage(error) };
        return { ok: false, error: errorMessage(error) };
      }
    };
  };

  const walkHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    const reachRaw = numberParam(params, "reach", 3);
    const reach = clamp(reachRaw ?? 3, 1, MAX_WALK_REACH);
    const requestedTimeout =
      numberParam(params, "timeoutMs", maxWalkMs) ?? maxWalkMs;
    const timeoutMs = clamp(Math.floor(requestedTimeout), 250, maxWalkMs);
    const dry = booleanParam(params, "dry", false);
    const zoneParam = tokenParam(params, "zone");
    const targetParam = params.target;
    let targetPoint: Vec3 | undefined;
    let targetLabel = "target";
    let targetKind: "block" | "entity" | "point" = "point";
    let targetEntityId: unknown;
    let initialEntityPosition: Vec3 | undefined;

    if (
      finiteNumber(params.x) &&
      finiteNumber(params.y) &&
      finiteNumber(params.z)
    ) {
      targetPoint = new Vec3(params.x, params.y, params.z);
      targetLabel = "coordinates";
    } else if (
      Array.isArray(params.position) &&
      params.position.length === 3 &&
      params.position.every(finiteNumber)
    ) {
      targetPoint = new Vec3(
        params.position[0] as number,
        params.position[1] as number,
        params.position[2] as number,
      );
      targetLabel = "coordinates";
    } else if (
      Array.isArray(targetParam) &&
      targetParam.length === 3 &&
      targetParam.every(finiteNumber)
    ) {
      targetPoint = new Vec3(
        targetParam[0] as number,
        targetParam[1] as number,
        targetParam[2] as number,
      );
      targetLabel = "coordinates";
    } else {
      const target = tokenParam(params, "target");
      if (!target) fail("walk requires target coordinates or a target name");
      targetLabel = target;
      if (target === "nearest_exposed_log") {
        const zone =
          zoneParam === "mine" || zoneParam === "build" || zoneParam === "travel"
            ? (zoneParam as "mine" | "build" | "travel")
            : "mine";
        const found = findNearestBlock(
          home,
          skills,
          (name) => name.endsWith("_log"),
          24,
          { exposed: true, zone },
        );
        if (!found) fail("no exposed log found in the authorized zone");
        targetPoint = found;
        targetKind = "block";
        targetLabel = "nearest_exposed_log";
      } else if (target === "furnace") {
        const found = resolveFurnaceSite(home, skills);
        if (!found) fail("furnace site unavailable");
        targetPoint = found;
        targetKind = "block";
      } else if (target === "crafting_table" || target === "workbench") {
        const found = resolveWorkbenchSite(home, skills);
        if (!found) fail("crafting table site unavailable");
        targetPoint = found;
        targetKind = "block";
      } else if (target === "nearest_eligible_drop") {
        const drop = findNearestDrop(
          home,
          skills,
          undefined,
          Math.min(24, maxRecoveryRadius * 2),
        );
        if (!drop) fail("no eligible dropped item visible");
        targetPoint = drop.position.clone();
        initialEntityPosition = drop.position.clone();
        targetEntityId = drop.id;
        targetKind = "entity";
        targetLabel = drop.itemName
          ? `nearest_eligible_drop:${drop.itemName}`
          : "nearest_eligible_drop";
      } else if (target === "next_blueprint_cell") {
        const cell = nextBlueprintCell(home, skills);
        if (!cell) fail("no readable pending blueprint cell available");
        execState.blueprintCell = cell;
        targetPoint = pos(cell.at);
        targetKind = "block";
        targetLabel = `next_blueprint_cell:${cell.name}`;
      } else if (target === "blueprint_cell") {
        const cell = execState.blueprintCell ?? nextBlueprintCell(home, skills);
        if (!cell) fail("no readable blueprint cell available");
        execState.blueprintCell = cell;
        targetPoint = pos(cell.at);
        targetKind = "block";
      } else if (
        target === "inventory" ||
        target === "recovery_state"
      ) {
        fail(`target "${target}" cannot be walked to`);
      } else {
        const found = findNearestBlock(home, skills, [target], 24, {
          zone:
            zoneParam === "mine" ||
            zoneParam === "build" ||
            zoneParam === "travel"
              ? (zoneParam as "mine" | "build" | "travel")
              : "travel",
        });
        if (!found) fail(`unresolved walk target "${target}"`);
        targetPoint = found;
        targetKind = "block";
      }
    }

    checkZoneAndDimension(home, skills, targetPoint, "travel");
    const beforePosition = botPosition(home, skills);
    const goal = moveGoalNear(targetPoint, reach);
    if (dry && typeof skills.reachable === "function") {
      const dryOk = await skills.reachable(
        goal,
        true,
        Math.min(timeoutMs, 5000),
      );
      assertActive(ctx);
      if (!dryOk) fail(`no verified dry route to ${targetLabel}`);
    }
    if (typeof skills.go === "function") {
      await skills.go(goal, timeoutMs);
    } else if (typeof home.walk === "function") {
      await home.walk(skills, goal, timeoutMs);
    } else if (typeof skills.walkGoalWithLease === "function") {
      await skills.walkGoalWithLease(goal, () => assertActive(ctx));
    } else {
      fail("no bounded movement method available on Skills or home");
    }
    assertActive(ctx);
    const afterPosition = botPosition(home, skills);
    if (!afterPosition)
      fail("position observation unavailable after walk");

    let verifiedPoint = targetPoint;
    let targetCollected = false;
    if (targetKind === "entity") {
      const still = findNearestDrop(
        home,
        skills,
        undefined,
        Math.min(48, maxRecoveryRadius * 4),
      );
      if (still && (targetEntityId === undefined || still.id === targetEntityId))
        verifiedPoint = still.position;
      else if (
        initialEntityPosition &&
        afterPosition.distanceTo(initialEntityPosition) <= reach + 2.5
      ) {
        verifiedPoint = initialEntityPosition;
        targetCollected = true;
      } else {
        fail("eligible drop disappeared before reaching a verified stand");
      }
    }
    const distancePoint =
      targetKind === "block"
        ? verifiedPoint.offset(0.5, 0.5, 0.5)
        : verifiedPoint;
    const distance = afterPosition.distanceTo(distancePoint);
    const allowance = targetKind === "entity" ? reach + 2 : reach + 2.25;
    if (distance > allowance)
      fail(
        `walk stopped ${round2(distance)} blocks from ${targetLabel} (limit ${round2(allowance)})`,
      );
    const moved =
      beforePosition !== undefined &&
      beforePosition.distanceTo(afterPosition) > 0.01;
    return {
      receipt: "position_verified",
      evidence: {
        operation: "walk",
        target: targetLabel,
        distance: round2(distance),
        reach,
        moved,
        position: [
          round2(afterPosition.x),
          round2(afterPosition.y),
          round2(afterPosition.z),
        ],
      },
    };
  });

  const digHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    const block = itemParam(params, "block");
    const drop = itemParam(params, "drop");
    const itemParamValue = itemParam(params, "item");
    const expected = drop ?? itemParamValue ?? block;
    if (!expected)
      fail("dig requires a block, drop or item parameter");
    const countRaw = numberParam(params, "count", 1) ?? 1;
    if (
      !Number.isInteger(countRaw) ||
      countRaw < 1 ||
      countRaw > 64
    )
      fail('parameter "count" must be an integer between 1 and 64');
    const count = countRaw;
    const exposedOnly = booleanParam(params, "exposedOnly", false);
    const extraNames = [expected, ...(block ? [block] : [])];
    const before = inventory.requireObserve(ctx, [extraNames]);
    rememberObservation(execState, before);
    assertActive(ctx);

    const collectLogWithTimber =
      expected.endsWith("_log") && typeof home.timber === "function";
    let usedTimber = false;
    if (collectLogWithTimber) {
      const loaded = loadHomeState(home);
      if (loaded) {
        const species = expected.slice(0, -4);
        await home.timber!(skills, loaded, species);
        usedTimber = true;
      }
    }
    if (!usedTimber) {
      if (count > 1 && typeof skills.collectMany === "function") {
        await skills.collectMany(expected, count, exposedOnly);
      } else if (typeof skills.collect === "function") {
        if (count > 1 && typeof skills.collectMany !== "function")
          fail("Skills.collectMany unavailable for a multi-item dig");
        await skills.collect(expected, exposedOnly);
      } else if (typeof skills.collectMany === "function") {
        await skills.collectMany(expected, count, exposedOnly);
      } else {
        fail("no verified collection method available on Skills or home");
      }
    }
    assertActive(ctx);
    const after = inventory.requireObserve(ctx, [extraNames]);
    const delta = inventoryDiff(before.counts, after.counts);
    const gained = countOf(delta, expected);
    if (gained < count)
      fail(
        `no verified ${expected} gain from dig (observed ${Math.max(0, gained)}, need ${count})`,
      );
    return {
      receipt: "block_removed",
      evidence: {
        operation: usedTimber ? "timber" : "collect",
        block: block ?? expected,
        item: expected,
        gained,
        changed: changedSummary(delta),
      },
      deltas: { inventory: delta },
    };
  });

  const pickupHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    const item = itemParam(params, "item");
    const rawTarget = tokenParam(params, "target");
    const specificItem =
      item ?? (rawTarget && rawTarget !== "eligible_drops" ? rawTarget : undefined);
    const from = tokenParam(params, "from");
    const confirm = tokenParam(params, "confirm");
    if (confirm !== undefined && confirm !== "inventory_delta")
      fail(`unsupported pickup confirmation "${confirm}"`);
    const extraNames = specificItem ? [specificItem] : [];
    const before = inventory.requireObserve(
      ctx,
      [extraNames, Object.keys(ctx.initialState.inventory ?? {})],
      specificItem
        ? `inventory observation unavailable for ${specificItem}`
        : "inventory observation unavailable for pickup",
    );
    rememberObservation(execState, before);
    assertActive(ctx);

    if (from === "furnace_output") {
      if (!specificItem) fail("furnace_output pickup requires an item");
      const baseline = baselineFor(execState, specificItem, ctx);
      const current = countOf(before.counts, specificItem);
      const priorGain = baseline !== undefined ? current - baseline : 0;
      if (priorGain > 0) {
        return {
          receipt: "inventory_delta",
          evidence: {
            operation: "pickup",
            from: "furnace_output",
            item: specificItem,
            inventory_count: current,
            net_gain: priorGain,
            already_collected: true,
          },
        };
      }
      // Try a real furnace output take when the furnace is observable.
      const site = resolveFurnaceSite(home, skills);
      const bot = getBot(home, skills);
      if (
        site &&
        bot &&
        typeof bot.openFurnace === "function" &&
        typeof bot.blockAt === "function"
      ) {
        let container: unknown;
        try {
          const block = bot.blockAt.call(bot, site, false);
          if (!block) fail("furnace block unavailable");
          container = await bot.openFurnace.call(bot, block);
          const furnace = container as {
            outputItem?: () => { name?: string } | null | undefined;
            takeOutput?: () => Promise<void>;
            close?: () => Promise<void> | void;
          };
          const output = furnace?.outputItem?.();
          if (output && output.name === specificItem) {
            if (typeof furnace.takeOutput !== "function")
              fail("furnace output cannot be collected");
            await furnace.takeOutput();
          }
        } finally {
          if (container && typeof (container as { close?: () => unknown }).close === "function") {
            try {
              await (container as { close: () => Promise<void> | void }).close();
            } catch {
              // Closing a failed menu must not disguise the pickup result.
            }
          }
        }
        assertActive(ctx);
        const after = inventory.requireObserve(ctx, [extraNames]);
        const delta = inventoryDiff(before.counts, after.counts);
        const gained = countOf(delta, specificItem);
        const baselineAfter = baseline;
        const net =
          baselineAfter !== undefined
            ? countOf(after.counts, specificItem) - baselineAfter
            : gained;
        if (gained > 0) {
          return {
            receipt: "inventory_delta",
            evidence: {
              operation: "pickup",
              from: "furnace_output",
              item: specificItem,
              gained,
              changed: changedSummary(delta),
            },
            deltas: { inventory: delta },
          };
        }
        if (net > 0) {
          return {
            receipt: "inventory_delta",
            evidence: {
              operation: "pickup",
              from: "furnace_output",
              item: specificItem,
              inventory_count: countOf(after.counts, specificItem),
              net_gain: net,
              already_collected: true,
            },
          };
        }
        fail(`no verified ${specificItem} collected from furnace_output`);
      }
      fail(`no verified ${specificItem} collected from furnace_output`);
    }

    let center: Vec3 | undefined;
    if (
      finiteNumber(params.x) &&
      finiteNumber(params.y) &&
      finiteNumber(params.z)
    )
      center = new Vec3(params.x, params.y, params.z);
    else if (
      Array.isArray(params.position) &&
      params.position.length === 3 &&
      params.position.every(finiteNumber)
    )
      center = new Vec3(
        params.position[0] as number,
        params.position[1] as number,
        params.position[2] as number,
      );
    else {
      const drop = findNearestDrop(
        home,
        skills,
        specificItem,
        Math.min(24, maxRecoveryRadius * 2),
      );
      if (drop) center = drop.position.clone();
    }
    if (!center) center = botPosition(home, skills);
    let collected = false;
    if (
      center &&
      typeof home.collectDropsNear === "function"
    ) {
      const radius = clamp(
        Math.floor(numberParam(params, "radius", Math.min(6, maxRecoveryRadius)) ?? 6),
        1,
        maxRecoveryRadius,
      );
      checkZoneAndDimension(home, skills, center, "travel");
      const safe = () => {
        if (closed || ctx.signal.aborted) return false;
        if (home.halted === true) return false;
        if (typeof home.ready === "function") {
          try {
            if (!home.ready()) return false;
          } catch {
            return false;
          }
        }
        return true;
      };
      const allowed = (point: Vec3) => {
        const travel = homeZoneBox(skills, "travel");
        return !travel || inside(travel, point);
      };
      await home.collectDropsNear(center, radius, safe, allowed);
      collected = true;
      assertActive(ctx);
    } else if (
      center &&
      typeof skills.go === "function" &&
      typeof findNearestDrop === "function"
    ) {
      const drop = findNearestDrop(
        home,
        skills,
        specificItem,
        Math.min(24, maxRecoveryRadius * 2),
      );
      if (drop) {
        await skills.go(moveGoalNear(drop.position, 1), Math.min(maxWalkMs, 15000));
        collected = true;
        assertActive(ctx);
      }
    }

    const after = inventory.requireObserve(
      ctx,
      [extraNames, Object.keys(ctx.initialState.inventory ?? {})],
      specificItem
        ? `inventory observation unavailable for ${specificItem}`
        : "inventory observation unavailable for pickup",
    );
    const delta = inventoryDiff(before.counts, after.counts);
    const gained = specificItem
      ? countOf(delta, specificItem)
      : positiveDeltaTotal(delta);
    if (gained > 0) {
      return {
        receipt: "inventory_delta",
        evidence: {
          operation: "pickup",
          item: specificItem ?? "eligible_drops",
          gained,
          changed: changedSummary(delta),
        },
        deltas: { inventory: delta },
      };
    }
    const baseline = specificItem
      ? baselineFor(execState, specificItem, ctx)
      : undefined;
    const netGain = specificItem && baseline !== undefined
      ? countOf(after.counts, specificItem) - baseline
      : 0;
    if (netGain > 0) {
      return {
        receipt: "inventory_delta",
        evidence: {
          operation: "pickup",
          item: specificItem!,
          inventory_count: countOf(after.counts, specificItem!),
          net_gain: netGain,
          already_collected: true,
        },
      };
    }
    fail(
      collected
        ? `no verified inventory gain from pickup${specificItem ? ` of ${specificItem}` : ""}`
        : `pickup has no verified collection method or dropped target${specificItem ? ` for ${specificItem}` : ""}`,
    );
  });

  const craftHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    const station = tokenParam(params, "station");
    if (station !== undefined && station !== "crafting_table")
      fail(`unsupported crafting station "${station}"`);
    const recipe =
      itemParam(params, "recipe") ??
      itemParam(params, "output") ??
      itemParam(params, "item") ??
      itemParam(params, "name");
    if (!recipe)
      fail('craft requires a "recipe" output item parameter');
    const input = itemParam(params, "input");
    const count = numberParam(params, "count");
    if (count !== undefined && (!Number.isFinite(count) || count < 0))
      fail('parameter "count" must be a non-negative number');
    if (typeof skills.craft !== "function")
      fail("Skills.craft is unavailable");
    const extraNames = [recipe, ...(input ? [input] : [])];
    const before = inventory.requireObserve(ctx, [extraNames]);
    rememberObservation(execState, before);
    assertActive(ctx);
    await skills.craft(recipe);
    assertActive(ctx);
    const after = inventory.requireObserve(ctx, [extraNames]);
    const delta = inventoryDiff(before.counts, after.counts);
    const gained = countOf(delta, recipe);
    if (gained <= 0)
      fail(
        `no verified ${recipe} increase in inventory after craft (changed: ${changedSummary(delta).join(", ") || "none"})`,
      );
    return {
      receipt: "inventory_delta",
      evidence: {
        operation: "craft",
        recipe,
        station: station ?? "inventory",
        input: input ?? "",
        gained,
        changed: changedSummary(delta),
      },
      deltas: { inventory: delta },
    };
  });

  const smeltHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    const output =
      itemParam(params, "output") ??
      itemParam(params, "item") ??
      itemParam(params, "recipe");
    if (!output)
      fail('smelt requires an "output" item parameter');
    const input = itemParam(params, "input");
    const station = tokenParam(params, "station");
    if (station !== undefined && station !== "furnace")
      fail(`unsupported smelting station "${station}"`);
    if (typeof skills.smelt !== "function")
      fail("Skills.smelt is unavailable");
    const fuel = stringListParam(params, "fuel");
    const extraNames = [
      output,
      ...(input ? [input] : []),
      ...fuel,
    ];
    const before = inventory.requireObserve(ctx, [extraNames]);
    rememberObservation(execState, before);
    assertActive(ctx);
    await skills.smelt(output, input ?? "");
    assertActive(ctx);
    const after = inventory.requireObserve(ctx, [extraNames]);
    const delta = inventoryDiff(before.counts, after.counts);
    const gained = countOf(delta, output);
    if (gained <= 0)
      fail(
        `no verified ${output} increase in inventory after smelt (changed: ${changedSummary(delta).join(", ") || "none"})`,
      );
    return {
      receipt: "furnace_output",
      evidence: {
        operation: "smelt",
        input: input ?? "",
        output,
        gained,
        changed: changedSummary(delta),
      },
      deltas: { inventory: delta },
    };
  });

  const openStationHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const station = itemParam(params, "station", true) ?? "";
    if (station !== "furnace")
      fail(`unsupported station "${station}" (only furnace is wired)`);
    const site = resolveFurnaceSite(home, skills);
    if (!site) fail("furnace site unavailable");
    checkZoneAndDimension(home, skills, site, "travel");
    const blockName = readBlock(home, skills, site);
    if (blockName !== "furnace")
      fail(
        `station block mismatch at ${site.toString()}: expected furnace, got ${blockName ?? "unloaded"}`,
      );
    let menuOpened = false;
    const bot = getBot(home, skills);
    if (
      bot &&
      typeof bot.openFurnace === "function" &&
      typeof bot.blockAt === "function"
    ) {
      let furnace: unknown;
      try {
        const block = bot.blockAt.call(bot, site, false);
        if (!block) fail("furnace block unavailable");
        furnace = await bot.openFurnace.call(bot, block);
        menuOpened = !!furnace;
      } finally {
        if (
          furnace &&
          typeof (furnace as { close?: () => unknown }).close === "function"
        ) {
          try {
            await (furnace as { close: () => Promise<void> | void }).close();
          } catch {
            // The station itself was already observed.
          }
        }
      }
      assertActive(ctx);
    }
    return {
      receipt: "station_open",
      evidence: {
        operation: "open_station",
        station: "furnace",
        block: "furnace",
        menu_opened: menuOpened,
        position: [
          round2(site.x),
          round2(site.y),
          round2(site.z),
        ],
      },
    };
  });

  const stationNames = new Set<StationName>([
    "stonecutter",
    "smithing_table",
    "brewing_stand",
  ]);

  const resolveStationPosition = (
    station: StationName,
    params: SkillParams,
  ): Vec3 => {
    const validatePoint = (point: Vec3): Vec3 => {
      if (!dimensionAllowed(skills, home))
        throw new StationError(
          "invalid_request",
          `${station} station dimension is not authorized`,
          { station },
        );
      const travel = homeZoneBox(skills, "travel");
      if (travel && !inside(travel, point))
        throw new StationError(
          "invalid_request",
          `${station} at ${point.toString()} is outside the authorized travel zone`,
          { station },
        );
      return point;
    };

    const explicit = (() => {
      const stationRaw = params.station;
      if (stationRaw !== undefined) {
        if (typeof stationRaw === "string") {
          const trimmed = stationRaw.trim();
          const coordinates = parseCoordinateString(trimmed);
          if (coordinates) return coordinates;
          if (stationNames.has(trimmed as StationName)) {
            if (trimmed !== station)
              throw new StationError(
                "invalid_request",
                `station parameter "${trimmed}" does not match capability "${station}"`,
                { station },
              );
          } else {
            throw new StationError(
              "invalid_request",
              `station parameter "${trimmed}" is neither coordinates nor a station name`,
              { station },
            );
          }
        } else if (Array.isArray(stationRaw) || typeof stationRaw === "object") {
          return stationPointValue(stationRaw, "station");
        } else {
          throw new StationError(
            "invalid_request",
            "station parameter must be coordinates or the station name",
            { station },
          );
        }
      }
      for (const key of [
        "stationPosition",
        "station_position",
        "stationPos",
        "station_pos",
        "position",
        "coords",
      ]) {
        if (params[key] === undefined) continue;
        const point = stationPointValue(params[key], key);
        if (point) return point;
      }
      const axisGroups = [
        ["stationX", "stationY", "stationZ"],
        ["station_x", "station_y", "station_z"],
        ["x", "y", "z"],
      ] as const;
      for (const axes of axisGroups) {
        const provided = axes.filter((key) => params[key] !== undefined);
        if (provided.length === 0) continue;
        if (
          provided.length !== 3 ||
          !axes.every((key) => finiteNumber(params[key]))
        )
          throw new StationError(
            "invalid_request",
            `station coordinates ${axes.join("/")} must all be finite numbers`,
            { station },
          );
        return new Vec3(
          params[axes[0]] as number,
          params[axes[1]] as number,
          params[axes[2]] as number,
        );
      }
      return undefined;
    })();
    if (explicit) return validatePoint(explicit);

    const configured = options.stationSites;
    let configuredSite: unknown;
    if (typeof configured === "function")
      configuredSite = configured(station, params);
    else if (configured && typeof configured === "object")
      configuredSite = configured[station];
    if (configuredSite !== undefined) {
      const point = stationPointValue(
        configuredSite,
        `stationSites.${station}`,
      );
      if (point) return validatePoint(point);
    }

    const skillsRecord = skills as unknown as Record<string, unknown>;
    const candidates: unknown[] = [];
    if (station === "stonecutter")
      candidates.push(
        skillsRecord.stonecutterSite,
        skillsRecord.stoneCutterSite,
      );
    else if (station === "smithing_table")
      candidates.push(
        skillsRecord.smithingTableSite,
        skillsRecord.smithingSite,
      );
    else
      candidates.push(
        skillsRecord.brewingStandSite,
        skillsRecord.brewingSite,
      );
    for (const map of [skillsRecord.stations, skillsRecord.stationSites])
      if (isRecord(map)) candidates.push(map[station]);
    for (const candidate of candidates) {
      if (candidate === undefined) continue;
      const point = stationPointValue(candidate, `skills.${station}`);
      if (point) return validatePoint(point);
    }

    const found = findNearestBlock(home, skills, [station], 24, {
      zone: "travel",
    });
    if (found) return validatePoint(found);
    throw new StationError(
      "missing_station",
      `no ${station} station position supplied or observed`,
      { station },
    );
  };

  const stationActor = () => {
    const bot = getBot(home, skills);
    if (!bot)
      throw new StationError(
        "invalid_request",
        "station interaction requires a bot object",
      );
    const actor: Record<string, unknown> = {
      b: bot,
      read: (point: Vec3) => readBlock(home, skills, point),
      count: (item: string) => {
        if (typeof skills.count === "function") return skills.count(item);
        const counts = readBotInventory(skills.b) ?? readBotInventory(home.bot);
        return counts?.[item] ?? 0;
      },
    };
    if (typeof skills.approach === "function")
      actor.approach = skills.approach.bind(skills);
    return actor as unknown as Parameters<typeof useStonecutter>[0];
  };

  const stationCallOptions = (
    ctx: SkillStepContext,
    base: Record<string, unknown>,
  ): Record<string, unknown> => {
    const {
      check: configuredCheck,
      signal: configuredSignal,
      lease: configuredLease,
      ...safeBase
    } = base;
    const extraChecks: Array<() => void> = [];
    if (typeof configuredCheck === "function")
      extraChecks.push(configuredCheck as () => void);
    let configuredAbort: AbortSignal | undefined;
    if (
      configuredSignal &&
      typeof configuredSignal === "object" &&
      typeof (configuredSignal as AbortSignal).aborted === "boolean" &&
      typeof (configuredSignal as AbortSignal).addEventListener === "function"
    )
      configuredAbort = configuredSignal as AbortSignal;
    const signal =
      configuredAbort && configuredAbort !== ctx.signal
        ? AbortSignal.any([ctx.signal, configuredAbort])
        : ctx.signal;
    return {
      ...safeBase,
      check: () => {
        if (closed)
          throw new SkillExecutionError("step_failed", "Skill adapter is closed");
        assertActive(ctx);
        for (const check of extraChecks) check();
      },
      signal,
      lease: ctx.lease ?? configuredLease,
    };
  };

  const parseBrewingBottles = (
    params: SkillParams,
  ): { spec: number | string | string[]; count: number } => {
    const raw =
      params.bottles !== undefined
        ? params.bottles
        : params.bottle !== undefined
          ? params.bottle
          : params.count !== undefined
            ? params.count
            : undefined;
    if (raw === undefined)
      throw new StationError(
        "invalid_request",
        'brewing requires "bottles" (bottle count, potion item, or bottle list)',
        { parameter: "bottles" },
      );
    if (typeof raw === "number") {
      if (!Number.isInteger(raw) || raw < 1 || raw > 3)
        throw new StationError(
          "invalid_request",
          'brewing "bottles" count must be an integer from 1 to 3',
          { parameter: "bottles" },
        );
      return { spec: raw, count: raw };
    }
    if (typeof raw === "string") {
      const value = raw.trim();
      if (!value || !ITEM_PATTERN.test(value))
        throw new StationError(
          "invalid_request",
          'brewing "bottles" item must be a potion item id',
          { parameter: "bottles" },
        );
      return { spec: value, count: 1 };
    }
    if (Array.isArray(raw)) {
      if (raw.length < 1 || raw.length > 3)
        throw new StationError(
          "invalid_request",
          'brewing "bottles" list must contain 1 to 3 bottle item ids',
          { parameter: "bottles" },
        );
      const specs: string[] = [];
      for (const entry of raw) {
        if (typeof entry !== "string" || !ITEM_PATTERN.test(entry.trim()))
          throw new StationError(
            "invalid_request",
            'brewing "bottles" list must contain only potion item ids',
            { parameter: "bottles" },
          );
        specs.push(entry.trim());
      }
      return { spec: specs, count: specs.length };
    }
    throw new StationError(
      "invalid_request",
      'brewing "bottles" must be a count, item id, or bottle item list',
      { parameter: "bottles" },
    );
  };

  const stonecutterHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const inputItem = stationItemParam(
      params,
      ["input", "inputItem", "input_item"],
      "stonecutter input",
      true,
    )!;
    const outputItem = stationItemParam(
      params,
      ["output", "outputItem", "output_item"],
      "stonecutter output",
      true,
    )!;
    const count = stationIntegerParam(
      params,
      ["count", "quantity"],
      "stonecutter count",
      1,
      256,
      true,
    )!;
    const paramOptions = parseStationOptionParams(params, {
      recipeIndex: true,
      scan: true,
    });
    const configured = options.stonecutterOptions ?? {};
    const recipeIndex = paramOptions.recipeIndex ?? configured.recipeIndex;
    const selectRecipe =
      paramOptions.recipeIndex === undefined
        ? configured.selectRecipe
        : undefined;
    const station = resolveStationPosition("stonecutter", params);
    const callOptions = stationCallOptions(ctx, {
      ...(options.stationOptions ?? {}),
      ...configured,
      ...paramOptions,
      ...(recipeIndex !== undefined ? { recipeIndex } : {}),
      ...(recipeIndex === undefined && selectRecipe
        ? { selectRecipe }
        : {}),
    }) as StonecutterOptions;
    const receipt = await useStonecutter(
      stationActor(),
      station,
      inputItem,
      outputItem,
      count,
      callOptions,
    );
    assertActive(ctx);
    const validated = validateStationBaseReceipt(
      receipt,
      "stonecutter",
      station,
    );
    const record = validated.record;
    if (record.inputItem !== inputItem || record.outputItem !== outputItem)
      throw new StationError(
        "output_unverified",
        "stonecutter receipt input/output does not match the requested recipe",
        { station: "stonecutter" },
      );
    if (record.requested !== count)
      throw new StationError(
        "output_unverified",
        "stonecutter receipt requested count does not match the step",
        { station: "stonecutter" },
      );
    const producedCount = record.producedCount;
    if (!finiteNumber(producedCount) || producedCount < count)
      throw new StationError(
        "output_unverified",
        `stonecutter receipt reports ${String(producedCount)} produced, need ${count}`,
        { station: "stonecutter" },
      );
    if ((validated.delta[outputItem] ?? 0) < count)
      throw new StationError(
        "output_unverified",
        `stonecutter inventory delta is missing ${outputItem} output`,
        { station: "stonecutter" },
      );
    if (
      (validated.consumed[inputItem] ?? 0) <= 0 ||
      (validated.delta[inputItem] ?? 0) >= 0
    )
      throw new StationError(
        "output_unverified",
        `stonecutter inventory delta is missing consumed ${inputItem}`,
        { station: "stonecutter" },
      );
    if ((validated.produced[outputItem] ?? 0) < count)
      throw new StationError(
        "output_unverified",
        `stonecutter produced receipt is missing ${outputItem}`,
        { station: "stonecutter" },
      );
    return {
      receipt: "stonecutter_output",
      evidence: {
        operation: "stonecutter",
        station: "stonecutter",
        window_type: String(record.windowType),
        input_item: inputItem,
        output_item: outputItem,
        requested: count,
        produced_count: Math.trunc(producedCount),
        runs: finiteNumber(record.runs) ? Math.trunc(record.runs) : 0,
        batch_output: finiteNumber(record.batchOutput)
          ? Math.trunc(record.batchOutput)
          : 0,
        recipe_index: finiteNumber(record.recipeIndex)
          ? Math.trunc(record.recipeIndex)
          : -1,
        position: [
          round2(validated.position[0]),
          round2(validated.position[1]),
          round2(validated.position[2]),
        ],
        changed: changedSummary(validated.delta),
        consumed_items: changedSummary(validated.consumed),
        produced_items: changedSummary(validated.produced),
      },
      deltas: { inventory: validated.delta },
    };
  });

  const smithingHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const template = stationItemParam(
      params,
      ["template", "templateItem", "template_item"],
      "smithing template",
      true,
    )!;
    const base = stationItemParam(
      params,
      ["base", "baseItem", "base_item"],
      "smithing base",
      true,
    )!;
    const addition = stationItemParam(
      params,
      ["addition", "additionItem", "addition_item"],
      "smithing addition",
      true,
    )!;
    const output = stationItemParam(
      params,
      ["output", "outputItem", "output_item"],
      "smithing output",
      true,
    )!;
    const paramOptions = parseStationOptionParams(params);
    const station = resolveStationPosition("smithing_table", params);
    const callOptions = stationCallOptions(ctx, {
      ...(options.stationOptions ?? {}),
      ...(options.smithingOptions ?? {}),
      ...paramOptions,
    }) as SmithingOptions;
    const receipt = await useSmithingTable(
      stationActor(),
      station,
      template,
      base,
      addition,
      output,
      callOptions,
    );
    assertActive(ctx);
    const validated = validateStationBaseReceipt(
      receipt,
      "smithing_table",
      station,
    );
    const record = validated.record;
    if (
      record.template !== template ||
      record.base !== base ||
      record.addition !== addition ||
      record.output !== output
    )
      throw new StationError(
        "output_unverified",
        "smithing receipt fields do not match the requested operation",
        { station: "smithing_table" },
      );
    if (
      (validated.delta[output] ?? 0) <= 0 ||
      (validated.produced[output] ?? 0) <= 0
    )
      throw new StationError(
        "output_unverified",
        `smithing inventory delta is missing ${output} output`,
        { station: "smithing_table" },
      );
    for (const input of [template, base, addition]) {
      if (
        (validated.consumed[input] ?? 0) <= 0 ||
        (validated.delta[input] ?? 0) >= 0
      )
        throw new StationError(
          "output_unverified",
          `smithing inventory delta is missing consumed ${input}`,
          { station: "smithing_table" },
        );
    }
    return {
      receipt: "smithing_output",
      evidence: {
        operation: "smithing",
        station: "smithing_table",
        window_type: String(record.windowType),
        template,
        base,
        addition,
        output,
        position: [
          round2(validated.position[0]),
          round2(validated.position[1]),
          round2(validated.position[2]),
        ],
        changed: changedSummary(validated.delta),
        consumed_items: changedSummary(validated.consumed),
        produced_items: changedSummary(validated.produced),
      },
      deltas: { inventory: validated.delta },
    };
  });

  const brewingHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const ingredient = stationItemParam(
      params,
      ["ingredient", "ingredientItem", "ingredient_item"],
      "brewing ingredient",
      true,
    )!;
    const bottles = parseBrewingBottles(params);
    const output = stationItemParam(
      params,
      ["output", "outputItem", "output_item"],
      "brewing output",
      false,
    );
    const paramOptions = parseStationOptionParams(params, {
      fuelItem: true,
    });
    const station = resolveStationPosition("brewing_stand", params);
    const callOptions = stationCallOptions(ctx, {
      ...(options.stationOptions ?? {}),
      ...(options.brewingOptions ?? {}),
      ...paramOptions,
    }) as BrewingOptions;
    const receipt =
      output !== undefined
        ? await useBrewingStand(
            stationActor(),
            station,
            ingredient,
            bottles.spec,
            output as PotionSpec,
            callOptions,
          )
        : await useBrewingStand(
            stationActor(),
            station,
            ingredient,
            bottles.spec,
            callOptions,
          );
    assertActive(ctx);
    const validated = validateStationBaseReceipt(
      receipt,
      "brewing_stand",
      station,
    );
    const record = validated.record;
    if (
      record.ingredient !== ingredient ||
      record.bottles !== bottles.count
    )
      throw new StationError(
        "output_unverified",
        "brewing receipt ingredient or bottle count mismatch",
        { station: "brewing_stand" },
      );
    const inputBottles = record.inputBottles;
    const outputItems = record.outputItems;
    if (
      !Array.isArray(inputBottles) ||
      inputBottles.length !== bottles.count ||
      !inputBottles.every(
        (entry): entry is string =>
          typeof entry === "string" && ITEM_PATTERN.test(entry),
      )
    )
      throw new StationError(
        "output_unverified",
        "brewing receipt is missing input bottle details",
        { station: "brewing_stand" },
      );
    if (
      !Array.isArray(outputItems) ||
      outputItems.length !== bottles.count ||
      !outputItems.every(
        (entry): entry is string =>
          typeof entry === "string" && ITEM_PATTERN.test(entry),
      )
    )
      throw new StationError(
        "output_unverified",
        "brewing receipt is missing output bottle details",
        { station: "brewing_stand" },
      );
    if (
      (validated.consumed[ingredient] ?? 0) <= 0 ||
      (validated.delta[ingredient] ?? 0) >= 0
    )
      throw new StationError(
        "output_unverified",
        `brewing inventory delta is missing consumed ${ingredient}`,
        { station: "brewing_stand" },
      );
    if (output !== undefined) {
      const expected = expectedPotionOutput(output);
      if (record.outputVerified !== true)
        throw new StationError(
          "output_unverified",
          "brewing receipt did not verify the requested output",
          { station: "brewing_stand" },
        );
      if (
        record.outputItem !== expected.item ||
        !outputItems.every((name) => name === expected.item)
      )
        throw new StationError(
          "output_unverified",
          `brewing output does not match ${expected.item}`,
          { station: "brewing_stand" },
        );
      if (expected.variant && record.variantVerified !== true)
        throw new StationError(
          "output_unverified",
          `brewing receipt did not verify potion variant ${expected.variant}`,
          { station: "brewing_stand" },
        );
      if (!inputBottles.includes(expected.item)) {
        if (
          (validated.delta[expected.item] ?? 0) <= 0 ||
          (validated.produced[expected.item] ?? 0) <= 0
        )
          throw new StationError(
            "output_unverified",
            `brewing inventory delta is missing ${expected.item} output`,
            { station: "brewing_stand" },
          );
      }
    }
    return {
      receipt: "brewing_output",
      evidence: {
        operation: "brewing",
        station: "brewing_stand",
        window_type: String(record.windowType),
        ingredient,
        bottles: bottles.count,
        input_bottles: inputBottles,
        output_items: outputItems,
        output_item:
          typeof record.outputItem === "string" ? record.outputItem : "",
        output_verified: record.outputVerified === true,
        variant_verified: record.variantVerified === true,
        fuel_item:
          typeof record.fuelItem === "string" ? record.fuelItem : "",
        fuel_loaded: record.fuelLoaded === true,
        fuel_consumed: record.fuelConsumed === true,
        position: [
          round2(validated.position[0]),
          round2(validated.position[1]),
          round2(validated.position[2]),
        ],
        changed: changedSummary(validated.delta),
        consumed_items: changedSummary(validated.consumed),
        produced_items: changedSummary(validated.produced),
      },
      deltas: { inventory: validated.delta },
    };
  });

  const placeHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    let item = itemParam(params, "item");
    let expected = itemParam(params, "expected") ?? item;
    let target: Vec3 | undefined;
    let blueprintCell: Cell | undefined;
    const targetName = tokenParam(params, "target");

    const explicitPoint = (() => {
      if (
        finiteNumber(params.x) &&
        finiteNumber(params.y) &&
        finiteNumber(params.z)
      )
        return new Vec3(params.x, params.y, params.z);
      if (
        Array.isArray(params.position) &&
        params.position.length === 3 &&
        params.position.every(finiteNumber)
      )
        return new Vec3(
          params.position[0] as number,
          params.position[1] as number,
          params.position[2] as number,
        );
      return undefined;
    })();

    if (targetName === "blueprint_cell" || params.material !== undefined) {
      blueprintCell =
        execState.blueprintCell ??
        nextBlueprintCell(home, skills);
      if (!blueprintCell) fail("no readable pending blueprint cell available");
      const cellBlock = readBlock(
        home,
        skills,
        pos(blueprintCell.at),
      );
      if (cellBlock !== undefined && !air(cellBlock))
        blueprintCell =
          nextBlueprintCell(home, skills) ?? blueprintCell;
      item = blueprintCell.name;
      expected = blueprintCell.name;
      target = pos(blueprintCell.at);
      execState.blueprintCell = blueprintCell;
    } else if (explicitPoint) {
      target = explicitPoint;
    } else if (item?.endsWith("_bed")) {
      target = resolveBedSite(home, skills);
    } else if (
      item === "crafting_table" ||
      targetName === "crafting_table" ||
      targetName === "workbench"
    ) {
      target = resolveWorkbenchSite(home, skills);
    } else if (item === "furnace" || targetName === "furnace") {
      target = resolveFurnaceSite(home, skills);
    } else if (targetName) {
      target = findNearestBlock(home, skills, [targetName], 16, {
        zone: "build",
      });
    }
    if (!item) fail("place requires an item parameter or blueprint material");
    if (!target) fail(`placement site unavailable for ${item}`);
    if (!expected) expected = item;
    checkZoneAndDimension(home, skills, target, "build");

    const footprintRaw = numberParam(params, "footprint", 1) ?? 1;
    const footprint = Number.isInteger(footprintRaw)
      ? clamp(footprintRaw, 1, 2)
      : 1;
    const beforeBlock = readBlock(home, skills, target);
    if (beforeBlock === undefined)
      fail(`placement target ${target.toString()} is unreadable`);
    if (!air(beforeBlock))
      fail(
        `placement target ${target.toString()} is occupied by ${beforeBlock}`,
      );
    if (typeof skills.place !== "function")
      fail("Skills.place is unavailable");
    const extraNames = [item];
    const before = inventory.requireObserve(ctx, [extraNames]);
    rememberObservation(execState, before);
    const beforeCount = countOf(before.counts, item);
    if (beforeCount <= 0)
      fail(`missing carried ${item} before placement`);
    assertActive(ctx);
    await skills.place(target, item, expected);
    assertActive(ctx);
    const after = inventory.requireObserve(ctx, [extraNames]);
    const delta = inventoryDiff(before.counts, after.counts);
    const afterBlock = readBlock(home, skills, target);
    if (afterBlock !== expected)
      fail(
        `placed block verification failed at ${target.toString()}: expected ${expected}, got ${afterBlock ?? "unloaded"}`,
      );
    if (footprint >= 2) {
      const neighbors = [
        new Vec3(1, 0, 0),
        new Vec3(-1, 0, 0),
        new Vec3(0, 0, 1),
        new Vec3(0, 0, -1),
      ];
      let matches = 1;
      for (const direction of neighbors)
        if (readBlock(home, skills, target.plus(direction)) === expected)
          matches++;
      if (matches < footprint)
        fail(
          `placed footprint incomplete at ${target.toString()} (${matches}/${footprint} ${expected})`,
        );
    }
    const consumed = beforeCount - countOf(after.counts, item);
    if (consumed < 1)
      fail(
        `inventory ${item} count did not decrease after placement (observed delta ${countOf(delta, item)})`,
      );
    execState.lastPlaced = { point: target, item, expected };
    if (blueprintCell) execState.placedCell = blueprintCell;
    return {
      receipt: "block_placed",
      evidence: {
        operation: "place",
        item,
        block: afterBlock,
        consumed,
        position: [
          round2(target.x),
          round2(target.y),
          round2(target.z),
        ],
      },
      deltas: { inventory: delta },
    };
  });

  const inspectHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    const target = tokenParam(params, "target", true) ?? "";
    const check = tokenParam(params, "check");
    const receipt =
      target === "inventory"
        ? "inventory_verified"
        : target === "recovery_state"
          ? "inventory_reconciled"
          : target === "blueprint_cell" &&
              check === "support_and_empty"
            ? "site_verified"
            : "block_verified";

    if (target === "inventory") {
      const item = itemParam(params, "item");
      const observation = inventory.requireObserve(
        ctx,
        [item ? [item] : []],
        "inventory observation unavailable for inspection",
      );
      const evidence: Record<string, SkillParamScalar> = {
        target: "inventory",
        total_items: totalCount(observation.counts),
        distinct_items: Object.keys(observation.counts).length,
      };
      if (item) {
        evidence.item = item;
        evidence.count = countOf(observation.counts, item);
      }
      return { receipt, evidence };
    }

    if (target === "recovery_state") {
      const observation = inventory.requireObserve(
        ctx,
        [Object.keys(ctx.initialState.inventory ?? {})],
        "inventory observation unavailable for recovery reconciliation",
      );
      const baseline = execState.baselineCounts;
      if (baseline) {
        if (execState.baselineComplete) {
          const initialTotal = totalCount(baseline);
          const currentTotal = totalCount(observation.counts);
          if (currentTotal < initialTotal)
            fail(
              `recovery inventory shrank from ${initialTotal} to ${currentTotal}`,
            );
        } else {
          for (const [item, count] of Object.entries(baseline))
            if (countOf(observation.counts, item) < count)
              fail(`recovery lost tracked baseline item ${item}`);
        }
      }
      return {
        receipt,
        evidence: {
          target: "recovery_state",
          inventory_total: totalCount(observation.counts),
          distinct_items: Object.keys(observation.counts).length,
          baseline_total: baseline ? totalCount(baseline) : 0,
        },
      };
    }

    if (target === "blueprint_cell") {
      const cell =
        check === "placed"
          ? execState.placedCell ?? execState.blueprintCell
          : execState.blueprintCell ??
            execState.placedCell ??
            nextBlueprintCell(home, skills);
      if (!cell) fail("blueprint cell unavailable");
      const cellPos = pos(cell.at);
      checkZoneAndDimension(home, skills, cellPos, "build");
      const block = readBlock(home, skills, cellPos);
      if (block === undefined)
        fail(`blueprint cell ${cellPos.toString()} is unreadable`);
      if (check === "support_and_empty") {
        if (!air(block))
          fail(
            `blueprint cell ${cellPos.toString()} is occupied by ${block}`,
          );
        if (!blueprintHasSupport(home, skills, cellPos))
          fail(`blueprint cell ${cellPos.toString()} has no solid support face`);
        execState.blueprintCell = cell;
        return {
          receipt,
          evidence: {
            target: "blueprint_cell",
            check: "support_and_empty",
            block,
            supported: true,
            position: [
              round2(cellPos.x),
              round2(cellPos.y),
              round2(cellPos.z),
            ],
          },
        };
      }
      if (check === "placed" || check === undefined) {
        if (block !== cell.name)
          fail(
            `placed blueprint block mismatch: expected ${cell.name}, got ${block}`,
          );
        return {
          receipt,
          evidence: {
            target: "blueprint_cell",
            check: "placed",
            block,
            position: [
              round2(cellPos.x),
              round2(cellPos.y),
              round2(cellPos.z),
            ],
          },
        };
      }
      fail(`unsupported blueprint inspection check "${check}"`);
    }

    if (!ITEM_PATTERN.test(target))
      fail(`invalid inspection target "${target}"`);
    let point: Vec3 | undefined;
    if (
      finiteNumber(params.x) &&
      finiteNumber(params.y) &&
      finiteNumber(params.z)
    )
      point = new Vec3(params.x, params.y, params.z);
    else if (
      Array.isArray(params.position) &&
      params.position.length === 3 &&
      params.position.every(finiteNumber)
    )
      point = new Vec3(
        params.position[0] as number,
        params.position[1] as number,
        params.position[2] as number,
      );
    else if (
      execState.lastPlaced &&
      (execState.lastPlaced.item === target ||
        execState.lastPlaced.expected === target)
    )
      point = execState.lastPlaced.point;
    else if (target === "crafting_table" || target === "workbench")
      point = resolveWorkbenchSite(home, skills);
    else if (target === "furnace")
      point = resolveFurnaceSite(home, skills);
    else if (target.endsWith("_bed"))
      point = resolveBedSite(home, skills);
    else
      point = findNearestBlock(home, skills, [target], 16, {
        zone: "travel",
      });
    if (!point) fail(`inspection target "${target}" not found`);
    checkZoneAndDimension(home, skills, point, "travel");
    const actual = readBlock(home, skills, point);
    if (actual !== target)
      fail(
        `inspected block mismatch at ${point.toString()}: expected ${target}, got ${actual ?? "unloaded"}`,
      );
    const here = botPosition(home, skills);
    const distance = here
      ? here.distanceTo(point.offset(0.5, 0.5, 0.5))
      : undefined;
    if (distance !== undefined && distance > MAX_INSPECT_REACH)
      fail(
        `inspected block is ${round2(distance)} blocks away (limit ${MAX_INSPECT_REACH})`,
      );
    return {
      receipt,
      evidence: {
        target,
        block: actual,
        verified: true,
        distance: distance === undefined ? 0 : round2(distance),
        position: [
          round2(point.x),
          round2(point.y),
          round2(point.z),
        ],
      },
    };
  });

  const surveyHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    const target = tokenParam(params, "target") ?? "dropped_items";
    if (target !== "dropped_items")
      fail(`unsupported survey target "${target}"`);
    const bot = getBot(home, skills);
    if (!bot) fail("bot unavailable for survey");
    const entities = entityValues(bot);
    if (!entities) fail("entity observation unavailable for survey");
    const origin = botPosition(home, skills);
    const travel = homeZoneBox(skills, "travel");
    const radius = 16;
    const types = new Set<string>();
    let count = 0;
    for (const entity of entities) {
      if (!entity || typeof entity !== "object") continue;
      const record = entity as {
        name?: unknown;
        isValid?: unknown;
        position?: unknown;
      };
      if (record.name !== "item" || record.isValid === false) continue;
      const point = asVec3(record.position);
      if (!point) continue;
      if (travel && !inside(travel, point)) continue;
      if (origin && origin.distanceTo(point) > radius) continue;
      count++;
      const itemName = droppedItemName(entity);
      if (itemName && types.size < 16) types.add(itemName);
    }
    const observation = inventory.observe(ctx, []);
    if (observation) rememberObservation(execState, observation);
    return {
      receipt: "drops_surveyed",
      evidence: {
        target,
        visible_drops: count,
        item_types: [...types].sort(),
        radius,
        scope: paramString(params, "ownership") ?? "authorized",
      },
    };
  });

  const recoverDropsHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    const item = itemParam(params, "item");
    const radiusRaw = numberParam(params, "radius", Math.min(6, maxRecoveryRadius)) ?? 6;
    const radius = clamp(Math.floor(radiusRaw), 1, maxRecoveryRadius);
    if (typeof home.collectDropsNear !== "function")
      fail("home.collectDropsNear is unavailable");
    const extraNames = item ? [item] : [];
    const before = inventory.requireObserve(
      ctx,
      [extraNames, Object.keys(ctx.initialState.inventory ?? {})],
      "inventory observation unavailable for drop recovery",
    );
    rememberObservation(execState, before);
    let center: Vec3 | undefined;
    if (
      finiteNumber(params.x) &&
      finiteNumber(params.y) &&
      finiteNumber(params.z)
    )
      center = new Vec3(params.x, params.y, params.z);
    else if (
      Array.isArray(params.position) &&
      params.position.length === 3 &&
      params.position.every(finiteNumber)
    )
      center = new Vec3(
        params.position[0] as number,
        params.position[1] as number,
        params.position[2] as number,
      );
    else {
      const drop = findNearestDrop(home, skills, item, radius * 2);
      center = drop?.position.clone() ?? botPosition(home, skills);
    }
    if (!center) fail("no drop recovery center available");
    checkZoneAndDimension(home, skills, center, "travel");
    const safe = () => {
      if (closed || ctx.signal.aborted) return false;
      if (home.halted === true) return false;
      if (typeof home.ready === "function") {
        try {
          if (!home.ready()) return false;
        } catch {
          return false;
        }
      }
      return true;
    };
    const allowed = (point: Vec3) => {
      const travel = homeZoneBox(skills, "travel");
      return !travel || inside(travel, point);
    };
    assertActive(ctx);
    await home.collectDropsNear(center, radius, safe, allowed);
    assertActive(ctx);
    const after = inventory.requireObserve(
      ctx,
      [extraNames, Object.keys(ctx.initialState.inventory ?? {})],
      "inventory observation unavailable after drop recovery",
    );
    const delta = inventoryDiff(before.counts, after.counts);
    const gained = item ? countOf(delta, item) : positiveDeltaTotal(delta);
    if (gained <= 0)
      fail(
        item
          ? `no verified ${item} collected by drop recovery`
          : "no verified inventory gain from drop recovery",
      );
    return {
      receipt: "inventory_delta",
      evidence: {
        operation: "recover_drops",
        item: item ?? "eligible_drops",
        gained,
        changed: changedSummary(delta),
      },
      deltas: { inventory: delta },
    };
  });

  const waterPickupHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    const bot = getBot(home, skills);
    if (!bot) fail("bot unavailable for water pickup");
    const item = itemParam(params, "item");
    const radius = clamp(
      Math.floor(numberParam(params, "radius", Math.min(8, maxRecoveryRadius)) ?? 8),
      1,
      Math.max(maxRecoveryRadius, 32),
    );
    const before = inventory.requireObserve(
      ctx,
      [item ? [item] : [], Object.keys(ctx.initialState.inventory ?? {})],
      "inventory observation unavailable before water pickup",
    );
    rememberObservation(execState, before);
    let center: Vec3 | undefined;
    if (
      finiteNumber(params.x) &&
      finiteNumber(params.y) &&
      finiteNumber(params.z)
    )
      center = new Vec3(params.x, params.y, params.z);
    else if (Array.isArray(params.position) && params.position.length === 3) {
      const p = asVec3(params.position);
      if (p) center = p;
    } else if (Array.isArray(params.center) && params.center.length === 3) {
      const p = asVec3(params.center);
      if (p) center = p;
    } else {
      const drop = findNearestDrop(home, skills, item, radius * 2);
      center = drop?.position.clone() ?? botPosition(home, skills);
    }
    if (!center) fail("no water drop recovery center available");
    checkZoneAndDimension(home, skills, center, "travel");
    const travel = homeZoneBox(skills, "travel");
    const allowed = (point: Vec3) => !travel || inside(travel, point);
    const canPlace = (point: Vec3) =>
      allowed(point) && (typeof skills.canChange !== "function" || skills.canChange(point) !== false);
    const base = options.waterOptions ?? {};
    const supervisor =
      skills.supervisor ?? supervisorForBot(bot as Parameters<typeof supervisorForBot>[0]);
    const maxDepth = clamp(
      Math.floor(numberParam(params, "maxDepth", base.maxDepth ?? 4) ?? 4),
      1,
      8,
    );
    const maxDrops = clamp(
      Math.floor(numberParam(params, "maxDrops", base.maxDrops ?? 8) ?? 8),
      1,
      16,
    );
    const allowBridge = booleanParam(
      params,
      "allowBridge",
      base.allowBridge ?? true,
    );
    const allowSwim = booleanParam(
      params,
      "allowSwim",
      base.allowSwim ?? true,
    );
    const allowBoat = booleanParam(
      params,
      "allowBoat",
      base.allowBoat ?? !!base.useBoat,
    );
    const observationFor = () => {
      const extra = [
        ...(item ? [item] : []),
        ...Object.keys(ctx.initialState.inventory ?? {}),
      ];
      const observed = observeInventory(home, skills, ctx, extra);
      return observed?.counts ?? {};
    };
    const removeBlock =
      base.removeBlock ??
      (async (point: Vec3) => {
        const block = (bot as unknown as {
          blockAt?: (p: Vec3, extra?: boolean) => { name?: string } | null;
          dig?: (b: unknown, forceLook?: boolean) => Promise<void>;
        }).blockAt?.(point, false);
        if (!block || !block.name || /^(air|cave_air|water|flowing_water)$/.test(block.name))
          return false;
        const beforeName = block.name;
        await runControlAction(
          bot as Parameters<typeof runControlAction>[0],
          () => (bot as unknown as { dig: (b: unknown, forceLook?: boolean) => Promise<void> }).dig(block, true),
          { cleanup: "dig" },
        );
        return readBlock(home, skills, point) !== beforeName;
      });
    assertActive(ctx);
    const receipt = await withControlLease(
      bot as Parameters<typeof withControlLease>[0],
      supervisor,
      async (lease) =>
        collectWaterDrops(
          {
            b: bot as any,
            ...(skills.z ? { z: skills.z } : {}),
            ...(skills.supervisor ? { supervisor: skills.supervisor } : {}),
            ...(typeof skills.check === "function" ? { check: skills.check } : {}),
            ...(typeof skills.read === "function" ? { read: skills.read } : {}),
            ...(typeof skills.count === "function" ? { count: skills.count } : {}),
            ...(typeof skills.go === "function" ? { go: skills.go } : {}),
            ...(typeof skills.walkGoalWithLease === "function"
              ? { walkGoalWithLease: skills.walkGoalWithLease }
              : {}),
            ...(typeof skills.place === "function" ? { place: skills.place } : {}),
            ...(typeof skills.canChange === "function"
              ? { canChange: skills.canChange }
              : {}),
          },
          center,
          {
            ...base,
            radius,
            maxDrops,
            maxDepth,
            allowBridge,
            allowSwim,
            allowBoat,
            ...(item ? { item } : {}),
            allowed,
            canPlace,
            inventory: base.inventory ?? observationFor,
            removeBlock,
            ...(base.placeBlock
              ? { placeBlock: base.placeBlock }
              : typeof skills.place === "function"
                ? {
                    placeBlock: async (point: Vec3, name: string) => {
                      await skills.place!(point, name);
                      return readBlock(home, skills, point) === name;
                    },
                  }
                : {}),
            check: () => ctx.check(),
            lease: lease ?? ctx.lease,
            signal: ctx.signal,
          },
        ),
      { category: "use", label: "water-pickup", owner: "skills" },
    );
    assertActive(ctx);
    if (receipt.bridgeLeftover.length > 0)
      fail(
        `temporary bridge cleanup unverified (${receipt.bridgeLeftover.length} block(s) left)`,
      );
    const after = inventory.requireObserve(
      ctx,
      [
        ...(item ? [item] : []),
        ...Object.keys(receipt.gained),
        ...Object.keys(ctx.initialState.inventory ?? {}),
      ],
      "inventory observation unavailable after water pickup",
    );
    const delta = inventoryDiff(before.counts, after.counts);
    const gained = item ? countOf(delta, item) : positiveDeltaTotal(delta);
    if (!receipt.collected || gained <= 0) {
      const detail =
        receipt.reason ??
        receipt.outcomes.find((entry) => !entry.collected)?.reason ??
        "no verified inventory gain";
      fail(`water pickup did not collect an item: ${detail}`);
    }
    return {
      receipt: "inventory_delta",
      evidence: {
        operation: "water_pickup",
        strategy: receipt.strategy ?? "unknown",
        gained,
        changed: changedSummary(delta),
        collected: receipt.collectedCount,
        drops_seen: receipt.outcomes.length,
        bridge_placed: receipt.bridgePlaced.length,
        bridge_removed: receipt.bridgeRemoved.length,
        bridge_leftover: receipt.bridgeLeftover.length,
        water_entries: receipt.waterEntries,
        max_depth: receipt.maxDepth,
        elapsed_ms: Math.round(receipt.elapsedMs),
        initial_quantities: Object.entries(receipt.accounting.initial)
          .slice(0, 16)
          .map(([name, count]) => `${name}:${count}`),
        recovered_quantities: Object.entries(receipt.accounting.recovered)
          .slice(0, 16)
          .map(([name, count]) => `${name}:${count}`),
        missing_quantities: Object.entries(receipt.accounting.missing)
          .slice(0, 16)
          .map(([name, count]) => `${name}:${count}`),
        expired_quantities: Object.entries(receipt.accounting.expired)
          .slice(0, 16)
          .map(([name, count]) => `${name}:${count}`),
      },
      deltas: { inventory: delta },
    };
  });

  const fishingHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    const bot = getBot(home, skills);
    if (!bot) fail("bot unavailable for fishing");
    const countRaw = numberParam(params, "count", 1) ?? 1;
    const count = clamp(Math.floor(countRaw), 1, 8);
    const before = inventory.requireObserve(
      ctx,
      [["fishing_rod"], Object.keys(ctx.initialState.inventory ?? {})],
      "inventory observation unavailable before fishing",
    );
    rememberObservation(execState, before);
    const searchRadius = clamp(
      Math.floor(numberParam(params, "searchRadius", 24) ?? 24),
      4,
      48,
    );
    const castTimeoutMs = clamp(
      Math.floor(numberParam(params, "castTimeoutMs", 30000) ?? 30000),
      250,
      120000,
    );
    const timeoutMs = clamp(
      Math.floor(numberParam(params, "timeoutMs", 120000) ?? 120000),
      500,
      300000,
    );
    const receipt = await farmingRun(ctx, bot, "use", "fishing", async (control) => {
      const { control: ctl, safety } = farmingCommon(ctx, false, control);
      return fishBatch(farmingActor(bot, ctl), count, {
        ...ctl,
        ...safety,
        searchRadius,
        castTimeoutMs,
        timeoutMs,
        ...(typeof options.waterOptions?.pollMs === "number"
          ? { pollMs: options.waterOptions.pollMs }
          : {}),
      });
    });
    assertActive(ctx);
    const caughtTotal = Object.values(receipt.caught).reduce((a, b) => a + b, 0);
    if (receipt.casts <= 0 || caughtTotal <= 0)
      fail("fishing produced no verified catch");
    const after = inventory.requireObserve(
      ctx,
      [
        Object.keys(receipt.caught),
        Object.keys(before.counts),
        Object.keys(ctx.initialState.inventory ?? {}),
      ],
      "inventory observation unavailable after fishing",
    );
    const delta = inventoryDiff(before.counts, after.counts);
    const gained = Object.entries(receipt.caught).reduce(
      (sum, [name, qty]) => sum + Math.max(0, Math.min(qty, countOf(delta, name))),
      0,
    );
    if (gained <= 0) fail("fishing catch had no matching inventory delta");
    return {
      receipt: "inventory_delta",
      evidence: {
        operation: "fishing",
        casts: receipt.casts,
        caught_total: caughtTotal,
        caught_items: Object.keys(receipt.caught).filter((n) => (receipt.caught[n] ?? 0) > 0).sort(),
        gained,
        elapsed_ms: Math.round(receipt.elapsedMs),
      },
      deltas: { inventory: delta },
    };
  });

  const breedAnimalsHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    const bot = getBot(home, skills);
    if (!bot) fail("bot unavailable for animal breeding");
    const species = paramString(params, "species");
    const before = inventory.requireObserve(
      ctx,
      [Object.keys(ctx.initialState.inventory ?? {})],
      "inventory observation unavailable before breeding",
    );
    rememberObservation(execState, before);
    const radius = clamp(Math.floor(numberParam(params, "radius", 16) ?? 16), 2, 48);
    const minHealth = clamp(Math.floor(numberParam(params, "minHealth", 8) ?? 8), 1, 20);
    const minFood = clamp(Math.floor(numberParam(params, "minFood", 6) ?? 6), 1, 20);
    const feedTimeoutMs = clamp(
      Math.floor(numberParam(params, "feedTimeoutMs", 8000) ?? 8000),
      250,
      120000,
    );
    const birthTimeoutMs = clamp(
      Math.floor(numberParam(params, "birthTimeoutMs", 12000) ?? 12000),
      250,
      120000,
    );
    const timeoutMs = clamp(
      Math.floor(numberParam(params, "timeoutMs", 60000) ?? 60000),
      500,
      300000,
    );
    const receipt = await farmingRun(ctx, bot, "use", "breed-animals", async (control) => {
      const { control: ctl, safety } = farmingCommon(ctx, false, control);
      return breedAnimals(farmingActor(bot, ctl), {
        ...ctl,
        ...safety,
        ...(species ? { species } : {}),
        radius,
        minHealth,
        minFood,
        feedTimeoutMs,
        birthTimeoutMs,
        timeoutMs,
      });
    });
    assertActive(ctx);
    if (!receipt.verified) fail("animal breeding was not verified");
    const after = inventory.requireObserve(
      ctx,
      [Object.keys(before.counts), Object.keys(ctx.initialState.inventory ?? {})],
      "inventory observation unavailable after breeding",
    );
    const delta = inventoryDiff(before.counts, after.counts);
    const consumedTotal = Object.values(receipt.consumed).reduce((a, b) => a + b, 0);
    if (consumedTotal <= 0) fail("animal breeding consumed no observed food");
    return {
      receipt: "breeding_verified",
      evidence: {
        operation: "breed_animals",
        species: receipt.species,
        food: receipt.food,
        consumed: Object.keys(receipt.consumed)
          .filter((n) => (receipt.consumed[n] ?? 0) > 0)
          .sort(),
        parent_count: receipt.parentIds.length,
        ...(receipt.offspringId !== undefined
          ? { offspring_id: receipt.offspringId }
          : {}),
        evidence: receipt.evidence.slice(0, 8),
        elapsed_ms: Math.round(receipt.elapsedMs),
      },
      deltas: { inventory: delta },
    };
  });

  const shearSheepHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    const bot = getBot(home, skills);
    if (!bot) fail("bot unavailable for shearing");
    const before = inventory.requireObserve(
      ctx,
      [["shears"], Object.keys(ctx.initialState.inventory ?? {})],
      "inventory observation unavailable before shearing",
    );
    rememberObservation(execState, before);
    const radius = clamp(Math.floor(numberParam(params, "radius", 16) ?? 16), 2, 48);
    const minHealth = clamp(Math.floor(numberParam(params, "minHealth", 8) ?? 8), 1, 20);
    const minFood = clamp(Math.floor(numberParam(params, "minFood", 6) ?? 6), 1, 20);
    const timeoutMs = clamp(
      Math.floor(numberParam(params, "timeoutMs", 45000) ?? 45000),
      500,
      300000,
    );
    const receipt = await farmingRun(ctx, bot, "use", "shear-sheep", async (control) => {
      const { control: ctl, safety } = farmingCommon(ctx, false, control);
      return shearSheep(farmingActor(bot, ctl), {
        ...ctl,
        ...safety,
        radius,
        minHealth,
        minFood,
        timeoutMs,
      });
    });
    assertActive(ctx);
    if (!receipt.verified || receipt.sheared <= 0)
      fail("shearing was not verified");
    const after = inventory.requireObserve(
      ctx,
      [
        Object.keys(receipt.wool),
        Object.keys(before.counts),
        Object.keys(ctx.initialState.inventory ?? {}),
      ],
      "inventory observation unavailable after shearing",
    );
    const delta = inventoryDiff(before.counts, after.counts);
    const gained = Object.entries(receipt.wool).reduce(
      (sum, [name, qty]) => sum + Math.max(0, Math.min(qty, countOf(delta, name))),
      0,
    );
    if (gained <= 0) fail("shearing produced no matching wool inventory delta");
    return {
      receipt: "inventory_delta",
      evidence: {
        operation: "shear_sheep",
        ...(receipt.sheepId !== undefined ? { sheep_id: receipt.sheepId } : {}),
        gained,
        wool_items: Object.keys(receipt.wool).filter((n) => (receipt.wool[n] ?? 0) > 0).sort(),
        evidence: receipt.evidence.slice(0, 8),
        elapsed_ms: Math.round(receipt.elapsedMs),
      },
      deltas: { inventory: delta },
    };
  });

  const replantSaplingsHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    const bot = getBot(home, skills);
    if (!bot) fail("bot unavailable for sapling replanting");
    const before = inventory.requireObserve(
      ctx,
      [Object.keys(ctx.initialState.inventory ?? {})],
      "inventory observation unavailable before sapling replanting",
    );
    rememberObservation(execState, before);
    const rawSpecies = params.species;
    const species = Array.isArray(rawSpecies)
      ? rawSpecies.filter((v): v is string => typeof v === "string")
      : typeof rawSpecies === "string"
        ? [rawSpecies]
        : undefined;
    const count = clamp(Math.floor(numberParam(params, "count", 1) ?? 1), 1, 16);
    const reserve = clamp(Math.floor(numberParam(params, "reserve", 1) ?? 1), 0, 16);
    const searchRadius = clamp(
      Math.floor(numberParam(params, "searchRadius", 12) ?? 12),
      2,
      32,
    );
    const timeoutMs = clamp(
      Math.floor(numberParam(params, "timeoutMs", 45000) ?? 45000),
      500,
      300000,
    );
    const receipt = await farmingRun(ctx, bot, "use", "replant-saplings", async (control) => {
      const { control: ctl, safety } = farmingCommon(ctx, true, control);
      return replantSaplings(farmingActor(bot, ctl), {
        ...ctl,
        ...safety,
        ...(species && species.length ? { species } : {}),
        count,
        reserve,
        searchRadius,
        timeoutMs,
      });
    });
    assertActive(ctx);
    if (!receipt.verified || receipt.planted <= 0)
      fail("sapling replanting was not verified");
    for (const planted of receipt.receipts) {
      const at = pos(planted.spot);
      if (readBlock(home, skills, at) !== planted.sapling)
        fail(`sapling block verification failed at ${at.toString()}`);
    }
    const after = inventory.requireObserve(
      ctx,
      [Object.keys(before.counts), Object.keys(ctx.initialState.inventory ?? {})],
      "inventory observation unavailable after sapling replanting",
    );
    const delta = inventoryDiff(before.counts, after.counts);
    const consumedTotal = Object.values(receipt.consumed).reduce((a, b) => a + b, 0);
    const consumedObserved = Object.entries(receipt.consumed).some(
      ([name, qty]) => countOf(delta, name) <= -qty,
    );
    if (consumedTotal <= 0 || !consumedObserved)
      fail("sapling planting had no matching inventory consumption");
    return {
      receipt: "block_placed",
      evidence: {
        operation: "replant_saplings",
        planted: receipt.planted,
        species: Object.keys(receipt.bySpecies).sort(),
        spots: receipt.spots.length,
        consumed_total: consumedTotal,
        elapsed_ms: Math.round(receipt.elapsedMs),
      },
      deltas: { inventory: delta },
    };
  });

  const sweetBerriesHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    const bot = getBot(home, skills);
    if (!bot) fail("bot unavailable for sweet berry work");
    const action = tokenParam(params, "action") ?? "harvest";
    if (action !== "harvest" && action !== "plant")
      fail(`unsupported sweet berry action "${action}"`);
    const before = inventory.requireObserve(
      ctx,
      [["sweet_berries"], Object.keys(ctx.initialState.inventory ?? {})],
      "inventory observation unavailable before sweet berry work",
    );
    rememberObservation(execState, before);
    const radius = clamp(Math.floor(numberParam(params, "radius", 16) ?? 16), 2, 48);
    const timeoutMs = clamp(
      Math.floor(numberParam(params, "timeoutMs", 60000) ?? 60000),
      500,
      300000,
    );
    let spot: Vec3 | undefined;
    if (
      finiteNumber(params.x) &&
      finiteNumber(params.y) &&
      finiteNumber(params.z)
    )
      spot = new Vec3(params.x, params.y, params.z);
    if (action === "plant") {
      const reserve = clamp(Math.floor(numberParam(params, "reserve", 1) ?? 1), 0, 16);
      const searchRadius = clamp(
        Math.floor(numberParam(params, "searchRadius", 12) ?? 12),
        2,
        32,
      );
      const receipt = await farmingRun(ctx, bot, "use", "plant-sweet-berries", async (control) => {
        const { control: ctl, safety } = farmingCommon(ctx, true, control);
        return plantSweetBerries(farmingActor(bot, ctl), {
          ...ctl,
          ...safety,
          ...(spot ? { spot } : {}),
          reserve,
          searchRadius,
          timeoutMs,
        });
      });
      assertActive(ctx);
      if (!receipt.verified || receipt.planted <= 0)
        fail("sweet berry planting was not verified");
      const at = pos(receipt.spot);
      if (readBlock(home, skills, at) !== "sweet_berry_bush")
        fail("sweet berry bush block verification failed");
      const after = inventory.requireObserve(
        ctx,
        [["sweet_berries"], Object.keys(before.counts), Object.keys(ctx.initialState.inventory ?? {})],
        "inventory observation unavailable after sweet berry planting",
      );
      const delta = inventoryDiff(before.counts, after.counts);
      if (countOf(delta, "sweet_berries") >= 0)
        fail("sweet berry planting had no matching inventory consumption");
      return {
        receipt: "block_placed",
        evidence: {
          operation: "plant_sweet_berries",
          planted: receipt.planted,
          spot: [at.x, at.y, at.z],
          elapsed_ms: Math.round(receipt.elapsedMs),
        },
        deltas: { inventory: delta },
      };
    }
    const limit = clamp(Math.floor(numberParam(params, "limit", 4) ?? 4), 1, 16);
    const receipt = await farmingRun(ctx, bot, "dig", "harvest-sweet-berries", async (control) => {
      const { control: ctl, safety } = farmingCommon(ctx, true, control);
      return harvestSweetBerryBush(farmingActor(bot, ctl), {
        ...ctl,
        ...safety,
        radius,
        limit,
        timeoutMs,
      });
    });
    assertActive(ctx);
    if (!receipt.verified || receipt.berries <= 0 || receipt.harvested <= 0)
      fail("sweet berry harvest was not verified");
    const after = inventory.requireObserve(
      ctx,
      [["sweet_berries"], ...Object.keys(before.counts), ...Object.keys(ctx.initialState.inventory ?? {})],
      "inventory observation unavailable after sweet berry harvest",
    );
    const delta = inventoryDiff(before.counts, after.counts);
    const gained = countOf(delta, "sweet_berries");
    if (gained <= 0) fail("sweet berry harvest had no matching inventory delta");
    return {
      receipt: "inventory_delta",
      evidence: {
        operation: "harvest_sweet_berries",
        harvested: receipt.harvested,
        berries: receipt.berries,
        gained,
        bushes: receipt.bushes.length,
        elapsed_ms: Math.round(receipt.elapsedMs),
      },
      deltas: { inventory: delta },
    };
  });

  const stalkCropHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    const bot = getBot(home, skills);
    if (!bot) fail("bot unavailable for stalk crop work");
    const crop = paramString(params, "crop") ?? "sugar_cane";
    if (crop !== "sugar_cane" && crop !== "bamboo")
      fail(`unsupported stalk crop "${crop}"`);
    const action = tokenParam(params, "action") ?? "harvest";
    if (action !== "plant" && action !== "harvest")
      fail(`unsupported stalk action "${action}"`);
    const item = crop;
    const before = inventory.requireObserve(
      ctx,
      [[item], Object.keys(ctx.initialState.inventory ?? {})],
      "inventory observation unavailable before stalk crop work",
    );
    rememberObservation(execState, before);
    const timeoutMs = clamp(
      Math.floor(numberParam(params, "timeoutMs", 90000) ?? 90000),
      500,
      300000,
    );
    if (action === "plant") {
      const count = clamp(Math.floor(numberParam(params, "count", 1) ?? 1), 1, 8);
      const reserve = clamp(Math.floor(numberParam(params, "reserve", 1) ?? 1), 0, 16);
      const searchRadius = clamp(
        Math.floor(numberParam(params, "searchRadius", 12) ?? 12),
        2,
        32,
      );
      let explicitSpot: Vec3 | undefined;
      if (
        finiteNumber(params.x) &&
        finiteNumber(params.y) &&
        finiteNumber(params.z)
      )
        explicitSpot = new Vec3(params.x, params.y, params.z);
      const receipts = await farmingRun(ctx, bot, "use", "plant-stalks", async (control) => {
        const { control: ctl, safety } = farmingCommon(ctx, true, control);
        const actor = farmingActor(bot, ctl);
        const out = [];
        for (let i = 0; i < count; i++) {
          const planted = await plantStalkCrop(actor, crop as "sugar_cane" | "bamboo", {
            ...ctl,
            ...safety,
            ...(explicitSpot && i === 0 ? { spot: explicitSpot } : {}),
            reserve,
            searchRadius,
            timeoutMs,
          });
          out.push(planted);
        }
        return out;
      });
      assertActive(ctx);
      let plantedCount = 0;
      const plantedSpots: number[][] = [];
      for (const receipt of receipts) {
        if (!receipt.verified || receipt.planted <= 0)
          fail("stalk crop planting was not verified");
        const at = pos(receipt.spot);
        if (readBlock(home, skills, at) !== receipt.block)
          fail(`stalk crop block verification failed at ${at.toString()}`);
        const below = readBlock(home, skills, at.offset(0, -1, 0));
        if (!below || !/^(sand|dirt|grass_block|coarse_dirt|mud|red_sand|farmland|podzol|rooted_dirt|moss_block)$/.test(below))
          fail(`stalk crop support verification failed at ${at.toString()}`);
        plantedCount += receipt.planted;
        plantedSpots.push([at.x, at.y, at.z]);
      }
      const after = inventory.requireObserve(
        ctx,
        [[item], ...Object.keys(before.counts), ...Object.keys(ctx.initialState.inventory ?? {})],
        "inventory observation unavailable after stalk crop planting",
      );
      const delta = inventoryDiff(before.counts, after.counts);
      const consumedObserved = receipts.some((r) =>
        Object.entries(r.consumed).some(([name, qty]) => countOf(delta, name) <= -qty),
      );
      if (!consumedObserved) fail("stalk crop planting had no matching inventory consumption");
      return {
        receipt: "block_placed",
        evidence: {
          operation: "plant_stalks",
          crop,
          planted: plantedCount,
          spots: plantedSpots.map((p) => p.join(",")),
          elapsed_ms: receipts.reduce((sum, r) => sum + Math.round(r.elapsedMs), 0),
        },
        deltas: { inventory: delta },
      };
    }
    const radius = clamp(Math.floor(numberParam(params, "radius", 16) ?? 16), 2, 48);
    const limit = clamp(Math.floor(numberParam(params, "limit", 8) ?? 8), 1, 16);
    const replant = booleanParam(params, "replant", true);
    const receipt = await farmingRun(ctx, bot, "dig", "harvest-stalks", async (control) => {
      const { control: ctl, safety } = farmingCommon(ctx, true, control);
      return harvestStalkCrop(farmingActor(bot, ctl), crop as "sugar_cane" | "bamboo", {
        ...ctl,
        ...safety,
        radius,
        limit,
        replant,
        timeoutMs,
      });
    });
    assertActive(ctx);
    if (!receipt.verified || receipt.harvested <= 0 || receipt.gained <= 0)
      fail("stalk crop harvest was not verified");
    const after = inventory.requireObserve(
      ctx,
      [[item], ...Object.keys(before.counts), ...Object.keys(ctx.initialState.inventory ?? {})],
      "inventory observation unavailable after stalk crop harvest",
    );
    const delta = inventoryDiff(before.counts, after.counts);
    const gained = countOf(delta, item);
    if (gained <= 0) fail("stalk crop harvest had no matching inventory delta");
    return {
      receipt: "inventory_delta",
      evidence: {
        operation: "harvest_stalks",
        crop,
        harvested: receipt.harvested,
        gained,
        replanted: receipt.replanted,
        stalks: receipt.stalks.length,
        elapsed_ms: Math.round(receipt.elapsedMs),
      },
      deltas: { inventory: delta },
    };
  });

  const farmPlanHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const bot = getBot(home, skills);
    if (!bot) fail("bot unavailable for farm planning");
    const observation = inventory.observe(ctx, [
      ...Object.keys(ctx.initialState.inventory ?? {}),
    ]);
    if (!observation) fail("inventory observation unavailable for farm planning");
    const stock = observation.counts;
    const tools: Record<string, boolean> = {};
    for (const tool of [
      "wooden_hoe",
      "stone_hoe",
      "iron_hoe",
      "diamond_hoe",
      "netherite_hoe",
      "hoe",
      "bucket",
      "water_bucket",
      "shears",
      "fishing_rod",
      "wooden_axe",
      "stone_axe",
      "iron_axe",
      "diamond_axe",
      "netherite_axe",
      "bow",
    ])
      if ((stock[tool] ?? 0) > 0) tools[tool] = true;
    const version =
      paramString(params, "version") ??
      (typeof (bot as any).version === "string"
        ? (bot as any).version
        : CURRENT_VERSION);
    const buildZone = homeZoneBox(skills, "build");
    const travelZone = homeZoneBox(skills, "travel");
    const registry = (bot as any).registry;
    let waterPositions: Vec3[] = [];
    const waterIds = [
      registry?.blocksByName?.water?.id,
      registry?.blocksByName?.flowing_water?.id,
    ].filter((id): id is number => typeof id === "number");
    if (waterIds.length && typeof (bot as any).findBlocks === "function") {
      try {
        const origin = botPosition(home, skills);
        if (origin) {
          const found = (bot as any).findBlocks({
            matching: waterIds,
            point: origin,
            maxDistance: 24,
            count: 64,
          });
          if (Array.isArray(found)) waterPositions = found as Vec3[];
        }
      } catch {}
    }
    const animals: Record<string, number> = {};
    const entities = entityValues(bot);
    if (entities) {
      for (const raw of entities) {
        const e = raw as { name?: string; isValid?: boolean };
        if (!e || e.isValid === false) continue;
        if (
          e.name &&
          ["cow", "sheep", "pig", "chicken", "rabbit", "goat", "mooshroom", "horse", "donkey", "llama"].includes(
            e.name,
          )
        )
          animals[e.name] = (animals[e.name] ?? 0) + 1;
      }
    }
    let light: number | undefined;
    const posNow = botPosition(home, skills);
    if (posNow) {
      const block = (bot as any).blockAt?.(posNow.offset(0, 1, 0), false);
      if (typeof block?.light === "number") light = block.light;
    }
    const plan = planRenewableFarms({
      version,
      stock,
      tools,
      ...(light !== undefined ? { light } : {}),
      ...(buildZone ? { zone: buildZone } : {}),
      authorized: !!buildZone || !!travelZone,
      safe: (() => {
        if (home.halted === true) return false;
        try {
          return typeof skills.threat === "function" ? !skills.threat() : true;
        } catch {
          return false;
        }
      })(),
      ...(waterPositions.length
        ? {
            water: {
              count: waterPositions.length,
              present: true,
              adjacent: false,
              source: true,
            },
            shore: {
              present: true,
              safe: true,
              authorized: true,
            },
          }
        : {}),
      ...(Object.keys(animals).length ? { animals } : {}),
      ...(registry
        ? {
            registry: {
              ...(registry.itemsByName ? { itemsByName: registry.itemsByName } : {}),
              ...(registry.blocksByName ? { blocksByName: registry.blocksByName } : {}),
            },
          }
        : {}),
    });
    return {
      receipt: "farm_plan_ready",
      evidence: {
        operation: "plan_renewable_farms",
        version: plan.version,
        version_known: plan.versionKnown,
        registry_checked: plan.registryChecked,
        authorized: plan.authorized,
        feasible_count: plan.feasible.length,
        unavailable_count: plan.unavailable.length,
        feasible: plan.feasible.slice(0, 16),
        unavailable: plan.unavailable.slice(0, 16),
        best: plan.best ?? "none",
      },
    };
  });

  const buildStarterStepHandler = wrap(async (params, ctx): Promise<SkillCapabilityResult> => {
    const execState = stateFor(ctx);
    if (typeof home.run !== "function")
      fail("home.run is unavailable for a bounded starter build slice");
    const requested = numberParam(params, "seconds", Math.min(5, maxBuildSeconds)) ?? 5;
    const seconds = clamp(Math.floor(requested), 1, maxBuildSeconds);
    const beforeState = parseProgress(loadHomeState(home));
    const nextCell = nextBlueprintCell(home, skills);
    const beforeInventory = inventory.observe(ctx, [
      ...Object.keys(ctx.initialState.inventory ?? {}),
    ]);
    if (beforeInventory) rememberObservation(execState, beforeInventory);
    assertActive(ctx);

    const runPromise = Promise.resolve().then(() =>
      home.run!(seconds, false),
    );
    // If the executor cancels the step, stop the underlying homestead slice
    // where the real HomesteadBot exposes halt().
    const onAbort = () => {
      if (typeof home.halt === "function") {
        try {
          home.halt();
        } catch {
          // The run promise still settles with its own error.
        }
      }
    };
    if (ctx.signal.aborted) onAbort();
    else ctx.signal.addEventListener("abort", onAbort, { once: true });
    try {
      await runPromise;
    } finally {
      ctx.signal.removeEventListener("abort", onAbort);
    }
    assertActive(ctx);
    const afterState = parseProgress(loadHomeState(home));
    let blockPlaced = false;
    if (nextCell) {
      const block = readBlock(home, skills, pos(nextCell.at));
      blockPlaced = block === nextCell.name;
    }
    const progressIncreased =
      beforeState.blocks !== undefined &&
      afterState.blocks !== undefined &&
      afterState.blocks > beforeState.blocks;
    const finished =
      beforeState.status !== "done" && afterState.status === "done";
    if (!blockPlaced && !progressIncreased && !finished)
      fail(
        `bounded home.run(${seconds}s) produced no verified build progress`,
      );
    const afterInventory = inventory.observe(ctx, [
      ...Object.keys(ctx.initialState.inventory ?? {}),
    ]);
    let delta: Record<string, number> = {};
    if (beforeInventory && afterInventory)
      delta = inventoryDiff(beforeInventory.counts, afterInventory.counts);
    const result: SkillCapabilityResult = {
      receipt: "block_placed",
      evidence: {
        operation: "build_starter_step",
        seconds,
        progress_before: beforeState.raw ?? "unknown",
        progress_after: afterState.raw ?? "unknown",
        block_placed: blockPlaced,
        progress_increased: progressIncreased,
      },
    };
    if (Object.keys(delta).length > 0) result.deltas = { inventory: delta };
    return result;
  });

  const handlers = new Map<string, SkillCapabilityHandler>([
    ["walk", walkHandler],
    ["move", walkHandler],
    ["dig", digHandler],
    ["collect", digHandler],
    ["pickup", pickupHandler],
    ["craft", craftHandler],
    ["smelt", smeltHandler],
    ["furnace", smeltHandler],
    ["open_station", openStationHandler],
    ["stonecutter", stonecutterHandler],
    ["smithing", smithingHandler],
    ["brewing", brewingHandler],
    ["place", placeHandler],
    ["inspect", inspectHandler],
    ["survey", surveyHandler],
    ["recover_drops", recoverDropsHandler],
    ["water_pickup", waterPickupHandler],
    ["fish", fishingHandler],
    ["breed_animals", breedAnimalsHandler],
    ["shear_animals", shearSheepHandler],
    ["replant_saplings", replantSaplingsHandler],
    ["sweet_berries", sweetBerriesHandler],
    ["stalk_crop", stalkCropHandler],
    ["farm_plan", farmPlanHandler],
    ["build_starter_step", buildStarterStepHandler],
  ]);

  const adapter: HomesteadSkillAdapter = {
    id: adapterId,
    get closed() {
      return closed;
    },
    resolve(capabilityId: string): SkillCapabilityHandler | undefined {
      if (closed || typeof capabilityId !== "string") return undefined;
      return handlers.get(capabilityId);
    },
    close(): Promise<void> {
      if (closePromise) return closePromise;
      closed = true;
      handlers.clear();
      executions = new WeakMap();
      closePromise = (async () => {
        if (typeof options.onClose === "function") await options.onClose();
      })();
      return closePromise;
    },
  };
  return adapter;
}

/** Observe the current runner state for a convenience skill execution. */
export function observeHomesteadSkillState(
  home: HomesteadHomeLike,
  skills: HomesteadSkillsLike,
): SkillState {
  const state: SkillState = {};
  const counts =
    readBotInventory(skills.b) ?? readBotInventory(home.bot);
  if (counts !== undefined) state.inventory = counts;
  if (skills.z) {
    const zones = new Set<string>();
    if (skills.z.build) zones.add("build");
    if (skills.z.mine) zones.add("mine");
    if (skills.z.home) zones.add("home");
    if (zones.size > 0) state.zones = [...zones].sort();
  }
  const stations = new Set<string>();
  const workbench = asVec3(skills.workbench);
  if (workbench) {
    const name = readBlock(home, skills, workbench);
    if (name === "crafting_table" || name === undefined)
      stations.add("crafting_table");
  }
  const furnace = asVec3(skills.furnaceSite);
  if (furnace) {
    const name = readBlock(home, skills, furnace);
    if (name === "furnace" || name === undefined) stations.add("furnace");
  }
  const skillsRecord = skills as unknown as Record<string, unknown>;
  const stationDefinitions: Array<{
    station: StationName;
    properties: readonly string[];
    block: string;
  }> = [
    {
      station: "stonecutter",
      properties: ["stonecutterSite", "stoneCutterSite", "stonecutter_site"],
      block: "stonecutter",
    },
    {
      station: "smithing_table",
      properties: ["smithingTableSite", "smithingSite", "smithing_table_site"],
      block: "smithing_table",
    },
    {
      station: "brewing_stand",
      properties: ["brewingStandSite", "brewingSite", "brewing_stand_site"],
      block: "brewing_stand",
    },
  ];
  for (const definition of stationDefinitions) {
    let site: Vec3 | undefined;
    for (const property of definition.properties) {
      const candidate = asVec3(skillsRecord[property]);
      if (candidate) {
        site = candidate;
        break;
      }
    }
    if (!site) {
      for (const map of [skillsRecord.stations, skillsRecord.stationSites])
        if (isRecord(map)) {
          const candidate = asVec3(map[definition.station]);
          if (candidate) {
            site = candidate;
            break;
          }
        }
    }
    if (site) {
      if (readBlock(home, skills, site) === definition.block)
        stations.add(definition.station);
      continue;
    }
    const observed = findNearestBlock(
      home,
      skills,
      [definition.block],
      16,
      { zone: "travel" },
    );
    if (observed) stations.add(definition.station);
  }
  if (stations.size > 0) state.stations = [...stations].sort();
  const bot = getBot(home, skills);
  if (bot) {
    if (finiteNumber(bot.health))
      state.health = clamp(Math.trunc(bot.health), 0, 20);
    if (finiteNumber(bot.food))
      state.food = clamp(Math.trunc(bot.food), 0, 20);
    const time = bot.time as { timeOfDay?: unknown } | undefined;
    if (finiteNumber(time?.timeOfDay))
      state.timeOfDay = ((time.timeOfDay % 24000) + 24000) % 24000;
  }
  return state;
}

/**
 * Convenience runner entry: resolve handlers for a registered skill, execute
 * it, and always close the per-run adapter.
 */
export async function runHomesteadSkill(
  args: RunHomesteadSkillArgs,
): Promise<SkillExecutionOutcome> {
  if (!args || typeof args !== "object")
    throw new TypeError("runHomesteadSkill requires an argument object");
  const { home, skills, skillId } = args;
  const registry = args.registry ?? new SkillRegistry();
  const adapter = createHomesteadSkillAdapter({
    home,
    skills,
    ...(args.adapterOptions ?? {}),
  });
  const state =
    args.state ?? observeHomesteadSkillState(home, skills);
  let capabilityIds: string[] = [];
  try {
    if (registry.has(skillId))
      capabilityIds = requiredCapabilities(registry.describe(skillId));
  } catch {
    capabilityIds = [];
  }
  const handlers = handlersFromAdapter(adapter, capabilityIds);
  let outcome: SkillExecutionOutcome | undefined;
  let thrown: unknown;
  try {
    outcome = await executeSkill(
      registry,
      skillId,
      state,
      handlers,
      args.options ?? {},
    );
  } catch (error) {
    thrown = error;
  }
  try {
    await adapter.close();
  } catch (error) {
    if (outcome) {
      const message = bounded(`adapter close failed: ${errorMessage(error)}`);
      outcome.cleanupErrors = [...(outcome.cleanupErrors ?? []), message];
    } else if (thrown === undefined) {
      thrown = error;
    }
  }
  if (thrown !== undefined) throw thrown;
  return outcome!;
}
