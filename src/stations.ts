/**
 * Bounded, receipt-checked interactions with crafting stations that Mineflayer
 * 4.39.1 does not provide high-level plugins for: stonecutter, smithing table
 * and brewing stand.
 *
 * The module deliberately talks only to the station window and the player's
 * inventory region. It never opens or clicks a chest/container window, and
 * every wait is bounded by an explicit timeout plus the caller's guard/lease
 * checks. Success is reported only after the server-backed window state and
 * the player inventory delta match the requested operation.
 */
import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import type { Vec3 } from "vec3";
import { ControlError } from "./supervisor.ts";

export const STATION_ERROR_CODES = [
  "invalid_request",
  "missing_station",
  "window_unavailable",
  "unsupported_window",
  "missing_ingredient",
  "placement_failed",
  "timeout",
  "output_unverified",
] as const;

export type StationErrorCode = (typeof STATION_ERROR_CODES)[number];

export class StationError extends Error {
  readonly code: StationErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: StationErrorCode,
    message: string,
    details?: Record<string, unknown>,
    options?: { cause?: unknown },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = "StationError";
    this.code = code;
    this.details = details;
  }
}

export type StationName = "stonecutter" | "smithing_table" | "brewing_stand";
export type StationPosition = readonly [number, number, number];

export type StationItem = {
  name?: string;
  count?: number;
  type?: number;
  metadata?: number;
  stackSize?: number;
  nbt?: unknown;
  components?: unknown;
  componentMap?: unknown;
  slot?: number;
};

export type StationWindow = {
  id: number;
  type: string | number;
  slots: (StationItem | null | undefined)[];
  selectedItem?: StationItem | null;
  inventoryStart?: number;
  inventoryEnd?: number;
  hotbarStart?: number;
  craftingResultSlot?: number;
};

export type StationLeaseLike = {
  check?: () => void;
  signal?: AbortSignal;
};

export type StationOptions = {
  /** Caller guard, in addition to a Skills-like object's check(). */
  check?: () => void;
  /** Optional cancellation signal; aborts bounded waits. */
  signal?: AbortSignal;
  /** Optional supervisor lease-like object or check callback. */
  lease?: StationLeaseLike | (() => void);
  /** Overall ceiling for the whole interaction. Per-phase defaults still apply. */
  timeoutMs?: number;
  /** Maximum wait for the station window to open. Default 2500ms. */
  openTimeoutMs?: number;
  /** Maximum wait for one slot/result transition. Default 2500ms. */
  actionTimeoutMs?: number;
  /** Maximum wait for brewing to finish. Default 30000ms (vanilla ~20s). */
  brewTimeoutMs?: number;
  /** Poll interval for bounded waits. Default 50ms. */
  pollMs?: number;
  /** How long to let bottle slots settle after a brew consumes its ingredient. */
  settleMs?: number;
};

export type StonecutterSelectContext = {
  window: StationWindow;
  inputItem: string;
  outputItem: string;
  count: number;
  sendButtonClick: (index: number) => Promise<void>;
};

export type StonecutterOptions = StationOptions & {
  /**
   * Zero-based container button index of the desired stonecutter recipe.
   * When omitted (and no selectRecipe callback is supplied), the station
   * probes bounded container button indices and selects the one whose result
   * slot matches the requested output item.
   */
  recipeIndex?: number;
  /**
   * Optional custom selector. Return a recipe index to send the protocol
   * button click, or use context.sendButtonClick/index and return void.
   */
  selectRecipe?: (
    context: StonecutterSelectContext,
  ) =>
    | number
    | void
    | Promise<number | void>;
  /**
   * Bounded wait for each automatically scanned recipe index to produce a
   * server response. Defaults to min(200ms, actionTimeoutMs).
   */
  scanTimeoutMs?: number;
  /**
   * Highest container button index considered during automatic recipe
   * discovery (inclusive). Default 255 (256 candidate indices).
   */
  scanMaxIndex?: number;
};

export type SmithingOptions = StationOptions;

export type PotionSpec =
  | string
  | {
      item: string;
      variant?: string;
    };

export type BrewingOptions = StationOptions & {
  /** Brewing fuel item. Default blaze_powder. */
  fuelItem?: string;
  /**
   * Optional resolver for potion variants when the protocol exposes only an
   * opaque numeric potion id (26.1 potion_contents.potionId) or an older NBT
   * representation. Return a variant name such as "water", "awkward",
   * "healing", or undefined when it cannot be identified.
   */
  resolvePotionVariant?: (
    item: StationItem,
    info: PotionInfo,
  ) => string | undefined | Promise<string | undefined>;
};

export type PotionInfo = {
  item: string;
  hasPotionContents: boolean;
  rawPotionId?: string | number;
  variant?: string;
  readable: boolean;
  source?: "component" | "nbt" | "resolver" | "registry";
};

export type StationReceiptBase = {
  station: StationName;
  position: StationPosition;
  windowType: string;
  /** Signed item-name changes in the player's inventory region. */
  inventoryDelta: Record<string, number>;
  consumed: Record<string, number>;
  produced: Record<string, number>;
};

export type StonecutterReceipt = StationReceiptBase & {
  station: "stonecutter";
  inputItem: string;
  outputItem: string;
  requested: number;
  runs: number;
  batchOutput: number;
  producedCount: number;
  recipeIndex?: number;
};

export type SmithingReceipt = StationReceiptBase & {
  station: "smithing_table";
  template: string;
  base: string;
  addition: string;
  output: string;
};

export type BrewingReceipt = StationReceiptBase & {
  station: "brewing_stand";
  ingredient: string;
  bottles: number;
  inputBottles: string[];
  outputItems: string[];
  outputItem?: string;
  outputVerified: boolean;
  variantVerified: boolean;
  fuelItem?: string;
  fuelLoaded: boolean;
  fuelConsumed: boolean;
};

export type StationSkillsLike = {
  b?: StationBotLike;
  bot?: StationBotLike;
  check?: () => void;
  approach?: (position: Vec3, reach?: number) => Promise<unknown> | unknown;
  read?: (position: Vec3) => string | undefined;
  count?: (item: string) => number;
};

export type StationBotLike = {
  version?: string;
  currentWindow?: unknown;
  inventory?: unknown;
  entity?: { position?: Vec3 };
  blockAt?: (...args: any[]) => any;
  activateBlock?: (...args: any[]) => any;
  clickWindow?: (...args: any[]) => any;
  closeWindow?: (...args: any[]) => any;
  canSeeBlock?: (...args: any[]) => any;
  _client?: {
    write?: (...args: any[]) => any;
    on?: (...args: any[]) => any;
    removeListener?: (...args: any[]) => any;
    off?: (...args: any[]) => any;
  };
  on?: (...args: any[]) => any;
  removeListener?: (...args: any[]) => any;
  off?: (...args: any[]) => any;
};

export type StationActor = StationSkillsLike | StationBotLike | Bot;

type Layout = {
  slots: number;
  inventoryStart: number;
  inventoryEnd: number;
  hotbarStart: number;
};

const STONECUTTER_LAYOUT: Layout = {
  slots: 38,
  inventoryStart: 2,
  inventoryEnd: 38,
  hotbarStart: 29,
};
const STONECUTTER_INPUT_SLOT = 0;
const STONECUTTER_RESULT_SLOT = 1;

// Modern smithing menus (1.20+) have 4 container slots and 36 inventory slots.
// prismarine-windows 2.10.0 still reports the pre-1.20 shape (3/39/craft 2);
// because slot 3 is the result slot in 26.1, using its metadata unchanged would
// both hide the result slot and reject valid inventory clicks. We validate the
// actual slot array and repair that known metadata bug on the opened window.
const SMITHING_LAYOUT: Layout = {
  slots: 40,
  inventoryStart: 4,
  inventoryEnd: 40,
  hotbarStart: 31,
};
const SMITHING_TEMPLATE_SLOT = 0;
const SMITHING_BASE_SLOT = 1;
const SMITHING_ADDITION_SLOT = 2;
const SMITHING_RESULT_SLOT = 3;

// Vanilla menu order: slots 0-2 are bottles, slot 3 is ingredient, slot 4 is
// fuel, then the player inventory (5..40). This differs from the legacy
// minecraft-data windows.json description (which uses inventory-index order).
const BREWING_LAYOUT: Layout = {
  slots: 41,
  inventoryStart: 5,
  inventoryEnd: 41,
  hotbarStart: 32,
};
const BREWING_BOTTLE_SLOTS = [0, 1, 2] as const;
const BREWING_INGREDIENT_SLOT = 3;
const BREWING_FUEL_SLOT = 4;

const POTION_ITEM_NAMES = new Set([
  "potion",
  "splash_potion",
  "lingering_potion",
]);
const VIRTUAL_POTION_ITEMS: Record<
  string,
  { item: string; variant?: string }
> = {
  water_bottle: { item: "potion", variant: "water" },
  awkward_potion: { item: "potion", variant: "awkward" },
};
// Authoritative 26.1 vanilla potion registry ids from the server distribution's
// `--reports` registries.json (`minecraft:potion`, protocol ids 0..45). The
// protocol sends `potion_contents.potionId` as a registry id and does not sync
// the potion registry to clients, so numeric ids are version-gated here and
// never guessed for unknown versions.
const POTION_VARIANTS_26_1: Readonly<Record<number, string>> = Object.freeze({
  0: "water",
  1: "mundane",
  2: "thick",
  3: "awkward",
  4: "night_vision",
  5: "long_night_vision",
  6: "invisibility",
  7: "long_invisibility",
  8: "leaping",
  9: "long_leaping",
  10: "strong_leaping",
  11: "fire_resistance",
  12: "long_fire_resistance",
  13: "swiftness",
  14: "long_swiftness",
  15: "strong_swiftness",
  16: "slowness",
  17: "long_slowness",
  18: "strong_slowness",
  19: "turtle_master",
  20: "long_turtle_master",
  21: "strong_turtle_master",
  22: "water_breathing",
  23: "long_water_breathing",
  24: "healing",
  25: "strong_healing",
  26: "harming",
  27: "strong_harming",
  28: "poison",
  29: "long_poison",
  30: "strong_poison",
  31: "regeneration",
  32: "long_regeneration",
  33: "strong_regeneration",
  34: "strength",
  35: "long_strength",
  36: "strong_strength",
  37: "weakness",
  38: "long_weakness",
  39: "luck",
  40: "slow_falling",
  41: "long_slow_falling",
  42: "wind_charged",
  43: "weaving",
  44: "oozing",
  45: "infested",
});
const DEFAULT_OPEN_TIMEOUT_MS = 2500;
const DEFAULT_ACTION_TIMEOUT_MS = 2500;
const DEFAULT_BREW_TIMEOUT_MS = 30000;
const DEFAULT_POLL_MS = 50;
const DEFAULT_SETTLE_MS = 300;
const DEFAULT_SCAN_TIMEOUT_MS = 200;
const DEFAULT_SCAN_MAX_INDEX = 255;
const MAX_SCAN_INDEX_LIMIT = 4095;
const SCAN_END_IGNORED_LIMIT = 4;
const SCAN_INITIAL_IGNORED_LIMIT = 16;
const STONECUTTER_RECIPE_CACHE_LIMIT = 256;
const STONECUTTER_RECIPE_CACHE = new Map<string, number>();
const MAX_STONECUTTER_OUTPUT = 256;
const MAX_BREWING_BOTTLES = 3;

type Control = {
  check: () => void;
  signal?: AbortSignal;
};

type ResolvedHost = {
  bot: StationBotLike;
  skills?: StationSkillsLike;
  control: Control;
  approach?: (position: Vec3, reach?: number) => Promise<unknown> | unknown;
  read?: (position: Vec3) => string | undefined;
  count?: (item: string) => number;
  openTimeoutMs: number;
  actionTimeoutMs: number;
  brewTimeoutMs: number;
  pollMs: number;
  settleMs: number;
  overallDeadline?: number;
};

type SessionState = {
  placedSlots: Set<number>;
};

function finiteNonNegative(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : fallback;
}

function finitePositive(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

function abortError(control: Control): Error {
  const reason = control.signal?.reason;
  if (reason instanceof Error) return reason;
  return new StationError(
    "timeout",
    "station interaction aborted" + (reason ? `: ${String(reason)}` : ""),
    { aborted: true },
    { cause: reason },
  );
}

function isControlError(error: unknown): boolean {
  if (error instanceof ControlError) return true;
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && ["conflict", "stale", "closed", "aborted"].includes(code))
      return true;
    return /outside zone or stopped|control conflict|control lease|stopped/i.test(
      error.message,
    );
  }
  return false;
}

function resolveHost(actor: StationActor, options: StationOptions): ResolvedHost {
  if (!actor || typeof actor !== "object")
    throw new StationError("invalid_request", "station actor must be a Bot or Skills-like object");
  const candidate = actor as Record<string, any>;
  const nested =
    candidate.b && typeof candidate.b === "object"
      ? candidate.b
      : candidate.bot &&
          typeof candidate.bot === "object" &&
          candidate.bot !== candidate &&
          !candidate.inventory
        ? candidate.bot
        : undefined;
  const skills = nested ? (candidate as StationSkillsLike) : undefined;
  const bot = (nested ?? candidate) as StationBotLike;
  if (!bot || typeof bot !== "object")
    throw new StationError("invalid_request", "station actor does not expose a bot object");

  const checks: (() => void)[] = [];
  if (skills && typeof skills.check === "function")
    checks.push(() => skills.check!());
  else if (typeof candidate.check === "function")
    checks.push(() => candidate.check());
  if (typeof options.check === "function") checks.push(options.check);
  if (typeof options.lease === "function") checks.push(options.lease);
  else if (options.lease && typeof options.lease.check === "function")
    checks.push(() => (options.lease as StationLeaseLike).check!());

  const signals: AbortSignal[] = [];
  if (options.signal) signals.push(options.signal);
  if (
    options.lease &&
    typeof options.lease === "object" &&
    options.lease.signal
  )
    signals.push(options.lease.signal);
  const signal =
    signals.length === 0
      ? undefined
      : signals.length === 1
        ? signals[0]
        : AbortSignal.any(signals);

  const control: Control = {
    signal,
    check() {
      for (const check of checks) check();
      if (signal?.aborted) throw abortError(control);
    },
  };

  const approach =
    skills?.approach && typeof skills.approach === "function"
      ? skills.approach.bind(skills)
      : candidate !== bot && typeof candidate.approach === "function"
        ? candidate.approach.bind(candidate)
        : undefined;
  const read =
    skills?.read && typeof skills.read === "function"
      ? skills.read.bind(skills)
      : candidate !== bot && typeof candidate.read === "function"
        ? candidate.read.bind(candidate)
        : undefined;
  const count =
    skills?.count && typeof skills.count === "function"
      ? skills.count.bind(skills)
      : candidate !== bot && typeof candidate.count === "function"
        ? candidate.count.bind(candidate)
        : undefined;

  const overall =
    typeof options.timeoutMs === "number" &&
    Number.isFinite(options.timeoutMs) &&
    options.timeoutMs >= 0
      ? Date.now() + options.timeoutMs
      : undefined;

  return {
    bot,
    skills,
    control,
    approach,
    read,
    count,
    openTimeoutMs: finiteNonNegative(
      options.openTimeoutMs,
      DEFAULT_OPEN_TIMEOUT_MS,
    ),
    actionTimeoutMs: finiteNonNegative(
      options.actionTimeoutMs,
      DEFAULT_ACTION_TIMEOUT_MS,
    ),
    brewTimeoutMs: finiteNonNegative(options.brewTimeoutMs, DEFAULT_BREW_TIMEOUT_MS),
    pollMs: finitePositive(options.pollMs, DEFAULT_POLL_MS),
    settleMs: finiteNonNegative(options.settleMs, DEFAULT_SETTLE_MS),
    overallDeadline: overall,
  };
}

async function pause(ms: number, control: Control): Promise<void> {
  if (ms <= 0) return;
  control.check();
  if (control.signal) {
    try {
      await delay(ms, undefined, { signal: control.signal });
    } catch {
      throw abortError(control);
    }
  } else {
    await delay(ms);
  }
  control.check();
}

function phaseDeadline(host: ResolvedHost, phaseMs: number): number {
  const now = Date.now();
  const end = now + phaseMs;
  return host.overallDeadline === undefined
    ? end
    : Math.min(end, host.overallDeadline);
}

async function waitForValue<T>(
  host: ResolvedHost,
  phaseMs: number,
  timeoutCode: StationErrorCode,
  message: string,
  probe: () => T | undefined | null | false,
  details: Record<string, unknown> = {},
): Promise<T> {
  const deadline = phaseDeadline(host, phaseMs);
  for (;;) {
    host.control.check();
    const value = probe();
    if (value) return value;
    const now = Date.now();
    if (now >= deadline)
      throw new StationError(timeoutCode, message, {
        timeoutMs: phaseMs,
        ...details,
      });
    await pause(Math.min(host.pollMs, Math.max(1, deadline - now)), host.control);
  }
}

function positionOf(station: Vec3): StationPosition {
  if (
    !station ||
    typeof station !== "object" ||
    !Number.isFinite((station as { x?: unknown }).x) ||
    !Number.isFinite((station as { y?: unknown }).y) ||
    !Number.isFinite((station as { z?: unknown }).z)
  )
    throw new StationError("invalid_request", "station must be a Vec3 position");
  return [station.x, station.y, station.z];
}

function itemName(item: StationItem | null | undefined): string | undefined {
  return item && typeof item.name === "string" && item.name ? item.name : undefined;
}

function itemCount(item: StationItem | null | undefined): number {
  return item && typeof item.count === "number" && Number.isFinite(item.count)
    ? item.count
    : 0;
}

function potionBaseName(name: string | undefined): boolean {
  return !!name && POTION_ITEM_NAMES.has(name);
}

function itemStackSize(item: StationItem): number {
  if (
    typeof item.stackSize === "number" &&
    Number.isFinite(item.stackSize) &&
    item.stackSize > 0
  )
    return item.stackSize;
  return potionBaseName(item.name) ? 1 : 64;
}

function normalizeComponentsSignature(item: StationItem): string {
  const parts: unknown[] = [];
  const comps = item.components;
  if (Array.isArray(comps)) parts.push(comps);
  else if (comps && typeof comps === "object") parts.push(comps);
  const map = item.componentMap;
  if (map && typeof (map as { forEach?: unknown }).forEach === "function") {
    const entries: [unknown, unknown][] = [];
    (map as { forEach: (cb: (value: unknown, key: unknown) => void) => void }).forEach(
      (value, key) => entries.push([key, value]),
    );
    entries.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    parts.push(entries);
  } else if (map && typeof map === "object") {
    const entries = Object.entries(map as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    parts.push(entries);
  }
  if (item.nbt !== undefined && item.nbt !== null) parts.push(item.nbt);
  try {
    return JSON.stringify(parts);
  } catch {
    return String(parts.length);
  }
}

function sameStackType(a: StationItem, b: StationItem): boolean {
  return (
    a.name === b.name &&
    (a.metadata ?? 0) === (b.metadata ?? 0) &&
    normalizeComponentsSignature(a) === normalizeComponentsSignature(b)
  );
}

function findInventorySource(
  window: StationWindow,
  layout: Layout,
  itemNameWanted: string,
): number | null {
  for (let i = layout.inventoryStart; i < layout.inventoryEnd; i++) {
    const item = window.slots[i];
    if (item && itemName(item) === itemNameWanted && itemCount(item) > 0) return i;
  }
  return null;
}

function findDestinationSlot(
  window: StationWindow,
  layout: Layout,
  item: StationItem,
): number | null {
  const movingCount = Math.max(1, itemCount(item) || 1);
  const maxStack = itemStackSize(item);
  for (let i = layout.inventoryStart; i < layout.inventoryEnd; i++) {
    const existing = window.slots[i];
    if (
      existing &&
      sameStackType(existing, item) &&
      itemCount(existing) + movingCount <= maxStack
    )
      return i;
  }
  for (let i = layout.inventoryStart; i < layout.inventoryEnd; i++) {
    if (!window.slots[i]) return i;
  }
  return null;
}

function inventoryCounts(
  window: StationWindow,
  layout: Layout,
): Record<string, number> {
  const result: Record<string, number> = {};
  for (let i = layout.inventoryStart; i < layout.inventoryEnd; i++) {
    const item = window.slots[i];
    const name = itemName(item);
    const count = itemCount(item);
    if (!name || count <= 0) continue;
    result[name] = (result[name] ?? 0) + count;
  }
  return result;
}

function sortedPositive(input: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of Object.keys(input).sort()) {
    const value = input[key];
    if (Number.isFinite(value) && value > 0) out[key] = value;
  }
  return out;
}

function diffCounts(
  before: Record<string, number>,
  after: Record<string, number>,
): Record<string, number> {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const out: Record<string, number> = {};
  for (const key of [...keys].sort()) {
    const delta = (after[key] ?? 0) - (before[key] ?? 0);
    if (delta !== 0) out[key] = delta;
  }
  return out;
}

function verifyInventoryDelta(
  before: Record<string, number>,
  after: Record<string, number>,
  expected: Record<string, number>,
  station: StationName,
  context: Record<string, unknown> = {},
): Record<string, number> {
  const actual = diffCounts(before, after);
  const cleanExpected: Record<string, number> = {};
  for (const key of Object.keys(expected).sort()) {
    const value = expected[key] ?? 0;
    if (value !== 0) cleanExpected[key] = value;
  }
  const keys = new Set([...Object.keys(actual), ...Object.keys(cleanExpected)]);
  for (const key of keys) {
    if ((actual[key] ?? 0) !== (cleanExpected[key] ?? 0)) {
      throw new StationError(
        "output_unverified",
        `inventory receipt mismatch for ${key}: expected ${cleanExpected[key] ?? 0}, got ${actual[key] ?? 0}`,
        {
          station,
          item: key,
          expected: cleanExpected,
          actual,
          ...context,
        },
      );
    }
  }
  return actual;
}

function readStationName(host: ResolvedHost, station: Vec3): string | undefined {
  try {
    if (host.read) {
      const name = host.read(station);
      if (typeof name === "string") return name;
    }
  } catch {
    // Fall back to bot.blockAt below.
  }
  try {
    const block = host.bot.blockAt?.(station, false);
    return block && typeof block.name === "string" ? block.name : undefined;
  } catch {
    return undefined;
  }
}

function verifyStationBlock(
  host: ResolvedHost,
  station: Vec3,
  expectedName: StationName,
): void {
  const name = readStationName(host, station);
  if (name !== expectedName) {
    throw new StationError(
      "missing_station",
      `${expectedName} not found at ${station.x},${station.y},${station.z}` +
        (name ? ` (found ${name})` : ""),
      {
        station: expectedName,
        expected: expectedName,
        actual: name,
        position: [station.x, station.y, station.z],
      },
    );
  }
}

function knownInventoryCount(host: ResolvedHost, name: string): number | undefined {
  if (host.count) {
    try {
      const value = host.count(name);
      if (typeof value === "number" && Number.isFinite(value)) return value;
    } catch {
      // Fall back to bot.inventory.items below.
    }
  }
  const inventory = host.bot.inventory as
    | { items?: () => StationItem[] }
    | undefined;
  if (inventory && typeof inventory.items === "function") {
    try {
      let total = 0;
      for (const item of inventory.items() ?? []) {
        if (item && itemName(item) === name && itemCount(item) > 0)
          total += itemCount(item);
      }
      return total;
    } catch {
      // Unknown inventory view; the opened window will be checked instead.
    }
  }
  return undefined;
}

function preflightCounts(
  host: ResolvedHost,
  needed: Record<string, number>,
): void {
  for (const [name, need] of Object.entries(needed)) {
    if (need <= 0) continue;
    const have = knownInventoryCount(host, name);
    if (have !== undefined && have < need) {
      throw new StationError(
        "missing_ingredient",
        `missing ${name}: need ${need}, have ${have}`,
        { item: name, need, have },
      );
    }
  }
}

async function approachStation(
  host: ResolvedHost,
  station: Vec3,
  stationName: StationName,
): Promise<void> {
  host.control.check();
  if (host.approach) {
    try {
      await host.approach(station, 3.5);
    } catch (error) {
      try {
        host.control.check();
      } catch (controlError) {
        throw controlError;
      }
      if (isControlError(error)) throw error;
      const detail = error instanceof Error ? error.message : String(error);
      throw new StationError(
        "window_unavailable",
        `cannot safely approach ${stationName}: ${detail}`,
        { station: stationName, position: [station.x, station.y, station.z] },
        { cause: error },
      );
    }
    host.control.check();
    return;
  }
  const pos = host.bot.entity?.position;
  if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z))
    throw new StationError(
      "window_unavailable",
      `cannot verify a safe approach to ${stationName} without an approach method or player position`,
      { station: stationName },
    );
  const eyeX = pos.x;
  const eyeY = pos.y + 1.62;
  const eyeZ = pos.z;
  const dx = eyeX - (station.x + 0.5);
  const dy = eyeY - (station.y + 0.5);
  const dz = eyeZ - (station.z + 0.5);
  const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (distance > 4.8)
    throw new StationError(
      "window_unavailable",
      `${stationName} is out of reach (${distance.toFixed(2)} blocks) and no safe approach is available`,
      { station: stationName, distance },
    );
  const block = host.bot.blockAt?.(station, false);
  if (block && typeof host.bot.canSeeBlock === "function" && !host.bot.canSeeBlock(block))
    throw new StationError(
      "window_unavailable",
      `${stationName} is not visible from the current position`,
      { station: stationName },
    );
}

function validateLayout(
  window: StationWindow,
  station: StationName,
  expectedTypes: readonly string[],
): string {
  if (!window || !Array.isArray(window.slots))
    throw new StationError(
      "unsupported_window",
      `${station} window does not expose a slot array`,
      { station },
    );
  const windowType =
    typeof window.type === "string" ? window.type : String(window.type);
  if (!expectedTypes.includes(windowType))
    throw new StationError(
      "unsupported_window",
      `expected ${expectedTypes.join(" or ")} window, got ${windowType}`,
      { station, expected: expectedTypes, actual: windowType },
    );

  if (station === "smithing_table") {
    if (window.slots.length !== SMITHING_LAYOUT.slots)
      throw new StationError(
        "unsupported_window",
        `unexpected smithing window slot count: ${window.slots.length} (expected ${SMITHING_LAYOUT.slots})`,
        {
          station,
          expectedSlots: SMITHING_LAYOUT.slots,
          actualSlots: window.slots.length,
        },
      );
    // Repair prismarine-windows 2.10.0's legacy descriptor after validating
    // that the actual server slot array has the modern 40-slot shape.
    try {
      window.inventoryStart = SMITHING_LAYOUT.inventoryStart;
      window.inventoryEnd = SMITHING_LAYOUT.inventoryEnd;
      window.hotbarStart = SMITHING_LAYOUT.hotbarStart;
      window.craftingResultSlot = SMITHING_RESULT_SLOT;
    } catch {
      // Frozen/fake windows may not use these descriptors; clickWindow is
      // still used only with explicit slot indices from the validated layout.
    }
    return windowType;
  }

  const layout =
    station === "stonecutter" ? STONECUTTER_LAYOUT : BREWING_LAYOUT;
  if (window.slots.length !== layout.slots)
    throw new StationError(
      "unsupported_window",
      `unexpected ${station} window slot count: ${window.slots.length} (expected ${layout.slots})`,
      {
        station,
        expectedSlots: layout.slots,
        actualSlots: window.slots.length,
      },
    );
  if (
    window.inventoryStart !== undefined &&
    window.inventoryStart !== layout.inventoryStart
  )
    throw new StationError(
      "unsupported_window",
      `unexpected ${station} window inventory start: ${window.inventoryStart} (expected ${layout.inventoryStart})`,
      {
        station,
        expectedInventoryStart: layout.inventoryStart,
        actualInventoryStart: window.inventoryStart,
      },
    );
  if (
    window.inventoryEnd !== undefined &&
    window.inventoryEnd !== layout.inventoryEnd
  )
    throw new StationError(
      "unsupported_window",
      `unexpected ${station} window inventory end: ${window.inventoryEnd} (expected ${layout.inventoryEnd})`,
      {
        station,
        expectedInventoryEnd: layout.inventoryEnd,
        actualInventoryEnd: window.inventoryEnd,
      },
    );
  try {
    if (window.inventoryStart === undefined)
      window.inventoryStart = layout.inventoryStart;
    if (window.inventoryEnd === undefined)
      window.inventoryEnd = layout.inventoryEnd;
    if (window.hotbarStart === undefined) window.hotbarStart = layout.hotbarStart;
  } catch {
    // Ignore descriptor normalization failure; explicit slot constants are used.
  }
  return windowType;
}

async function closeUnexpectedWindow(
  host: ResolvedHost,
  window: StationWindow,
): Promise<void> {
  if (host.bot.currentWindow !== window) return;
  try {
    if (typeof host.bot.closeWindow === "function")
      await host.bot.closeWindow(window);
  } catch {
    // Never mask the typed unsupported_window error.
  }
}

async function openStationWindow(
  host: ResolvedHost,
  station: Vec3,
  stationName: StationName,
  expectedTypes: readonly string[],
): Promise<{ window: StationWindow; windowType: string }> {
  const existing = host.bot.currentWindow as StationWindow | null | undefined;
  if (existing) {
    const existingType =
      typeof existing.type === "string" ? existing.type : String(existing.type);
    throw new StationError(
      "window_unavailable",
      `another window is already open (${existingType}); refusing foreign inventory access`,
      { station: stationName, windowType: existingType },
    );
  }
  const block = host.bot.blockAt?.(station, false);
  if (!block || typeof host.bot.activateBlock !== "function")
    throw new StationError(
      "window_unavailable",
      `bot cannot activate ${stationName} window`,
      { station: stationName },
    );
  host.control.check();
  try {
    await host.bot.activateBlock(block);
  } catch (error) {
    try {
      host.control.check();
    } catch (controlError) {
      throw controlError;
    }
    if (isControlError(error)) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new StationError(
      "window_unavailable",
      `failed to activate ${stationName}: ${detail}`,
      { station: stationName },
      { cause: error },
    );
  }

  let window: StationWindow;
  try {
    window = await waitForValue(
      host,
      host.openTimeoutMs,
      "window_unavailable",
      `${stationName} window did not open within ${host.openTimeoutMs}ms`,
      () => {
        const current = host.bot.currentWindow as StationWindow | null | undefined;
        return current ?? undefined;
      },
      { station: stationName },
    );
  } catch (error) {
    const current = host.bot.currentWindow as StationWindow | null | undefined;
    if (
      current &&
      expectedTypes.includes(
        typeof current.type === "string" ? current.type : String(current.type),
      )
    )
      await closeUnexpectedWindow(host, current);
    if (error instanceof StationError && error.code === "timeout")
      throw new StationError(
        "window_unavailable",
        `${stationName} window did not open within ${host.openTimeoutMs}ms`,
        { station: stationName },
        { cause: error },
      );
    throw error;
  }

  const actualType =
    typeof window.type === "string" ? window.type : String(window.type);
  if (!expectedTypes.includes(actualType)) {
    await closeUnexpectedWindow(host, window);
    throw new StationError(
      "unsupported_window",
      `expected ${expectedTypes.join(" or ")} window, got ${actualType}`,
      { station: stationName, expected: expectedTypes, actual: actualType },
    );
  }
  let windowType: string;
  try {
    windowType = validateLayout(window, stationName, expectedTypes);
    host.control.check();
  } catch (error) {
    await closeUnexpectedWindow(host, window);
    throw error;
  }
  return { window, windowType };
}

async function clickSlot(
  host: ResolvedHost,
  window: StationWindow,
  slot: number,
  button: number,
  mode: number,
  label: string,
): Promise<void> {
  host.control.check();
  if (slot < 0 || slot >= window.slots.length)
    throw new StationError(
      "placement_failed",
      `refusing out-of-range click on slot ${slot} (${label})`,
      { slot, label },
    );
  if (host.bot.currentWindow !== window)
    throw new StationError(
      "window_unavailable",
      `station window is no longer open while ${label}`,
      { slot, label },
    );
  if (typeof host.bot.clickWindow !== "function")
    throw new StationError(
      "unsupported_window",
      "bot.clickWindow is unavailable",
      { slot, label },
    );
  try {
    await host.bot.clickWindow(slot, button, mode);
  } catch (error) {
    try {
      host.control.check();
    } catch (controlError) {
      throw controlError;
    }
    if (error instanceof StationError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new StationError(
      "placement_failed",
      `failed to click slot ${slot} (${label}): ${detail}`,
      { slot, button, mode, label },
      { cause: error },
    );
  }
  host.control.check();
}

async function placeOneInSlot(
  host: ResolvedHost,
  window: StationWindow,
  layout: Layout,
  itemNameWanted: string,
  destSlot: number,
  state: SessionState,
): Promise<void> {
  if (window.slots[destSlot])
    throw new StationError(
      "placement_failed",
      `station slot ${destSlot} is already occupied`,
      { slot: destSlot, expected: itemNameWanted, actual: itemName(window.slots[destSlot]) },
    );
  if (window.selectedItem)
    throw new StationError(
      "placement_failed",
      "cursor is not empty before placing " + itemNameWanted,
      { slot: destSlot },
    );
  const sourceSlot = findInventorySource(window, layout, itemNameWanted);
  if (sourceSlot === null)
    throw new StationError(
      "missing_ingredient",
      `missing ${itemNameWanted} in inventory`,
      { item: itemNameWanted, slot: destSlot },
    );
  const sourceBefore = window.slots[sourceSlot]!;
  const sourceCountBefore = itemCount(sourceBefore);

  await clickSlot(host, window, sourceSlot, 0, 0, `pickup ${itemNameWanted}`);
  await waitForValue(
    host,
    host.actionTimeoutMs,
    "timeout",
    `timed out picking up ${itemNameWanted}`,
    () =>
      window.selectedItem && itemName(window.selectedItem) === itemNameWanted
        ? true
        : undefined,
    { stage: "pickup", item: itemNameWanted, slot: sourceSlot },
  );

  await clickSlot(host, window, destSlot, 1, 0, `place ${itemNameWanted}`);
  await waitForValue(
    host,
    host.actionTimeoutMs,
    "placement_failed",
    `server did not place ${itemNameWanted} in slot ${destSlot}`,
    () =>
      itemName(window.slots[destSlot]) === itemNameWanted &&
      itemCount(window.slots[destSlot]) >= 1
        ? true
        : undefined,
    { stage: "place", item: itemNameWanted, slot: destSlot },
  );

  if (window.selectedItem) {
    await clickSlot(
      host,
      window,
      sourceSlot,
      0,
      0,
      `return leftover ${itemNameWanted}`,
    );
    await waitForValue(
      host,
      host.actionTimeoutMs,
      "placement_failed",
      `server did not return leftover ${itemNameWanted} to inventory`,
      () => (!window.selectedItem ? true : undefined),
      { stage: "return_leftover", item: itemNameWanted, slot: sourceSlot },
    );
  }
  state.placedSlots.add(destSlot);

  const destNow = window.slots[destSlot];
  if (itemName(destNow) !== itemNameWanted)
    throw new StationError(
      "placement_failed",
      `slot ${destSlot} does not contain ${itemNameWanted} after placement`,
      {
        slot: destSlot,
        expected: itemNameWanted,
        actual: itemName(destNow),
      },
    );
  const sourceNow = window.slots[sourceSlot];
  if (
    sourceNow &&
    itemName(sourceNow) === itemNameWanted &&
    itemCount(sourceNow) > sourceCountBefore - 1
  )
    throw new StationError(
      "placement_failed",
      `inventory stack ${sourceSlot} did not decrease when placing ${itemNameWanted}`,
      { slot: sourceSlot, item: itemNameWanted },
    );
}

type MovedItem = {
  sourceSlot: number;
  destSlot: number;
  destBeforeCount: number;
  item: { name: string; count: number };
};

async function moveSlotToInventory(
  host: ResolvedHost,
  window: StationWindow,
  layout: Layout,
  sourceSlot: number,
): Promise<MovedItem> {
  const source = window.slots[sourceSlot];
  const name = itemName(source);
  const count = itemCount(source);
  if (!source || !name || count <= 0)
    throw new StationError(
      "output_unverified",
      `station slot ${sourceSlot} has no item to collect`,
      { slot: sourceSlot },
    );
  if (window.selectedItem)
    throw new StationError(
      "placement_failed",
      `cursor is not empty before collecting ${name}`,
      { slot: sourceSlot },
    );
  const destSlot = findDestinationSlot(window, layout, source);
  if (destSlot === null)
    throw new StationError(
      "placement_failed",
      `no inventory room for ${name} x${count}`,
      { item: name, count },
    );
  const destBefore = window.slots[destSlot];
  const destBeforeCount = itemCount(destBefore);

  await clickSlot(host, window, sourceSlot, 0, 0, `take ${name}`);
  await waitForValue(
    host,
    host.actionTimeoutMs,
    "timeout",
    `timed out taking ${name} from slot ${sourceSlot}`,
    () =>
      window.selectedItem &&
      itemName(window.selectedItem) === name &&
      itemCount(window.selectedItem) === count
        ? true
        : undefined,
    { stage: "take", item: name, slot: sourceSlot },
  );
  await clickSlot(host, window, destSlot, 0, 0, `store ${name}`);
  await waitForValue(
    host,
    host.actionTimeoutMs,
    "placement_failed",
    `server did not store ${name} in inventory slot ${destSlot}`,
    () =>
      !window.selectedItem &&
      itemName(window.slots[destSlot]) === name &&
      itemCount(window.slots[destSlot]) === destBeforeCount + count &&
      !window.slots[sourceSlot]
        ? true
        : undefined,
    { stage: "store", item: name, slot: destSlot },
  );
  return {
    sourceSlot,
    destSlot,
    destBeforeCount,
    item: { name, count },
  };
}

async function recoverSession(
  host: ResolvedHost,
  window: StationWindow,
  layout: Layout,
  state: SessionState,
): Promise<void> {
  try {
    host.control.check();
  } catch {
    // A stopped/stale lease must not issue more clicks.
    return;
  }
  if (host.bot.currentWindow !== window) return;
  if (typeof host.bot.clickWindow !== "function") return;
  const click = async (slot: number, button: number, mode: number) => {
    try {
      await host.bot.clickWindow!(slot, button, mode);
      return true;
    } catch {
      return false;
    }
  };
  if (window.selectedItem) {
    const dest = findDestinationSlot(window, layout, window.selectedItem);
    if (dest === null) return;
    if (!(await click(dest, 0, 0))) return;
    if (window.selectedItem) return;
  }
  for (const slot of [...state.placedSlots].sort((a, b) => a - b)) {
    if (host.bot.currentWindow !== window) break;
    if (window.selectedItem) {
      const dest = findDestinationSlot(window, layout, window.selectedItem);
      if (dest === null) break;
      if (!(await click(dest, 0, 0)) || window.selectedItem) break;
    }
    const item = window.slots[slot];
    if (!item || !itemName(item)) continue;
    const dest = findDestinationSlot(window, layout, item);
    if (dest === null) continue;
    if (!(await click(slot, 0, 0))) break;
    if (!(await click(dest, 0, 0))) {
      // Put a half-moved item back rather than leaving it on the cursor.
      await click(slot, 0, 0);
      break;
    }
  }
}

async function runStationSession<T>(
  host: ResolvedHost,
  window: StationWindow,
  layout: Layout,
  state: SessionState,
  body: () => Promise<T>,
): Promise<T> {
  let succeeded = false;
  let failed = false;
  try {
    const result = await body();
    succeeded = true;
    return result;
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    if (!succeeded) {
      try {
        await recoverSession(host, window, layout, state);
      } catch {
        // Best-effort recovery must not mask the original typed failure.
      }
    }
    if (host.bot.currentWindow === window) {
      try {
        if (typeof host.bot.closeWindow !== "function")
          throw new Error("closeWindow is unavailable");
        await host.bot.closeWindow(window);
      } catch (closeError) {
        if (succeeded && !failed) {
          const detail =
            closeError instanceof Error ? closeError.message : String(closeError);
          throw new StationError(
            "window_unavailable",
            `failed to close station window: ${detail}`,
            { stationWindowType: String(window.type) },
            { cause: closeError },
          );
        }
      }
    }
  }
}

type PropertyTracker = {
  get(property: number): number | undefined;
  clear(property: number): void;
  updates(): number;
  close(): void;
};

function attachProgressTracker(
  bot: StationBotLike,
  windowId: number,
): PropertyTracker {
  const values = new Map<number, number>();
  let updateCount = 0;
  const handler = (packet: unknown) => {
    const p = packet as
      | { windowId?: unknown; property?: unknown; value?: unknown }
      | null
      | undefined;
    if (!p || p.windowId !== windowId) return;
    const property = Number(p.property);
    const value = Number(p.value);
    if (!Number.isInteger(property) || !Number.isFinite(value)) return;
    values.set(property, value);
    updateCount++;
  };
  const emitters: {
    on?: (event: string, listener: (packet: unknown) => void) => unknown;
    removeListener?: (
      event: string,
      listener: (packet: unknown) => void,
    ) => unknown;
    off?: (event: string, listener: (packet: unknown) => void) => unknown;
  }[] = [];
  const client = bot._client;
  if (client && typeof client.on === "function") emitters.push(client);
  if (typeof bot.on === "function" && bot !== (client as unknown))
    emitters.push(bot);
  for (const emitter of emitters) {
    try {
      emitter.on?.("craft_progress_bar", handler);
    } catch {
      // Optional event source; polling still observes window slots.
    }
  }
  return {
    get(property) {
      return values.get(property);
    },
    clear(property) {
      values.delete(property);
    },
    updates() {
      return updateCount;
    },
    close() {
      for (const emitter of emitters) {
        try {
          const remove = emitter.removeListener ?? emitter.off;
          remove?.call(emitter, "craft_progress_bar", handler);
        } catch {
          // Ignore listener cleanup failures.
        }
      }
    },
  };
}

async function sendContainerButton(
  host: ResolvedHost,
  window: StationWindow,
  buttonId: number,
): Promise<void> {
  host.control.check();
  if (!Number.isInteger(buttonId) || buttonId < 0)
    throw new StationError(
      "invalid_request",
      "stonecutter recipe index must be a non-negative integer",
      { recipeIndex: buttonId },
    );
  const client = host.bot._client;
  if (!client || typeof client.write !== "function")
    throw new StationError(
      "unsupported_window",
      "stonecutter recipe selection is unavailable: bot client cannot send the container button packet",
      { reason: "recipe_selection_unavailable" },
    );
  try {
    // 26.1 protocol keeps the historical wire name `enchant_item` for the
    // serverbound container_button_click packet (0x11).
    client.write("enchant_item", {
      windowId: window.id,
      enchantment: buttonId,
    });
  } catch (error) {
    try {
      host.control.check();
    } catch (controlError) {
      throw controlError;
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new StationError(
      "unsupported_window",
      `stonecutter recipe selection packet failed: ${detail}`,
      { reason: "recipe_selection_unavailable", recipeIndex: buttonId },
      { cause: error },
    );
  }
  host.control.check();
}

type StonecutterButtonObservation = {
  responded: boolean;
  closed?: boolean;
  slot?: StationItem | null;
  propertyIndex?: number;
};

function stonecutterResultFingerprint(
  item: StationItem | null | undefined,
): string {
  if (!item) return "";
  return [
    itemName(item) ?? "",
    itemCount(item),
    item.metadata ?? 0,
    normalizeComponentsSignature(item),
  ].join("|");
}

async function observeStonecutterButtonClick(
  host: ResolvedHost,
  window: StationWindow,
  tracker: PropertyTracker,
  buttonIndex: number,
  scanTimeoutMs: number,
): Promise<StonecutterButtonObservation> {
  const beforeFingerprint = stonecutterResultFingerprint(
    window.slots[STONECUTTER_RESULT_SLOT],
  );
  const updatesBefore = tracker.updates();
  tracker.clear(0);
  await sendContainerButton(host, window, buttonIndex);
  const deadline = phaseDeadline(host, scanTimeoutMs);
  const mismatchGraceMs = Math.min(
    scanTimeoutMs,
    Math.max(host.pollMs * 4, 100),
  );
  let acceptedAt: number | undefined;
  let mismatchObservedAt: number | undefined;
  for (;;) {
    host.control.check();
    if (host.bot.currentWindow !== window)
      return { responded: false, closed: true };
    const slot = window.slots[STONECUTTER_RESULT_SLOT];
    const fingerprint = stonecutterResultFingerprint(slot);
    const slotChanged = fingerprint !== beforeFingerprint;
    const progressChanged = tracker.updates() > updatesBefore;
    const propertyIndex = tracker.get(0);
    const matchingProgress =
      progressChanged && propertyIndex === buttonIndex;
    const mismatchingProgress =
      progressChanged &&
      propertyIndex !== undefined &&
      propertyIndex !== buttonIndex;
    const now = Date.now();
    if (slotChanged) {
      if (matchingProgress)
        return { responded: true, slot, propertyIndex };
      if (mismatchingProgress) {
        // A late progress packet from the previous scanned index can land
        // just after the current set_slot. Give the current index's progress
        // packet a short bounded grace period before reporting a mismatch.
        if (mismatchObservedAt === undefined) mismatchObservedAt = now;
        if (now - mismatchObservedAt >= mismatchGraceMs)
          return { responded: true, slot, propertyIndex };
      } else {
        return { responded: true, slot, propertyIndex: undefined };
      }
    } else if (matchingProgress && itemName(slot)) {
      // A server normally sends set_slot before the progress update. Wait
      // one poll after a progress-only acknowledgement in case the slot sync
      // arrives in the same tick.
      if (acceptedAt !== undefined)
        return { responded: true, slot, propertyIndex };
      acceptedAt = now;
    }
    if (now >= deadline) {
      if (matchingProgress)
        return { responded: true, slot, propertyIndex };
      if (
        slotChanged &&
        mismatchingProgress &&
        mismatchObservedAt !== undefined &&
        now - mismatchObservedAt >= mismatchGraceMs
      )
        return { responded: true, slot, propertyIndex };
      return { responded: false };
    }
    await pause(Math.min(host.pollMs, Math.max(1, deadline - now)), host.control);
  }
}

function stonecutterRecipeCacheKey(
  version: unknown,
  inputItem: string,
  outputItem: string,
): string | undefined {
  const normalized = normalizeMinecraftVersion(version);
  if (!normalized) return undefined;
  return `${normalized}\u0000${inputItem}\u0000${outputItem}`;
}

function rememberStonecutterRecipe(key: string, index: number): void {
  if (!STONECUTTER_RECIPE_CACHE.has(key) &&
    STONECUTTER_RECIPE_CACHE.size >= STONECUTTER_RECIPE_CACHE_LIMIT) {
    const oldest = STONECUTTER_RECIPE_CACHE.keys().next();
    if (!oldest.done) STONECUTTER_RECIPE_CACHE.delete(oldest.value);
  }
  STONECUTTER_RECIPE_CACHE.set(key, index);
}

function stonecutterScanClosedError(
  inputItem: string,
  outputItem: string,
  index: number,
): StationError {
  return new StationError(
    "window_unavailable",
    `stonecutter window closed while scanning recipe index ${index}`,
    {
      station: "stonecutter",
      stage: "stonecutter_recipe_scan",
      reason: "window_closed_during_recipe_scan",
      inputItem,
      outputItem,
      index,
    },
  );
}

async function discoverStonecutterRecipe(
  host: ResolvedHost,
  window: StationWindow,
  tracker: PropertyTracker,
  inputItem: string,
  outputItem: string,
  scanTimeoutMs: number,
  scanMaxIndex: number,
): Promise<{ index: number; item: StationItem }> {
  const checkScanDeadline = () => {
    if (
      host.overallDeadline !== undefined &&
      Date.now() >= host.overallDeadline
    )
      throw new StationError(
        "timeout",
        "stonecutter recipe scan exceeded the overall station timeout",
        {
          station: "stonecutter",
          stage: "stonecutter_recipe_scan",
          inputItem,
          outputItem,
        },
      );
  };
  const cacheKey = stonecutterRecipeCacheKey(
    host.bot.version,
    inputItem,
    outputItem,
  );
  if (cacheKey) {
    const cached = STONECUTTER_RECIPE_CACHE.get(cacheKey);
    if (cached !== undefined) {
      host.control.check();
      checkScanDeadline();
      const observation = await observeStonecutterButtonClick(
        host,
        window,
        tracker,
        cached,
        scanTimeoutMs,
      );
      if (observation.closed)
        throw stonecutterScanClosedError(inputItem, outputItem, cached);
      if (observation.responded) {
        const propertyMatches =
          observation.propertyIndex === undefined ||
          observation.propertyIndex === cached;
        if (propertyMatches) {
          const name = itemName(observation.slot);
          if (name === outputItem && itemCount(observation.slot) > 0)
            return { index: cached, item: observation.slot! };
        }
        STONECUTTER_RECIPE_CACHE.delete(cacheKey);
      } else {
        STONECUTTER_RECIPE_CACHE.delete(cacheKey);
        checkScanDeadline();
      }
    }
  }

  let ignoredRun = 0;
  let respondedOnce = false;
  let scanned = 0;
  const observed: string[] = [];
  for (let index = 0; index <= scanMaxIndex; index++) {
    host.control.check();
    checkScanDeadline();
    scanned++;
    const observation = await observeStonecutterButtonClick(
      host,
      window,
      tracker,
      index,
      scanTimeoutMs,
    );
    if (observation.closed)
      throw stonecutterScanClosedError(inputItem, outputItem, index);
    if (!observation.responded) {
      checkScanDeadline();
      ignoredRun++;
      const limit = respondedOnce ? SCAN_END_IGNORED_LIMIT : SCAN_INITIAL_IGNORED_LIMIT;
      if (ignoredRun >= limit) break;
      continue;
    }
    respondedOnce = true;
    ignoredRun = 0;
    if (
      observation.propertyIndex !== undefined &&
      observation.propertyIndex !== index
    )
      throw new StationError(
        "output_unverified",
        `stonecutter selected recipe property is ${observation.propertyIndex}, expected ${index}`,
        {
          station: "stonecutter",
          stage: "stonecutter_recipe_scan",
          inputItem,
          outputItem,
          expectedRecipeIndex: index,
          selectedRecipeIndex: observation.propertyIndex,
        },
      );
    const name = itemName(observation.slot);
    if (name && observed.length < 16 && !observed.includes(name))
      observed.push(name);
    if (name === outputItem && itemCount(observation.slot) > 0) {
      if (cacheKey) rememberStonecutterRecipe(cacheKey, index);
      return { index, item: observation.slot! };
    }
  }
  throw new StationError(
    "output_unverified",
    `stonecutter could not find a recipe producing ${outputItem} from ${inputItem} within ${scanned} scanned indices`,
    {
      station: "stonecutter",
      stage: "stonecutter_recipe_scan",
      reason: "stonecutter_recipe_not_found",
      inputItem,
      outputItem,
      scanMaxIndex,
      scannedCount: scanned,
      observedOutputs: observed.slice(0, 16),
    },
  );
}

function normalizeVariant(value: string): string {
  return value.trim().replace(/^minecraft:/i, "").toLowerCase();
}

function componentEntries(item: StationItem): { type: unknown; data: unknown }[] {
  const out: { type: unknown; data: unknown }[] = [];
  const comps = item.components;
  if (Array.isArray(comps)) {
    for (const entry of comps) {
      if (entry && typeof entry === "object") {
        out.push({
          type: (entry as { type?: unknown }).type,
          data: (entry as { data?: unknown }).data,
        });
      }
    }
  } else if (comps && typeof comps === "object") {
    for (const [type, value] of Object.entries(
      comps as Record<string, unknown>,
    )) {
      const data =
        value && typeof value === "object" && "data" in value
          ? (value as { data?: unknown }).data
          : value;
      out.push({ type, data });
    }
  }
  const map = item.componentMap;
  if (map && typeof (map as { forEach?: unknown }).forEach === "function") {
    (map as { forEach: (cb: (value: unknown, key: unknown) => void) => void }).forEach(
      (value, key) => {
        const data =
          value && typeof value === "object" && "data" in value
            ? (value as { data?: unknown }).data
            : value;
        out.push({ type: key, data });
      },
    );
  } else if (map && typeof map === "object") {
    for (const [type, value] of Object.entries(
      map as Record<string, unknown>,
    )) {
      const data =
        value && typeof value === "object" && "data" in value
          ? (value as { data?: unknown }).data
          : value;
      out.push({ type, data });
    }
  }
  return out;
}

function extractLegacyNbtPotion(nbt: unknown): string | undefined {
  if (!nbt || typeof nbt !== "object") return undefined;
  const obj = nbt as Record<string, any>;
  if (typeof obj.Potion === "string") return obj.Potion;
  if (typeof obj.potion === "string") return obj.potion;
  const potionTag = obj.value?.Potion;
  if (typeof potionTag === "string") return potionTag;
  if (potionTag && typeof potionTag.value === "string") return potionTag.value;
  const compound = obj.value;
  if (compound && typeof compound === "object" && typeof compound.Potion === "string")
    return compound.Potion;
  return undefined;
}

function normalizeMinecraftVersion(version: unknown): string | undefined {
  return typeof version === "string" && version.trim()
    ? version.trim()
    : undefined;
}

/**
 * Inspect the portion of a potion item that Mineflayer exposes. 26.1 uses a
 * `potion_contents` data component whose `potionId` is a numeric registry id;
 * minecraft-data does not include the potion registry, so numeric ids are
 * resolved only when the caller confirms the verified 26.1 version. Otherwise
 * they remain present-but-unreadable instead of being guessed. Older NBT
 * `Potion` strings and string component fixtures are always readable.
 */
export function inspectPotionItem(item: StationItem, version?: string): PotionInfo {
  const name = itemName(item) ?? "";
  const info: PotionInfo = {
    item: name,
    hasPotionContents: false,
    readable: false,
  };
  for (const entry of componentEntries(item)) {
    if (entry.type !== "potion_contents" && entry.type !== 51) continue;
    info.hasPotionContents = true;
    const data = entry.data as any;
    if (typeof data === "string") {
      const variant = normalizeVariant(data);
      if (variant) return { ...info, variant, readable: true, source: "component" };
      continue;
    }
    if (!data || typeof data !== "object") continue;
    const raw =
      data.potionId !== undefined
        ? data.potionId
        : data.potion !== undefined
          ? data.potion
          : data.potionName !== undefined
            ? data.potionName
            : data.id;
    const unwrapped =
      raw && typeof raw === "object" && "value" in raw
        ? (raw as { value?: unknown }).value
        : raw;
    if (typeof unwrapped === "string" && unwrapped.trim()) {
      return {
        ...info,
        rawPotionId: unwrapped,
        variant: normalizeVariant(unwrapped),
        readable: true,
        source: "component",
      };
    }
    if (typeof unwrapped === "number" && Number.isFinite(unwrapped)) {
      info.rawPotionId = unwrapped;
    }
  }
  if (!info.readable) {
    if (
      normalizeMinecraftVersion(version) === "26.1" &&
      typeof info.rawPotionId === "number" &&
      Number.isInteger(info.rawPotionId)
    ) {
      const variant = POTION_VARIANTS_26_1[info.rawPotionId];
      if (variant)
        return { ...info, variant, readable: true, source: "registry" };
    }
    const legacy = extractLegacyNbtPotion(item.nbt);
    if (legacy) {
      const variant = normalizeVariant(legacy);
      if (variant)
        return { ...info, variant, readable: true, source: "nbt" };
    }
  }
  return info;
}

async function identifyPotion(
  item: StationItem,
  options: BrewingOptions,
  version?: string,
): Promise<PotionInfo> {
  const info = inspectPotionItem(item, version);
  const resolver = options.resolvePotionVariant;
  if (typeof resolver !== "function") return info;
  let custom: string | undefined;
  try {
    custom = await resolver(item, info);
  } catch (error) {
    if (isControlError(error)) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    throw new StationError(
      "output_unverified",
      `potion variant resolver failed: ${detail}`,
      { item: itemName(item) },
      { cause: error },
    );
  }
  if (custom !== undefined && custom !== null) {
    if (typeof custom !== "string" || !custom.trim())
      throw new StationError(
        "output_unverified",
        "potion variant resolver returned an invalid value",
        { item: itemName(item), value: String(custom) },
      );
    return {
      ...info,
      variant: normalizeVariant(custom),
      readable: true,
      source: "resolver",
    };
  }
  return info;
}

function resolvePotionSpec(spec: PotionSpec, label: string): {
  item: string;
  variant?: string;
} {
  if (typeof spec === "string") {
    const trimmed = spec.trim();
    if (!trimmed)
      throw new StationError("invalid_request", `${label} item must not be empty`);
    const virtual = VIRTUAL_POTION_ITEMS[trimmed];
    if (virtual) return { ...virtual };
    if (!potionBaseName(trimmed)) {
      if (!/^[a-z0-9_]+$/.test(trimmed))
        throw new StationError(
          "invalid_request",
          `invalid ${label} item name: ${spec}`,
        );
      return { item: trimmed };
    }
    return { item: trimmed };
  }
  if (!spec || typeof spec !== "object" || typeof spec.item !== "string" || !spec.item.trim())
    throw new StationError("invalid_request", `${label} must be an item name or {item, variant}`);
  const base = resolvePotionSpec(spec.item.trim(), label);
  const variant =
    typeof spec.variant === "string" && spec.variant.trim()
      ? normalizeVariant(spec.variant)
      : base.variant;
  return { item: base.item, variant };
}

async function verifyPotionExpectation(
  host: ResolvedHost,
  item: StationItem | null | undefined,
  expected: { item: string; variant?: string },
  options: BrewingOptions,
  phase: "input" | "output",
): Promise<{ variant?: string; variantVerified: boolean }> {
  host.control.check();
  const actualName = itemName(item);
  if (!item || actualName !== expected.item)
    throw new StationError(
      "output_unverified",
      `expected ${phase} potion item ${expected.item}, got ${actualName ?? "empty"}`,
      {
        phase,
        expectedItem: expected.item,
        actualItem: actualName,
        expectedVariant: expected.variant,
      },
    );
  if (!expected.variant)
    return { variant: undefined, variantVerified: false };
  const info = await identifyPotion(
    item,
    options,
    normalizeMinecraftVersion(host.bot.version),
  );
  host.control.check();
  if (!info.readable || !info.variant) {
    throw new StationError(
      "output_unverified",
      `cannot verify ${phase} potion variant "${expected.variant}" from ${actualName}: ` +
        (info.hasPotionContents
          ? "potion_contents exposes an opaque or unsupported representation" +
            (info.rawPotionId !== undefined ? ` (potionId=${String(info.rawPotionId)})` : "")
          : "no identifiable potion component or NBT"),
      {
        phase,
        item: actualName,
        expectedVariant: expected.variant,
        hasPotionContents: info.hasPotionContents,
        rawPotionId: info.rawPotionId,
        reason: "potion_variant_unverified",
      },
    );
  }
  if (normalizeVariant(info.variant) !== normalizeVariant(expected.variant))
    throw new StationError(
      "output_unverified",
      `expected ${phase} potion variant "${expected.variant}", got "${info.variant}"`,
      {
        phase,
        item: actualName,
        expectedVariant: expected.variant,
        actualVariant: info.variant,
      },
    );
  return { variant: info.variant, variantVerified: true };
}

/**
 * prismarine-windows' local right-click prediction drops item components and
 * only copies type/count/meta/NBT, so a potion placed into a slot can look
 * component-less until the server's set_slot/window_items resync arrives.
 * Retry verification within the bounded action timeout instead of trusting
 * that temporary client prediction.
 */
async function waitForPotionInSlot(
  host: ResolvedHost,
  window: StationWindow,
  slot: number,
  expected: { item: string; variant?: string },
  options: BrewingOptions,
  phase: "input" | "output",
): Promise<{ variant?: string; variantVerified: boolean }> {
  const deadline = phaseDeadline(host, host.actionTimeoutMs);
  let lastError: StationError | undefined;
  for (;;) {
    host.control.check();
    try {
      return await verifyPotionExpectation(
        host,
        window.slots[slot],
        expected,
        options,
        phase,
      );
    } catch (error) {
      if (!(error instanceof StationError) || error.code !== "output_unverified")
        throw error;
      lastError = error;
      const details = error.details ?? {};
      // A readable wrong variant is not a transient client-prediction issue.
      if (typeof details.actualVariant === "string") throw error;
      const now = Date.now();
      if (now >= deadline) throw lastError;
      await pause(
        Math.min(host.pollMs, Math.max(1, deadline - now)),
        host.control,
      );
    }
  }
}

function validateStonecutterArgs(
  inputItem: string,
  outputItem: string,
  count: number,
): void {
  if (typeof inputItem !== "string" || !inputItem.trim())
    throw new StationError("invalid_request", "stonecutter inputItem must not be empty");
  if (typeof outputItem !== "string" || !outputItem.trim())
    throw new StationError("invalid_request", "stonecutter outputItem must not be empty");
  if (
    typeof count !== "number" ||
    !Number.isInteger(count) ||
    count <= 0 ||
    count > MAX_STONECUTTER_OUTPUT
  )
    throw new StationError(
      "invalid_request",
      `stonecutter count must be an integer from 1 to ${MAX_STONECUTTER_OUTPUT}`,
      { count },
    );
}

/**
 * Execute a stonecutter recipe. `count` is the requested number of output
 * items; each cut consumes one input block and yields the amount observed in
 * the result slot, so the function performs ceil(count / batchOutput) cuts.
 */
export async function useStonecutter(
  actor: StationActor,
  station: Vec3,
  inputItem: string,
  outputItem: string,
  count: number,
  options: StonecutterOptions = {},
): Promise<StonecutterReceipt> {
  validateStonecutterArgs(inputItem, outputItem, count);
  const position = positionOf(station);
  const host = resolveHost(actor, options);
  verifyStationBlock(host, station, "stonecutter");
  preflightCounts(host, { [inputItem]: 1 });

  if (options.recipeIndex !== undefined) {
    if (!Number.isInteger(options.recipeIndex) || options.recipeIndex < 0)
      throw new StationError(
        "invalid_request",
        "stonecutter recipeIndex must be a non-negative integer",
        { recipeIndex: options.recipeIndex },
      );
  }
  const scanTimeoutMs = finiteNonNegative(
    options.scanTimeoutMs,
    Math.min(DEFAULT_SCAN_TIMEOUT_MS, host.actionTimeoutMs),
  );
  let scanMaxIndex = DEFAULT_SCAN_MAX_INDEX;
  if (options.scanMaxIndex !== undefined) {
    if (
      !Number.isInteger(options.scanMaxIndex) ||
      options.scanMaxIndex < 0 ||
      options.scanMaxIndex > MAX_SCAN_INDEX_LIMIT
    )
      throw new StationError(
        "invalid_request",
        `stonecutter scanMaxIndex must be an integer from 0 to ${MAX_SCAN_INDEX_LIMIT}`,
        { scanMaxIndex: options.scanMaxIndex },
      );
    scanMaxIndex = options.scanMaxIndex;
  }
  if (
    typeof options.selectRecipe !== "function" &&
    typeof host.bot._client?.write !== "function"
  )
    throw new StationError(
      "unsupported_window",
      "stonecutter recipe selection is unavailable: bot client cannot send the container button packet",
      { station: "stonecutter", reason: "recipe_selection_unavailable" },
    );

  await approachStation(host, station, "stonecutter");
  verifyStationBlock(host, station, "stonecutter");
  const { window, windowType } = await openStationWindow(
    host,
    station,
    "stonecutter",
    ["minecraft:stonecutter"],
  );
  const state: SessionState = { placedSlots: new Set() };
  const tracker = attachProgressTracker(host.bot, window.id);

  try {
    return await runStationSession(
      host,
      window,
      STONECUTTER_LAYOUT,
      state,
      async () => {
        const before = inventoryCounts(window, STONECUTTER_LAYOUT);
        let produced = 0;
        let runs = 0;
        let batchOutput: number | undefined;
        let lastRecipeIndex: number | undefined;

        while (produced < count) {
          if (runs >= MAX_STONECUTTER_OUTPUT)
            throw new StationError(
              "output_unverified",
              `stonecutter exceeded ${MAX_STONECUTTER_OUTPUT} cuts`,
              { runs, requested: count },
            );
          await placeOneInSlot(
            host,
            window,
            STONECUTTER_LAYOUT,
            inputItem,
            STONECUTTER_INPUT_SLOT,
            state,
          );

          let requestedIndex: number | undefined;
          let selectionAlreadyObserved = false;
          if (typeof options.selectRecipe === "function") {
            const selectorReturned = await options.selectRecipe({
              window,
              inputItem,
              outputItem,
              count,
              sendButtonClick: async (index) => {
                tracker.clear(0);
                await sendContainerButton(host, window, index);
                lastRecipeIndex = index;
              },
            });
            host.control.check();
            if (typeof selectorReturned === "number")
              requestedIndex = selectorReturned;
          } else if (options.recipeIndex !== undefined) {
            requestedIndex = options.recipeIndex;
          } else if (lastRecipeIndex !== undefined) {
            requestedIndex = lastRecipeIndex;
          } else {
            const discovered = await discoverStonecutterRecipe(
              host,
              window,
              tracker,
              inputItem,
              outputItem,
              scanTimeoutMs,
              scanMaxIndex,
            );
            host.control.check();
            requestedIndex = discovered.index;
            lastRecipeIndex = discovered.index;
            selectionAlreadyObserved = true;
          }

          if (requestedIndex !== undefined) {
            if (!Number.isInteger(requestedIndex) || requestedIndex < 0)
              throw new StationError(
                "invalid_request",
                "stonecutter recipe index must be a non-negative integer",
                { recipeIndex: requestedIndex },
              );
            lastRecipeIndex = requestedIndex;
            if (!selectionAlreadyObserved) {
              // Clear any old property value so only this selection's server
              // acknowledgement is compared below.
              tracker.clear(0);
              await sendContainerButton(host, window, requestedIndex);
            }
          }

          const result = await waitForValue(
            host,
            host.actionTimeoutMs,
            "timeout",
            `stonecutter did not produce ${outputItem} within ${host.actionTimeoutMs}ms`,
            () => {
              const slot = window.slots[STONECUTTER_RESULT_SLOT];
              const name = itemName(slot);
              if (!name) return undefined;
              if (name !== outputItem)
                throw new StationError(
                  "output_unverified",
                  `stonecutter result is ${name}, expected ${outputItem}`,
                  {
                    expected: outputItem,
                    actual: name,
                    inputItem,
                    recipeIndex: requestedIndex,
                  },
                );
              if (requestedIndex !== undefined) {
                const selected = tracker.get(0);
                if (selected !== undefined && selected !== requestedIndex)
                  throw new StationError(
                    "output_unverified",
                    `stonecutter selected recipe property is ${selected}, expected ${requestedIndex}`,
                    {
                      expectedRecipeIndex: requestedIndex,
                      selectedRecipeIndex: selected,
                      outputItem,
                    },
                  );
              }
              if (itemCount(slot) <= 0)
                throw new StationError(
                  "output_unverified",
                  `stonecutter result slot for ${outputItem} has no count`,
                  { expected: outputItem, actualCount: itemCount(slot) },
                );
              return slot!;
            },
            { stage: "stonecutter_result", inputItem, outputItem },
          );

          const resultCount = itemCount(result);
          if (batchOutput === undefined) batchOutput = resultCount;
          else if (batchOutput !== resultCount)
            throw new StationError(
              "output_unverified",
              `stonecutter batch yield changed from ${batchOutput} to ${resultCount}`,
              { expected: batchOutput, actual: resultCount },
            );
          const totalRuns = Math.ceil(count / resultCount);
          const availableInputs =
            (inventoryCounts(window, STONECUTTER_LAYOUT)[inputItem] ?? 0) +
            (itemName(window.slots[STONECUTTER_INPUT_SLOT]) === inputItem
              ? itemCount(window.slots[STONECUTTER_INPUT_SLOT])
              : 0);
          if (availableInputs < totalRuns - runs)
            throw new StationError(
              "missing_ingredient",
              `missing ${inputItem}: need ${totalRuns} blocks for ${count} ${outputItem}, have ${availableInputs + runs}`,
              {
                item: inputItem,
                need: totalRuns,
                have: availableInputs + runs,
                requestedOutput: count,
                batchOutput: resultCount,
              },
            );

          const moved = await moveSlotToInventory(
            host,
            window,
            STONECUTTER_LAYOUT,
            STONECUTTER_RESULT_SLOT,
          );
          try {
            await waitForValue(
              host,
              host.actionTimeoutMs,
              "timeout",
              `stonecutter did not consume the input block and clear its result after taking ${outputItem}`,
              () => {
                const inputNow = window.slots[STONECUTTER_INPUT_SLOT];
                const resultNow = window.slots[STONECUTTER_RESULT_SLOT];
                return !inputNow && !resultNow ? true : undefined;
              },
              { stage: "stonecutter_take", inputItem, outputItem },
            );
          } catch (error) {
            if (error instanceof StationError && error.code === "timeout") {
              const inputNow = window.slots[STONECUTTER_INPUT_SLOT];
              if (inputNow)
                throw new StationError(
                  "output_unverified",
                  `stonecutter did not consume ${inputItem} after taking ${outputItem}`,
                  {
                    stage: "stonecutter_take",
                    inputItem,
                    outputItem,
                    inputRemaining: itemCount(inputNow),
                  },
                  { cause: error },
                );
            }
            throw error;
          }
          if (moved.item.name !== outputItem || moved.item.count !== resultCount)
            throw new StationError(
              "output_unverified",
              `collected stonecutter item mismatch: expected ${outputItem} x${resultCount}`,
              {
                expected: { item: outputItem, count: resultCount },
                actual: moved.item,
              },
            );
          produced += resultCount;
          runs++;
        }

        const consumed = { [inputItem]: runs };
        const producedItems = { [outputItem]: produced };
        const expectedDelta: Record<string, number> = {};
        expectedDelta[inputItem] = (expectedDelta[inputItem] ?? 0) - runs;
        expectedDelta[outputItem] = (expectedDelta[outputItem] ?? 0) + produced;
        const after = inventoryCounts(window, STONECUTTER_LAYOUT);
        const inventoryDelta = verifyInventoryDelta(
          before,
          after,
          expectedDelta,
          "stonecutter",
          { inputItem, outputItem, runs, produced },
        );
        if (
          window.slots[STONECUTTER_INPUT_SLOT] ||
          window.slots[STONECUTTER_RESULT_SLOT] ||
          window.selectedItem
        )
          throw new StationError(
            "output_unverified",
            "stonecutter station slots were not empty after collection",
            {
              inputSlot: itemName(window.slots[STONECUTTER_INPUT_SLOT]),
              resultSlot: itemName(window.slots[STONECUTTER_RESULT_SLOT]),
              cursor: itemName(window.selectedItem),
            },
          );
        return {
          station: "stonecutter",
          position,
          windowType,
          inputItem,
          outputItem,
          requested: count,
          runs,
          batchOutput: batchOutput ?? 1,
          producedCount: produced,
          recipeIndex: lastRecipeIndex,
          inventoryDelta,
          consumed: sortedPositive(consumed),
          produced: sortedPositive(producedItems),
        };
      },
    );
  } finally {
    tracker.close();
  }
}

/** Upgrade/trim an item at a smithing table and verify its inventory receipt. */
export async function useSmithingTable(
  actor: StationActor,
  station: Vec3,
  template: string,
  base: string,
  addition: string,
  output: string,
  options: SmithingOptions = {},
): Promise<SmithingReceipt> {
  for (const [label, value] of [
    ["template", template],
    ["base", base],
    ["addition", addition],
    ["output", output],
  ] as const) {
    if (typeof value !== "string" || !value.trim())
      throw new StationError("invalid_request", `smithing ${label} must not be empty`);
  }
  const position = positionOf(station);
  const host = resolveHost(actor, options);
  verifyStationBlock(host, station, "smithing_table");
  const smithingNeed: Record<string, number> = {};
  for (const name of [template, base, addition])
    smithingNeed[name] = (smithingNeed[name] ?? 0) + 1;
  preflightCounts(host, smithingNeed);

  await approachStation(host, station, "smithing_table");
  verifyStationBlock(host, station, "smithing_table");
  const { window, windowType } = await openStationWindow(
    host,
    station,
    "smithing_table",
    ["minecraft:smithing", "minecraft:smithing_table"],
  );
  const state: SessionState = { placedSlots: new Set() };

  return runStationSession(
    host,
    window,
    SMITHING_LAYOUT,
    state,
    async () => {
      const before = inventoryCounts(window, SMITHING_LAYOUT);
      for (const slot of [
        SMITHING_TEMPLATE_SLOT,
        SMITHING_BASE_SLOT,
        SMITHING_ADDITION_SLOT,
        SMITHING_RESULT_SLOT,
      ]) {
        if (window.slots[slot])
          throw new StationError(
            "placement_failed",
            `smithing slot ${slot} is already occupied by ${itemName(window.slots[slot])}`,
            { slot, actual: itemName(window.slots[slot]) },
          );
      }
      if (window.selectedItem)
        throw new StationError(
          "placement_failed",
          "smithing cursor is not empty",
          { cursor: itemName(window.selectedItem) },
        );

      await placeOneInSlot(
        host,
        window,
        SMITHING_LAYOUT,
        template,
        SMITHING_TEMPLATE_SLOT,
        state,
      );
      await placeOneInSlot(
        host,
        window,
        SMITHING_LAYOUT,
        base,
        SMITHING_BASE_SLOT,
        state,
      );
      await placeOneInSlot(
        host,
        window,
        SMITHING_LAYOUT,
        addition,
        SMITHING_ADDITION_SLOT,
        state,
      );
      if (
        itemName(window.slots[SMITHING_TEMPLATE_SLOT]) !== template ||
        itemName(window.slots[SMITHING_BASE_SLOT]) !== base ||
        itemName(window.slots[SMITHING_ADDITION_SLOT]) !== addition
      )
        throw new StationError(
          "placement_failed",
          "smithing ingredient slots do not contain the requested items",
          {
            slots: [
              itemName(window.slots[SMITHING_TEMPLATE_SLOT]),
              itemName(window.slots[SMITHING_BASE_SLOT]),
              itemName(window.slots[SMITHING_ADDITION_SLOT]),
            ],
            expected: [template, base, addition],
          },
        );

      const result = await waitForValue(
        host,
        host.actionTimeoutMs,
        "timeout",
        `smithing table did not produce ${output} within ${host.actionTimeoutMs}ms`,
        () => {
          const slot = window.slots[SMITHING_RESULT_SLOT];
          const name = itemName(slot);
          if (!name) return undefined;
          if (name !== output)
            throw new StationError(
              "output_unverified",
              `smithing result is ${name}, expected ${output}`,
              { expected: output, actual: name, template, base, addition },
            );
          if (itemCount(slot) <= 0)
            throw new StationError(
              "output_unverified",
              `smithing result slot for ${output} has no count`,
              { expected: output, actualCount: itemCount(slot) },
            );
          return slot!;
        },
        { stage: "smithing_result", output },
      );
      if (itemCount(result) !== 1)
        throw new StationError(
          "output_unverified",
          `unexpected smithing result count ${itemCount(result)} for ${output}`,
          { expected: 1, actual: itemCount(result), output },
        );

      const destSlot = findDestinationSlot(window, SMITHING_LAYOUT, result);
      if (destSlot === null)
        throw new StationError(
          "placement_failed",
          `no inventory room for smithing output ${output}`,
          { output },
        );
      const destBeforeCount = itemCount(window.slots[destSlot]);
      const moved = await moveSlotToInventory(
        host,
        window,
        SMITHING_LAYOUT,
        SMITHING_RESULT_SLOT,
      );
      try {
        await waitForValue(
          host,
          host.actionTimeoutMs,
          "timeout",
          `smithing table did not consume ingredients and clear result after taking ${output}`,
          () => {
            const inputsClear =
              !window.slots[SMITHING_TEMPLATE_SLOT] &&
              !window.slots[SMITHING_BASE_SLOT] &&
              !window.slots[SMITHING_ADDITION_SLOT];
            const resultClear = !window.slots[SMITHING_RESULT_SLOT];
            return inputsClear && resultClear && !window.selectedItem
              ? true
              : undefined;
          },
          { stage: "smithing_take", output },
        );
      } catch (error) {
        if (
          error instanceof StationError &&
          error.code === "timeout" &&
          (window.slots[SMITHING_TEMPLATE_SLOT] ||
            window.slots[SMITHING_BASE_SLOT] ||
            window.slots[SMITHING_ADDITION_SLOT])
        )
          throw new StationError(
            "output_unverified",
            `smithing table did not consume ingredients after taking ${output}`,
            {
              stage: "smithing_take",
              output,
              remaining: [
                itemName(window.slots[SMITHING_TEMPLATE_SLOT]),
                itemName(window.slots[SMITHING_BASE_SLOT]),
                itemName(window.slots[SMITHING_ADDITION_SLOT]),
              ],
            },
            { cause: error },
          );
        throw error;
      }
      if (
        moved.item.name !== output ||
        moved.item.count !== 1 ||
        moved.destSlot !== destSlot ||
        itemCount(window.slots[destSlot]) !== destBeforeCount + 1 ||
        itemName(window.slots[destSlot]) !== output
      )
        throw new StationError(
          "output_unverified",
          `smithing output was not received into inventory slot ${destSlot}`,
          {
            expected: { item: output, count: 1, slot: destSlot },
            actual: moved.item,
            actualSlotCount: itemCount(window.slots[destSlot]),
          },
        );
      if (
        window.slots[SMITHING_TEMPLATE_SLOT] ||
        window.slots[SMITHING_BASE_SLOT] ||
        window.slots[SMITHING_ADDITION_SLOT] ||
        window.slots[SMITHING_RESULT_SLOT] ||
        window.selectedItem
      )
        throw new StationError(
          "output_unverified",
          "smithing station slots were not empty after collection",
          {
            templateSlot: itemName(window.slots[SMITHING_TEMPLATE_SLOT]),
            baseSlot: itemName(window.slots[SMITHING_BASE_SLOT]),
            additionSlot: itemName(window.slots[SMITHING_ADDITION_SLOT]),
            resultSlot: itemName(window.slots[SMITHING_RESULT_SLOT]),
            cursor: itemName(window.selectedItem),
          },
        );

      const expectedDelta: Record<string, number> = {};
      for (const name of [template, base, addition])
        expectedDelta[name] = (expectedDelta[name] ?? 0) - 1;
      expectedDelta[output] = (expectedDelta[output] ?? 0) + 1;
      const after = inventoryCounts(window, SMITHING_LAYOUT);
      const inventoryDelta = verifyInventoryDelta(
        before,
        after,
        expectedDelta,
        "smithing_table",
        { template, base, addition, output },
      );
      const consumed: Record<string, number> = {};
      for (const name of [template, base, addition])
        consumed[name] = (consumed[name] ?? 0) + 1;
      const produced = { [output]: 1 };
      return {
        station: "smithing_table",
        position,
        windowType,
        template,
        base,
        addition,
        output,
        inventoryDelta,
        consumed: sortedPositive(consumed),
        produced: sortedPositive(produced),
      };
    },
  );
}

type BrewingBottleSpec = {
  input: { item: string; variant?: string };
  inSlot: string;
};

function normalizeBottles(
  bottles: number | PotionSpec | readonly PotionSpec[],
): BrewingBottleSpec[] {
  let list: PotionSpec[];
  if (typeof bottles === "number") {
    if (!Number.isInteger(bottles) || bottles < 1 || bottles > MAX_BREWING_BOTTLES)
      throw new StationError(
        "invalid_request",
        `brewing bottle count must be an integer from 1 to ${MAX_BREWING_BOTTLES}`,
        { count: bottles },
      );
    list = new Array(bottles).fill("potion");
  } else if (Array.isArray(bottles)) {
    list = [...bottles];
  } else {
    list = [bottles as PotionSpec];
  }
  if (list.length <= 0 || list.length > MAX_BREWING_BOTTLES)
    throw new StationError(
      "invalid_request",
      `brewing bottles must contain 1 to ${MAX_BREWING_BOTTLES} entries`,
      { count: list.length },
    );
  return list.map((entry, index) => {
    const resolved = resolvePotionSpec(entry, `bottle ${index}`);
    if (!potionBaseName(resolved.item))
      throw new StationError(
        "invalid_request",
        `bottle ${index} must resolve to a potion, splash_potion or lingering_potion item`,
        { index, item: resolved.item },
      );
    return { input: resolved, inSlot: resolved.item };
  });
}

function looksLikeBrewingOptions(value: unknown): value is BrewingOptions {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if ("item" in value) return false;
  const object = value as Record<string, unknown>;
  return (
    "timeoutMs" in object ||
    "openTimeoutMs" in object ||
    "actionTimeoutMs" in object ||
    "brewTimeoutMs" in object ||
    "settleMs" in object ||
    "pollMs" in object ||
    "check" in object ||
    "signal" in object ||
    "lease" in object ||
    "fuelItem" in object ||
    "resolvePotionVariant" in object
  );
}

/**
 * Brew potion bottles at a brewing stand. `bottles` may be actual potion item
 * names or virtual plan keys (`water_bottle`, `awkward_potion`); virtual keys
 * require a verifiable potion variant (string component/NBT or resolver).
 * `output` optionally names the expected result item/variant.
 */
export async function useBrewingStand(
  actor: StationActor,
  station: Vec3,
  ingredient: string,
  bottles: number | PotionSpec | readonly PotionSpec[],
  options?: BrewingOptions,
): Promise<BrewingReceipt>;
export async function useBrewingStand(
  actor: StationActor,
  station: Vec3,
  ingredient: string,
  bottles: number | PotionSpec | readonly PotionSpec[],
  output?: PotionSpec,
  options?: BrewingOptions,
): Promise<BrewingReceipt>;
export async function useBrewingStand(
  actor: StationActor,
  station: Vec3,
  ingredient: string,
  bottles: number | PotionSpec | readonly PotionSpec[],
  output?: PotionSpec | BrewingOptions,
  options: BrewingOptions = {},
): Promise<BrewingReceipt> {
  if (typeof ingredient !== "string" || !ingredient.trim())
    throw new StationError("invalid_request", "brewing ingredient must not be empty");
  let outputSpec: PotionSpec | undefined;
  let resolvedOptions = options;
  if (looksLikeBrewingOptions(output)) resolvedOptions = output;
  else outputSpec = output as PotionSpec | undefined;
  const bottleSpecs = normalizeBottles(bottles);
  const expectedOutput =
    outputSpec === undefined ? undefined : resolvePotionSpec(outputSpec, "output");
  const fuelItem = resolvedOptions.fuelItem?.trim() || "blaze_powder";
  const position = positionOf(station);
  const host = resolveHost(actor, resolvedOptions);
  verifyStationBlock(host, station, "brewing_stand");

  const preflight: Record<string, number> = { [ingredient]: 1 };
  for (const spec of bottleSpecs)
    preflight[spec.inSlot] = (preflight[spec.inSlot] ?? 0) + 1;
  preflightCounts(host, preflight);

  await approachStation(host, station, "brewing_stand");
  verifyStationBlock(host, station, "brewing_stand");
  const { window, windowType } = await openStationWindow(
    host,
    station,
    "brewing_stand",
    ["minecraft:brewing_stand"],
  );
  const state: SessionState = { placedSlots: new Set() };
  const tracker = attachProgressTracker(host.bot, window.id);

  try {
    return await runStationSession(
      host,
      window,
      BREWING_LAYOUT,
      state,
      async () => {
        const before = inventoryCounts(window, BREWING_LAYOUT);
        for (const slot of BREWING_BOTTLE_SLOTS) {
          if (window.slots[slot])
            throw new StationError(
              "placement_failed",
              `brewing bottle slot ${slot} is already occupied by ${itemName(window.slots[slot])}`,
              { slot, actual: itemName(window.slots[slot]) },
            );
        }
        if (window.slots[BREWING_INGREDIENT_SLOT])
          throw new StationError(
            "placement_failed",
            `brewing ingredient slot is already occupied by ${itemName(window.slots[BREWING_INGREDIENT_SLOT])}`,
            {
              slot: BREWING_INGREDIENT_SLOT,
              actual: itemName(window.slots[BREWING_INGREDIENT_SLOT]),
            },
          );
        const existingFuel = window.slots[BREWING_FUEL_SLOT];
        if (existingFuel && itemName(existingFuel) !== fuelItem)
          throw new StationError(
            "placement_failed",
            `brewing fuel slot contains ${itemName(existingFuel)}, expected ${fuelItem}`,
            {
              slot: BREWING_FUEL_SLOT,
              expected: fuelItem,
              actual: itemName(existingFuel),
            },
          );
        if (window.selectedItem)
          throw new StationError(
            "placement_failed",
            "brewing cursor is not empty",
            { cursor: itemName(window.selectedItem) },
          );

        for (const [index, spec] of bottleSpecs.entries()) {
          await placeOneInSlot(
            host,
            window,
            BREWING_LAYOUT,
            spec.inSlot,
            BREWING_BOTTLE_SLOTS[index],
            state,
          );
          await waitForPotionInSlot(
            host,
            window,
            BREWING_BOTTLE_SLOTS[index],
            spec.input,
            resolvedOptions,
            "input",
          );
        }
        await placeOneInSlot(
          host,
          window,
          BREWING_LAYOUT,
          ingredient,
          BREWING_INGREDIENT_SLOT,
          state,
        );

        let addedFuel = false;
        const fuelInSlot = window.slots[BREWING_FUEL_SLOT];
        const fuelTime = tracker.get(1);
        if (
          !fuelInSlot &&
          !(typeof fuelTime === "number" && fuelTime > 0)
        ) {
          await placeOneInSlot(
            host,
            window,
            BREWING_LAYOUT,
            fuelItem,
            BREWING_FUEL_SLOT,
            state,
          );
          addedFuel = true;
        }

        const bottleFingerprint = (item: StationItem | null | undefined) =>
          item
            ? `${itemName(item) ?? ""}|${item.metadata ?? 0}|${normalizeComponentsSignature(item)}`
            : "";
        const initialBottleFingerprints = bottleSpecs.map((_, index) =>
          bottleFingerprint(window.slots[BREWING_BOTTLE_SLOTS[index]]),
        );
        const initialIngredientCount = itemCount(
          window.slots[BREWING_INGREDIENT_SLOT],
        );
        if (initialIngredientCount <= 0)
          throw new StationError(
            "placement_failed",
            "brewing ingredient was not placed",
            { ingredient },
          );

        const deadline = phaseDeadline(host, host.brewTimeoutMs);
        let completionSeenAt: number | undefined;
        let outputObserved: StationItem[] | undefined;
        let outputInfos: { variant?: string; variantVerified: boolean }[] = [];
        let lastFailure: StationError | undefined;

        for (;;) {
          host.control.check();
          const now = Date.now();
          const bottleItems = bottleSpecs.map(
            (_, index) => window.slots[BREWING_BOTTLE_SLOTS[index]],
          );
          const ingredientNow = window.slots[BREWING_INGREDIENT_SLOT];
          const ingredientConsumed =
            itemCount(ingredientNow) < initialIngredientCount;
          const bottlesPresent = bottleItems.every(
            (item) => !!item && itemCount(item) > 0 && !!itemName(item),
          );
          if (ingredientConsumed && completionSeenAt === undefined)
            completionSeenAt = now;

          if (expectedOutput) {
            const baseMatches = bottleItems.every(
              (item) => itemName(item) === expectedOutput.item,
            );
            if (ingredientConsumed && baseMatches && bottlesPresent) {
              try {
                const verifiedInfos: { variant?: string; variantVerified: boolean }[] = [];
                for (const item of bottleItems)
                  verifiedInfos.push(
                    await verifyPotionExpectation(
                      host,
                      item,
                      expectedOutput,
                      resolvedOptions,
                      "output",
                    ),
                  );
                outputInfos = verifiedInfos;
                outputObserved = bottleItems.filter(
                  (item): item is StationItem => !!item,
                );
                lastFailure = undefined;
                break;
              } catch (error) {
                if (!(error instanceof StationError)) throw error;
                lastFailure = error;
              }
            } else if (ingredientConsumed && bottlesPresent) {
              const actual = bottleItems.map((item) => itemName(item));
              lastFailure = new StationError(
                "output_unverified",
                `expected brewing output ${expectedOutput.item}, got ${actual.join(",")}`,
                {
                  phase: "output",
                  expectedItem: expectedOutput.item,
                  actualItems: actual,
                  expectedVariant: expectedOutput.variant,
                },
              );
            }
          } else if (ingredientConsumed && bottlesPresent) {
            const bottleBaseOk = bottleItems.every((item) =>
              potionBaseName(itemName(item)),
            );
            if (!bottleBaseOk) {
              lastFailure = new StationError(
                "output_unverified",
                `brewing produced non-potion bottle items: ${bottleItems
                  .map((item) => itemName(item) ?? "empty")
                  .join(",")}`,
                {
                  phase: "output",
                  actualItems: bottleItems.map((item) => itemName(item)),
                },
              );
            } else if (
              completionSeenAt !== undefined &&
              now - completionSeenAt >= host.settleMs
            ) {
              const bottlesChanged = bottleSpecs.some(
                (_, index) =>
                  bottleFingerprint(window.slots[BREWING_BOTTLE_SLOTS[index]]) !==
                  initialBottleFingerprints[index],
              );
              if (!bottlesChanged && tracker.updates() === 0) {
                lastFailure = new StationError(
                  "output_unverified",
                  "brewing consumed its ingredient but exposed no bottle or brew-property change",
                  {
                    phase: "output",
                    ingredient,
                    actualItems: bottleItems.map((item) => itemName(item)),
                    reason: "no_observable_brew_change",
                  },
                );
              } else {
                outputObserved = bottleItems.filter(
                  (item): item is StationItem => !!item,
                );
                outputInfos = outputObserved.map(() => ({
                  variant: undefined,
                  variantVerified: false,
                }));
                lastFailure = undefined;
                break;
              }
            }
          }

          if (ingredientConsumed && lastFailure) {
            const settleEnd = (completionSeenAt ?? now) + host.settleMs;
            if (now >= settleEnd) throw lastFailure;
          }
          if (now >= deadline) {
            if (lastFailure) throw lastFailure;
            throw new StationError(
              "timeout",
              `brewing did not produce ${expectedOutput?.item ?? "potion output"} within ${host.brewTimeoutMs}ms`,
              {
                station: "brewing_stand",
                ingredient,
                bottles: bottleSpecs.length,
                expectedOutput,
                brewTime: tracker.get(0),
                fuelTime: tracker.get(1),
              },
            );
          }
          await pause(
            Math.min(host.pollMs, Math.max(1, deadline - now)),
            host.control,
          );
        }

        if (!outputObserved || outputObserved.length !== bottleSpecs.length)
          throw new StationError(
            "output_unverified",
            "brewing completed without the expected number of bottles",
            {
              expectedBottles: bottleSpecs.length,
              observed: outputObserved?.length ?? 0,
            },
          );
        if (itemCount(window.slots[BREWING_INGREDIENT_SLOT]) >= initialIngredientCount)
          throw new StationError(
            "output_unverified",
            "brewing ingredient was not consumed",
            {
              ingredient,
              expectedConsumed: 1,
              remaining: itemCount(window.slots[BREWING_INGREDIENT_SLOT]),
            },
          );

        // If we added fuel but an already-burning stand did not need it,
        // return that unconsumed fuel item instead of stranding it.
        let returnedFuel = false;
        if (addedFuel) {
          const leftoverFuel = window.slots[BREWING_FUEL_SLOT];
          if (leftoverFuel) {
            if (
              itemName(leftoverFuel) === fuelItem &&
              itemCount(leftoverFuel) === 1
            ) {
              await moveSlotToInventory(
                host,
                window,
                BREWING_LAYOUT,
                BREWING_FUEL_SLOT,
              );
              returnedFuel = true;
            } else {
              throw new StationError(
                "output_unverified",
                `unexpected brewing fuel residue in station slot`,
                {
                  expected: fuelItem,
                  actual: itemName(leftoverFuel),
                  count: itemCount(leftoverFuel),
                },
              );
            }
          }
        }
        const fuelConsumed = addedFuel && !returnedFuel;

        const collected: MovedItem[] = [];
        const outputItems: string[] = [];
        for (const [
          index,
          ,
        ] of bottleSpecs.entries()) {
          const moved = await moveSlotToInventory(
            host,
            window,
            BREWING_LAYOUT,
            BREWING_BOTTLE_SLOTS[index],
          );
          collected.push(moved);
          outputItems.push(moved.item.name);
          if (expectedOutput) {
            const stored = window.slots[moved.destSlot];
            const verification = await verifyPotionExpectation(
              host,
              stored,
              expectedOutput,
              resolvedOptions,
              "output",
            );
            if (verification.variantVerified)
              outputInfos[index] = {
                variant: verification.variant,
                variantVerified: true,
              };
          }
        }

        for (const slot of [
          ...BREWING_BOTTLE_SLOTS,
          BREWING_INGREDIENT_SLOT,
        ]) {
          if (window.slots[slot])
            throw new StationError(
              "output_unverified",
              `brewing station slot ${slot} was not empty after collection`,
              { slot, actual: itemName(window.slots[slot]) },
            );
        }
        if (window.selectedItem)
          throw new StationError(
            "output_unverified",
            "brewing cursor was not empty after collection",
            { cursor: itemName(window.selectedItem) },
          );

        const expectedDelta: Record<string, number> = {};
        for (const spec of bottleSpecs)
          expectedDelta[spec.inSlot] = (expectedDelta[spec.inSlot] ?? 0) - 1;
        expectedDelta[ingredient] = (expectedDelta[ingredient] ?? 0) - 1;
        if (fuelConsumed)
          expectedDelta[fuelItem] = (expectedDelta[fuelItem] ?? 0) - 1;
        if (expectedOutput) {
          expectedDelta[expectedOutput.item] =
            (expectedDelta[expectedOutput.item] ?? 0) + bottleSpecs.length;
        } else {
          for (const name of outputItems)
            expectedDelta[name] = (expectedDelta[name] ?? 0) + 1;
        }
        const after = inventoryCounts(window, BREWING_LAYOUT);
        const inventoryDelta = verifyInventoryDelta(
          before,
          after,
          expectedDelta,
          "brewing_stand",
          { ingredient, bottles: bottleSpecs.length, output: expectedOutput },
        );

        const consumed: Record<string, number> = { [ingredient]: 1 };
        for (const spec of bottleSpecs)
          consumed[spec.inSlot] = (consumed[spec.inSlot] ?? 0) + 1;
        if (fuelConsumed) consumed[fuelItem] = (consumed[fuelItem] ?? 0) + 1;
        const produced: Record<string, number> = {};
        for (const name of outputItems)
          produced[name] = (produced[name] ?? 0) + 1;
        return {
          station: "brewing_stand",
          position,
          windowType,
          ingredient,
          bottles: bottleSpecs.length,
          inputBottles: bottleSpecs.map((spec) => spec.inSlot),
          outputItems,
          outputItem:
            expectedOutput?.item ??
            (outputItems.length && outputItems.every((name) => name === outputItems[0])
              ? outputItems[0]
              : undefined),
          outputVerified: !!expectedOutput,
          variantVerified:
            !!expectedOutput?.variant &&
            outputInfos.length === bottleSpecs.length &&
            outputInfos.every((entry) => entry.variantVerified),
          fuelItem,
          fuelLoaded: addedFuel,
          fuelConsumed,
          inventoryDelta,
          consumed: sortedPositive(consumed),
          produced: sortedPositive(produced),
        };
      },
    );
  } finally {
    tracker.close();
  }
}
