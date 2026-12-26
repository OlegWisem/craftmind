/**
 * Verified renewable food and resource capabilities for survival farms.
 *
 * Every operation works through a structural Bot or Skills-like actor and only
 * reports success after observing the real server-backed effect (inventory
 * delta, block state, entity birth, or configured server observation). All
 * waits are bounded and accept an AbortSignal, a supervisor lease-like
 * check(), or a plain guard callback. On failure or cancellation, active item
 * use is released and the previously held item is restored when possible.
 *
 * Executors in this module: fishing, animal breeding/shearing, sapling
 * planting/replanting, sweet berry bush harvest/planting, and sugar cane /
 * bamboo planting/harvesting (including optional break + replant). The
 * renewable farm planner covers every family requested for Milestone 7 and is
 * deterministic over observed facts; it never invents an unavailable resource
 * or an unverified version capability.
 */
import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { inside, type Box, type Point } from "./world.ts";
import { hostile } from "./survival-policy.ts";
import { CURRENT_VERSION } from "./recipes.ts";

export const FARMING_ERROR_CODES = [
  "invalid_request",
  "missing_rod",
  "missing_tool",
  "missing_seed",
  "missing_sapling",
  "missing_food",
  "missing_animal",
  "no_water",
  "no_spot",
  "not_ready",
  "unsafe",
  "unauthorized",
  "inventory_full",
  "timeout",
  "cancelled",
  "unverified",
  "unsupported_version",
] as const;

export type FarmingErrorCode = (typeof FARMING_ERROR_CODES)[number];

export class FarmingError extends Error {
  readonly code: FarmingErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: FarmingErrorCode,
    message: string,
    details?: Record<string, unknown>,
    options?: { cause?: unknown },
  ) {
    super(
      message,
      options?.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "FarmingError";
    this.code = code;
    this.details = details;
  }
}

export type FarmingLeaseLike = {
  check?: () => void;
  signal?: AbortSignal;
};

export type FarmingControlOptions = {
  /** Caller guard run between every step and wait. */
  check?: () => void;
  /** Cancellation signal for bounded waits. */
  signal?: AbortSignal;
  /** Supervisor lease-like object (or check function). */
  lease?: FarmingLeaseLike | (() => void);
  /** Overall operation ceiling in milliseconds. */
  timeoutMs?: number;
  /** Poll interval for observation-based waits (default 25ms). */
  pollMs?: number;
  /** Injectable clock (default Date.now) for deterministic tests. */
  now?: () => number;
  /** Injectable sleep (default node timers). */
  sleep?: (ms: number) => Promise<void>;
  /** Optional approach/movement adapter, overriding a Skills-like approach. */
  approach?: (point: Vec3, reach?: number) => Promise<unknown> | unknown;
  /** Optional placement adapter, overriding a Skills-like place. */
  place?: (point: Vec3, name: string, expected?: string) => Promise<unknown> | unknown;
};

export type FarmingPointRole =
  | "stand"
  | "water"
  | "animal"
  | "spot"
  | "bush"
  | "stalk"
  | "fruit";

export type FarmingLocationOptions = {
  /** Authorized box for actions, stands and target blocks. */
  zone?: Box;
  /** Additional authorization predicate (applied to target and stand). */
  allowed?: (point: Vec3) => boolean;
  /** Caller safety policy; false rejects the point as unsafe. */
  isSafe?: (point: Vec3, role: FarmingPointRole) => boolean;
};

export type FarmingActionOptions = FarmingControlOptions & FarmingLocationOptions;

export type FarmingBotLike = {
  [key: string]: any;
};

export type FarmingSkillsLike = {
  [key: string]: any;
  b?: Bot | FarmingBotLike;
  bot?: Bot | FarmingBotLike;
  check?: () => void;
  count?: (item: string) => number;
  read?: (point: Vec3) => string | undefined;
  approach?: (point: Vec3, reach?: number) => Promise<unknown> | unknown;
  walk?: (point: Vec3, reach?: number) => Promise<unknown> | unknown;
  place?: (point: Vec3, name: string, expected?: string) => Promise<unknown> | unknown;
  canChange?: (point: Vec3) => boolean;
};

export type FarmingActor =
  | Bot
  | FarmingSkillsLike
  | {
      bot: Bot | FarmingBotLike;
      skills?: FarmingSkillsLike;
      check?: () => void;
      signal?: AbortSignal;
      lease?: FarmingLeaseLike | (() => void);
    };

export type FarmingItemLike = {
  name?: string;
  count?: number;
  type?: number;
  metadata?: number;
  stackSize?: number;
  maxDurability?: number;
  durabilityUsed?: number;
  slot?: number;
  [key: string]: unknown;
};

export type FarmingEntityLike = {
  id?: number;
  name?: string;
  isValid?: boolean;
  position?: Vec3 | { x: number; y: number; z: number };
  health?: number;
  metadata?: unknown;
  isBaby?: boolean;
  baby?: boolean;
  age?: number;
  inLove?: boolean;
  isInLove?: boolean;
  sheared?: boolean;
  isSheared?: boolean;
  [key: string]: any;
};

type CheckFunction = () => void;

type Control = {
  readonly signal?: AbortSignal;
  readonly now: () => number;
  readonly pollMs: number;
  readonly deadline?: number;
  check: () => void;
  sleep: (ms: number) => Promise<void>;
};

type Host = {
  bot: FarmingBotLike;
  skills?: FarmingSkillsLike;
  control: Control;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  pollMs: number;
  approach?: (point: Vec3, reach?: number) => Promise<unknown> | unknown;
  place?: (point: Vec3, name: string, expected?: string) => Promise<unknown> | unknown;
  read?: (point: Vec3) => string | undefined;
  count?: (item: string) => number;
  canChange?: (point: Vec3) => boolean;
};

const up = new Vec3(0, 1, 0);
const horizontalDirections = [
  new Vec3(1, 0, 0),
  new Vec3(-1, 0, 0),
  new Vec3(0, 0, 1),
  new Vec3(0, 0, -1),
];

const AIR_NAMES = new Set(["air", "cave_air", "void_air"]);
const AIRISH_NAMES = new Set([
  "air",
  "cave_air",
  "void_air",
  "short_grass",
  "tall_grass",
  "fern",
  "large_fern",
  "dead_bush",
  "snow",
]);
const WATER_NAMES = new Set(["water", "flowing_water", "bubble_column"]);
const HAZARD_NAMES = new Set([
  "water",
  "flowing_water",
  "lava",
  "flowing_lava",
  "fire",
  "soul_fire",
  "magma_block",
  "campfire",
  "soul_campfire",
  "powder_snow",
  "cactus",
  "sweet_berry_bush",
  "wither_rose",
]);

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

function nonNegativeNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : fallback;
}

function validZone(zone: unknown): zone is Box {
  return (
    Array.isArray(zone) &&
    zone.length === 6 &&
    zone.every((n) => typeof n === "number" && Number.isFinite(n)) &&
    zone[0] <= zone[3] &&
    zone[1] <= zone[4] &&
    zone[2] <= zone[5]
  );
}

function isVec3Like(value: unknown): value is { x: number; y: number; z: number } {
  if (!isRecord(value)) return false;
  return (
    typeof value.x === "number" &&
    Number.isFinite(value.x) &&
    typeof value.y === "number" &&
    Number.isFinite(value.y) &&
    typeof value.z === "number" &&
    Number.isFinite(value.z)
  );
}

function pointFrom(value: unknown): Vec3 | undefined {
  if (isVec3Like(value)) return new Vec3(value.x, value.y, value.z);
  if (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((n) => typeof n === "number" && Number.isFinite(n))
  )
    return new Vec3(value[0], value[1], value[2]);
  if (isRecord(value) && value.position !== undefined)
    return pointFrom(value.position);
  return undefined;
}

function normalizePositions(raw: unknown): Vec3[] {
  if (raw == null) return [];
  if (typeof raw === "function") return normalizePositions((raw as () => unknown)());
  const single = pointFrom(raw);
  if (single) return [single];
  if (Array.isArray(raw)) {
    const out: Vec3[] = [];
    for (const entry of raw) {
      const point = pointFrom(entry);
      if (point) out.push(point);
    }
    return out;
  }
  return [];
}

function floorVec(point: Vec3): Vec3 {
  return new Vec3(Math.floor(point.x), Math.floor(point.y), Math.floor(point.z));
}

function blockCenter(point: Vec3): Vec3 {
  const p = floorVec(point);
  return new Vec3(p.x + 0.5, p.y + 0.5, p.z + 0.5);
}

function pointTuple(point: Vec3): Point {
  const p = floorVec(point);
  return [p.x, p.y, p.z];
}

function dedupePositions(points: Vec3[]): Vec3[] {
  const seen = new Set<string>();
  const out: Vec3[] = [];
  for (const raw of points) {
    const point = floorVec(raw);
    const key = point.toString();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(point);
  }
  return out;
}

function botPosition(bot: FarmingBotLike): Vec3 | undefined {
  return pointFrom(bot.entity?.position);
}

function authorizedPoint(
  zone: Box | undefined,
  allowed: ((point: Vec3) => boolean) | undefined,
  point: Vec3,
): boolean {
  if (zone !== undefined) {
    if (!validZone(zone) || !inside(zone, point)) return false;
  }
  if (allowed) {
    try {
      if (!allowed(point)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function safeCallback(
  isSafe: ((point: Vec3, role: FarmingPointRole) => boolean) | undefined,
  point: Vec3,
  role: FarmingPointRole,
): boolean {
  if (!isSafe) return true;
  try {
    return !!isSafe(point, role);
  } catch {
    return false;
  }
}

function isAbortLike(error: unknown): boolean {
  if (!isRecord(error)) return false;
  const name = error.name;
  const code = error.code;
  return (
    name === "AbortError" ||
    name === "ControlAbortedError" ||
    name === "ControlStaleError" ||
    name === "ControlClosedError" ||
    code === "aborted" ||
    code === "stale" ||
    code === "closed"
  );
}

function isCancelLike(error: unknown): boolean {
  if (error instanceof FarmingError)
    return error.code === "cancelled" || error.code === "unauthorized";
  if (!(error instanceof Error)) return false;
  if (isAbortLike(error)) return true;
  const code = (error as { code?: unknown }).code;
  if (
    typeof code === "string" &&
    ["stale", "aborted", "closed", "conflict"].includes(code)
  )
    return true;
  return /outside (?:zone|bounds)|stopped|cancelled|canceled|aborted|control lease|lease (?:ended|lost|stale)|permission|forbidden|not allowed|unauthori[sz]ed/i.test(
    error.message,
  );
}

function wrapError(
  error: unknown,
  fallback: FarmingErrorCode,
  message: string,
  details?: Record<string, unknown>,
): FarmingError {
  if (error instanceof FarmingError) return error;
  const text = errorMessage(error);
  if (isCancelLike(error)) {
    const code: FarmingErrorCode =
      /outside (?:zone|bounds)|permission|forbidden|not allowed|unauthori[sz]ed/i.test(
        text,
      )
        ? "unauthorized"
        : "cancelled";
    return new FarmingError(code, `${message}: ${text}`, details, {
      cause: error,
    });
  }
  return new FarmingError(
    fallback,
    text ? `${message}: ${text}` : message,
    details,
    { cause: error },
  );
}

function resolveHost(
  actor: FarmingActor,
  options: FarmingControlOptions,
): Host {
  if (!actor || typeof actor !== "object")
    throw new FarmingError(
      "invalid_request",
      "farming actor must be a Bot or Skills-like object",
    );
  const candidate = actor as Record<string, any>;
  let bot: FarmingBotLike;
  let skills: FarmingSkillsLike | undefined;
  let wrapper: Record<string, any> | undefined;
  if (isRecord(candidate.b) && !("inventory" in candidate)) {
    bot = candidate.b as FarmingBotLike;
    skills = candidate as FarmingSkillsLike;
  } else if (isRecord(candidate.bot)) {
    bot = candidate.bot as FarmingBotLike;
    wrapper = candidate;
    if (isRecord(candidate.skills))
      skills = candidate.skills as FarmingSkillsLike;
  } else {
    bot = candidate as FarmingBotLike;
  }
  if (!isRecord(bot))
    throw new FarmingError(
      "invalid_request",
      "farming actor does not expose a bot object",
    );

  const checks: CheckFunction[] = [];
  const seenChecks = new Set<CheckFunction>();
  const addCheck = (fn: unknown) => {
    if (typeof fn !== "function") return;
    const check = fn as CheckFunction;
    if (seenChecks.has(check)) return;
    seenChecks.add(check);
    checks.push(check);
  };
  if (skills) addCheck(() => skills!.check!());
  if (wrapper) addCheck(() => wrapper!.check());
  addCheck(options.check);
  if (typeof options.lease === "function") addCheck(options.lease);
  else if (options.lease && typeof options.lease === "object") {
    const lease = options.lease;
    addCheck(() => lease.check!());
  }

  const signals: AbortSignal[] = [];
  if (options.signal) signals.push(options.signal);
  if (wrapper?.signal instanceof AbortSignal) signals.push(wrapper.signal);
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

  const now = typeof options.now === "function" ? options.now : Date.now;
  if (
    options.timeoutMs !== undefined &&
    (typeof options.timeoutMs !== "number" ||
      !Number.isFinite(options.timeoutMs) ||
      options.timeoutMs < 0)
  )
    throw new FarmingError(
      "invalid_request",
      "timeoutMs must be a non-negative finite number",
    );
  const pollMs = positiveNumber(options.pollMs, 25);
  const timeoutMs = options.timeoutMs;
  const optionsSleep =
    typeof options.sleep === "function" ? options.sleep : undefined;

  const cancelError = (): FarmingError => {
    const reason = signal?.reason;
    const text =
      reason instanceof Error
        ? reason.message
        : typeof reason === "string" && reason
          ? reason
          : "";
    return new FarmingError(
      "cancelled",
      text ? `farming operation cancelled: ${text}` : "farming operation cancelled",
      { aborted: true },
      reason instanceof Error ? { cause: reason } : undefined,
    );
  };

  const check = () => {
    if (signal?.aborted) throw cancelError();
    for (const fn of checks) {
      try {
        fn();
      } catch (error) {
        if (error instanceof FarmingError) throw error;
        const text = errorMessage(error);
        if (
          /outside (?:zone|bounds)|forbidden|unauthori[sz]ed|not (?:allowed|permitted)/i.test(
            text,
          )
        )
          throw new FarmingError(
            "unauthorized",
            `farming operation unauthorized: ${text}`,
            undefined,
            { cause: error },
          );
        const rawCode = (error as { code?: unknown })?.code;
        if (
          typeof rawCode === "string" &&
          (FARMING_ERROR_CODES as readonly string[]).includes(rawCode)
        )
          throw new FarmingError(
            rawCode as FarmingErrorCode,
            `farming operation failed: ${text}`,
            undefined,
            { cause: error },
          );
        throw new FarmingError(
          "cancelled",
          `farming operation stopped: ${text}`,
          { code: rawCode },
          { cause: error },
        );
      }
    }
    if (signal?.aborted) throw cancelError();
  };

  const control: Control = {
    signal,
    now,
    pollMs,
    ...(timeoutMs === undefined ? {} : { deadline: now() + timeoutMs }),
    check,
    sleep: async (ms: number) => {
      check();
      if (!Number.isFinite(ms) || ms <= 0) {
        check();
        return;
      }
      try {
        if (optionsSleep) await optionsSleep(ms);
        else if (signal) await delay(ms, undefined, { signal });
        else await delay(ms);
      } catch (error) {
        check();
        if (isAbortLike(error) || signal?.aborted)
          throw new FarmingError(
            "cancelled",
            `farming wait cancelled: ${errorMessage(error)}`,
            { aborted: true },
            { cause: error },
          );
        throw error instanceof FarmingError
          ? error
          : new FarmingError(
              "cancelled",
              `farming wait failed: ${errorMessage(error)}`,
              undefined,
              { cause: error },
            );
      }
      check();
    },
  };

  const host: Host = {
    bot,
    ...(skills ? { skills } : {}),
    control,
    now,
    sleep: control.sleep,
    pollMs,
  };
  const approach =
    options.approach ??
    (typeof skills?.approach === "function"
      ? skills.approach.bind(skills)
      : typeof skills?.walk === "function"
        ? skills.walk.bind(skills)
        : typeof wrapper?.approach === "function"
          ? wrapper.approach.bind(wrapper)
          : undefined);
  if (approach) host.approach = approach;
  const place =
    options.place ??
    (typeof skills?.place === "function"
      ? skills.place.bind(skills)
      : typeof wrapper?.place === "function"
        ? wrapper.place.bind(wrapper)
        : undefined);
  if (place) host.place = place;
  if (typeof skills?.read === "function") host.read = skills.read.bind(skills);
  else if (typeof wrapper?.read === "function")
    host.read = wrapper.read.bind(wrapper);
  if (typeof skills?.count === "function")
    host.count = skills.count.bind(skills);
  else if (typeof wrapper?.count === "function")
    host.count = wrapper.count.bind(wrapper);
  if (typeof skills?.canChange === "function")
    host.canChange = skills.canChange.bind(skills);
  else if (typeof wrapper?.canChange === "function")
    host.canChange = wrapper.canChange.bind(wrapper);
  return host;
}

function inventoryItems(bot: FarmingBotLike): FarmingItemLike[] | undefined {
  const inventory = bot.inventory;
  if (!inventory) return undefined;
  try {
    if (typeof inventory.items === "function") {
      const items = inventory.items();
      if (Array.isArray(items)) return items as FarmingItemLike[];
    }
  } catch {
    // fall through to slots
  }
  try {
    if (Array.isArray(inventory.slots))
      return inventory.slots.filter(Boolean) as FarmingItemLike[];
  } catch {
    // unavailable
  }
  return undefined;
}

function readInventoryCounts(
  bot: FarmingBotLike,
): Record<string, number> | undefined {
  const items = inventoryItems(bot);
  if (!items) return undefined;
  const out: Record<string, number> = {};
  for (const item of items) {
    const name = typeof item?.name === "string" ? item.name : undefined;
    const count = Number(item?.count ?? 0);
    if (name && Number.isFinite(count) && count > 0)
      out[name] = (out[name] ?? 0) + count;
  }
  return out;
}

function requireInventoryCounts(host: Host): Record<string, number> {
  const counts = readInventoryCounts(host.bot);
  if (!counts)
    throw new FarmingError("invalid_request", "inventory is not observable");
  return counts;
}

function findInventoryItem(
  bot: FarmingBotLike,
  name: string,
): FarmingItemLike | undefined {
  const items = inventoryItems(bot) ?? [];
  return items.find(
    (item) => item?.name === name && Number(item?.count ?? 0) > 0,
  );
}

function inventoryDelta(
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

function positiveDelta(delta: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, value] of Object.entries(delta))
    if (value > 0) out[name] = value;
  return out;
}

function addPositiveCounts(
  target: Record<string, number>,
  source: Record<string, number>,
): void {
  for (const [name, value] of Object.entries(source)) {
    if (value > 0) target[name] = (target[name] ?? 0) + value;
  }
}

function addSignedCounts(
  target: Record<string, number>,
  source: Record<string, number>,
): void {
  for (const [name, value] of Object.entries(source)) {
    if (!Number.isFinite(value) || value === 0) continue;
    const next = (target[name] ?? 0) + value;
    if (next === 0) delete target[name];
    else target[name] = next;
  }
}

function inventoryFull(bot: FarmingBotLike): boolean {
  const inventory = bot.inventory;
  if (!inventory) return false;
  try {
    if (typeof inventory.emptySlotCount === "function") {
      const n = Number(inventory.emptySlotCount());
      if (Number.isFinite(n)) return n <= 0;
    }
  } catch {
    // fall through
  }
  if (Array.isArray(inventory.slots)) {
    try {
      return inventory.slots.every((slot: unknown) => !!slot);
    } catch {
      return false;
    }
  }
  return false;
}

function heldName(bot: FarmingBotLike): string | undefined {
  const held = bot.heldItem ?? bot.inventory?.selectedItem;
  return typeof held?.name === "string" && held.name ? held.name : undefined;
}

async function restoreHeld(host: Host, name: string): Promise<void> {
  const bot = host.bot;
  if (heldName(bot) === name) return;
  const item = findInventoryItem(bot, name);
  if (!item) return;
  const equip =
    typeof bot.equip === "function"
      ? bot.equip.bind(bot)
      : typeof host.skills?.equip === "function"
        ? host.skills.equip.bind(host.skills)
        : undefined;
  if (!equip) return;
  try {
    await equip(item, "hand");
  } catch {
    // Restoring the previous hand is best effort during cleanup.
  }
}

async function equipItem(host: Host, item: FarmingItemLike): Promise<void> {
  const bot = host.bot;
  const control = host.control;
  control.check();
  const fresh = findInventoryItem(bot, item.name ?? "") ?? item;
  const equip =
    typeof bot.equip === "function"
      ? bot.equip.bind(bot)
      : typeof host.skills?.equip === "function"
        ? host.skills.equip.bind(host.skills)
        : undefined;
  if (!equip)
    throw new FarmingError(
      "unverified",
      `bot cannot equip ${item.name ?? "item"}`,
    );
  try {
    await equip(fresh, "hand");
  } catch (error) {
    throw wrapError(error, "unverified", `failed to equip ${item.name ?? "item"}`);
  }
  control.check();
}

function safeDeactivate(bot: FarmingBotLike): void {
  try {
    if (typeof bot.deactivateItem === "function") bot.deactivateItem();
  } catch {
    // best effort cleanup
  }
  try {
    if (typeof bot.clearControlStates === "function") bot.clearControlStates();
  } catch {
    // best effort cleanup
  }
}

function safeStopDigging(bot: FarmingBotLike): void {
  try {
    if (typeof bot.stopDigging === "function") bot.stopDigging();
  } catch {
    // best effort cleanup
  }
}

function lookupBlock(host: Host, point: Vec3): any | undefined {
  const bot = host.bot;
  if (typeof bot.blockAt === "function") {
    try {
      const block = bot.blockAt(point);
      if (block && typeof block.name === "string" && block.name) return block;
    } catch {
      // unavailable
    }
  }
  if (host.read) {
    try {
      const name = host.read(point);
      if (typeof name === "string" && name) return { name };
    } catch {
      // unavailable
    }
  }
  return undefined;
}

function readBlockName(host: Host, point: Vec3): string | undefined {
  const block = lookupBlock(host, point);
  return block && typeof block.name === "string" ? block.name : undefined;
}

function hasBlockLookup(host: Host): boolean {
  return (
    typeof host.bot.blockAt === "function" || typeof host.read === "function"
  );
}

function isSolidBlock(block: any): boolean {
  if (!block) return false;
  if (typeof block.boundingBox === "string")
    return block.boundingBox === "block";
  const name = typeof block.name === "string" ? block.name : "";
  return (
    !!name &&
    !AIR_NAMES.has(name) &&
    !WATER_NAMES.has(name) &&
    !HAZARD_NAMES.has(name)
  );
}

function blockAge(block: any): number | undefined {
  if (!block) return undefined;
  try {
    const properties =
      typeof block.getProperties === "function"
        ? block.getProperties()
        : undefined;
    if (properties && properties.age !== undefined) {
      const age = Number(properties.age);
      if (Number.isFinite(age)) return age;
    }
  } catch {
    // fall through
  }
  for (const key of ["age", "metadata"]) {
    if (block[key] === undefined) continue;
    const age = Number(block[key]);
    if (Number.isFinite(age)) return age;
  }
  return undefined;
}

function hasDurabilityForUse(item: FarmingItemLike): boolean {
  if (
    typeof item.maxDurability === "number" &&
    Number.isFinite(item.maxDurability)
  ) {
    const used =
      typeof item.durabilityUsed === "number" &&
      Number.isFinite(item.durabilityUsed)
        ? item.durabilityUsed
        : 0;
    return item.maxDurability - used > 0;
  }
  return true;
}

function safeStandAt(
  host: Host,
  feet: Vec3,
  options: FarmingLocationOptions,
): boolean {
  const point = floorVec(feet);
  if (!authorizedPoint(options.zone, options.allowed, point)) return false;
  const feetName = readBlockName(host, point);
  const headName = readBlockName(host, point.plus(up));
  if (!feetName || !AIRISH_NAMES.has(feetName)) return false;
  if (!headName || !AIRISH_NAMES.has(headName)) return false;
  const support = lookupBlock(host, point.minus(up));
  if (!support || !isSolidBlock(support)) return false;
  if (HAZARD_NAMES.has(support.name) || support.name === "cactus")
    return false;
  return safeCallback(options.isSafe, point, "stand");
}

function safeStandsNearPoint(
  host: Host,
  target: Vec3,
  options: FarmingLocationOptions & {
    stand?: Vec3 | Vec3[];
    interactReach?: number;
  },
  maxHorizontal = 2,
): Vec3[] {
  const botPos = botPosition(host.bot);
  const explicit =
    options.stand !== undefined ? normalizePositions(options.stand) : [];
  const candidates: Vec3[] = [];
  if (explicit.length) {
    for (const raw of explicit) {
      const point = floorVec(raw);
      if (!authorizedPoint(options.zone, options.allowed, point)) continue;
      if (safeStandAt(host, point, options)) candidates.push(point);
    }
  } else {
    const center = floorVec(target);
    for (let dx = -maxHorizontal; dx <= maxHorizontal; dx++)
      for (let dz = -maxHorizontal; dz <= maxHorizontal; dz++)
        for (const dy of [-1, 0, 1]) {
          if (dx === 0 && dz === 0) continue;
          if (Math.abs(dx) + Math.abs(dz) > maxHorizontal + 1) continue;
          const point = center.offset(dx, dy, dz);
          if (!authorizedPoint(options.zone, options.allowed, point)) continue;
          if (safeStandAt(host, point, options)) candidates.push(point);
        }
  }
  const unique = dedupePositions(candidates);
  if (!botPos) return unique;
  unique.sort(
    (a, b) =>
      botPos.distanceTo(new Vec3(a.x + 0.5, a.y, a.z + 0.5)) -
      botPos.distanceTo(new Vec3(b.x + 0.5, b.y, b.z + 0.5)),
  );
  return unique;
}

async function approachEntitySafely(
  host: Host,
  entity: FarmingEntityLike,
  options: FarmingLocationOptions & {
    stand?: Vec3 | Vec3[];
    interactReach?: number;
    standReach?: number;
  },
  role: FarmingPointRole,
): Promise<void> {
  const control = host.control;
  const bot = host.bot;
  const entityPos = pointFrom(entity.position);
  if (!entityPos)
    throw new FarmingError("missing_animal", "entity position unavailable");
  control.check();
  if (!authorizedPoint(options.zone, options.allowed, entityPos))
    throw new FarmingError(
      "unauthorized",
      "entity is outside the authorized area",
      { entityId: entity.id },
    );
  if (!safeCallback(options.isSafe, entityPos, role))
    throw new FarmingError(
      "unsafe",
      "entity location rejected by safety policy",
      { entityId: entity.id },
    );
  const reach = positiveNumber(options.interactReach, 4);
  const stands = safeStandsNearPoint(host, entityPos, options, 2);
  if (!stands.length)
    throw new FarmingError("unsafe", "no safe stand near entity", {
      entityId: entity.id,
    });
  const targetStand = stands[0];
  if (host.approach) {
    try {
      await host.approach(
        targetStand,
        positiveNumber(options.standReach, 3),
      );
    } catch (error) {
      throw wrapError(error, "unsafe", "could not approach entity safely");
    }
    control.check();
  }
  const botPos = botPosition(bot);
  if (!botPos)
    throw new FarmingError("invalid_request", "bot position is not observable");
  if (botPos.distanceTo(entityPos) > reach + 0.75)
    throw new FarmingError("unsafe", "entity is out of reach after approach", {
      entityId: entity.id,
      distance: botPos.distanceTo(entityPos),
      reach,
    });
  const feet = floorVec(botPos);
  if (!authorizedPoint(options.zone, options.allowed, feet))
    throw new FarmingError(
      "unauthorized",
      "standing position is outside the authorized area",
    );
  if (!safeStandAt(host, feet, options))
    throw new FarmingError("unsafe", "current standing position is unsafe");
  control.check();
}

async function approachBlockInteraction(
  host: Host,
  target: Vec3,
  options: FarmingLocationOptions & {
    stand?: Vec3 | Vec3[];
    interactReach?: number;
    standReach?: number;
  },
  code: FarmingErrorCode = "unsafe",
): Promise<void> {
  const control = host.control;
  const bot = host.bot;
  const targetPos = floorVec(target);
  control.check();
  if (!authorizedPoint(options.zone, options.allowed, targetPos))
    throw new FarmingError(
      "unauthorized",
      "target block is outside the authorized area",
      { position: targetPos.toString() },
    );
  const reach = positiveNumber(options.interactReach, 4.5);
  const stands = safeStandsNearPoint(host, targetPos, options, 2);
  if (!stands.length)
    throw new FarmingError(code, "no safe stand near target block", {
      position: targetPos.toString(),
    });
  if (host.approach) {
    try {
      await host.approach(stands[0], positiveNumber(options.standReach, 3));
    } catch (error) {
      throw wrapError(error, code, "could not approach target safely");
    }
    control.check();
  }
  const botPos = botPosition(bot);
  if (!botPos)
    throw new FarmingError("invalid_request", "bot position is not observable");
  if (botPos.distanceTo(targetPos) > reach + 1)
    throw new FarmingError(code, "target block is out of reach", {
      position: targetPos.toString(),
      distance: botPos.distanceTo(targetPos),
      reach,
    });
  const feet = floorVec(botPos);
  if (!authorizedPoint(options.zone, options.allowed, feet))
    throw new FarmingError(
      "unauthorized",
      "standing position is outside the authorized area",
    );
  if (!safeStandAt(host, feet, options))
    throw new FarmingError("unsafe", "current standing position is unsafe");
  control.check();
}

async function waitForValue<T>(
  host: Host,
  timeoutMs: number,
  probe: () => T | undefined | null | false,
  code: FarmingErrorCode,
  message: string,
  details: Record<string, unknown> = {},
): Promise<T> {
  const control = host.control;
  control.check();
  const startedAt = control.now();
  const ownDeadline = startedAt + Math.max(0, timeoutMs);
  let iterations = 0;
  for (;;) {
    control.check();
    const value = probe();
    if (value) return value as T;
    const now = control.now();
    const deadline =
      control.deadline === undefined
        ? ownDeadline
        : Math.min(ownDeadline, control.deadline);
    if (now >= deadline || ++iterations > 1_000_000) {
      const overallHit =
        control.deadline !== undefined &&
        control.deadline <= ownDeadline &&
        now >= control.deadline;
      throw new FarmingError(
        overallHit ? "timeout" : code,
        overallHit ? "farming operation timed out" : message,
        {
          ...details,
          timeoutMs,
          elapsedMs: Math.max(0, now - startedAt),
        },
      );
    }
    await control.sleep(Math.max(1, Math.min(control.pollMs, deadline - now)));
  }
}

function blockNameAt(host: Host, point: Vec3): string | undefined {
  return readBlockName(host, floorVec(point));
}

function entityKey(entity: FarmingEntityLike): string | undefined {
  return entity?.id !== undefined ? `id:${entity.id}` : undefined;
}

function collectEntities(
  host: Host,
  radius: number,
  predicate: (entity: FarmingEntityLike) => boolean,
  limit = 128,
): FarmingEntityLike[] {
  const bot = host.bot;
  const botPos = botPosition(bot);
  const out: FarmingEntityLike[] = [];
  const seenRefs = new Set<FarmingEntityLike>();
  const seenIds = new Set<number>();
  const accept = (entity: FarmingEntityLike | null | undefined): boolean => {
    if (!entity || typeof entity !== "object") return false;
    if (entity.isValid === false) return false;
    if (typeof entity.name !== "string" || !entity.name) return false;
    if (seenRefs.has(entity)) return false;
    if (entity.id !== undefined && seenIds.has(entity.id)) return false;
    const position = pointFrom(entity.position);
    if (!position) return false;
    if (botPos && position.distanceTo(botPos) > radius) return false;
    try {
      if (!predicate(entity)) return false;
    } catch {
      return false;
    }
    seenRefs.add(entity);
    if (entity.id !== undefined) seenIds.add(entity.id);
    out.push(entity);
    return true;
  };
  const raw = bot.entities;
  if (Array.isArray(raw)) {
    for (const entity of raw) {
      if (out.length >= limit) break;
      accept(entity);
    }
  } else if (raw instanceof Map) {
    for (const entity of raw.values()) {
      if (out.length >= limit) break;
      accept(entity as FarmingEntityLike);
    }
  } else if (raw && typeof raw === "object") {
    for (const entity of Object.values(raw)) {
      if (out.length >= limit) break;
      accept(entity as FarmingEntityLike);
    }
  }
  if (typeof bot.nearestEntity === "function" && out.length < limit) {
    for (let i = 0; i < limit && out.length < limit; i++) {
      let entity: FarmingEntityLike | null | undefined;
      try {
        entity = bot.nearestEntity((candidate: FarmingEntityLike) => {
          if (!candidate || candidate.isValid === false) return false;
          if (seenRefs.has(candidate)) return false;
          if (candidate.id !== undefined && seenIds.has(candidate.id))
            return false;
          const position = pointFrom(candidate.position);
          if (!position) return false;
          if (botPos && position.distanceTo(botPos) > radius) return false;
          try {
            return !!predicate(candidate);
          } catch {
            return false;
          }
        });
      } catch {
        break;
      }
      if (!entity || !accept(entity)) break;
    }
  }
  return out;
}

function metadataValue(
  bot: FarmingBotLike,
  entity: FarmingEntityLike,
  key: string | readonly string[],
  fallbackIndices: readonly number[] = [],
): unknown {
  const keys = typeof key === "string" ? [key] : [...key];
  const metadata = entity.metadata;
  if (!metadata) return undefined;
  const metadataKeys = (bot.registry as any)?.entitiesByName?.[
    entity.name ?? ""
  ]?.metadataKeys;
  if (Array.isArray(metadata)) {
    for (const name of keys) {
      let index = Array.isArray(metadataKeys)
        ? metadataKeys.indexOf(name)
        : -1;
      if (index < 0) index = fallbackIndices[0] ?? -1;
      if (index >= 0) return metadata[index];
    }
    return undefined;
  }
  if (typeof metadata === "object") {
    const record = metadata as Record<string, unknown>;
    for (const name of keys)
      if (Object.hasOwn(record, name)) return record[name];
    if (Array.isArray(metadataKeys)) {
      for (const name of keys) {
        const index = metadataKeys.indexOf(name);
        if (index >= 0) {
          const value = record[index] ?? record[String(index)];
          if (value !== undefined) return value;
        }
      }
    }
    for (const index of fallbackIndices) {
      const value = record[index] ?? record[String(index)];
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

function entityInvalid(entity: FarmingEntityLike): boolean {
  return entity?.isValid === false;
}

function entityIsBaby(bot: FarmingBotLike, entity: FarmingEntityLike): boolean {
  if (
    entity.isBaby === true ||
    entity.baby === true ||
    entity.child === true
  )
    return true;
  if (typeof entity.age === "number" && entity.age < 0) return true;
  return metadataValue(bot, entity, "baby") === true;
}

function isAdultEntity(
  bot: FarmingBotLike,
  entity: FarmingEntityLike,
  override?: (entity: FarmingEntityLike) => boolean,
): boolean {
  if (override) {
    try {
      return !!override(entity);
    } catch {
      return false;
    }
  }
  return !entityIsBaby(bot, entity);
}

function entityInLove(
  bot: FarmingBotLike,
  entity: FarmingEntityLike,
  override?: (entity: FarmingEntityLike) => boolean,
): boolean {
  if (override) {
    try {
      return !!override(entity);
    } catch {
      return false;
    }
  }
  if (
    entity.inLove === true ||
    entity.isInLove === true ||
    entity.love === true ||
    entity.breeding === true
  )
    return true;
  return (
    metadataValue(bot, entity, ["in_love", "inLove", "love", "breeding"]) ===
    true
  );
}

function entityInBreedingCooldown(
  bot: FarmingBotLike,
  entity: FarmingEntityLike,
  override: ((entity: FarmingEntityLike, now: number) => boolean) | undefined,
  now: number,
): boolean {
  if (override) {
    try {
      return !!override(entity, now);
    } catch {
      return false;
    }
  }
  if (
    entity.canBreed === false ||
    entity.breedable === false ||
    entity.coolingDown === true ||
    entity.breedingCooldownActive === true
  )
    return true;
  for (const key of [
    "breedingCooldownUntil",
    "breedCooldownUntil",
    "loveCooldownUntil",
    "cooldownUntil",
  ]) {
    const value = Number(entity[key]);
    if (Number.isFinite(value) && value > now) return true;
  }
  for (const key of [
    "breedingCooldown",
    "breedCooldown",
    "loveCooldown",
    "cooldown",
  ]) {
    const value = Number(entity[key]);
    if (!Number.isFinite(value) || value <= 0) continue;
    if (value > 1e12) {
      if (value > now) return true;
    } else return true;
  }
  const metadataCooldown = metadataValue(bot, entity, [
    "breeding_cooldown",
    "cooldown",
  ]);
  if (metadataCooldown === true) return true;
  if (typeof metadataCooldown === "number" && metadataCooldown > 0) return true;
  return false;
}

function entityIsSheared(
  bot: FarmingBotLike,
  entity: FarmingEntityLike,
  override?: (entity: FarmingEntityLike) => boolean,
): boolean {
  if (override) {
    try {
      return !!override(entity);
    } catch {
      return false;
    }
  }
  if (entity.sheared === true || entity.isSheared === true) return true;
  if (metadataValue(bot, entity, "sheared") === true) return true;
  const wool = metadataValue(bot, entity, "wool", [17, 18]);
  if (typeof wool === "number") return (wool & 0x10) !== 0;
  if (typeof wool === "object" && wool !== null)
    return (wool as Record<string, unknown>).sheared === true;
  return false;
}

function attachBotListener(
  bot: FarmingBotLike,
  event: string,
  listener: (...args: any[]) => void,
): () => void {
  if (typeof bot.on !== "function") return () => {};
  try {
    bot.on(event, listener);
  } catch {
    return () => {};
  }
  return () => {
    try {
      if (typeof bot.removeListener === "function")
        bot.removeListener(event, listener);
      else if (typeof bot.off === "function") bot.off(event, listener);
    } catch {
      // best effort cleanup
    }
  };
}

function assertSafeBotContext(
  host: Host,
  options: {
    minHealth?: number;
    minFood?: number;
    threatRadius?: number;
    isThreat?: (bot: FarmingBotLike) => boolean;
  },
): void {
  const bot = host.bot;
  const control = host.control;
  control.check();
  if (options.minHealth !== undefined) {
    if (
      typeof options.minHealth !== "number" ||
      !Number.isFinite(options.minHealth) ||
      options.minHealth < 0
    )
      throw new FarmingError("invalid_request", "minHealth must be non-negative");
    if (typeof bot.health !== "number" || !Number.isFinite(bot.health))
      throw new FarmingError("unsafe", "player health is not observable");
    if (bot.health < options.minHealth)
      throw new FarmingError(
        "unsafe",
        "player health is below the configured threshold",
        { health: bot.health, minHealth: options.minHealth },
      );
  }
  if (options.minFood !== undefined) {
    if (
      typeof options.minFood !== "number" ||
      !Number.isFinite(options.minFood) ||
      options.minFood < 0
    )
      throw new FarmingError("invalid_request", "minFood must be non-negative");
    if (typeof bot.food !== "number" || !Number.isFinite(bot.food))
      throw new FarmingError("unsafe", "player food is not observable");
    if (bot.food < options.minFood)
      throw new FarmingError(
        "unsafe",
        "player food is below the configured threshold",
        { food: bot.food, minFood: options.minFood },
      );
  }
  if (typeof options.isThreat === "function") {
    let threat = false;
    try {
      threat = !!options.isThreat(bot);
    } catch (error) {
      throw wrapError(error, "unsafe", "threat check failed");
    }
    control.check();
    if (threat)
      throw new FarmingError("unsafe", "threat detected near farming action");
  }
  if (botPosition(bot)) {
    const radius = positiveNumber(options.threatRadius, 8);
    let threats: FarmingEntityLike[] = [];
    try {
      threats = collectEntities(
        host,
        radius,
        (entity) => hostile.test(String(entity.name ?? "")),
        8,
      );
    } catch {
      threats = [];
    }
    if (threats.length)
      throw new FarmingError("unsafe", "hostile entity nearby", {
        threat: threats[0]?.name,
        threatId: threats[0]?.id,
      });
    const feet = lookupBlock(host, floorVec(botPosition(bot)!));
    if (
      feet &&
      ["lava", "flowing_lava", "fire", "soul_fire", "magma_block"].includes(
        feet.name,
      )
    )
      throw new FarmingError("unsafe", "player is standing in a hazard");
  }
  control.check();
}

// ---------------------------------------------------------------------------
// Fishing
// ---------------------------------------------------------------------------

export type FishBiteContext = {
  bot: FarmingBotLike;
  elapsedMs: number;
  bobber?: FarmingEntityLike;
};

export type FishOptions = FarmingActionOptions & {
  /** Water block positions, or a resolver. Defaults to bot.findBlocks. */
  water?: Vec3 | Vec3[] | (() => Vec3 | Vec3[] | undefined);
  /** Explicit stand candidate(s), or a resolver. */
  stand?: Vec3 | Vec3[] | (() => Vec3 | Vec3[] | undefined);
  /** Water search radius when using findBlocks (default 32). */
  searchRadius?: number;
  /** Maximum stand-to-water reach (default 4.5). */
  waterReach?: number;
  /** Maximum bot-to-stand distance after approach (default 3.5). */
  standReach?: number;
  maxStandDistance?: number;
  maxWaterBlocks?: number;
  /** Bounded wait for a bite/catch after casting (default 30000ms). */
  castTimeoutMs?: number;
  /** Alias for castTimeoutMs. */
  biteTimeoutMs?: number;
  /** Wait for inventory pickup after reel/resolution (default 1500ms). */
  settleMs?: number;
  /** Use bot.fish() when present (default true). */
  useNativeFish?: boolean;
  /** Optional bite observer for manual cast/reel servers. */
  observeBite?: (context: FishBiteContext) => boolean;
};

export type FishingReceipt = {
  casts: number;
  caught: Record<string, number>;
  delta: Record<string, number>;
  elapsedMs: number;
};

function waterIsSafe(
  host: Host,
  point: Vec3,
  isSafe: ((point: Vec3, role: FarmingPointRole) => boolean) | undefined,
  allowUnknownBlock: boolean,
): boolean {
  const block = lookupBlock(host, point);
  if (block) {
    if (!WATER_NAMES.has(block.name)) return false;
  } else if (hasBlockLookup(host) && !allowUnknownBlock) {
    return false;
  }
  return safeCallback(isSafe, point, "water");
}

function resolveWaterPositions(
  host: Host,
  options: FishOptions,
): { positions: Vec3[]; injected: boolean } {
  const raw =
    typeof options.water === "function" ? options.water() : options.water;
  if (raw !== undefined) {
    return {
      positions: dedupePositions(normalizePositions(raw)),
      injected: true,
    };
  }
  const bot = host.bot;
  if (typeof bot.findBlocks !== "function")
    return { positions: [], injected: false };
  const radius = positiveNumber(options.searchRadius, 32);
  const registry = (bot.registry as any)?.blocksByName;
  const ids: number[] = [];
  if (registry && typeof registry === "object") {
    for (const name of ["water", "flowing_water"]) {
      const id = registry[name]?.id;
      if (typeof id === "number") ids.push(id);
    }
  }
  const matching =
    ids.length > 0
      ? ids
      : (block: any) =>
          block && typeof block.name === "string" && WATER_NAMES.has(block.name);
  let found: Vec3[] = [];
  try {
    found = normalizePositions(
      bot.findBlocks({
        matching,
        maxDistance: radius,
        count: positiveNumber(options.maxWaterBlocks, 32),
      }) ?? [],
    );
  } catch (error) {
    throw wrapError(error, "no_water", "water search failed");
  }
  const points = dedupePositions(found).filter((point) => {
    const block = lookupBlock(host, point);
    if (!block) return !hasBlockLookup(host);
    return WATER_NAMES.has(block.name);
  });
  return { positions: points, injected: false };
}

function deriveFishingStands(
  host: Host,
  waters: Vec3[],
  reach: number,
  maxStandDistance: number,
): Vec3[] {
  const botPos = botPosition(host.bot);
  const out: Vec3[] = [];
  const seen = new Set<string>();
  for (const water of waters) {
    const w = floorVec(water);
    for (let dx = -3; dx <= 3; dx++)
      for (let dz = -3; dz <= 3; dz++)
        for (const dy of [-1, 0, 1]) {
          if (dx === 0 && dz === 0) continue;
          const stand = w.offset(dx, dy, dz);
          const key = stand.toString();
          if (seen.has(key)) continue;
          if (blockCenter(stand).distanceTo(blockCenter(w)) > reach + 0.001)
            continue;
          if (
            botPos &&
            botPos.distanceTo(new Vec3(stand.x + 0.5, stand.y, stand.z + 0.5)) >
              maxStandDistance
          )
            continue;
          seen.add(key);
          out.push(stand);
          if (out.length >= 512) return out;
        }
  }
  return out;
}

function resolveFishingSpot(
  host: Host,
  options: FishOptions,
  waters: Vec3[],
  injected: boolean,
): { stand: Vec3; water: Vec3 } {
  const reach = positiveNumber(options.waterReach, 4.5);
  let unauthorizedWaters = 0;
  let unsafeWaters = 0;
  const validWaters: Vec3[] = [];
  for (const raw of waters) {
    const water = floorVec(raw);
    if (!authorizedPoint(options.zone, options.allowed, water)) {
      unauthorizedWaters++;
      continue;
    }
    if (!waterIsSafe(host, water, options.isSafe, injected || !hasBlockLookup(host))) {
      unsafeWaters++;
      continue;
    }
    validWaters.push(water);
  }
  if (!validWaters.length) {
    if (unauthorizedWaters > 0 && unsafeWaters === 0)
      throw new FarmingError(
        "unauthorized",
        "fishing water is outside the authorized area",
      );
    if (unsafeWaters > 0)
      throw new FarmingError("unsafe", "no safe water block for fishing");
    throw new FarmingError("no_water", "no water block found for fishing");
  }

  const explicit =
    typeof options.stand === "function" ? options.stand() : options.stand;
  const rawStands =
    explicit !== undefined
      ? normalizePositions(explicit)
      : deriveFishingStands(
          host,
          validWaters,
          reach,
          positiveNumber(options.maxStandDistance, 32),
        );
  if (!rawStands.length)
    throw new FarmingError("unsafe", "no safe fishing stand near water");

  const botPos = botPosition(host.bot);
  let unauthorizedStands = 0;
  let unsafeStands = 0;
  const candidates: { stand: Vec3; water: Vec3; distance: number }[] = [];
  for (const rawStand of rawStands) {
    const stand = floorVec(rawStand);
    if (!authorizedPoint(options.zone, options.allowed, stand)) {
      unauthorizedStands++;
      continue;
    }
    if (!safeStandAt(host, stand, options)) {
      unsafeStands++;
      continue;
    }
    let nearest: Vec3 | undefined;
    let nearestDistance = Infinity;
    for (const water of validWaters) {
      const distance = blockCenter(stand).distanceTo(blockCenter(water));
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = water;
      }
    }
    if (!nearest || nearestDistance > reach + 0.001) {
      unsafeStands++;
      continue;
    }
    candidates.push({
      stand,
      water: nearest,
      distance: botPos
        ? botPos.distanceTo(new Vec3(stand.x + 0.5, stand.y, stand.z + 0.5))
        : 0,
    });
  }
  if (!candidates.length) {
    if (unsafeStands === 0 && unauthorizedStands > 0)
      throw new FarmingError(
        "unauthorized",
        "fishing stand is outside the authorized area",
      );
    if (unsafeStands > 0)
      throw new FarmingError("unsafe", "no safe fishing stand near water");
    throw new FarmingError(
      "unauthorized",
      "fishing stand is outside the authorized area",
    );
  }
  candidates.sort(
    (a, b) =>
      a.distance - b.distance ||
      blockCenter(a.stand).distanceTo(blockCenter(a.water)) -
        blockCenter(b.stand).distanceTo(blockCenter(b.water)),
  );
  return { stand: candidates[0].stand, water: candidates[0].water };
}

async function goToFishingStand(
  host: Host,
  stand: Vec3,
  water: Vec3,
  options: FishOptions,
): Promise<void> {
  const control = host.control;
  const bot = host.bot;
  const reach = positiveNumber(options.waterReach, 4.5);
  const standReach = positiveNumber(options.standReach, 3.5);
  control.check();
  if (!safeStandAt(host, stand, options))
    throw new FarmingError("unsafe", "fishing stand became unsafe", {
      stand: pointTuple(stand),
    });
  if (host.approach) {
    try {
      await host.approach(stand, Math.min(standReach, 2.5));
    } catch (error) {
      throw wrapError(error, "unsafe", "could not reach fishing stand");
    }
    control.check();
  }
  const botPos = botPosition(bot);
  if (!botPos)
    throw new FarmingError("invalid_request", "bot position is not observable");
  const standDistance = botPos.distanceTo(blockCenter(stand));
  if (standDistance > standReach + 1)
    throw new FarmingError("unsafe", "bot is not at the fishing stand", {
      distance: standDistance,
      reach: standReach,
    });
  if (!authorizedPoint(options.zone, options.allowed, stand))
    throw new FarmingError(
      "unauthorized",
      "fishing stand is outside the authorized area",
    );
  if (!safeStandAt(host, stand, options))
    throw new FarmingError("unsafe", "fishing stand became unsafe");
  const block = lookupBlock(host, water);
  if (block && !WATER_NAMES.has(block.name))
    throw new FarmingError("no_water", "fishing water is no longer water");
  if (
    blockCenter(stand).distanceTo(blockCenter(water)) >
    reach + 0.001
  )
    throw new FarmingError("unsafe", "water is no longer within fishing reach");
  control.check();
}

async function waitForInventoryGain(
  host: Host,
  before: Record<string, number>,
  timeoutMs: number,
): Promise<Record<string, number> | undefined> {
  const control = host.control;
  control.check();
  const startedAt = control.now();
  const ownDeadline = startedAt + Math.max(0, timeoutMs);
  let iterations = 0;
  for (;;) {
    control.check();
    const after = readInventoryCounts(host.bot);
    if (!after)
      throw new FarmingError("invalid_request", "inventory is not observable");
    const delta = inventoryDelta(before, after);
    if (Object.values(delta).some((value) => value > 0)) return after;
    const now = control.now();
    const deadline =
      control.deadline === undefined
        ? ownDeadline
        : Math.min(ownDeadline, control.deadline);
    if (now >= deadline || ++iterations > 1_000_000) {
      if (
        control.deadline !== undefined &&
        control.deadline <= ownDeadline &&
        now >= control.deadline
      )
        throw new FarmingError("timeout", "fishing operation timed out", {
          timeoutMs,
        });
      return undefined;
    }
    await control.sleep(Math.max(1, Math.min(control.pollMs, deadline - now)));
  }
}

function findBobber(bot: FarmingBotLike): FarmingEntityLike | undefined {
  const bobberName = /^(?:fishing_bobber|fishing_hook|bobber)$/i;
  const check = (entity: unknown): FarmingEntityLike | undefined => {
    if (!isRecord(entity) || entity.isValid === false) return undefined;
    return typeof entity.name === "string" && bobberName.test(entity.name)
      ? (entity as FarmingEntityLike)
      : undefined;
  };
  const entities = bot.entities;
  if (Array.isArray(entities)) {
    for (const entity of entities) {
      const found = check(entity);
      if (found) return found;
    }
  } else if (entities && typeof entities === "object") {
    for (const entity of Object.values(entities)) {
      const found = check(entity);
      if (found) return found;
    }
  }
  if (typeof bot.nearestEntity === "function") {
    try {
      const found = bot.nearestEntity(
        (entity: FarmingEntityLike) =>
          entity?.isValid !== false &&
          typeof entity.name === "string" &&
          bobberName.test(entity.name),
      );
      const valid = check(found);
      if (valid) return valid;
    } catch {
      // ignore optional bobber lookup
    }
  }
  return undefined;
}

async function waitForManualBite(
  host: Host,
  options: FishOptions,
  before: Record<string, number>,
  timeoutMs: number,
  startedAt: number,
): Promise<{ kind: "caught" } | { kind: "bite" }> {
  const control = host.control;
  control.check();
  const ownDeadline = control.now() + Math.max(0, timeoutMs);
  let iterations = 0;
  for (;;) {
    control.check();
    const after = readInventoryCounts(host.bot);
    if (!after)
      throw new FarmingError("invalid_request", "inventory is not observable");
    const delta = inventoryDelta(before, after);
    if (Object.values(delta).some((value) => value > 0))
      return { kind: "caught" };
    const bobber = findBobber(host.bot);
    if (
      bobber &&
      (bobber.biting === true ||
        metadataValue(host.bot, bobber, "biting") === true)
    )
      return { kind: "bite" };
    if (options.observeBite) {
      let bite = false;
      try {
        bite = !!options.observeBite({
          bot: host.bot,
          elapsedMs: Math.max(0, control.now() - startedAt),
          ...(bobber ? { bobber } : {}),
        });
      } catch (error) {
        throw wrapError(error, "unverified", "fishing bite observation failed");
      }
      control.check();
      if (bite) return { kind: "bite" };
    }
    const now = control.now();
    const deadline =
      control.deadline === undefined
        ? ownDeadline
        : Math.min(ownDeadline, control.deadline);
    if (now >= deadline || ++iterations > 1_000_000) {
      if (
        control.deadline !== undefined &&
        control.deadline <= ownDeadline &&
        now >= control.deadline
      )
        throw new FarmingError("timeout", "fishing operation timed out", {
          timeoutMs,
        });
      throw new FarmingError(
        "timeout",
        "timed out waiting for a fishing bite",
        { castTimeoutMs: timeoutMs, elapsedMs: Math.max(0, now - startedAt) },
      );
    }
    await control.sleep(Math.max(1, Math.min(control.pollMs, deadline - now)));
  }
}

async function fishOne(
  host: Host,
  options: FishOptions,
): Promise<FishingReceipt> {
  const bot = host.bot;
  const control = host.control;
  const startedAt = control.now();
  control.check();

  const before = requireInventoryCounts(host);
  if (inventoryFull(bot))
    throw new FarmingError(
      "inventory_full",
      "inventory is full; fishing catch cannot be collected",
    );
  const rod = findInventoryItem(bot, "fishing_rod");
  if (!rod)
    throw new FarmingError("missing_rod", "no fishing_rod in inventory");
  if (!hasDurabilityForUse(rod))
    throw new FarmingError("missing_rod", "fishing_rod has no durability left");

  const resolvedWater = resolveWaterPositions(host, options);
  if (!resolvedWater.positions.length)
    throw new FarmingError("no_water", "no water block found for fishing");
  const { stand, water } = resolveFishingSpot(
    host,
    options,
    resolvedWater.positions,
    resolvedWater.injected,
  );
  control.check();
  await goToFishingStand(host, stand, water, options);
  control.check();
  if (inventoryFull(bot))
    throw new FarmingError(
      "inventory_full",
      "inventory is full; fishing catch cannot be collected",
    );

  const previous = heldName(bot);
  let castAttempted = false;
  let equipped = false;
  try {
    await equipItem(host, rod);
    equipped = true;
    control.check();
    const castTimeout = positiveNumber(
      options.castTimeoutMs ?? options.biteTimeoutMs,
      30000,
    );
    const settleMs = nonNegativeNumber(options.settleMs, 1500);
    const useNative =
      options.useNativeFish !== false && typeof bot.fish === "function";

    if (useNative) {
      castAttempted = true;
      let settled = false;
      let failure: unknown;
      const promise = Promise.resolve().then(() => bot.fish!());
      promise.then(
        () => {
          settled = true;
        },
        (error: unknown) => {
          failure = error;
          settled = true;
        },
      );
      promise.catch(() => {});
      await waitForValue(
        host,
        castTimeout,
        () => (settled ? true : undefined),
        "timeout",
        "timed out waiting for fishing catch",
        { castTimeoutMs: castTimeout },
      );
      if (failure !== undefined)
        throw wrapError(failure, "unverified", "fishing cast failed");
      control.check();
      const after = await waitForInventoryGain(host, before, settleMs);
      if (!after) {
        if (inventoryFull(bot))
          throw new FarmingError(
            "inventory_full",
            "inventory is full; fishing catch was not collected",
          );
        throw new FarmingError(
          "unverified",
          "fishing resolved without a verified inventory gain",
        );
      }
      const delta = inventoryDelta(before, after);
      const caught = positiveDelta(delta);
      if (!Object.keys(caught).length)
        throw new FarmingError(
          "unverified",
          "fishing produced no positive inventory delta",
        );
      return {
        casts: 1,
        caught,
        delta,
        elapsedMs: Math.max(0, control.now() - startedAt),
      };
    }

    if (typeof bot.activateItem !== "function")
      throw new FarmingError(
        "unverified",
        "bot has neither fish() nor activateItem() to cast",
      );
    castAttempted = true;
    try {
      await bot.activateItem();
    } catch (error) {
      throw wrapError(error, "unverified", "fishing cast failed");
    }
    control.check();
    const outcome = await waitForManualBite(
      host,
      options,
      before,
      castTimeout,
      startedAt,
    );
    if (outcome.kind === "caught") {
      const after = requireInventoryCounts(host);
      const delta = inventoryDelta(before, after);
      const caught = positiveDelta(delta);
      if (!Object.keys(caught).length)
        throw new FarmingError(
          "unverified",
          "fishing produced no positive inventory delta",
        );
      return {
        casts: 1,
        caught,
        delta,
        elapsedMs: Math.max(0, control.now() - startedAt),
      };
    }
    control.check();
    try {
      await bot.activateItem();
    } catch (error) {
      throw wrapError(error, "unverified", "fishing reel failed");
    }
    control.check();
    const after = await waitForInventoryGain(host, before, settleMs);
    if (!after) {
      if (inventoryFull(bot))
        throw new FarmingError(
          "inventory_full",
          "inventory is full; fishing catch was not collected",
        );
      throw new FarmingError(
        "unverified",
        "fishing catch was not confirmed by inventory gain",
      );
    }
    const delta = inventoryDelta(before, after);
    const caught = positiveDelta(delta);
    if (!Object.keys(caught).length)
      throw new FarmingError(
        "unverified",
        "fishing produced no positive inventory delta",
      );
    return {
      casts: 1,
      caught,
      delta,
      elapsedMs: Math.max(0, control.now() - startedAt),
    };
  } finally {
    if (castAttempted) safeDeactivate(bot);
    if (equipped && previous && previous !== "fishing_rod") {
      try {
        await restoreHeld(host, previous);
      } catch {
        // best effort
      }
    }
  }
}

/** Catch one fish (or junk/treasure) with verified inventory gain. */
export async function fishOnce(
  actor: FarmingActor,
  options: FishOptions = {},
): Promise<FishingReceipt> {
  const host = resolveHost(actor, options);
  return fishOne(host, options);
}

/** Run up to `count` verified fishing casts under one shared lease/deadline. */
export async function fishBatch(
  actor: FarmingActor,
  count: number,
  options: FishOptions = {},
): Promise<FishingReceipt> {
  if (!Number.isSafeInteger(count) || count <= 0)
    throw new FarmingError(
      "invalid_request",
      "fishBatch count must be a positive integer",
    );
  const host = resolveHost(actor, options);
  const startedAt = host.control.now();
  let casts = 0;
  const caught: Record<string, number> = {};
  const delta: Record<string, number> = {};
  for (let i = 0; i < count; i++) {
    try {
      const receipt = await fishOne(host, options);
      casts += receipt.casts;
      addPositiveCounts(caught, receipt.caught);
      addSignedCounts(delta, receipt.delta);
    } catch (error) {
      if (
        error instanceof FarmingError &&
        (casts > 0 || Object.keys(caught).length > 0)
      ) {
        const partial = {
          casts,
          caught: { ...caught },
          delta: { ...delta },
          elapsedMs: Math.max(0, host.control.now() - startedAt),
        };
        throw new FarmingError(
          error.code,
          error.message,
          { ...(error.details ?? {}), partial },
          { cause: error.cause ?? error },
        );
      }
      throw error;
    }
  }
  return {
    casts,
    caught,
    delta,
    elapsedMs: Math.max(0, host.control.now() - startedAt),
  };
}

// ---------------------------------------------------------------------------
// Animal breeding and shearing
// ---------------------------------------------------------------------------

export const BREEDING_FOODS: Readonly<Record<string, readonly string[]>> =
  Object.freeze({
    cow: Object.freeze(["wheat"]),
    mooshroom: Object.freeze(["wheat"]),
    sheep: Object.freeze(["wheat"]),
    pig: Object.freeze(["carrot", "potato", "beetroot"]),
    chicken: Object.freeze([
      "wheat_seeds",
      "beetroot_seeds",
      "melon_seeds",
      "pumpkin_seeds",
      "torchflower_seeds",
      "pitcher_pod",
    ]),
    rabbit: Object.freeze(["dandelion", "carrot", "golden_carrot"]),
  });

export const BREEDING_SPECIES: readonly string[] = Object.freeze(
  Object.keys(BREEDING_FOODS),
);

export type BreedingObservationContext = {
  bot: FarmingBotLike;
  species: string;
  parents: FarmingEntityLike[];
  food: string;
  consumed: number;
  counts: Record<string, number>;
  elapsedMs: number;
  offspring?: FarmingEntityLike;
  events: string[];
};

export type BreedAnimalsOptions = FarmingActionOptions & {
  species?: string | readonly string[];
  foods?: Record<string, string | readonly string[]>;
  radius?: number;
  minHealth?: number;
  minFood?: number;
  threatRadius?: number;
  isThreat?: (bot: FarmingBotLike) => boolean;
  isAdult?: (entity: FarmingEntityLike) => boolean;
  isBreedingCooldown?: (
    entity: FarmingEntityLike,
    now: number,
  ) => boolean;
  isInLove?: (entity: FarmingEntityLike) => boolean;
  observeBreeding?: (context: BreedingObservationContext) => boolean | void;
  feedTimeoutMs?: number;
  birthTimeoutMs?: number;
  offspringRadius?: number;
  interactReach?: number;
  standReach?: number;
  stand?: Vec3 | Vec3[];
};

export type BreedAnimalsReceipt = {
  species: string;
  parentIds: (number | undefined)[];
  food: string;
  consumed: Record<string, number>;
  offspringId?: number;
  verified: boolean;
  evidence: string[];
  elapsedMs: number;
};

export type ShearingObservationContext = {
  bot: FarmingBotLike;
  entity: FarmingEntityLike;
  sheepId?: number;
  before: Record<string, number>;
  current: Record<string, number>;
  delta: Record<string, number>;
  elapsedMs: number;
};

export type ShearSheepOptions = FarmingActionOptions & {
  radius?: number;
  minHealth?: number;
  minFood?: number;
  threatRadius?: number;
  isThreat?: (bot: FarmingBotLike) => boolean;
  isAdult?: (entity: FarmingEntityLike) => boolean;
  isSheared?: (entity: FarmingEntityLike) => boolean;
  observeShearing?: (context: ShearingObservationContext) => boolean | void;
  settleTimeoutMs?: number;
  interactReach?: number;
  standReach?: number;
  stand?: Vec3 | Vec3[];
};

export type ShearingReceipt = {
  sheepId?: number;
  sheared: number;
  wool: Record<string, number>;
  delta: Record<string, number>;
  verified: boolean;
  evidence: string[];
  elapsedMs: number;
};

function resolveBreedingFoods(
  options: BreedAnimalsOptions,
): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = {};
  for (const [species, foods] of Object.entries(BREEDING_FOODS))
    out[species] = foods;
  if (options.foods !== undefined) {
    if (!isRecord(options.foods))
      throw new FarmingError(
        "invalid_request",
        "breedAnimals foods must be a species-to-food map",
      );
    for (const [rawSpecies, rawFoods] of Object.entries(options.foods)) {
      const species = rawSpecies.trim().toLowerCase();
      if (!species)
        throw new FarmingError(
          "invalid_request",
          "breeding species override must not be empty",
        );
      const foods =
        typeof rawFoods === "string"
          ? [rawFoods]
          : Array.isArray(rawFoods)
            ? [...rawFoods]
            : [];
      const cleaned = foods
        .map((food) => (typeof food === "string" ? food.trim() : ""))
        .filter(Boolean);
      if (!cleaned.length)
        throw new FarmingError(
          "invalid_request",
          `no breeding food configured for ${species}`,
        );
      out[species] = cleaned;
    }
  }
  return out;
}

function resolveBreedingSpecies(
  options: BreedAnimalsOptions,
  foods: Record<string, readonly string[]>,
): string[] {
  const raw = options.species;
  const list =
    raw === undefined
      ? BREEDING_SPECIES
      : typeof raw === "string"
        ? [raw]
        : Array.isArray(raw)
          ? raw
          : [];
  const out: string[] = [];
  if (!list.length)
    throw new FarmingError(
      "invalid_request",
      "at least one breeding species must be configured",
    );
  for (const entry of list) {
    if (typeof entry !== "string" || !entry.trim())
      throw new FarmingError(
        "invalid_request",
        "breeding species names must be non-empty strings",
      );
    const name = entry.trim().toLowerCase();
    if (!foods[name])
      throw new FarmingError(
        "invalid_request",
        `unsupported breeding species: ${name}`,
      );
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

function animalFoodsAvailable(
  counts: Record<string, number>,
  foods: readonly string[],
): string | undefined {
  return foods.find((food) => (counts[food] ?? 0) >= 2);
}

export async function breedAnimals(
  actor: FarmingActor,
  options: BreedAnimalsOptions = {},
): Promise<BreedAnimalsReceipt> {
  const host = resolveHost(actor, options);
  const bot = host.bot;
  const control = host.control;
  const startedAt = control.now();
  control.check();
  assertSafeBotContext(host, options);
  const radius = positiveNumber(options.radius, 24);
  const foods = resolveBreedingFoods(options);
  const speciesList = resolveBreedingSpecies(options, foods);
  const botPos = botPosition(bot);
  if (!botPos)
    throw new FarmingError("invalid_request", "bot position is not observable");
  const beforeCounts = requireInventoryCounts(host);

  const candidates = collectEntities(
    host,
    radius,
    (entity) =>
      typeof entity.name === "string" && speciesList.includes(entity.name),
    128,
  );
  if (!candidates.length)
    throw new FarmingError(
      "missing_animal",
      "no allowed breedable animals within radius",
      { radius, species: speciesList },
    );

  const now = control.now();
  let sawUnauthorized = 0;
  let sawUnsafe = 0;
  let sawImmature = 0;
  let sawCooldown = 0;
  const eligible: {
    entity: FarmingEntityLike;
    species: string;
    pos: Vec3;
    distance: number;
  }[] = [];
  for (const entity of candidates) {
    const species = String(entity.name);
    const pos = pointFrom(entity.position);
    if (!pos) continue;
    if (!authorizedPoint(options.zone, options.allowed, pos)) {
      sawUnauthorized++;
      continue;
    }
    if (!safeCallback(options.isSafe, pos, "animal")) {
      sawUnsafe++;
      continue;
    }
    if (!isAdultEntity(bot, entity, options.isAdult)) {
      sawImmature++;
      continue;
    }
    if (
      entityInBreedingCooldown(
        bot,
        entity,
        options.isBreedingCooldown,
        now,
      )
    ) {
      sawCooldown++;
      continue;
    }
    eligible.push({
      entity,
      species,
      pos,
      distance: botPos.distanceTo(pos),
    });
  }
  if (!eligible.length) {
    if (sawUnauthorized > 0 && sawUnsafe === 0)
      throw new FarmingError(
        "unauthorized",
        "no breedable animals inside the authorized area",
        { count: sawUnauthorized },
      );
    if (sawUnsafe > 0)
      throw new FarmingError(
        "unsafe",
        "no breedable animals at safe locations",
        { count: sawUnsafe },
      );
    throw new FarmingError(
      "missing_animal",
      "no breedable adult animals in authorized safe area",
      { babies: sawImmature, cooldown: sawCooldown },
    );
  }

  const groups = new Map<
    string,
    { entity: FarmingEntityLike; species: string; pos: Vec3; distance: number }[]
  >();
  for (const entry of eligible) {
    const list = groups.get(entry.species) ?? [];
    list.push(entry);
    groups.set(entry.species, list);
  }
  let chosenSpecies: string | undefined;
  let chosenPair:
    | [
        { entity: FarmingEntityLike; pos: Vec3; distance: number },
        { entity: FarmingEntityLike; pos: Vec3; distance: number },
      ]
    | undefined;
  let bestScore = Infinity;
  for (const species of speciesList) {
    const list = (groups.get(species) ?? [])
      .slice()
      .sort((a, b) => a.distance - b.distance);
    if (list.length < 2) continue;
    const score = list[0].distance + list[1].distance;
    if (
      !chosenPair ||
      score < bestScore ||
      (score === bestScore &&
        speciesList.indexOf(species) <
          speciesList.indexOf(chosenSpecies ?? species))
    ) {
      chosenSpecies = species;
      chosenPair = [list[0], list[1]];
      bestScore = score;
    }
  }
  if (!chosenPair || !chosenSpecies)
    throw new FarmingError(
      "missing_animal",
      "need two adult animals of the same allowed species",
      { eligible: eligible.length, species: speciesList },
    );

  const foodList = foods[chosenSpecies];
  const foodName = animalFoodsAvailable(beforeCounts, foodList);
  if (!foodName) {
    const anyCarried = foodList.find((food) => (beforeCounts[food] ?? 0) > 0);
    throw new FarmingError(
      "missing_food",
      anyCarried
        ? `insufficient ${chosenSpecies} breeding food (need 2)`
        : `missing ${chosenSpecies} breeding food`,
      {
        species: chosenSpecies,
        foods: foodList,
        carried: Object.fromEntries(
          foodList.map((food) => [food, beforeCounts[food] ?? 0]),
        ),
      },
    );
  }
  const initialFoodCount = beforeCounts[foodName] ?? 0;
  const parents = chosenPair.map((entry) => entry.entity);
  const snapshotRange = Math.max(
    radius,
    positiveNumber(options.offspringRadius, 10),
  );
  const beforeEntities = collectEntities(
    host,
    snapshotRange,
    () => true,
    256,
  );
  const beforeRefs = new Set(beforeEntities);
  const beforeIds = new Set(
    beforeEntities
      .filter((entity) => entity.id !== undefined)
      .map((entity) => entity.id),
  );
  const events: string[] = [];
  let xpEvent = false;
  let xpBefore: unknown;
  try {
    xpBefore = (bot.experience as { points?: unknown } | undefined)?.points;
  } catch {
    xpBefore = undefined;
  }
  const removeXpListener = attachBotListener(bot, "experience", () => {
    xpEvent = true;
    events.push("experience");
  });
  const previous = heldName(bot);
  let interacted = false;
  let equipped = false;

  const markUsed = () => {
    interacted = true;
  };

  try {
    const foodItem = findInventoryItem(bot, foodName);
    if (!foodItem)
      throw new FarmingError(
        "missing_food",
        "breeding food is not present in inventory",
        { food: foodName },
      );
    await equipItem(host, foodItem);
    equipped = true;
    control.check();

    const feedTimeout = positiveNumber(options.feedTimeoutMs, 1000);
    const feedParent = async (
      entity: FarmingEntityLike,
      phase: "first" | "second",
    ) => {
      control.check();
      if (entity.isValid === false)
        throw new FarmingError(
          "unverified",
          `breeding ${phase} parent became invalid`,
        );
      const pos = pointFrom(entity.position);
      if (!pos)
        throw new FarmingError(
          "unverified",
          `breeding ${phase} parent position unavailable`,
        );
      if (!authorizedPoint(options.zone, options.allowed, pos))
        throw new FarmingError(
          "unauthorized",
          `breeding ${phase} parent left the authorized area`,
        );
      if (!safeCallback(options.isSafe, pos, "animal"))
        throw new FarmingError(
          "unsafe",
          `breeding ${phase} parent moved to an unsafe location`,
        );
      if (!isAdultEntity(bot, entity, options.isAdult))
        throw new FarmingError(
          "missing_animal",
          `breeding ${phase} parent is no longer an adult`,
        );
      if (
        entityInBreedingCooldown(
          bot,
          entity,
          options.isBreedingCooldown,
          control.now(),
        )
      )
        throw new FarmingError(
          "not_ready",
          `breeding ${phase} parent is on cooldown`,
        );
      const beforeFeed = requireInventoryCounts(host);
      const carried = beforeFeed[foodName] ?? 0;
      if (carried <= 0)
        throw new FarmingError(
          "missing_food",
          "breeding food ran out before the next feeding",
          { food: foodName },
        );
      await approachEntitySafely(host, entity, options, "animal");
      control.check();
      if (entityInvalid(entity))
        throw new FarmingError(
          "unverified",
          `breeding ${phase} parent disappeared before feeding`,
        );
      const posNow = pointFrom(entity.position);
      const botPosNow = botPosition(bot);
      if (!posNow || !botPosNow)
        throw new FarmingError(
          "unverified",
          `breeding ${phase} parent position unavailable`,
        );
      if (
        botPosNow.distanceTo(posNow) >
        positiveNumber(options.interactReach, 4) + 0.75
      )
        throw new FarmingError(
          "unsafe",
          `breeding ${phase} parent is out of reach`,
        );
      if (
        typeof bot.activateEntity !== "function" &&
        typeof bot.useEntity !== "function"
      )
        throw new FarmingError(
          "unverified",
          "bot cannot interact with entities",
        );
      control.check();
      markUsed();
      try {
        if (typeof bot.activateEntity === "function")
          await bot.activateEntity(entity);
        else await bot.useEntity(entity);
      } catch (error) {
        throw wrapError(
          error,
          "unverified",
          `breeding ${phase} feeding interaction failed`,
        );
      }
      control.check();
      await waitForValue(
        host,
        feedTimeout,
        () => {
          const counts = requireInventoryCounts(host);
          const consumed = carried - (counts[foodName] ?? 0);
          return consumed >= 1 ? consumed : undefined;
        },
        "unverified",
        `${phase} feeding did not verify ${foodName} consumption`,
        {
          phase,
          food: foodName,
          before: carried,
          entityId: entity.id,
        },
      );
    };

    await feedParent(parents[0], "first");
    await feedParent(parents[1], "second");

    const birthTimeout = positiveNumber(options.birthTimeoutMs, 5000);
    const offspringRadius = positiveNumber(options.offspringRadius, 10);
    const ownDeadline = control.now() + birthTimeout;
    const evidenceSet = new Set<string>();
    let iterations = 0;
    for (;;) {
      control.check();
      const counts = requireInventoryCounts(host);
      const consumed = Math.max(
        0,
        initialFoodCount - (counts[foodName] ?? 0),
      );
      const nowEvidence = new Set<string>();
      if (consumed >= 2) nowEvidence.add("food_consumed");

      const currentRange = Math.max(radius, offspringRadius);
      const current = collectEntities(host, currentRange, () => true, 256);
      let offspring: FarmingEntityLike | undefined;
      for (const entity of current) {
        const isNew =
          entity.id !== undefined
            ? !beforeIds.has(entity.id)
            : !beforeRefs.has(entity);
        if (!isNew) continue;
        if (entity.name !== chosenSpecies) continue;
        const position = pointFrom(entity.position);
        if (!position) continue;
        const nearParent = parents.some((parent) => {
          const parentPos = pointFrom(parent.position);
          return (
            parentPos &&
            position.distanceTo(parentPos) <=
              offspringRadius + 0.75
          );
        });
        if (!nearParent) continue;
        offspring = entity;
        break;
      }
      if (offspring) nowEvidence.add("offspring_entity");
      if (
        parents.some((parent) =>
          entityInLove(bot, parent, options.isInLove),
        )
      )
        nowEvidence.add("love_metadata");
      const currentXp = (bot.experience as { points?: unknown } | undefined)
        ?.points;
      if (
        xpEvent ||
        events.includes("experience") ||
        (typeof xpBefore === "number" &&
          typeof currentXp === "number" &&
          currentXp !== xpBefore)
      )
        nowEvidence.add("xp_event");
      if (
        current.some((entity) => {
          const isNew =
            entity.id !== undefined
              ? !beforeIds.has(entity.id)
              : !beforeRefs.has(entity);
          return isNew && entity.name === "experience_orb";
        })
      )
        nowEvidence.add("xp_event");
      if (options.observeBreeding) {
        let confirmed = false;
        try {
          confirmed = !!options.observeBreeding({
            bot,
            species: chosenSpecies,
            parents,
            food: foodName,
            consumed,
            counts: { ...counts },
            elapsedMs: Math.max(0, control.now() - startedAt),
            ...(offspring ? { offspring } : {}),
            events: [...events, ...nowEvidence],
          });
        } catch (error) {
          throw wrapError(error, "unverified", "breeding observation failed");
        }
        control.check();
        if (confirmed) nowEvidence.add("server_confirmation");
      }
      for (const item of nowEvidence) evidenceSet.add(item);
      const confirmedOutcome =
        evidenceSet.has("offspring_entity") ||
        evidenceSet.has("love_metadata") ||
        evidenceSet.has("xp_event") ||
        evidenceSet.has("server_confirmation");
      if (consumed >= 2 && confirmedOutcome) {
        const evidence = [...evidenceSet].sort();
        return {
          species: chosenSpecies,
          parentIds: parents.map((parent) => parent.id),
          food: foodName,
          consumed: { [foodName]: consumed },
          ...(offspring?.id !== undefined
            ? { offspringId: offspring.id }
            : {}),
          verified: true,
          evidence,
          elapsedMs: Math.max(0, control.now() - startedAt),
        };
      }
      const now = control.now();
      const deadline =
        control.deadline === undefined
          ? ownDeadline
          : Math.min(ownDeadline, control.deadline);
      if (now >= deadline || ++iterations > 1_000_000) {
        if (
          control.deadline !== undefined &&
          control.deadline <= ownDeadline &&
          now >= control.deadline
        )
          throw new FarmingError("timeout", "breeding operation timed out", {
            consumed,
            evidence: [...evidenceSet],
          });
        throw new FarmingError(
          "unverified",
          "breeding was not confirmed by offspring, love state, XP or server observation",
          { consumed, evidence: [...evidenceSet] },
        );
      }
      await control.sleep(
        Math.max(1, Math.min(control.pollMs, deadline - now)),
      );
    }
  } finally {
    removeXpListener();
    if (interacted || equipped) safeDeactivate(bot);
    if (equipped && previous && previous !== foodName) {
      try {
        await restoreHeld(host, previous);
      } catch {
        // best effort
      }
    }
  }
}

export async function shearSheep(
  actor: FarmingActor,
  options: ShearSheepOptions = {},
): Promise<ShearingReceipt> {
  const host = resolveHost(actor, options);
  const bot = host.bot;
  const control = host.control;
  const startedAt = control.now();
  control.check();
  assertSafeBotContext(host, options);
  const radius = positiveNumber(options.radius, 24);
  const before = requireInventoryCounts(host);
  const shears = findInventoryItem(bot, "shears");
  if (!shears)
    throw new FarmingError(
      "missing_tool",
      "shears are required to shear a sheep",
    );
  if (!hasDurabilityForUse(shears))
    throw new FarmingError("missing_tool", "shears have no durability left");
  const botPos = botPosition(bot);
  if (!botPos)
    throw new FarmingError("invalid_request", "bot position is not observable");
  const sheep = collectEntities(
    host,
    radius,
    (entity) => entity.name === "sheep",
    128,
  );
  if (!sheep.length)
    throw new FarmingError(
      "missing_animal",
      "no sheep found within radius",
      { radius },
    );

  let sawUnauthorized = 0;
  let sawUnsafe = 0;
  let sawBaby = 0;
  let sawSheared = 0;
  const eligible: {
    entity: FarmingEntityLike;
    pos: Vec3;
    distance: number;
  }[] = [];
  for (const entity of sheep) {
    const pos = pointFrom(entity.position);
    if (!pos) continue;
    if (!authorizedPoint(options.zone, options.allowed, pos)) {
      sawUnauthorized++;
      continue;
    }
    if (!safeCallback(options.isSafe, pos, "animal")) {
      sawUnsafe++;
      continue;
    }
    if (!isAdultEntity(bot, entity, options.isAdult)) {
      sawBaby++;
      continue;
    }
    if (entityIsSheared(bot, entity, options.isSheared)) {
      sawSheared++;
      continue;
    }
    eligible.push({ entity, pos, distance: botPos.distanceTo(pos) });
  }
  if (!eligible.length) {
    if (sawUnauthorized > 0 && sawUnsafe === 0)
      throw new FarmingError(
        "unauthorized",
        "no sheep inside the authorized area",
      );
    if (sawUnsafe > 0)
      throw new FarmingError("unsafe", "no sheep at a safe location");
    throw new FarmingError(
      "missing_animal",
      "no unsheared adult sheep in the authorized safe area",
      { babies: sawBaby, alreadySheared: sawSheared },
    );
  }
  eligible.sort((a, b) => a.distance - b.distance);
  const chosen = eligible[0];
  const entity = chosen.entity;
  const previous = heldName(bot);
  let interacted = false;
  let equipped = false;
  try {
    await approachEntitySafely(host, entity, options, "animal");
    control.check();
    if (entity.isValid === false)
      throw new FarmingError(
        "unverified",
        "sheep disappeared before shearing",
      );
    if (!isAdultEntity(bot, entity, options.isAdult))
      throw new FarmingError("missing_animal", "selected sheep is not an adult");
    if (entityIsSheared(bot, entity, options.isSheared))
      throw new FarmingError("not_ready", "selected sheep is already sheared");
    const posNow = pointFrom(entity.position);
    const botPosNow = botPosition(bot);
    if (!posNow || !botPosNow)
      throw new FarmingError("unverified", "sheep position unavailable");
    if (
      botPosNow.distanceTo(posNow) >
      positiveNumber(options.interactReach, 4) + 0.75
    )
      throw new FarmingError("unsafe", "sheep is out of reach");
    if (!authorizedPoint(options.zone, options.allowed, posNow))
      throw new FarmingError(
        "unauthorized",
        "sheep moved outside the authorized area",
      );
    if (!safeCallback(options.isSafe, posNow, "animal"))
      throw new FarmingError("unsafe", "sheep moved to an unsafe location");

    await equipItem(host, shears);
    equipped = true;
    control.check();
    if (
      typeof bot.activateEntity !== "function" &&
      typeof bot.useEntity !== "function"
    )
      throw new FarmingError("unverified", "bot cannot interact with entities");
    control.check();
    interacted = true;
    try {
      if (typeof bot.activateEntity === "function")
        await bot.activateEntity(entity);
      else await bot.useEntity(entity);
    } catch (error) {
      throw wrapError(error, "unverified", "shearing interaction failed");
    }
    control.check();
    const settle = positiveNumber(options.settleTimeoutMs, 1500);
    const ownDeadline = control.now() + settle;
    let iterations = 0;
    for (;;) {
      control.check();
      const current = requireInventoryCounts(host);
      const delta = inventoryDelta(before, current);
      const positive = positiveDelta(delta);
      const wool: Record<string, number> = {};
      for (const [name, count] of Object.entries(positive)) {
        if (name === "wool" || name.endsWith("_wool")) wool[name] = count;
      }
      const shearedNow = entityIsSheared(bot, entity, options.isSheared);
      const evidence: string[] = [];
      if (Object.keys(wool).length > 0) {
        evidence.push("wool_inventory_delta");
        if (shearedNow) evidence.push("sheared_metadata");
        if (options.observeShearing) {
          let confirmed = false;
          try {
            confirmed = !!options.observeShearing({
              bot,
              entity,
              ...(entity.id !== undefined ? { sheepId: entity.id } : {}),
              before: { ...before },
              current: { ...current },
              delta,
              elapsedMs: Math.max(0, control.now() - startedAt),
            });
          } catch (error) {
            throw wrapError(error, "unverified", "shearing observation failed");
          }
          control.check();
          if (confirmed) evidence.push("server_confirmation");
        }
        return {
          ...(entity.id !== undefined ? { sheepId: entity.id } : {}),
          sheared: 1,
          wool,
          delta,
          verified: true,
          evidence: [...new Set(evidence)],
          elapsedMs: Math.max(0, control.now() - startedAt),
        };
      }
      if (shearedNow) {
        evidence.push("sheared_metadata");
        if (options.observeShearing) {
          let confirmed = false;
          try {
            confirmed = !!options.observeShearing({
              bot,
              entity,
              ...(entity.id !== undefined ? { sheepId: entity.id } : {}),
              before: { ...before },
              current: { ...current },
              delta,
              elapsedMs: Math.max(0, control.now() - startedAt),
            });
          } catch (error) {
            throw wrapError(error, "unverified", "shearing observation failed");
          }
          control.check();
          if (confirmed) evidence.push("server_confirmation");
        }
        return {
          ...(entity.id !== undefined ? { sheepId: entity.id } : {}),
          sheared: 1,
          wool: {},
          delta,
          verified: true,
          evidence,
          elapsedMs: Math.max(0, control.now() - startedAt),
        };
      }
      if (options.observeShearing) {
        let confirmed = false;
        try {
          confirmed = !!options.observeShearing({
            bot,
            entity,
            ...(entity.id !== undefined ? { sheepId: entity.id } : {}),
            before: { ...before },
            current: { ...current },
            delta,
            elapsedMs: Math.max(0, control.now() - startedAt),
          });
        } catch (error) {
          throw wrapError(error, "unverified", "shearing observation failed");
        }
        control.check();
        if (confirmed) {
          return {
            ...(entity.id !== undefined ? { sheepId: entity.id } : {}),
            sheared: 1,
            wool: {},
            delta,
            verified: true,
            evidence: ["server_confirmation"],
            elapsedMs: Math.max(0, control.now() - startedAt),
          };
        }
      }
      const now = control.now();
      const deadline =
        control.deadline === undefined
          ? ownDeadline
          : Math.min(ownDeadline, control.deadline);
      if (now >= deadline || ++iterations > 1_000_000) {
        if (
          control.deadline !== undefined &&
          control.deadline <= ownDeadline &&
          now >= control.deadline
        )
          throw new FarmingError("timeout", "shearing operation timed out", {
            settleTimeoutMs: settle,
          });
        if (inventoryFull(bot))
          throw new FarmingError(
            "inventory_full",
            "inventory is full; sheared wool was not collected",
          );
        throw new FarmingError(
          "unverified",
          "shearing was not confirmed by wool gain or sheared metadata",
          { delta },
        );
      }
      await control.sleep(
        Math.max(1, Math.min(control.pollMs, deadline - now)),
      );
    }
  } finally {
    if (interacted || equipped) safeDeactivate(bot);
    if (equipped && previous && previous !== "shears") {
      try {
        await restoreHeld(host, previous);
      } catch {
        // best effort
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Saplings and timber cycle
// ---------------------------------------------------------------------------

export const SAPLING_SPECIES = Object.freeze({
  oak: "oak_sapling",
  spruce: "spruce_sapling",
  birch: "birch_sapling",
  jungle: "jungle_sapling",
  acacia: "acacia_sapling",
  dark_oak: "dark_oak_sapling",
  cherry: "cherry_sapling",
  mangrove: "mangrove_propagule",
} as const);

export type TreeSpecies = keyof typeof SAPLING_SPECIES;

export const TREE_SPECIES: readonly TreeSpecies[] = Object.freeze(
  Object.keys(SAPLING_SPECIES) as TreeSpecies[],
);

export const TREE_SPECIES_INFO: Readonly<
  Record<
    TreeSpecies,
    {
      sapling: string;
      log: string;
      spacing: number;
      minHeight: number;
      notes: string;
    }
  >
> = Object.freeze({
  oak: {
    sapling: "oak_sapling",
    log: "oak_log",
    spacing: 1,
    minHeight: 4,
    notes: "Single sapling; needs open headroom and light 9+.",
  },
  spruce: {
    sapling: "spruce_sapling",
    log: "spruce_log",
    spacing: 1,
    minHeight: 5,
    notes: "Single sapling; prefer open sky for tall spruces.",
  },
  birch: {
    sapling: "birch_sapling",
    log: "birch_log",
    spacing: 1,
    minHeight: 5,
    notes: "Single sapling; compact light-demanding tree.",
  },
  jungle: {
    sapling: "jungle_sapling",
    log: "jungle_log",
    spacing: 1,
    minHeight: 5,
    notes:
      "Single sapling but needs generous space and height; 2x2 saplings grow giant jungle trees.",
  },
  acacia: {
    sapling: "acacia_sapling",
    log: "acacia_log",
    spacing: 1,
    minHeight: 5,
    notes: "Single sapling; angled canopy needs horizontal space.",
  },
  dark_oak: {
    sapling: "dark_oak_sapling",
    log: "dark_oak_log",
    spacing: 2,
    minHeight: 6,
    notes:
      "Requires a 2x2 sapling square (4 saplings) and open space to grow.",
  },
  cherry: {
    sapling: "cherry_sapling",
    log: "cherry_log",
    spacing: 1,
    minHeight: 5,
    notes: "Single sapling in modern Java versions; broad canopy.",
  },
  mangrove: {
    sapling: "mangrove_propagule",
    log: "mangrove_log",
    spacing: 1,
    minHeight: 5,
    notes:
      "Mangrove propagule; can root in mud or on land with space; modern Java versions.",
  },
});

const SAPLING_SOIL = new Set([
  "grass_block",
  "dirt",
  "coarse_dirt",
  "podzol",
  "rooted_dirt",
  "mud",
  "moss_block",
]);

const SUGAR_CANE_SOIL = new Set([
  "sand",
  "red_sand",
  "dirt",
  "coarse_dirt",
  "grass_block",
  "podzol",
  "mycelium",
  "moss_block",
  "mud",
  "rooted_dirt",
]);

const BAMBOO_SOIL = new Set([
  "grass_block",
  "dirt",
  "coarse_dirt",
  "podzol",
  "sand",
  "red_sand",
  "gravel",
  "mycelium",
  "moss_block",
  "rooted_dirt",
  "mud",
]);

const SWEET_BERRY_SOIL = new Set(SAPLING_SOIL);

function resolveTreeSpecies(value: unknown): TreeSpecies | undefined {
  if (typeof value !== "string") return undefined;
  const key = value.trim().toLowerCase();
  if (!key) return undefined;
  for (const species of TREE_SPECIES) {
    const info = TREE_SPECIES_INFO[species];
    if (key === species || key === info.sapling || key === info.log)
      return species;
  }
  if (key.endsWith("_sapling")) {
    const species = key.slice(0, -"_sapling".length) as TreeSpecies;
    if ((TREE_SPECIES as readonly string[]).includes(species)) return species;
  }
  return undefined;
}

export type PlantSaplingOptions = FarmingActionOptions & {
  /** Species when `tree` is a coordinate (or override). */
  species?: TreeSpecies | string;
  spot?: Vec3;
  spots?: Vec3[];
  findSpots?: () => Vec3[] | Promise<Vec3[]>;
  /** Saplings kept back from planting (default 1). */
  reserve?: number;
  searchRadius?: number;
  minLight?: number;
  headroom?: number;
  lightAt?: (point: Vec3) => number | undefined;
  placeTimeoutMs?: number;
  stand?: Vec3 | Vec3[];
  interactReach?: number;
  standReach?: number;
};

export type PlantSaplingReceipt = {
  species: TreeSpecies;
  sapling: string;
  planted: number;
  spot: Point;
  consumed: Record<string, number>;
  delta: Record<string, number>;
  block: string;
  verified: boolean;
  evidence: string[];
  elapsedMs: number;
};

export type ReplantSaplingsOptions = FarmingActionOptions & {
  species?: string | readonly string[];
  spot?: Vec3;
  spots?: Vec3[];
  findSpots?: () => Vec3[] | Promise<Vec3[]>;
  reserve?: number | Record<string, number>;
  count?: number;
  limit?: number;
  searchRadius?: number;
  minLight?: number;
  headroom?: number;
  lightAt?: (point: Vec3) => number | undefined;
  placeTimeoutMs?: number;
  stand?: Vec3 | Vec3[];
  interactReach?: number;
  standReach?: number;
};

export type ReplantSaplingsReceipt = {
  planted: number;
  bySpecies: Record<string, number>;
  consumed: Record<string, number>;
  delta: Record<string, number>;
  spots: Point[];
  receipts: PlantSaplingReceipt[];
  verified: boolean;
  elapsedMs: number;
};

export type TimberSurvey = {
  /** Mature harvestable trees per species or `<species>_log`. */
  trees?: Record<string, number>;
  /** Mature harvestable log blocks (alias used when trees is absent). */
  logs?: Record<string, number>;
  /** Existing planted saplings per species or `<species>_sapling`. */
  planted?: Record<string, number>;
  /** Observed valid planting sites. */
  plantSites?: number;
};

export type TimberCycleOptions = {
  /** Saplings kept back per species (default 1). */
  reservePerSpecies?: number;
};

export type TimberCycleAction =
  | { kind: "harvest"; species: TreeSpecies; count: number; log: string }
  | { kind: "plant"; species: TreeSpecies; count: number; sapling: string }
  | { kind: "reserve"; species: TreeSpecies; count: number; sapling: string }
  | { kind: "acquire_sapling"; species: TreeSpecies; count: number; sapling: string };

export type TimberCyclePlan = {
  species: TreeSpecies[];
  reserve: Record<string, number>;
  saplings: Record<string, number>;
  plantable: Record<string, number>;
  planted: Record<string, number>;
  harvestable: Record<string, number>;
  harvest: Record<string, number>;
  plant: Record<string, number>;
  harvestTotal: number;
  plantTotal: number;
  actions: TimberCycleAction[];
  reasons: string[];
  feasible: boolean;
};

type PlantSpec = {
  kind: "sapling" | "berries" | "stalk";
  itemName: string;
  expectedBlocks: readonly string[];
  species?: TreeSpecies;
  crop?: StalkCrop;
  soil: ReadonlySet<string>;
  minLight: number;
  headroom: number;
  requireWaterAdjacent?: boolean;
  lightAt?: (point: Vec3) => number | undefined;
  useSkillsPlace?: boolean;
};

type SpotValidation =
  | { ok: true; soilBlock: any }
  | {
      ok: false;
      code: FarmingErrorCode;
      message: string;
      details?: Record<string, unknown>;
    };

type SpotSelection =
  | { ok: true; spot: Vec3 }
  | { ok: false; error: FarmingError };

function readLightAt(
  host: Host,
  point: Vec3,
  lightAt?: (point: Vec3) => number | undefined,
): number | undefined {
  if (lightAt) {
    try {
      const value = Number(lightAt(point));
      if (Number.isFinite(value)) return value;
    } catch {
      // fall through to block data
    }
  }
  const block = lookupBlock(host, point);
  if (!block) return undefined;
  const values: number[] = [];
  for (const key of ["light", "skyLight", "blockLight"]) {
    const value = (block as Record<string, unknown>)[key];
    if (typeof value === "number" && Number.isFinite(value))
      values.push(value);
  }
  if (!values.length) return undefined;
  return Math.max(...values);
}

function hasAdjacentWater(host: Host, soil: Vec3): boolean {
  for (const direction of horizontalDirections) {
    for (const dy of [0, 1]) {
      const point = soil.offset(direction.x, dy, direction.z);
      const block = lookupBlock(host, point);
      if (!block) continue;
      if (typeof block.name === "string" && WATER_NAMES.has(block.name))
        return true;
      try {
        const properties =
          typeof block.getProperties === "function"
            ? block.getProperties()
            : undefined;
        if (
          properties?.waterlogged === true ||
          properties?.waterlogged === "true" ||
          block.waterlogged === true
        )
          return true;
      } catch {
        // ignore malformed properties
      }
    }
  }
  return false;
}

function validatePlantStructural(
  host: Host,
  rawSpot: Vec3,
  spec: PlantSpec,
): SpotValidation {
  const spot = floorVec(rawSpot);
  const spotBlock = lookupBlock(host, spot);
  if (!spotBlock)
    return {
      ok: false,
      code: "no_spot",
      message: "planting spot is not observable",
      details: { position: pointTuple(spot) },
    };
  const spotName = String(spotBlock.name ?? "");
  if (!AIR_NAMES.has(spotName))
    return {
      ok: false,
      code: "no_spot",
      message: `planting spot is not air: ${spotName || "unknown"}`,
      details: { position: pointTuple(spot), block: spotName },
    };
  for (let dy = 1; dy <= spec.headroom; dy++) {
    const name = readBlockName(host, spot.offset(0, dy, 0));
    if (!name || !AIR_NAMES.has(name))
      return {
        ok: false,
        code: "no_spot",
        message: "insufficient headroom above planting spot",
        details: {
          position: pointTuple(spot),
          height: dy,
          block: name,
        },
      };
  }
  const soilPos = spot.minus(up);
  const soilBlock = lookupBlock(host, soilPos);
  if (!soilBlock)
    return {
      ok: false,
      code: "no_spot",
      message: "planting support block is not loaded",
      details: { position: pointTuple(spot) },
    };
  const soilName = String(soilBlock.name ?? "");
  if (!spec.soil.has(soilName))
    return {
      ok: false,
      code: "no_spot",
      message: `invalid planting soil: ${soilName || "unknown"}`,
      details: { position: pointTuple(spot), soil: soilName },
    };
  const light = readLightAt(host, spot, spec.lightAt);
  if (light === undefined)
    return {
      ok: false,
      code: "no_spot",
      message: "light level is not observable at planting spot",
      details: { position: pointTuple(spot) },
    };
  if (light < spec.minLight)
    return {
      ok: false,
      code: "no_spot",
      message: `insufficient light ${light} < ${spec.minLight} at planting spot`,
      details: { position: pointTuple(spot), light, minLight: spec.minLight },
    };
  if (spec.requireWaterAdjacent && !hasAdjacentWater(host, soilPos))
    return {
      ok: false,
      code: "no_water",
      message: "sugar cane requires water adjacent to its support block",
      details: { position: pointTuple(spot) },
    };
  return { ok: true, soilBlock };
}

function selectPlantSpot(
  host: Host,
  spec: PlantSpec,
  candidates: Vec3[],
  options: FarmingLocationOptions,
  used?: Set<string>,
): SpotSelection {
  let sawUnauthorized = 0;
  let sawUnsafe = 0;
  let sawStructural = 0;
  let firstFailure:
    | {
        code: FarmingErrorCode;
        message: string;
        details?: Record<string, unknown>;
      }
    | undefined;
  const control = host.control;
  for (const raw of candidates) {
    control.check();
    const spot = floorVec(raw);
    const key = spot.toString();
    if (used?.has(key)) continue;
    if (!authorizedPoint(options.zone, options.allowed, spot)) {
      sawUnauthorized++;
      continue;
    }
    if (host.canChange) {
      try {
        if (host.canChange(spot) === false) {
          sawUnauthorized++;
          continue;
        }
      } catch {
        sawUnauthorized++;
        continue;
      }
    }
    if (!safeCallback(options.isSafe, spot, "spot")) {
      sawUnsafe++;
      continue;
    }
    const validation = validatePlantStructural(host, spot, spec);
    if (!validation.ok) {
      sawStructural++;
      firstFailure ??= validation;
      continue;
    }
    return { ok: true, spot };
  }
  if (sawStructural > 0 && firstFailure)
    return {
      ok: false,
      error: new FarmingError(
        firstFailure.code,
        firstFailure.message,
        firstFailure.details,
      ),
    };
  if (sawUnsafe > 0)
    return {
      ok: false,
      error: new FarmingError("unsafe", "no safe planting spot candidate"),
    };
  if (sawUnauthorized > 0)
    return {
      ok: false,
      error: new FarmingError(
        "unauthorized",
        "planting spot is outside the authorized area",
      ),
    };
  return {
    ok: false,
    error: new FarmingError("no_spot", "no planting spot candidates"),
  };
}

function collectPlantCandidates(
  host: Host,
  options: {
    spot?: Vec3;
    spots?: Vec3[];
    findSpots?: () => Vec3[] | Promise<Vec3[]>;
    searchRadius?: number;
  },
  spec: PlantSpec,
): Vec3[] | Promise<Vec3[]> {
  if (options.spot !== undefined)
    return dedupePositions(normalizePositions(options.spot));
  if (options.spots !== undefined)
    return dedupePositions(normalizePositions(options.spots));
  if (options.findSpots) {
    try {
      const raw = options.findSpots();
      if (raw instanceof Promise)
        return raw.then((points) => dedupePositions(normalizePositions(points)));
      return dedupePositions(normalizePositions(raw));
    } catch (error) {
      throw wrapError(error, "no_spot", "planting spot discovery failed");
    }
  }
  const botPos = botPosition(host.bot);
  if (!botPos) return [];
  if (typeof host.bot.blockAt !== "function" && !host.read) return [];
  const radius = Math.max(1, Math.floor(positiveNumber(options.searchRadius, 6)));
  const center = floorVec(botPos);
  const out: Vec3[] = [];
  const seen = new Set<string>();
  for (let dx = -radius; dx <= radius; dx++)
    for (let dz = -radius; dz <= radius; dz++)
      for (let dy = -2; dy <= 3; dy++) {
        const spot = center.offset(dx, dy, dz);
        const key = spot.toString();
        if (seen.has(key)) continue;
        const block = lookupBlock(host, spot);
        if (!block || !AIR_NAMES.has(String(block.name ?? ""))) continue;
        const soil = lookupBlock(host, spot.minus(up));
        if (!soil || !spec.soil.has(String(soil.name ?? ""))) continue;
        const above = lookupBlock(host, spot.plus(up));
        if (!above || !AIR_NAMES.has(String(above.name ?? ""))) continue;
        seen.add(key);
        out.push(spot);
      }
  out.sort(
    (a, b) =>
      botPos.distanceTo(blockCenter(a)) - botPos.distanceTo(blockCenter(b)),
  );
  return out.slice(0, 256);
}

async function approachPlantSpot(
  host: Host,
  spot: Vec3,
  options: FarmingActionOptions & {
    stand?: Vec3 | Vec3[];
    interactReach?: number;
    standReach?: number;
  },
): Promise<void> {
  const control = host.control;
  const point = floorVec(spot);
  const soilPos = point.minus(up);
  const soilCenter = blockCenter(soilPos);
  const reach = positiveNumber(options.interactReach, 4.5);
  control.check();
  if (!authorizedPoint(options.zone, options.allowed, point))
    throw new FarmingError(
      "unauthorized",
      "planting spot is outside the authorized area",
    );
  if (host.approach) {
    try {
      await host.approach(soilPos, Math.min(2.5, reach));
    } catch (error) {
      throw wrapError(error, "no_spot", "could not approach planting spot");
    }
    control.check();
  }
  const botPos = botPosition(host.bot);
  if (!botPos)
    throw new FarmingError("invalid_request", "bot position is not observable");
  if (botPos.distanceTo(soilCenter) > reach + 1)
    throw new FarmingError("no_spot", "planting spot is out of reach", {
      position: pointTuple(point),
      distance: botPos.distanceTo(soilCenter),
      reach,
    });
  const feet = floorVec(botPos);
  if (!authorizedPoint(options.zone, options.allowed, feet))
    throw new FarmingError(
      "unauthorized",
      "standing position is outside the authorized area",
    );
  if (!safeStandAt(host, feet, options))
    throw new FarmingError("unsafe", "current standing position is unsafe");
  control.check();
}

function missingPlantStockError(spec: PlantSpec): FarmingError {
  if (spec.kind === "sapling")
    return new FarmingError("missing_sapling", "sapling is not carried");
  return new FarmingError("missing_seed", "planting item is not carried");
}

async function placePlantAtSpot(
  host: Host,
  spec: PlantSpec,
  rawSpot: Vec3,
  options: { placeTimeoutMs?: number },
): Promise<{
  block: string;
  after: Record<string, number>;
  consumed: Record<string, number>;
  delta: Record<string, number>;
  evidence: string[];
}> {
  const bot = host.bot;
  const control = host.control;
  const spot = floorVec(rawSpot);
  control.check();
  const before = requireInventoryCounts(host);
  const beforeCount = before[spec.itemName] ?? 0;
  if (beforeCount <= 0) throw missingPlantStockError(spec);
  const previous = heldName(bot);
  let usedAction = false;
  let equipped = false;

  const mapPlacementError = (error: unknown): FarmingError => {
    if (error instanceof FarmingError) return error;
    const text = errorMessage(error);
    if (isCancelLike(error)) {
      return /forbidden|outside|permission|not allowed/i.test(text)
        ? new FarmingError(
            "unauthorized",
            "placement is not authorized: " + text,
            { position: pointTuple(spot) },
            { cause: error },
          )
        : wrapError(error, "unverified", "placement failed", {
            position: pointTuple(spot),
          });
    }
    if (/forbidden|outside|permission|not allowed/i.test(text))
      return new FarmingError(
        "unauthorized",
        "placement is not authorized: " + text,
        { position: pointTuple(spot) },
        { cause: error },
      );
    if (/occupied|not air|invalid soil|support|no free/i.test(text))
      return new FarmingError(
        "no_spot",
        "placement spot is invalid: " + text,
        { position: pointTuple(spot) },
        { cause: error },
      );
    return new FarmingError(
      "unverified",
      "placement failed: " + text,
      { position: pointTuple(spot) },
      { cause: error },
    );
  };

  try {
    if (spec.useSkillsPlace && host.place) {
      usedAction = true;
      try {
        await host.place(spot, spec.itemName, spec.expectedBlocks[0]);
      } catch (error) {
        throw mapPlacementError(error);
      }
      control.check();
    } else {
      const validation = validatePlantStructural(host, spot, spec);
      if (!validation.ok)
        throw new FarmingError(
          validation.code,
          validation.message,
          validation.details,
        );
      const item = findInventoryItem(bot, spec.itemName);
      if (!item) throw missingPlantStockError(spec);
      await equipItem(host, item);
      equipped = true;
      control.check();
      const soilBlock = lookupBlock(host, spot.minus(up));
      if (!soilBlock)
        throw new FarmingError(
          "no_spot",
          "planting support block is not loaded",
        );
      if (
        typeof bot.activateBlock !== "function" &&
        typeof bot.placeBlock !== "function"
      )
        throw new FarmingError(
          "unverified",
          "bot cannot place blocks (no activateBlock/placeBlock)",
        );
      usedAction = true;
      try {
        if (typeof bot.activateBlock === "function")
          await bot.activateBlock(soilBlock, up);
        else await bot.placeBlock(soilBlock, up);
      } catch (error) {
        throw mapPlacementError(error);
      }
      control.check();
    }

    const timeoutMs = positiveNumber(options.placeTimeoutMs, 1000);
    const state = await waitForValue(
      host,
      timeoutMs,
      () => {
        const blockName = readBlockName(host, spot);
        const after = requireInventoryCounts(host);
        const consumed = beforeCount - (after[spec.itemName] ?? 0);
        if (
          blockName &&
          spec.expectedBlocks.includes(blockName) &&
          consumed >= 1
        )
          return { block: blockName, after, consumed };
        return undefined;
      },
      "unverified",
      "planted block or inventory consumption was not verified",
      {
        position: pointTuple(spot),
        item: spec.itemName,
        expectedBlocks: [...spec.expectedBlocks],
      },
    );
    const delta = inventoryDelta(before, state.after);
    return {
      block: state.block,
      after: state.after,
      consumed: { [spec.itemName]: state.consumed },
      delta,
      evidence: ["block_placed", "inventory_consumed"],
    };
  } finally {
    if (usedAction || equipped) safeDeactivate(bot);
    if (previous && previous !== spec.itemName) {
      try {
        await restoreHeld(host, previous);
      } catch {
        // best effort
      }
    }
  }
}

function saplingSpec(
  species: TreeSpecies,
  options: {
    minLight?: number;
    headroom?: number;
    lightAt?: (point: Vec3) => number | undefined;
  },
): PlantSpec {
  return {
    kind: "sapling",
    itemName: SAPLING_SPECIES[species],
    expectedBlocks: [SAPLING_SPECIES[species]],
    species,
    soil: SAPLING_SOIL,
    minLight: nonNegativeNumber(options.minLight, 9),
    headroom: nonNegativeNumber(options.headroom, 2),
    ...(options.lightAt ? { lightAt: options.lightAt } : {}),
    useSkillsPlace: true,
  };
}

export async function plantSapling(
  actor: FarmingActor,
  tree: string | Vec3,
  options: PlantSaplingOptions = {},
): Promise<PlantSaplingReceipt> {
  const host = resolveHost(actor, options);
  const control = host.control;
  const startedAt = control.now();
  control.check();
  const treePos = typeof tree === "string" ? undefined : pointFrom(tree);
  let species: TreeSpecies | undefined;
  if (typeof tree === "string") {
    species = resolveTreeSpecies(tree);
    if (!species)
      throw new FarmingError(
        "invalid_request",
        `unknown tree species: ${tree}`,
      );
  } else if (!treePos) {
    throw new FarmingError(
      "invalid_request",
      "tree must be a tree species name or planting coordinate",
    );
  }
  if (options.species !== undefined) {
    const requested = resolveTreeSpecies(options.species);
    if (!requested)
      throw new FarmingError(
        "invalid_request",
        `unknown tree species: ${String(options.species)}`,
      );
    species ??= requested;
  }
  const counts = requireInventoryCounts(host);
  const reserve = nonNegativeNumber(options.reserve, 1);
  if (!species) {
    const available = TREE_SPECIES.find(
      (entry) => (counts[SAPLING_SPECIES[entry]] ?? 0) > reserve,
    );
    if (!available)
      throw new FarmingError(
        "missing_sapling",
        "no carried sapling above reserve",
        { reserve },
      );
    species = available;
  }
  const sapling = SAPLING_SPECIES[species];
  const count = counts[sapling] ?? 0;
  if (count <= reserve)
    throw new FarmingError(
      "missing_sapling",
      count === 0
        ? `no ${sapling} carried`
        : "sapling stock is at or below reserve",
      { sapling, count, reserve },
    );
  const spec = saplingSpec(species, options);
  const candidates = treePos
    ? [floorVec(treePos)]
    : await collectPlantCandidates(host, options, spec);
  if (!candidates.length)
    throw new FarmingError("no_spot", "no sapling planting spot candidates");
  const selection = selectPlantSpot(host, spec, candidates, options);
  if (!selection.ok) throw selection.error;
  const spot = selection.spot;
  await approachPlantSpot(host, spot, {
    ...options,
    stand: options.stand,
  } as FarmingActionOptions & { stand?: Vec3 | Vec3[] });
  control.check();
  const countsNow = requireInventoryCounts(host);
  if ((countsNow[sapling] ?? 0) <= 0)
    throw new FarmingError(
      "missing_sapling",
      "sapling stock disappeared before planting",
      { sapling },
    );
  const validation = validatePlantStructural(host, spot, spec);
  if (!validation.ok)
    throw new FarmingError(
      validation.code,
      validation.message,
      validation.details,
    );
  const placed = await placePlantAtSpot(host, spec, spot, options);
  return {
    species,
    sapling,
    planted: 1,
    spot: pointTuple(spot),
    consumed: placed.consumed,
    delta: placed.delta,
    block: placed.block,
    verified: true,
    evidence: placed.evidence,
    elapsedMs: Math.max(0, control.now() - startedAt),
  };
}

export async function replantSaplings(
  actor: FarmingActor,
  options: ReplantSaplingsOptions = {},
): Promise<ReplantSaplingsReceipt> {
  const host = resolveHost(actor, options);
  const control = host.control;
  const startedAt = control.now();
  control.check();
  const rawCount = options.count ?? options.limit;
  if (
    rawCount !== undefined &&
    (!Number.isInteger(rawCount) || rawCount <= 0)
  )
    throw new FarmingError(
      "invalid_request",
      "replantSaplings count/limit must be a positive integer",
    );
  const limit = rawCount ?? 16;
  const initialCounts = requireInventoryCounts(host);

  const requestedRaw =
    options.species === undefined
      ? TREE_SPECIES
      : typeof options.species === "string"
        ? [options.species]
        : options.species;
  const speciesList: TreeSpecies[] = [];
  for (const entry of requestedRaw) {
    const species = resolveTreeSpecies(entry);
    if (!species)
      throw new FarmingError(
        "invalid_request",
        `unknown tree species: ${String(entry)}`,
      );
    if (!speciesList.includes(species)) speciesList.push(species);
  }
  if (!speciesList.length)
    throw new FarmingError(
      "invalid_request",
      "at least one tree species must be selected",
    );
  const reserveFor = (species: TreeSpecies): number => {
    const reserve = options.reserve;
    if (typeof reserve === "number")
      return Math.floor(nonNegativeNumber(reserve, 1));
    if (reserve && typeof reserve === "object") {
      const raw =
        reserve[SAPLING_SPECIES[species]] ??
        reserve[species];
      return typeof raw === "number" && Number.isFinite(raw) && raw >= 0
        ? Math.floor(raw)
        : 1;
    }
    return 1;
  };
  const available = speciesList.filter(
    (species) =>
      (initialCounts[SAPLING_SPECIES[species]] ?? 0) > reserveFor(species),
  );
  if (!available.length)
    throw new FarmingError(
      "missing_sapling",
      "no carried saplings above reserve",
      {
        species: speciesList,
        reserves: Object.fromEntries(
          speciesList.map((species) => [species, reserveFor(species)]),
        ),
      },
    );

  const specFor = (species: TreeSpecies): PlantSpec =>
    saplingSpec(species, options);
  const candidates = await collectPlantCandidates(
    host,
    options,
    specFor(available[0]),
  );
  if (!candidates.length)
    throw new FarmingError("no_spot", "no sapling planting spot candidates");

  const used = new Set<string>();
  const receipts: PlantSaplingReceipt[] = [];
  const bySpecies: Record<string, number> = {};
  const consumedTotal: Record<string, number> = {};
  let planted = 0;
  for (let i = 0; i < limit; i++) {
    control.check();
    const countsNow = requireInventoryCounts(host);
    const chosen = speciesList.find(
      (species) =>
        (countsNow[SAPLING_SPECIES[species]] ?? 0) > reserveFor(species),
    );
    if (!chosen) break;
    const spec = specFor(chosen);
    const selection = selectPlantSpot(host, spec, candidates, options, used);
    if (!selection.ok) {
      if (planted === 0) throw selection.error;
      break;
    }
    const spot = selection.spot;
    const spotStartedAt = control.now();
    await approachPlantSpot(host, spot, {
      ...options,
      stand: options.stand,
    } as FarmingActionOptions & { stand?: Vec3 | Vec3[] });
    control.check();
    const countsAfterApproach = requireInventoryCounts(host);
    if (
      (countsAfterApproach[spec.itemName] ?? 0) <= reserveFor(chosen)
    )
      continue;
    const validation = validatePlantStructural(host, spot, spec);
    if (!validation.ok)
      throw new FarmingError(
        validation.code,
        validation.message,
        validation.details,
      );
    const placed = await placePlantAtSpot(host, spec, spot, options);
    used.add(spot.toString());
    planted++;
    bySpecies[chosen] = (bySpecies[chosen] ?? 0) + 1;
    addPositiveCounts(consumedTotal, placed.consumed);
    receipts.push({
      species: chosen,
      sapling: spec.itemName,
      planted: 1,
      spot: pointTuple(spot),
      consumed: placed.consumed,
      delta: placed.delta,
      block: placed.block,
      verified: true,
      evidence: placed.evidence,
      elapsedMs: Math.max(0, control.now() - spotStartedAt),
    });
  }
  if (planted === 0)
    throw new FarmingError("no_spot", "no sapling could be planted");
  const finalCounts = requireInventoryCounts(host);
  const delta = inventoryDelta(initialCounts, finalCounts);
  return {
    planted,
    bySpecies,
    consumed: consumedTotal,
    delta,
    spots: receipts.map((receipt) => receipt.spot),
    receipts,
    verified: true,
    elapsedMs: Math.max(0, control.now() - startedAt),
  };
}

function countMap(input: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (Array.isArray(input)) {
    for (const entry of input) {
      if (typeof entry === "string") {
        out[entry] = (out[entry] ?? 0) + 1;
        continue;
      }
      if (isRecord(entry) && typeof entry.name === "string") {
        const count = Number(entry.count ?? 1);
        if (Number.isFinite(count) && count > 0)
          out[entry.name] = (out[entry.name] ?? 0) + count;
      }
    }
    return out;
  }
  if (isRecord(input)) {
    for (const [name, raw] of Object.entries(input)) {
      const count = Number(raw);
      if (Number.isFinite(count) && count > 0) out[name] = count;
    }
  }
  return out;
}

function timberSpeciesCount(
  map: Record<string, number> | undefined,
  species: TreeSpecies,
): number {
  if (!map) return 0;
  let total = 0;
  for (const [key, raw] of Object.entries(map)) {
    if (!Number.isFinite(Number(raw)) || Number(raw) <= 0) continue;
    const resolved = resolveTreeSpecies(key);
    if (resolved === species) total += Math.floor(Number(raw));
  }
  return total;
}

export function planTimberCycle(
  stockInput: Record<string, number> | ReadonlyArray<{ name: string; count: number }>,
  surveyInput: TimberSurvey = {},
  options: TimberCycleOptions = {},
): TimberCyclePlan {
  if (!isRecord(stockInput) && !Array.isArray(stockInput))
    throw new FarmingError(
      "invalid_request",
      "planTimberCycle requires a stock record or stack list",
    );
  if (!isRecord(surveyInput))
    throw new FarmingError(
      "invalid_request",
      "planTimberCycle survey must be an object",
    );
  const reservePerSpecies = Math.floor(
    nonNegativeNumber(options.reservePerSpecies, 1),
  );
  const stock = countMap(stockInput);
  const survey = isRecord(surveyInput) ? surveyInput : {};
  const treesMap = countMap(survey.trees);
  const logsMap = countMap(survey.logs);
  const plantedMap = countMap(survey.planted);
  let plantSites: number | undefined;
  if (survey.plantSites !== undefined) {
    const raw = Number(survey.plantSites);
    if (!Number.isFinite(raw) || raw < 0)
      throw new FarmingError(
        "invalid_request",
        "plantSites must be a non-negative number",
      );
    plantSites = Math.floor(raw);
  }

  const reserve: Record<string, number> = {};
  const saplings: Record<string, number> = {};
  const plantable: Record<string, number> = {};
  const planted: Record<string, number> = {};
  const harvestable: Record<string, number> = {};
  const harvest: Record<string, number> = {};
  const plant: Record<string, number> = {};
  const reasons: string[] = [];
  const actions: TimberCycleAction[] = [];
  const speciesWithHarvest: TreeSpecies[] = [];
  for (const species of TREE_SPECIES) {
    const info = TREE_SPECIES_INFO[species];
    const saplingCount = Math.floor(stock[info.sapling] ?? 0);
    const treeCount = timberSpeciesCount(treesMap, species);
    const logCount = timberSpeciesCount(logsMap, species);
    const observedHarvest = treeCount > 0 ? treeCount : logCount;
    const plantedCount = timberSpeciesCount(plantedMap, species);
    saplings[species] = saplingCount;
    planted[species] = plantedCount;
    harvestable[species] = observedHarvest;
    const kept = Math.min(saplingCount, reservePerSpecies);
    reserve[species] = kept;
    plantable[species] = Math.max(0, saplingCount - kept);
    const canRenew = saplingCount > 0 || plantedCount > 0;
    harvest[species] = observedHarvest > 0 && canRenew ? observedHarvest : 0;
    plant[species] = 0;
    if (observedHarvest > 0 && !canRenew)
      reasons.push(
        `preserve ${species}: no sapling or planted renewal stock observed`,
      );
    if (kept > 0)
      actions.push({
        kind: "reserve",
        species,
        count: kept,
        sapling: info.sapling,
      });
    if (harvest[species] > 0) {
      actions.push({
        kind: "harvest",
        species,
        count: harvest[species],
        log: info.log,
      });
      speciesWithHarvest.push(species);
    }
  }

  const priority = [
    ...speciesWithHarvest,
    ...TREE_SPECIES.filter(
      (species) => !speciesWithHarvest.includes(species) && planted[species] > 0,
    ),
    ...TREE_SPECIES.filter(
      (species) =>
        !speciesWithHarvest.includes(species) &&
        planted[species] === 0 &&
        plantable[species] > 0,
    ),
  ];
  let remainingSites = plantSites;
  for (const species of priority) {
    if (plantable[species] <= 0) continue;
    if (remainingSites === undefined) {
      reasons.push("plant_sites_not_surveyed");
      continue;
    }
    if (remainingSites <= 0) continue;
    const count = Math.min(plantable[species], remainingSites);
    if (count <= 0) continue;
    plant[species] = count;
    remainingSites -= count;
    actions.push({
      kind: "plant",
      species,
      count,
      sapling: TREE_SPECIES_INFO[species].sapling,
    });
  }
  if (plantSites === 0 && TREE_SPECIES.some((species) => plantable[species] > 0))
    reasons.push("no_plant_sites");

  for (const species of TREE_SPECIES) {
    const info = TREE_SPECIES_INFO[species];
    if (
      harvestable[species] > 0 &&
      harvest[species] === 0 &&
      saplings[species] <= 0 &&
      planted[species] <= 0
    )
      actions.push({
        kind: "acquire_sapling",
        species,
        count: 1,
        sapling: info.sapling,
      });
  }

  const harvestTotal = TREE_SPECIES.reduce(
    (sum, species) => sum + harvest[species],
    0,
  );
  const plantTotal = TREE_SPECIES.reduce(
    (sum, species) => sum + plant[species],
    0,
  );
  const feasible = harvestTotal > 0 || plantTotal > 0;
  if (!feasible) {
    if (
      TREE_SPECIES.some((species) => saplings[species] > 0 && plantable[species] === 0)
    )
      reasons.push("sapling stock is fully reserved");
    if (reasons.length === 0)
      reasons.push("no harvestable trees or plantable saplings observed");
  }
  return {
    species: [...TREE_SPECIES],
    reserve,
    saplings,
    plantable,
    planted,
    harvestable,
    harvest,
    plant,
    harvestTotal,
    plantTotal,
    actions,
    reasons: [...new Set(reasons)],
    feasible,
  };
}

// ---------------------------------------------------------------------------
// Sweet berries, sugar cane and bamboo executors
// ---------------------------------------------------------------------------

export type StalkCrop = "sugar_cane" | "bamboo";

export type PlantSweetBerriesOptions = FarmingActionOptions & {
  spot?: Vec3;
  spots?: Vec3[];
  findSpots?: () => Vec3[] | Promise<Vec3[]>;
  reserve?: number;
  searchRadius?: number;
  minLight?: number;
  headroom?: number;
  lightAt?: (point: Vec3) => number | undefined;
  placeTimeoutMs?: number;
  stand?: Vec3 | Vec3[];
  interactReach?: number;
  standReach?: number;
};

export type PlantSweetBerriesReceipt = {
  planted: number;
  item: "sweet_berries";
  spot: Point;
  consumed: Record<string, number>;
  delta: Record<string, number>;
  block: string;
  verified: boolean;
  evidence: string[];
  elapsedMs: number;
};

export type HarvestSweetBerryOptions = FarmingActionOptions & {
  spots?: Vec3[];
  radius?: number;
  limit?: number;
  minAge?: number;
  settleTimeoutMs?: number;
  interactReach?: number;
  standReach?: number;
  stand?: Vec3 | Vec3[];
};

export type SweetBerryHarvestEntry = {
  spot: Point;
  berries: number;
  ageBefore?: number;
  ageAfter?: number;
};

export type HarvestSweetBerryReceipt = {
  harvested: number;
  berries: number;
  delta: Record<string, number>;
  bushes: SweetBerryHarvestEntry[];
  verified: boolean;
  evidence: string[];
  elapsedMs: number;
};

export type PlantStalkCropOptions = FarmingActionOptions & {
  spot?: Vec3;
  spots?: Vec3[];
  findSpots?: () => Vec3[] | Promise<Vec3[]>;
  reserve?: number;
  searchRadius?: number;
  minLight?: number;
  headroom?: number;
  lightAt?: (point: Vec3) => number | undefined;
  placeTimeoutMs?: number;
  stand?: Vec3 | Vec3[];
  interactReach?: number;
  standReach?: number;
};

export type PlantStalkCropReceipt = {
  crop: StalkCrop;
  item: string;
  planted: number;
  spot: Point;
  consumed: Record<string, number>;
  delta: Record<string, number>;
  block: string;
  verified: boolean;
  evidence: string[];
  elapsedMs: number;
};

export type HarvestStalkCropOptions = FarmingActionOptions & {
  spots?: Vec3[];
  radius?: number;
  limit?: number;
  minHeight?: number;
  maxStalkHeight?: number;
  replant?: boolean;
  settleTimeoutMs?: number;
  interactReach?: number;
  standReach?: number;
  stand?: Vec3 | Vec3[];
  minLight?: number;
  headroom?: number;
  lightAt?: (point: Vec3) => number | undefined;
  placeTimeoutMs?: number;
};

export type StalkHarvestEntry = {
  base: Point;
  broken: number;
  gained: number;
  replanted: boolean;
};

export type HarvestStalkCropReceipt = {
  crop: StalkCrop;
  harvested: number;
  gained: number;
  replanted: number;
  delta: Record<string, number>;
  stalks: StalkHarvestEntry[];
  verified: boolean;
  evidence: string[];
  elapsedMs: number;
};

function resolveStalkCrop(crop: unknown): StalkCrop {
  if (crop === "sugar_cane" || crop === "bamboo") return crop;
  throw new FarmingError(
    "invalid_request",
    `unsupported stalk crop: ${String(crop)}`,
  );
}

function stalkBlockNames(crop: StalkCrop): ReadonlySet<string> {
  return crop === "sugar_cane"
    ? new Set(["sugar_cane"])
    : new Set(["bamboo", "bamboo_sapling"]);
}

function stalkSpec(
  crop: StalkCrop,
  options: {
    minLight?: number;
    headroom?: number;
    lightAt?: (point: Vec3) => number | undefined;
  },
): PlantSpec {
  return {
    kind: "stalk",
    itemName: crop,
    expectedBlocks:
      crop === "sugar_cane" ? ["sugar_cane"] : ["bamboo_sapling", "bamboo"],
    crop,
    soil: crop === "sugar_cane" ? SUGAR_CANE_SOIL : BAMBOO_SOIL,
    minLight: nonNegativeNumber(options.minLight, 9),
    headroom: nonNegativeNumber(options.headroom, 2),
    requireWaterAdjacent: crop === "sugar_cane",
    ...(options.lightAt ? { lightAt: options.lightAt } : {}),
    useSkillsPlace: false,
  };
}

function findBlocksByNames(
  host: Host,
  names: ReadonlySet<string>,
  radius: number,
  maxCount = 64,
): Vec3[] {
  const bot = host.bot;
  if (typeof bot.findBlocks === "function") {
    const ids: number[] = [];
    const registry = (bot.registry as any)?.blocksByName;
    if (registry && typeof registry === "object") {
      for (const name of names) {
        const id = registry[name]?.id;
        if (typeof id === "number") ids.push(id);
      }
    }
    const matching =
      ids.length > 0
        ? ids
        : (block: any) =>
            block &&
            typeof block.name === "string" &&
            names.has(block.name);
    try {
      const raw = bot.findBlocks({
        matching,
        maxDistance: radius,
        count: maxCount,
      });
      const points = dedupePositions(normalizePositions(raw ?? []));
      return points.filter((point) => {
        const block = lookupBlock(host, point);
        if (!block) return !hasBlockLookup(host);
        return typeof block.name === "string" && names.has(block.name);
      });
    } catch (error) {
      if (isCancelLike(error))
        throw wrapError(error, "cancelled", "block search failed");
    }
  }
  const botPos = botPosition(bot);
  if (!botPos) return [];
  if (typeof bot.blockAt !== "function" && !host.read) return [];
  const center = floorVec(botPos);
  const scanRadius = Math.min(16, Math.max(1, Math.floor(radius)));
  const out: Vec3[] = [];
  for (let dx = -scanRadius; dx <= scanRadius; dx++)
    for (let dz = -scanRadius; dz <= scanRadius; dz++)
      for (let dy = -3; dy <= 10; dy++) {
        const point = center.offset(dx, dy, dz);
        const name = readBlockName(host, point);
        if (!name || !names.has(name)) continue;
        out.push(point);
        if (out.length >= maxCount) return dedupePositions(out);
      }
  return dedupePositions(out);
}

export async function plantSweetBerries(
  actor: FarmingActor,
  options: PlantSweetBerriesOptions = {},
): Promise<PlantSweetBerriesReceipt> {
  const host = resolveHost(actor, options);
  const control = host.control;
  const startedAt = control.now();
  control.check();
  const counts = requireInventoryCounts(host);
  const reserve = nonNegativeNumber(options.reserve, 1);
  const carried = counts.sweet_berries ?? 0;
  if (carried <= reserve)
    throw new FarmingError(
      "missing_seed",
      carried === 0
        ? "no sweet_berries carried"
        : "sweet_berries stock is at or below reserve",
      { item: "sweet_berries", count: carried, reserve },
    );
  const spec: PlantSpec = {
    kind: "berries",
    itemName: "sweet_berries",
    expectedBlocks: ["sweet_berry_bush"],
    soil: SWEET_BERRY_SOIL,
    minLight: nonNegativeNumber(options.minLight, 9),
    headroom: nonNegativeNumber(options.headroom, 1),
    ...(options.lightAt ? { lightAt: options.lightAt } : {}),
    useSkillsPlace: true,
  };
  const candidates = await collectPlantCandidates(host, options, spec);
  if (!candidates.length)
    throw new FarmingError("no_spot", "no sweet berry planting spot candidates");
  const selection = selectPlantSpot(host, spec, candidates, options);
  if (!selection.ok) throw selection.error;
  const spot = selection.spot;
  await approachPlantSpot(host, spot, {
    ...options,
    stand: options.stand,
  } as FarmingActionOptions & { stand?: Vec3 | Vec3[] });
  control.check();
  const validation = validatePlantStructural(host, spot, spec);
  if (!validation.ok)
    throw new FarmingError(
      validation.code,
      validation.message,
      validation.details,
    );
  const placed = await placePlantAtSpot(host, spec, spot, options);
  return {
    planted: 1,
    item: "sweet_berries",
    spot: pointTuple(spot),
    consumed: placed.consumed,
    delta: placed.delta,
    block: placed.block,
    verified: true,
    evidence: placed.evidence,
    elapsedMs: Math.max(0, control.now() - startedAt),
  };
}

export async function harvestSweetBerryBush(
  actor: FarmingActor,
  options: HarvestSweetBerryOptions = {},
): Promise<HarvestSweetBerryReceipt> {
  const host = resolveHost(actor, options);
  const bot = host.bot;
  const control = host.control;
  const startedAt = control.now();
  control.check();
  const rawLimit = options.limit ?? 1;
  if (!Number.isInteger(rawLimit) || rawLimit <= 0)
    throw new FarmingError(
      "invalid_request",
      "harvestSweetBerryBush limit must be a positive integer",
    );
  const minAge = nonNegativeNumber(options.minAge, 2);
  const radius = positiveNumber(options.radius, 16);
  const candidates =
    options.spots !== undefined
      ? dedupePositions(normalizePositions(options.spots))
      : findBlocksByNames(
          host,
          new Set(["sweet_berry_bush"]),
          radius,
          64,
        );
  const initialCounts = requireInventoryCounts(host);
  const botPos = botPosition(bot);
  let sawUnauthorized = 0;
  let sawUnsafe = 0;
  let sawImmature = 0;
  let sawUnobservableAge = 0;
  let sawInvalidBlock = 0;
  const mature: { spot: Vec3; age: number; distance: number }[] = [];
  for (const raw of candidates) {
    const spot = floorVec(raw);
    if (!authorizedPoint(options.zone, options.allowed, spot)) {
      sawUnauthorized++;
      continue;
    }
    if (!safeCallback(options.isSafe, spot, "bush")) {
      sawUnsafe++;
      continue;
    }
    const block = lookupBlock(host, spot);
    if (!block || block.name !== "sweet_berry_bush") {
      sawInvalidBlock++;
      continue;
    }
    const age = blockAge(block);
    if (age === undefined) {
      sawUnobservableAge++;
      continue;
    }
    if (age < minAge) {
      sawImmature++;
      continue;
    }
    mature.push({
      spot,
      age,
      distance: botPos ? botPos.distanceTo(blockCenter(spot)) : 0,
    });
  }
  if (!mature.length) {
    if (candidates.length > 0 && sawUnauthorized === candidates.length)
      throw new FarmingError(
        "unauthorized",
        "sweet berry bushes are outside the authorized area",
      );
    if (sawUnsafe > 0 && sawImmature === 0 && sawUnobservableAge === 0)
      throw new FarmingError(
        "unsafe",
        "sweet berry bushes are not at safe locations",
      );
    if (sawImmature > 0 || sawUnobservableAge > 0)
      throw new FarmingError(
        "not_ready",
        "no mature sweet berry bush with observable age",
        {
          immature: sawImmature,
          unobservableAge: sawUnobservableAge,
        },
      );
    if (sawInvalidBlock > 0)
      throw new FarmingError(
        "no_spot",
        "candidate position is not a sweet berry bush",
      );
    throw new FarmingError("no_spot", "no sweet berry bush found");
  }
  mature.sort((a, b) => a.distance - b.distance);
  const targetList = mature.slice(0, rawLimit);
  const bushes: SweetBerryHarvestEntry[] = [];
  let berries = 0;
  const evidence = new Set<string>();
  let actionUsed = false;
  try {
    for (const target of targetList) {
      control.check();
      const spot = target.spot;
      if (!authorizedPoint(options.zone, options.allowed, spot))
        throw new FarmingError(
          "unauthorized",
          "sweet berry bush left the authorized area",
        );
      if (!safeCallback(options.isSafe, spot, "bush"))
        throw new FarmingError(
          "unsafe",
          "sweet berry bush location rejected by safety policy",
        );
      const block = lookupBlock(host, spot);
      if (!block || block.name !== "sweet_berry_bush")
        throw new FarmingError(
          "unverified",
          "sweet berry bush changed before harvest",
        );
      const ageBefore = blockAge(block);
      if (ageBefore === undefined || ageBefore < minAge)
        throw new FarmingError(
          "not_ready",
          "sweet berry bush is no longer mature",
        );
      await approachBlockInteraction(
        host,
        spot,
        {
          ...options,
          stand: options.stand,
        } as FarmingActionOptions & { stand?: Vec3 | Vec3[] },
        "unsafe",
      );
      control.check();
      if (inventoryFull(bot))
        throw new FarmingError(
          "inventory_full",
          "inventory is full; berry harvest cannot be collected",
        );
      const bushBlock = lookupBlock(host, spot);
      if (!bushBlock || bushBlock.name !== "sweet_berry_bush")
        throw new FarmingError(
          "unverified",
          "sweet berry bush changed after approach",
        );
      if (typeof bot.activateBlock !== "function")
        throw new FarmingError(
          "unverified",
          "bot cannot activate a sweet berry bush",
        );
      const beforeBush = requireInventoryCounts(host);
      actionUsed = true;
      control.check();
      try {
        await bot.activateBlock(bushBlock);
      } catch (error) {
        throw wrapError(
          error,
          "unverified",
          "sweet berry harvest interaction failed",
        );
      }
      control.check();
      let afterBush: Record<string, number>;
      try {
        afterBush = await waitForValue(
          host,
          positiveNumber(options.settleTimeoutMs, 1500),
          () => {
            const after = requireInventoryCounts(host);
            const gained =
              (after.sweet_berries ?? 0) -
              (beforeBush.sweet_berries ?? 0);
            return gained >= 1 ? after : undefined;
          },
          "unverified",
          "berry harvest produced no verified sweet_berries gain",
          { position: pointTuple(spot) },
        );
      } catch (error) {
        if (
          error instanceof FarmingError &&
          error.code === "unverified" &&
          inventoryFull(bot)
        )
          throw new FarmingError(
            "inventory_full",
            "inventory is full; berry harvest was not collected",
          );
        throw error;
      }
      const gained = Math.max(
        0,
        (afterBush.sweet_berries ?? 0) - (beforeBush.sweet_berries ?? 0),
      );
      const ageAfter = blockAge(lookupBlock(host, spot));
      bushes.push({
        spot: pointTuple(spot),
        berries: gained,
        ...(ageBefore !== undefined ? { ageBefore } : {}),
        ...(ageAfter !== undefined ? { ageAfter } : {}),
      });
      berries += gained;
      evidence.add("inventory_delta");
      if (
        ageAfter !== undefined &&
        ageBefore !== undefined &&
        ageAfter < ageBefore
      )
        evidence.add("bush_age_reset");
    }
    const finalCounts = requireInventoryCounts(host);
    const delta = inventoryDelta(initialCounts, finalCounts);
    if (berries <= 0 || bushes.length === 0)
      throw new FarmingError(
        "unverified",
        "no sweet berries were harvested",
      );
    return {
      harvested: bushes.length,
      berries,
      delta,
      bushes,
      verified: true,
      evidence: [...evidence].sort(),
      elapsedMs: Math.max(0, control.now() - startedAt),
    };
  } finally {
    if (actionUsed) safeDeactivate(bot);
  }
}

export async function plantStalkCrop(
  actor: FarmingActor,
  cropInput: StalkCrop | string,
  options: PlantStalkCropOptions = {},
): Promise<PlantStalkCropReceipt> {
  const crop = resolveStalkCrop(cropInput);
  const host = resolveHost(actor, options);
  const control = host.control;
  const startedAt = control.now();
  control.check();
  const counts = requireInventoryCounts(host);
  const reserve = nonNegativeNumber(options.reserve, 1);
  const itemName = crop;
  const carried = counts[itemName] ?? 0;
  if (carried <= reserve)
    throw new FarmingError(
      "missing_seed",
      carried === 0
        ? `no ${itemName} carried`
        : `${itemName} stock is at or below reserve`,
      { item: itemName, count: carried, reserve },
    );
  const spec = stalkSpec(crop, options);
  const candidates = await collectPlantCandidates(host, options, spec);
  if (!candidates.length)
    throw new FarmingError("no_spot", "no stalk planting spot candidates");
  const selection = selectPlantSpot(host, spec, candidates, options);
  if (!selection.ok) throw selection.error;
  const spot = selection.spot;
  await approachPlantSpot(host, spot, {
    ...options,
    stand: options.stand,
  } as FarmingActionOptions & { stand?: Vec3 | Vec3[] });
  control.check();
  const validation = validatePlantStructural(host, spot, spec);
  if (!validation.ok)
    throw new FarmingError(
      validation.code,
      validation.message,
      validation.details,
    );
  const placed = await placePlantAtSpot(host, spec, spot, options);
  return {
    crop,
    item: itemName,
    planted: 1,
    spot: pointTuple(spot),
    consumed: placed.consumed,
    delta: placed.delta,
    block: placed.block,
    verified: true,
    evidence: placed.evidence,
    elapsedMs: Math.max(0, control.now() - startedAt),
  };
}

export async function harvestStalkCrop(
  actor: FarmingActor,
  cropInput: StalkCrop | string,
  options: HarvestStalkCropOptions = {},
): Promise<HarvestStalkCropReceipt> {
  const crop = resolveStalkCrop(cropInput);
  const host = resolveHost(actor, options);
  const bot = host.bot;
  const control = host.control;
  const startedAt = control.now();
  control.check();
  const names = stalkBlockNames(crop);
  const rawLimit = options.limit ?? 1;
  if (!Number.isInteger(rawLimit) || rawLimit <= 0)
    throw new FarmingError(
      "invalid_request",
      "harvestStalkCrop limit must be a positive integer",
    );
  const minHeight = Math.max(
    2,
    Math.floor(positiveNumber(options.minHeight, 2)),
  );
  const maxStalkHeight = Math.max(
    minHeight,
    Math.floor(positiveNumber(options.maxStalkHeight, 16)),
  );
  const radius = positiveNumber(options.radius, 16);

  const rawCandidates =
    options.spots !== undefined
      ? dedupePositions(normalizePositions(options.spots))
      : findBlocksByNames(host, names, radius, 64);
  const baseCandidates: Vec3[] = [];
  for (const raw of rawCandidates) {
    let point = floorVec(raw);
    if (!names.has(readBlockName(host, point) ?? "")) continue;
    let below = readBlockName(host, point.minus(up));
    while (below && names.has(below)) {
      point = point.minus(up);
      below = readBlockName(host, point.minus(up));
    }
    baseCandidates.push(point);
  }
  const bases = dedupePositions(baseCandidates);
  if (!bases.length)
    throw new FarmingError("no_spot", `no ${crop} stalk found`);
  const botPos = botPosition(bot);
  let sawUnauthorized = 0;
  let sawUnsafe = 0;
  let sawNotReady = 0;
  const harvestable: {
    base: Vec3;
    height: number;
    distance: number;
  }[] = [];
  for (const base of bases) {
    if (!authorizedPoint(options.zone, options.allowed, base)) {
      sawUnauthorized++;
      continue;
    }
    if (!safeCallback(options.isSafe, base, "stalk")) {
      sawUnsafe++;
      continue;
    }
    if (!names.has(readBlockName(host, base) ?? "")) continue;
    let height = 0;
    while (
      height < maxStalkHeight &&
      names.has(readBlockName(host, base.offset(0, height, 0)) ?? "")
    )
      height++;
    if (height < minHeight) {
      sawNotReady++;
      continue;
    }
    harvestable.push({
      base,
      height,
      distance: botPos ? botPos.distanceTo(blockCenter(base)) : 0,
    });
  }
  if (!harvestable.length) {
    if (sawUnauthorized > 0 && sawUnsafe === 0 && sawNotReady === 0)
      throw new FarmingError(
        "unauthorized",
        `${crop} stalks are outside the authorized area`,
      );
    if (sawUnsafe > 0 && sawNotReady === 0)
      throw new FarmingError(
        "unsafe",
        `${crop} stalks are not at safe locations`,
      );
    if (sawNotReady > 0)
      throw new FarmingError(
        "not_ready",
        `${crop} stalks are shorter than ${minHeight} blocks`,
      );
    throw new FarmingError("no_spot", `no harvestable ${crop} stalk found`);
  }
  harvestable.sort((a, b) => a.distance - b.distance);
  const targets = harvestable.slice(0, rawLimit);
  const initialCounts = requireInventoryCounts(host);
  const settleMs = positiveNumber(options.settleTimeoutMs, 1500);
  const interactReach = positiveNumber(options.interactReach, 4.5);
  const stalks: StalkHarvestEntry[] = [];
  let harvested = 0;
  let gained = 0;
  let replanted = 0;
  let anyUsed = false;

  const digCell = async (cell: Vec3, stalkBase: Vec3) => {
    const block = lookupBlock(host, cell);
    if (!block || !names.has(String(block.name ?? ""))) return false;
    const cellPos = floorVec(cell);
    control.check();
    let botPosNow = botPosition(bot);
    if (!botPosNow)
      throw new FarmingError(
        "invalid_request",
        "bot position is not observable",
      );
    if (botPosNow.distanceTo(blockCenter(cellPos)) > interactReach + 1) {
      await approachBlockInteraction(
        host,
        cellPos,
        {
          ...options,
          stand: options.stand,
        } as FarmingActionOptions & { stand?: Vec3 | Vec3[] },
        "unsafe",
      );
      control.check();
    }
    if (typeof bot.dig !== "function")
      throw new FarmingError("unverified", "bot cannot dig stalk blocks");
    if (typeof bot.canDigBlock === "function") {
      let allowed = true;
      try {
        allowed = bot.canDigBlock(block) !== false;
      } catch {
        allowed = false;
      }
      if (!allowed)
        throw new FarmingError(
          "unverified",
          `cannot dig ${crop} block`,
          { position: pointTuple(cellPos), base: pointTuple(stalkBase) },
        );
    }
    anyUsed = true;
    control.check();
    try {
      await bot.dig(block, true);
    } catch (error) {
      throw wrapError(error, "unverified", `${crop} harvest dig failed`, {
        position: pointTuple(cellPos),
      });
    }
    control.check();
    await waitForValue(
      host,
      settleMs,
      () => {
        const name = readBlockName(host, cellPos);
        return !name || !names.has(name) ? true : undefined;
      },
      "unverified",
      `${crop} block break was not observed`,
      { position: pointTuple(cellPos) },
    );
    return true;
  };

  try {
    for (const target of targets) {
      control.check();
      const base = target.base;
      if (!authorizedPoint(options.zone, options.allowed, base))
        throw new FarmingError(
          "unauthorized",
          `${crop} stalk left the authorized area`,
        );
      if (!safeCallback(options.isSafe, base, "stalk"))
        throw new FarmingError(
          "unsafe",
          `${crop} stalk location rejected by safety policy`,
        );
      if (!names.has(readBlockName(host, base) ?? ""))
        throw new FarmingError(
          "unverified",
          `${crop} stalk base changed before harvest`,
        );
      let height = 0;
      while (
        height < maxStalkHeight &&
        names.has(readBlockName(host, base.offset(0, height, 0)) ?? "")
      )
        height++;
      if (height < minHeight)
        throw new FarmingError(
          "not_ready",
          `${crop} stalk is no longer tall enough to harvest`,
        );
      await approachBlockInteraction(
        host,
        base,
        {
          ...options,
          stand: options.stand,
        } as FarmingActionOptions & { stand?: Vec3 | Vec3[] },
        "unsafe",
      );
      control.check();
      const beforeBreak = requireInventoryCounts(host);
      const upperCells: Vec3[] = [];
      for (let dy = 1; dy < height; dy++)
        upperCells.push(base.offset(0, dy, 0));
      for (const cell of upperCells) await digCell(cell, base);
      const brokenUpper = upperCells.filter((cell) => {
        const name = readBlockName(host, cell);
        return !name || !names.has(name);
      }).length;
      if (brokenUpper <= 0)
        throw new FarmingError(
          "unverified",
          `no ${crop} stalk blocks were broken`,
          { base: pointTuple(base) },
        );
      let afterBreak: Record<string, number>;
      try {
        afterBreak = await waitForValue(
          host,
          settleMs,
          () => {
            const after = requireInventoryCounts(host);
            const delta = inventoryDelta(beforeBreak, after);
            return (delta[crop] ?? 0) >= 1 ? after : undefined;
          },
          "unverified",
          `${crop} harvest produced no verified inventory gain`,
          { base: pointTuple(base) },
        );
      } catch (error) {
        if (
          error instanceof FarmingError &&
          error.code === "unverified" &&
          inventoryFull(bot)
        )
          throw new FarmingError(
            "inventory_full",
            "inventory is full; stalk harvest was not collected",
          );
        throw error;
      }
      let stalkGained = Math.max(
        0,
        (afterBreak[crop] ?? 0) - (beforeBreak[crop] ?? 0),
      );
      let broken = brokenUpper;
      let didReplant = false;
      if (options.replant) {
        if (names.has(readBlockName(host, base) ?? "")) {
          const beforeBase = requireInventoryCounts(host);
          await digCell(base, base);
          broken++;
          const afterBase = await waitForValue(
            host,
            settleMs,
            () => {
              const after = requireInventoryCounts(host);
              const delta = inventoryDelta(beforeBase, after);
              return (delta[crop] ?? 0) >= 1 ? after : undefined;
            },
            "unverified",
            `${crop} base break produced no verified inventory gain`,
            { base: pointTuple(base) },
          );
          stalkGained += Math.max(
            0,
            (afterBase[crop] ?? 0) - (beforeBase[crop] ?? 0),
          );
        }
        const replantSpec = stalkSpec(crop, options);
        const validation = validatePlantStructural(host, base, replantSpec);
        if (!validation.ok)
          throw new FarmingError(
            validation.code,
            validation.message,
            validation.details,
          );
        await placePlantAtSpot(
          host,
          replantSpec,
          base,
          options,
        );
        didReplant = true;
        replanted++;
      }
      harvested += broken;
      gained += stalkGained;
      stalks.push({
        base: pointTuple(base),
        broken,
        gained: stalkGained,
        replanted: didReplant,
      });
    }
    if (harvested <= 0 || gained <= 0 || stalks.length === 0)
      throw new FarmingError(
        "unverified",
        `no ${crop} harvest was verified`,
      );
    if (options.replant && replanted !== stalks.length)
      throw new FarmingError(
        "unverified",
        `${crop} harvest did not verify every replant`,
      );
    const finalCounts = requireInventoryCounts(host);
    const delta = inventoryDelta(initialCounts, finalCounts);
    const evidence = ["blocks_broken", "inventory_gain"];
    if (replanted > 0) evidence.push("replanted");
    if (!options.replant) evidence.push("base_kept");
    return {
      crop,
      harvested,
      gained,
      replanted,
      delta,
      stalks,
      verified: true,
      evidence,
      elapsedMs: Math.max(0, control.now() - startedAt),
    };
  } finally {
    if (anyUsed) {
      safeStopDigging(bot);
      safeDeactivate(bot);
    }
  }
}

// ---------------------------------------------------------------------------
// Renewable farm feasibility planner
// ---------------------------------------------------------------------------

export type RenewableFarmFamily =
  | "wheat"
  | "carrot"
  | "potato"
  | "beetroot"
  | "sweet_berries"
  | "sugar_cane"
  | "bamboo"
  | "melon"
  | "pumpkin"
  | "mushroom"
  | "cobblestone_generator"
  | "timber"
  | "animals"
  | "fishing";

export type FarmStockInput =
  | Record<string, number>
  | ReadonlyArray<{ name: string; count: number } | string>;

export type FarmRegistryLike = {
  itemsByName?: Record<string, unknown>;
  blocksByName?: Record<string, unknown>;
  items?: readonly string[] | Record<string, unknown>;
  blocks?: readonly string[] | Record<string, unknown>;
};

export type FarmSpaceFacts = {
  width?: number;
  length?: number;
  height?: number;
  area?: number;
  clear?: boolean;
  enclosed?: boolean;
};

export type FarmWaterFacts =
  | number
  | boolean
  | {
      count?: number;
      present?: boolean;
      adjacent?: boolean;
      hydrated?: boolean;
      withinFarmland?: boolean;
      source?: boolean;
    };

export type FarmLavaFacts =
  | number
  | boolean
  | { count?: number; present?: boolean; source?: boolean };

export type FarmShoreFacts =
  | boolean
  | { present?: boolean; safe?: boolean; authorized?: boolean };

export type RenewableFarmInput = {
  /** Minecraft version; defaults to the repository's current supported version. */
  version?: string;
  stock?: FarmStockInput;
  inventory?: FarmStockInput;
  tools?: Record<string, number | boolean>;
  blocks?: Record<string, number>;
  observedBlocks?: Record<string, number>;
  crops?: Record<string, number> | readonly string[];
  soil?:
    | Record<string, number>
    | ReadonlyArray<{ name: string; count: number } | string>;
  water?: FarmWaterFacts;
  lava?: FarmLavaFacts;
  light?: number;
  zone?: Box;
  authorized?: boolean;
  safe?: boolean;
  hazards?: readonly string[];
  space?: FarmSpaceFacts;
  shore?: FarmShoreFacts;
  animals?: Record<string, number> | readonly string[];
  registry?: FarmRegistryLike;
};

export type FarmRequirementCheck = {
  name: string;
  satisfied: boolean;
  reason?: string;
};

export type FarmRequirements = {
  items?: Record<string, number>;
  alternatives?: string[][];
  tools?: string[];
  blocks?: Record<string, number>;
  water?: { required: boolean; adjacent?: boolean; hydrated?: boolean };
  light?: { min?: number; max?: number };
  soil?: string[];
  space?: { minArea?: number; minHeight?: number; clear?: boolean };
  support?: string[];
};

export type RenewableFarmOption = {
  family: RenewableFarmFamily;
  feasible: boolean;
  status: "feasible" | "unavailable";
  rank: number;
  score: number;
  title: string;
  reasons: string[];
  requires: FarmRequirements;
  checks: FarmRequirementCheck[];
  mechanics: string;
  versionNotes: string;
  /** True when this module supplies at least one verified executor. */
  executable: boolean;
  executors: string[];
  /** Existing modules that already run or maintain this family. */
  existingExecutors?: string[];
};

export type RenewableFarmPlan = {
  version: string;
  versionKnown: boolean;
  registryChecked: boolean;
  authorized: boolean;
  options: RenewableFarmOption[];
  feasible: RenewableFarmFamily[];
  unavailable: RenewableFarmFamily[];
  best?: RenewableFarmFamily;
};

type VersionTriple = [number, number, number];

type NormalizedFarmFacts = {
  version: string;
  parsedVersion?: VersionTriple;
  versionKnown: boolean;
  stock: Record<string, number>;
  stockKnown: boolean;
  tools: Record<string, boolean>;
  toolsKnown: boolean;
  blocks: Record<string, number>;
  blocksKnown: boolean;
  crops: Record<string, number>;
  cropsProvided: boolean;
  soil: Record<string, number>;
  soilProvided: boolean;
  soilKnown: boolean;
  animals: Record<string, number>;
  animalsProvided: boolean;
  water: {
    count: number;
    known: boolean;
    adjacent?: boolean;
    hydrated?: boolean;
    source?: boolean;
  };
  lava: { count: number; known: boolean; source?: boolean };
  light?: number;
  authorized: boolean;
  authReason: string;
  safe: boolean;
  hazards: Set<string>;
  space?: {
    known: true;
    area?: number;
    height?: number;
    width?: number;
    length?: number;
    clear?: boolean;
    enclosed?: boolean;
  };
  shore: {
    known: boolean;
    present: boolean;
    safe?: boolean;
    authorized?: boolean;
  };
  registry?: FarmRegistryLike;
  registryChecked: boolean;
};

const FAMILY_ORDER: readonly RenewableFarmFamily[] = Object.freeze([
  "wheat",
  "carrot",
  "potato",
  "beetroot",
  "sweet_berries",
  "timber",
  "animals",
  "fishing",
  "sugar_cane",
  "bamboo",
  "melon",
  "pumpkin",
  "cobblestone_generator",
  "mushroom",
]);

const HOE_NAMES = [
  "wooden_hoe",
  "stone_hoe",
  "iron_hoe",
  "golden_hoe",
  "diamond_hoe",
  "netherite_hoe",
];
const PICKAXE_NAMES = [
  "wooden_pickaxe",
  "stone_pickaxe",
  "iron_pickaxe",
  "golden_pickaxe",
  "diamond_pickaxe",
  "netherite_pickaxe",
];
const FARMABLE_SOIL_NAMES = ["dirt", "grass_block"];
const SAPLING_SOIL_NAMES = [
  "grass_block",
  "dirt",
  "coarse_dirt",
  "podzol",
  "rooted_dirt",
  "mud",
  "moss_block",
];
const SUGAR_CANE_SOIL_NAMES = [
  "sand",
  "red_sand",
  "dirt",
  "coarse_dirt",
  "grass_block",
  "podzol",
  "mycelium",
  "moss_block",
  "mud",
  "rooted_dirt",
];
const BAMBOO_SOIL_NAMES = [
  "grass_block",
  "dirt",
  "coarse_dirt",
  "podzol",
  "sand",
  "red_sand",
  "gravel",
  "mycelium",
  "moss_block",
  "rooted_dirt",
  "mud",
];
const SWEET_BERRY_SOIL_NAMES = [
  "grass_block",
  "dirt",
  "coarse_dirt",
  "podzol",
  "rooted_dirt",
  "mud",
  "moss_block",
];
const MUSHROOM_SOIL_NAMES = [
  "dirt",
  "grass_block",
  "coarse_dirt",
  "podzol",
  "mycelium",
  "rooted_dirt",
  "moss_block",
  "stone",
  "cobblestone",
  "deepslate",
  "netherrack",
  "crimson_nylium",
  "warped_nylium",
];
const ANIMAL_SOIL_NAMES = [
  "grass_block",
  "dirt",
  "coarse_dirt",
  "podzol",
  "rooted_dirt",
  "moss_block",
  "mud",
];
const CONTAINMENT_ITEM_NAMES = [
  "cobblestone",
  "stone",
  "stone_bricks",
  "glass",
  "glass_pane",
  "deepslate",
  "cobbled_deepslate",
  "terracotta",
];

function parseVersionTriple(version: string): VersionTriple | undefined {
  if (typeof version !== "string") return undefined;
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(version.trim());
  if (!match) return undefined;
  return [
    Number(match[1]),
    Number(match[2] ?? 0),
    Number(match[3] ?? 0),
  ];
}

function compareVersions(a: VersionTriple, b: VersionTriple): number {
  for (let i = 0; i < 3; i++) {
    const difference = a[i] - b[i];
    if (difference !== 0) return difference;
  }
  return 0;
}

function optionalNonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function normalizeFluidFacts(
  input: unknown,
  blockCounts: Record<string, number>,
  blocksKnown: boolean,
  blockNames: readonly string[],
): {
  count: number;
  known: boolean;
  adjacent?: boolean;
  hydrated?: boolean;
  source?: boolean;
} {
  if (input === undefined) {
    if (!blocksKnown) return { count: 0, known: false };
    const count = blockNames.reduce(
      (sum, name) => sum + (blockCounts[name] ?? 0),
      0,
    );
    return { count, known: true };
  }
  if (typeof input === "number")
    return {
      count: Number.isFinite(input) && input > 0 ? Math.floor(input) : 0,
      known: true,
    };
  if (typeof input === "boolean")
    return { count: input ? 1 : 0, known: true };
  if (isRecord(input)) {
    let count: number;
    if (typeof input.count === "number" && Number.isFinite(input.count))
      count = Math.max(0, Math.floor(input.count));
    else if (input.present === false) count = 0;
    else if (input.present === true || input.adjacent === true) count = 1;
    else count = 0;
    return {
      count,
      known: true,
      ...(typeof input.adjacent === "boolean"
        ? { adjacent: input.adjacent }
        : {}),
      ...(typeof input.hydrated === "boolean"
        ? { hydrated: input.hydrated }
        : typeof input.withinFarmland === "boolean"
          ? { hydrated: input.withinFarmland }
          : {}),
      ...(typeof input.source === "boolean"
        ? { source: input.source }
        : {}),
    };
  }
  return { count: 0, known: false };
}

function normalizeShoreFacts(input: unknown): {
  known: boolean;
  present: boolean;
  safe?: boolean;
  authorized?: boolean;
} {
  if (input === undefined) return { known: false, present: false };
  if (typeof input === "boolean") return { known: true, present: input };
  if (isRecord(input)) {
    const present =
      input.present === undefined ? true : input.present !== false;
    return {
      known: true,
      present,
      ...(typeof input.safe === "boolean" ? { safe: input.safe } : {}),
      ...(typeof input.authorized === "boolean"
        ? { authorized: input.authorized }
        : {}),
    };
  }
  return { known: false, present: false };
}

function normalizeFarmFacts(input: RenewableFarmInput): NormalizedFarmFacts {
  if (!isRecord(input))
    throw new FarmingError(
      "invalid_request",
      "planRenewableFarms requires an observation object",
    );
  const requestedVersion =
    typeof input.version === "string" && input.version.trim()
      ? input.version.trim()
      : input.version === undefined
        ? CURRENT_VERSION
        : String(input.version);
  const parsedVersion = parseVersionTriple(requestedVersion);
  const versionKnown = parsedVersion !== undefined;

  const stockInput = input.inventory ?? input.stock;
  const stockKnown = stockInput !== undefined;
  const stock = stockKnown ? countMap(stockInput) : {};
  const tools: Record<string, boolean> = {};
  const toolsKnown = input.tools !== undefined;
  if (isRecord(input.tools)) {
    for (const [name, value] of Object.entries(input.tools))
      if (value === true || (typeof value === "number" && value > 0))
        tools[name] = true;
  }
  const blocksInput = input.observedBlocks ?? input.blocks;
  const blocksKnown = blocksInput !== undefined;
  const blocks = blocksKnown ? countMap(blocksInput) : {};
  const cropsProvided = input.crops !== undefined;
  const crops = cropsProvided ? countMap(input.crops) : {};
  const soilProvided = input.soil !== undefined;
  const soil = soilProvided ? countMap(input.soil) : {};
  const soilKnown = blocksKnown || soilProvided;
  const animalsProvided = input.animals !== undefined;
  const animals = animalsProvided ? countMap(input.animals) : {};
  if (animalsProvided && isRecord(input.animals)) {
    // countMap already handled numeric counts; keep only positive integers.
    for (const [name, value] of Object.entries(animals)) {
      if (!Number.isFinite(value) || value <= 0) delete animals[name];
      else animals[name] = Math.floor(value);
    }
  }

  const water = normalizeFluidFacts(
    input.water,
    blocks,
    blocksKnown,
    ["water", "flowing_water"],
  );
  const lava = normalizeFluidFacts(
    input.lava,
    blocks,
    blocksKnown,
    ["lava", "flowing_lava"],
  );
  const lightInput =
    typeof input.light === "number" &&
    Number.isFinite(input.light) &&
    input.light >= 0 &&
    input.light <= 15
      ? input.light
      : undefined;

  let authorized = false;
  let authReason = "authorization_not_observed";
  if (input.authorized === false) {
    authorized = false;
    authReason = "unauthorized_site";
  } else if (input.authorized === true) {
    authorized = true;
  } else if (input.zone !== undefined) {
    if (validZone(input.zone)) authorized = true;
    else authReason = "invalid_zone";
  }

  const hazards = new Set<string>();
  if (Array.isArray(input.hazards)) {
    for (const hazard of input.hazards)
      if (typeof hazard === "string" && hazard.trim())
        hazards.add(hazard.trim().toLowerCase());
  }

  let space: NormalizedFarmFacts["space"];
  if (input.space !== undefined) {
    if (!isRecord(input.space))
      throw new FarmingError(
        "invalid_request",
        "space observation must be an object",
      );
    const width = optionalNonNegative(input.space.width);
    const length = optionalNonNegative(input.space.length);
    const height = optionalNonNegative(input.space.height);
    const area =
      optionalNonNegative(input.space.area) ??
      (width !== undefined && length !== undefined ? width * length : undefined);
    space = {
      known: true,
      ...(width !== undefined ? { width } : {}),
      ...(length !== undefined ? { length } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(area !== undefined ? { area } : {}),
      ...(typeof input.space.clear === "boolean"
        ? { clear: input.space.clear }
        : {}),
      ...(typeof input.space.enclosed === "boolean"
        ? { enclosed: input.space.enclosed }
        : {}),
    };
  }

  return {
    version: requestedVersion,
    ...(parsedVersion ? { parsedVersion } : {}),
    versionKnown,
    stock,
    stockKnown,
    tools,
    toolsKnown,
    blocks,
    blocksKnown,
    crops,
    cropsProvided,
    soil,
    soilProvided,
    soilKnown,
    animals,
    animalsProvided,
    water,
    lava,
    ...(lightInput !== undefined ? { light: lightInput } : {}),
    authorized,
    authReason,
    safe: input.safe !== false,
    hazards,
    ...(space ? { space } : {}),
    shore: normalizeShoreFacts(input.shore),
    ...(input.registry ? { registry: input.registry } : {}),
    registryChecked: input.registry !== undefined,
  };
}

function registryHas(
  registry: FarmRegistryLike | undefined,
  kind: "item" | "block",
  name: string,
): boolean | undefined {
  if (!registry) return undefined;
  const byName = kind === "item" ? registry.itemsByName : registry.blocksByName;
  if (isRecord(byName))
    return (
      Object.hasOwn(byName, name) &&
      byName[name] !== undefined &&
      byName[name] !== null &&
      byName[name] !== false
    );
  const listed = kind === "item" ? registry.items : registry.blocks;
  if (Array.isArray(listed)) return (listed as readonly string[]).includes(name);
  if (isRecord(listed)) {
    const map = listed as Record<string, unknown>;
    return (
      Object.hasOwn(map, name) &&
      map[name] !== undefined &&
      map[name] !== null &&
      map[name] !== false
    );
  }
  return false;
}

function registryChecks(
  facts: NormalizedFarmFacts,
  items: readonly string[] = [],
  blocks: readonly string[] = [],
  anyGroups: readonly {
    kind: "item" | "block";
    names: readonly string[];
  }[] = [],
): FarmRequirementCheck[] {
  if (!facts.registry) return [];
  const checks: FarmRequirementCheck[] = [];
  for (const name of [...new Set(items)]) {
    if (registryHas(facts.registry, "item", name) !== true)
      checks.push({
        name: `registry_item:${name}`,
        satisfied: false,
        reason: `unknown_registry_item:${name}`,
      });
  }
  for (const name of [...new Set(blocks)]) {
    if (registryHas(facts.registry, "block", name) !== true)
      checks.push({
        name: `registry_block:${name}`,
        satisfied: false,
        reason: `unknown_registry_block:${name}`,
      });
  }
  for (const group of anyGroups) {
    if (
      !group.names.some(
        (name) => registryHas(facts.registry, group.kind, name) === true,
      )
    ) {
      checks.push({
        name: `registry_any_${group.kind}:${group.names.join("|")}`,
        satisfied: false,
        reason: `unknown_registry_${group.kind}:${group.names.join("|")}`,
      });
    }
  }
  return checks;
}

function addRequirement(
  checks: FarmRequirementCheck[],
  name: string,
  satisfied: boolean,
  reason?: string,
): boolean {
  checks.push({
    name,
    satisfied,
    ...(satisfied ? {} : { reason: reason ?? "requirement_not_met" }),
  });
  return satisfied;
}

function observedBlockCount(
  facts: NormalizedFarmFacts,
  name: string,
): number {
  return (facts.blocks[name] ?? 0) + (facts.crops[name] ?? 0);
}

function anyObservedBlock(
  facts: NormalizedFarmFacts,
  names: readonly string[],
): boolean {
  return names.some((name) => observedBlockCount(facts, name) > 0);
}

function soilCount(
  facts: NormalizedFarmFacts,
  names: readonly string[],
): number {
  let total = 0;
  for (const name of names)
    total += (facts.blocks[name] ?? 0) + (facts.soil[name] ?? 0);
  return total;
}

function hasAnyTool(
  facts: NormalizedFarmFacts,
  names: readonly string[],
  suffix?: string,
): boolean | undefined {
  if (!facts.stockKnown && !facts.toolsKnown) return undefined;
  for (const name of names) {
    if (facts.stockKnown && (facts.stock[name] ?? 0) > 0) return true;
    if (facts.tools[name]) return true;
  }
  if (suffix) {
    if (facts.stockKnown) {
      for (const [name, count] of Object.entries(facts.stock))
        if (count > 0 && name.endsWith(suffix)) return true;
    }
    for (const [name, have] of Object.entries(facts.tools))
      if (have && name.endsWith(suffix)) return true;
  }
  return false;
}

function requirementVersion(
  facts: NormalizedFarmFacts,
  minVersion: string,
): FarmRequirementCheck {
  if (!facts.versionKnown || !facts.parsedVersion)
    return { name: "version", satisfied: false, reason: "unknown_version" };
  if (compareVersions(facts.parsedVersion, [1, 13, 0]) < 0)
    return {
      name: "version",
      satisfied: false,
      reason: "unsupported_version_below_1.13",
    };
  const minimum = parseVersionTriple(minVersion)!;
  if (compareVersions(facts.parsedVersion, minimum) < 0)
    return {
      name: "version",
      satisfied: false,
      reason: `requires_minecraft_${minVersion}`,
    };
  return { name: "version", satisfied: true };
}

function requireStockOrObserved(
  checks: FarmRequirementCheck[],
  facts: NormalizedFarmFacts,
  stockNames: readonly string[],
  blockNames: readonly string[],
  checkName: string,
  missingReason: string,
): boolean {
  if (
    facts.stockKnown &&
    stockNames.some((name) => (facts.stock[name] ?? 0) > 0)
  )
    return addRequirement(checks, checkName, true);
  if (
    (facts.blocksKnown || facts.cropsProvided) &&
    anyObservedBlock(facts, blockNames)
  )
    return addRequirement(checks, checkName, true);
  if (!facts.stockKnown && !facts.blocksKnown && !facts.cropsProvided)
    return addRequirement(
      checks,
      checkName,
      false,
      "inventory_and_blocks_not_observed",
    );
  return addRequirement(checks, checkName, false, missingReason);
}

function requireStockAny(
  checks: FarmRequirementCheck[],
  facts: NormalizedFarmFacts,
  names: readonly string[],
  label: string,
  missingReason = `missing_${label}`,
  min = 1,
): boolean {
  if (!facts.stockKnown)
    return addRequirement(checks, `${label}_stock`, false, "inventory_not_observed");
  const satisfied = names.some((name) => (facts.stock[name] ?? 0) >= min);
  return addRequirement(
    checks,
    `${label}_stock`,
    satisfied,
    missingReason,
  );
}

function requireSoil(
  checks: FarmRequirementCheck[],
  facts: NormalizedFarmFacts,
  names: readonly string[],
  checkName = "soil",
): boolean {
  if (!facts.soilKnown)
    return addRequirement(checks, checkName, false, "soil_not_observed");
  return addRequirement(
    checks,
    checkName,
    soilCount(facts, names) > 0,
    "no_suitable_soil",
  );
}

function requireFarmland(
  checks: FarmRequirementCheck[],
  facts: NormalizedFarmFacts,
): boolean {
  if (!facts.soilKnown)
    return addRequirement(checks, "farmland", false, "soil_not_observed");
  if (soilCount(facts, ["farmland"]) > 0)
    return addRequirement(checks, "farmland", true);
  const hoe = hasAnyTool(facts, HOE_NAMES, "_hoe");
  if (hoe === undefined)
    return addRequirement(checks, "farmland", false, "inventory_not_observed");
  if (!hoe)
    return addRequirement(checks, "farmland", false, "missing_hoe_or_farmland");
  if (soilCount(facts, FARMABLE_SOIL_NAMES) <= 0)
    return addRequirement(checks, "farmland", false, "no_suitable_soil");
  return addRequirement(checks, "farmland", true);
}

function requireWater(
  checks: FarmRequirementCheck[],
  facts: NormalizedFarmFacts,
  options: { adjacent?: boolean; hydrated?: boolean } = {},
): void {
  if (!facts.water.known) {
    addRequirement(checks, "water", false, "water_not_observed");
    return;
  }
  if (facts.water.count <= 0) {
    addRequirement(checks, "water", false, "no_water_source");
    if (options.hydrated && facts.water.hydrated === false)
      addRequirement(checks, "water_hydrated", false, "farmland_not_hydrated");
    return;
  }
  addRequirement(checks, "water", true);
  if (options.adjacent) {
    if (facts.water.adjacent === true)
      addRequirement(checks, "water_adjacent", true);
    else if (facts.water.adjacent === false)
      addRequirement(checks, "water_adjacent", false, "water_not_adjacent");
    else
      addRequirement(
        checks,
        "water_adjacent",
        false,
        "water_adjacency_not_verified",
      );
  }
  if (options.hydrated)
    addRequirement(
      checks,
      "water_hydrated",
      facts.water.hydrated !== false,
      "farmland_not_hydrated",
    );
}

function requireLava(
  checks: FarmRequirementCheck[],
  facts: NormalizedFarmFacts,
): void {
  if (!facts.lava.known) {
    addRequirement(checks, "lava", false, "lava_not_observed");
    return;
  }
  if (facts.lava.count <= 0) {
    addRequirement(checks, "lava", false, "no_lava_source");
    return;
  }
  addRequirement(checks, "lava", true);
}

function requireLight(
  checks: FarmRequirementCheck[],
  facts: NormalizedFarmFacts,
  options: { min?: number; max?: number },
): void {
  if (facts.light === undefined) {
    addRequirement(checks, "light", false, "light_not_observed");
    return;
  }
  if (options.min !== undefined)
    addRequirement(
      checks,
      "light_min",
      facts.light >= options.min,
      `light_below_${options.min}`,
    );
  if (options.max !== undefined)
    addRequirement(
      checks,
      "light_max",
      facts.light <= options.max,
      `light_above_${options.max}`,
    );
}

function requireSpace(
  checks: FarmRequirementCheck[],
  facts: NormalizedFarmFacts,
  minArea: number,
  minHeight: number,
): void {
  const space = facts.space;
  if (!space?.known) {
    addRequirement(checks, "space", false, "space_not_observed");
    return;
  }
  if (space.area === undefined)
    addRequirement(checks, "space_area", false, "space_area_not_observed");
  else
    addRequirement(
      checks,
      "space_area",
      space.area >= minArea,
      "insufficient_space",
    );
  if (space.clear === false)
    addRequirement(checks, "space_clear", false, "space_obstructed");
  if (space.height === undefined)
    addRequirement(checks, "space_height", false, "height_not_observed");
  else
    addRequirement(
      checks,
      "space_height",
      space.height >= minHeight,
      "insufficient_height",
    );
}

function requireTool(
  checks: FarmRequirementCheck[],
  facts: NormalizedFarmFacts,
  names: readonly string[],
  label: string,
  suffix?: string,
): void {
  const available = hasAnyTool(facts, names, suffix);
  if (available === undefined)
    addRequirement(checks, `${label}_tool`, false, "inventory_not_observed");
  else
    addRequirement(
      checks,
      `${label}_tool`,
      available,
      `missing_${label}`,
    );
}

function finalizeFarmOption(
  facts: NormalizedFarmFacts,
  draft: {
    family: RenewableFarmFamily;
    title: string;
    mechanics: string;
    versionNotes: string;
    baseScore: number;
    minVersion?: string;
    requires: FarmRequirements;
    checks: FarmRequirementCheck[];
    executors: string[];
    existingExecutors?: string[];
  },
): RenewableFarmOption {
  const checks: FarmRequirementCheck[] = [
    requirementVersion(facts, draft.minVersion ?? "1.13"),
    facts.authorized
      ? { name: "authorization", satisfied: true }
      : {
          name: "authorization",
          satisfied: false,
          reason: facts.authReason,
        },
    facts.safe &&
    !facts.hazards.has("unsafe") &&
    !facts.hazards.has("hostile")
      ? { name: "safety", satisfied: true }
      : { name: "safety", satisfied: false, reason: "unsafe_site" },
    ...draft.checks,
  ];
  for (const check of checks)
    if (!check.satisfied && !check.reason)
      check.reason = "requirement_not_met";
  const reasons: string[] = [];
  for (const check of checks)
    if (!check.satisfied && check.reason && !reasons.includes(check.reason))
      reasons.push(check.reason);
  const feasible = checks.every((check) => check.satisfied);
  const executors = [...draft.executors];
  return {
    family: draft.family,
    feasible,
    status: feasible ? "feasible" : "unavailable",
    rank: 0,
    score: draft.baseScore,
    title: draft.title,
    reasons,
    requires: draft.requires,
    checks,
    mechanics: draft.mechanics,
    versionNotes: draft.versionNotes,
    executable: executors.length > 0,
    executors,
    ...(draft.existingExecutors?.length
      ? { existingExecutors: [...draft.existingExecutors] }
      : {}),
  };
}

/**
 * Deterministically rank renewable farm families from observed facts.
 * Missing observations make a family unavailable rather than guessed.
 */
export function planRenewableFarms(
  input: RenewableFarmInput,
): RenewableFarmPlan {
  const facts = normalizeFarmFacts(input);
  const drafts: Parameters<typeof finalizeFarmOption>[1][] = [];

  const cropConfigs: readonly {
    family: "wheat" | "carrot" | "potato" | "beetroot";
    title: string;
    seed: string;
    produce: string;
    block: string;
    score: number;
    missing: string;
  }[] = [
    {
      family: "wheat",
      title: "Wheat and bread field",
      seed: "wheat_seeds",
      produce: "wheat",
      block: "wheat",
      score: 84,
      missing: "missing_wheat_seeds_or_crop",
    },
    {
      family: "carrot",
      title: "Carrot field",
      seed: "carrot",
      produce: "carrot",
      block: "carrots",
      score: 82,
      missing: "missing_carrot_or_crop",
    },
    {
      family: "potato",
      title: "Potato field",
      seed: "potato",
      produce: "potato",
      block: "potatoes",
      score: 80,
      missing: "missing_potato_or_crop",
    },
    {
      family: "beetroot",
      title: "Beetroot field",
      seed: "beetroot_seeds",
      produce: "beetroot",
      block: "beetroots",
      score: 76,
      missing: "missing_beetroot_seeds_or_crop",
    },
  ];
  for (const crop of cropConfigs) {
    const checks: FarmRequirementCheck[] = [
      ...registryChecks(
        facts,
        [crop.seed, crop.produce],
        [crop.block, "farmland"],
      ),
    ];
    requireStockOrObserved(
      checks,
      facts,
      [crop.seed],
      [crop.block],
      "planting_stock",
      crop.missing,
    );
    requireFarmland(checks, facts);
    requireWater(checks, facts, { hydrated: true });
    requireLight(checks, facts, { min: 9 });
    requireSpace(checks, facts, 1, 2);
    drafts.push({
      family: crop.family,
      title: crop.title,
      baseScore: crop.score,
      mechanics:
        "Plant seed/replant item on hydrated farmland (water within 4 blocks) at light 9+ and air above. Harvest mature blocks (age 7) and immediately replant from seed/produce stock while preserving a reserve.",
      versionNotes:
        "Modern Java 1.13+ block/item ids; crops need light 9+ and hydrated farmland. Existing executors live in survival.ts/house-farm.ts.",
      requires: {
        items: { [crop.seed]: 1 },
        blocks: { [crop.block]: 1 },
        water: { required: true, hydrated: true },
        light: { min: 9 },
        soil: FARMABLE_SOIL_NAMES,
        space: { minArea: 1, minHeight: 2, clear: true },
        support: ["farmland or hoe + dirt/grass_block", "water within 4 blocks"],
      },
      checks,
      executors: [],
      existingExecutors: [
        "survival.tendCrop",
        "house-farm.harvestHomeCrop",
      ],
    });
  }

  {
    const checks: FarmRequirementCheck[] = [
      ...registryChecks(facts, ["sweet_berries"], ["sweet_berry_bush"]),
    ];
    requireStockOrObserved(
      checks,
      facts,
      ["sweet_berries"],
      ["sweet_berry_bush"],
      "bush_or_berries",
      "missing_sweet_berries_or_bush",
    );
    requireSoil(checks, facts, SWEET_BERRY_SOIL_NAMES);
    requireLight(checks, facts, { min: 9 });
    requireSpace(checks, facts, 1, 1);
    drafts.push({
      family: "sweet_berries",
      title: "Sweet berry bush patch",
      baseScore: 72,
      minVersion: "1.14",
      mechanics:
        "Plant sweet_berries on soil; bushes need light 9+ and air room. A mature bush (age>=2, fully ripe at 3) is harvested by activate/right-click to reset age to 1 and yield 2-3 berries. Bushes damage and slow mobs, so harvest from an adjacent safe stand; bone meal is optional.",
      versionNotes:
        "Introduced in Java 1.14; block sweet_berry_bush states age 0-3, item sweet_berries. Harvest verification requires actual berry inventory gain.",
      requires: {
        items: { sweet_berries: 1 },
        blocks: { sweet_berry_bush: 1 },
        light: { min: 9 },
        soil: SWEET_BERRY_SOIL_NAMES,
        space: { minArea: 1, minHeight: 1, clear: true },
        support: ["existing bush or sweet_berries to plant", "safe adjacent harvest stand"],
      },
      checks,
      executors: ["harvestSweetBerryBush", "plantSweetBerries"],
    });
  }

  {
    const checks: FarmRequirementCheck[] = [
      ...registryChecks(facts, ["sugar_cane"], ["sugar_cane"]),
    ];
    requireStockOrObserved(
      checks,
      facts,
      ["sugar_cane"],
      ["sugar_cane"],
      "cane_stock",
      "missing_sugar_cane_or_stalk",
    );
    requireSoil(checks, facts, SUGAR_CANE_SOIL_NAMES);
    requireWater(checks, facts, { adjacent: true });
    requireLight(checks, facts, { min: 9 });
    requireSpace(checks, facts, 1, 3);
    drafts.push({
      family: "sugar_cane",
      title: "Sugar cane rows",
      baseScore: 66,
      mechanics:
        "Place sugar_cane on sand/red sand/dirt/grass/podzol/mycelium/mud/moss/rooted dirt with water or a waterlogged block horizontally adjacent to the base (same level or one above). Grows up to 3 blocks tall at light 9+. Harvest the upper blocks while keeping the bottom base; replant collected cane only on valid adjacent-water support.",
      versionNotes:
        "Modern Java 1.13+ id sugar_cane; adjacency, light and 3-block height are checked explicitly. Older reeds ids are unsupported.",
      requires: {
        items: { sugar_cane: 1 },
        blocks: { sugar_cane: 1 },
        water: { required: true, adjacent: true },
        light: { min: 9 },
        soil: SUGAR_CANE_SOIL_NAMES,
        space: { minArea: 1, minHeight: 3, clear: true },
        support: ["water or waterlogged block adjacent at base or one above", "solid support block below"],
      },
      checks,
      executors: ["plantStalkCrop", "harvestStalkCrop"],
    });
  }

  {
    const checks: FarmRequirementCheck[] = [
      ...registryChecks(facts, ["bamboo"], ["bamboo"]),
    ];
    requireStockOrObserved(
      checks,
      facts,
      ["bamboo"],
      ["bamboo", "bamboo_sapling"],
      "bamboo_stock",
      "missing_bamboo_or_shoot",
    );
    requireSoil(checks, facts, BAMBOO_SOIL_NAMES);
    requireLight(checks, facts, { min: 9 });
    requireSpace(checks, facts, 1, 4);
    drafts.push({
      family: "bamboo",
      title: "Bamboo grove",
      baseScore: 62,
      minVersion: "1.14",
      mechanics:
        "Plant bamboo item on grass/dirt/coarse dirt/podzol/sand/red sand/gravel/mycelium/moss/rooted dirt/mud; it appears as a bamboo shoot and grows upward at light 9+ (up to 16 blocks). Break stalk blocks above the base so the base remains renewable; replant a collected bamboo when breaking the base.",
      versionNotes:
        "Java 1.14+ adds bamboo; modern ids bamboo and bamboo_sapling are handled. Full 16-block growth needs tall headroom or regular harvesting; no water is required.",
      requires: {
        blocks: { bamboo: 1 },
        items: { bamboo: 1 },
        light: { min: 9 },
        soil: BAMBOO_SOIL_NAMES,
        space: { minArea: 1, minHeight: 4, clear: true },
        support: ["keep bottom stalk block or replant collected bamboo"],
      },
      checks,
      executors: ["plantStalkCrop", "harvestStalkCrop"],
    });
  }

  for (const config of [
    {
      family: "melon" as const,
      title: "Melon stem and fruit patch",
      seed: "melon_seeds",
      stem: "melon_stem",
      fruit: "melon",
      score: 60,
      missing: "missing_melon_seeds_or_stem",
      produceItem: "melon_slice",
    },
    {
      family: "pumpkin" as const,
      title: "Pumpkin stem and fruit patch",
      seed: "pumpkin_seeds",
      stem: "pumpkin_stem",
      fruit: "pumpkin",
      score: 59,
      missing: "missing_pumpkin_seeds_or_stem",
      produceItem: "pumpkin",
    },
  ]) {
    const checks: FarmRequirementCheck[] = [
      ...registryChecks(
        facts,
        [config.seed, config.fruit],
        [config.stem, "farmland"],
      ),
    ];
    requireStockOrObserved(
      checks,
      facts,
      [config.seed],
      [config.stem, config.fruit],
      "planting_stock",
      config.missing,
    );
    requireFarmland(checks, facts);
    requireWater(checks, facts, { hydrated: true });
    requireLight(checks, facts, { min: 9 });
    requireSpace(checks, facts, 2, 2);
    drafts.push({
      family: config.family,
      title: config.title,
      baseScore: config.score,
      mechanics: `Plant ${config.seed} on hydrated farmland at light 9+. The stem grows through age 0-7 and periodically places a ${config.fruit} block on an adjacent dirt/grass/farmland/podzol/rooted dirt/mud/moss cell while the stem remains. Break only the fruit (${config.produceItem}) and leave the stem intact for repeat harvests; bone meal is optional.`,
      versionNotes: `Modern Java 1.13+ ids ${config.stem}/${config.fruit}; requires light 9+, hydrated farmland and an adjacent fruit cell. Planner checks only; fruit harvest executor is not yet provided here.`,
      requires: {
        items: { [config.seed]: 1 },
        blocks: { [config.stem]: 1 },
        water: { required: true, hydrated: true },
        light: { min: 9 },
        soil: FARMABLE_SOIL_NAMES,
        space: { minArea: 2, minHeight: 2, clear: true },
        support: [
          "adjacent soil/farmland cell for fruit",
          "leave stem intact when harvesting fruit",
        ],
      },
      checks,
      executors: [],
    });
  }

  {
    const checks: FarmRequirementCheck[] = [
      ...registryChecks(
        facts,
        [],
        [],
        [
          { kind: "item", names: ["brown_mushroom", "red_mushroom"] },
          { kind: "block", names: ["brown_mushroom", "red_mushroom"] },
        ],
      ),
    ];
    if (
      !facts.stockKnown &&
      !facts.blocksKnown &&
      !facts.cropsProvided
    )
      addRequirement(
        checks,
        "mushroom_stock",
        false,
        "inventory_and_blocks_not_observed",
      );
    else {
      const carried = facts.stockKnown
        ? (facts.stock.brown_mushroom ?? 0) +
          (facts.stock.red_mushroom ?? 0)
        : 0;
      const present = anyObservedBlock(facts, [
        "brown_mushroom",
        "red_mushroom",
      ]);
      addRequirement(
        checks,
        "mushroom_stock",
        carried > 0 || present,
        "missing_mushrooms",
      );
    }
    requireLight(checks, facts, { max: 12 });
    requireSoil(checks, facts, MUSHROOM_SOIL_NAMES);
    requireSpace(checks, facts, 1, 1);
    drafts.push({
      family: "mushroom",
      title: "Dark mushroom plot",
      baseScore: 48,
      mechanics:
        "Plant brown/red mushrooms on a solid floor in a dark space (light <=12 for ordinary placement/spread; mycelium, podzol, crimson/warped nylium are special substrates in-game). Bone meal is optional to grow huge mushrooms; keep a covered/dark room so sunlight does not break the farm.",
      versionNotes:
        "Modern Java 1.13+ mushroom block/item ids; this conservative planner requires observed light <=12 and solid substrate. Special substrate light exceptions and nether fungi are not assumed; planner checks only.",
      requires: {
        alternatives: [["brown_mushroom", "red_mushroom"]],
        light: { max: 12 },
        soil: MUSHROOM_SOIL_NAMES,
        space: { minArea: 1, minHeight: 1, clear: true },
        support: ["dark/enclosed space", "solid floor", "optional bone meal"],
      },
      checks,
      executors: [],
    });
  }

  {
    const checks: FarmRequirementCheck[] = [
      ...registryChecks(
        facts,
        ["cobblestone"],
        ["lava", "water", "cobblestone"],
      ),
    ];
    requireWater(checks, facts);
    requireLava(checks, facts);
    requireSpace(checks, facts, 4, 2);
    if (!facts.stockKnown)
      addRequirement(
        checks,
        "containment_materials",
        false,
        "inventory_not_observed",
      );
    else {
      const containment = CONTAINMENT_ITEM_NAMES.reduce(
        (sum, name) => sum + (facts.stock[name] ?? 0),
        0,
      );
      addRequirement(
        checks,
        "containment_materials",
        containment >= 2,
        "missing_containment_materials",
      );
    }
    requireTool(checks, facts, PICKAXE_NAMES, "pickaxe", "_pickaxe");
    const fluidHazards = [
      "uncontained_lava",
      "flammable_nearby",
      "fluid_hazard",
      "lava_flood",
    ];
    addRequirement(
      checks,
      "fluid_containment",
      !fluidHazards.some((hazard) => facts.hazards.has(hazard)),
      "unsafe_containment",
    );
    drafts.push({
      family: "cobblestone_generator",
      title: "Contained cobblestone generator",
      baseScore: 56,
      mechanics:
        "Contain a lava source and water source with at least 2 solid containment blocks, keeping them separated so flowing water meets the lava source block to form cobblestone (not obsidian from source-on-source, and not stone from lava flowing into water). Leave a safe collection side, mine the formed cobblestone with a pickaxe, and keep the generator away from wood, buildings, animals and public/unauthorized land. Server plugins may disable fluid flow or fire.",
      versionNotes:
        "Modern Java 1.13+ ids; fluid reaction mechanics are version-stable but server rules/plugins can restrict lava flow. Planner checks containment, hazards, space, sources and pickaxe only; no generator executor is provided here.",
      requires: {
        items: { cobblestone: 2, bucket: 1 },
        tools: ["pickaxe (wooden or better)", "containment blocks (2+)"],
        blocks: { lava: 1, water: 1 },
        water: { required: true },
        space: { minArea: 4, minHeight: 2, clear: true },
        support: [
          "separated lava and water sources",
          "safe contained collection side",
          "safe authorized site away from structures",
        ],
      },
      checks,
      executors: [],
    });
  }

  {
    const checks: FarmRequirementCheck[] = [];
    const saplingItems = TREE_SPECIES.map(
      (species) => TREE_SPECIES_INFO[species].sapling,
    );
    if (facts.registry) {
      const observedNames = new Set<string>();
      for (const name of saplingItems) {
        if (
          (facts.stockKnown && (facts.stock[name] ?? 0) > 0) ||
          ((facts.blocksKnown || facts.cropsProvided) &&
            observedBlockCount(facts, name) > 0)
        )
          observedNames.add(name);
      }
      checks.push(...registryChecks(facts, [...observedNames], []));
    }
    requireStockOrObserved(
      checks,
      facts,
      saplingItems,
      saplingItems,
      "saplings",
      "missing_saplings",
    );
    requireSoil(checks, facts, SAPLING_SOIL_NAMES);
    requireLight(checks, facts, { min: 9 });
    requireSpace(checks, facts, 1, 5);
    drafts.push({
      family: "timber",
      title: "Timber and sapling cycle",
      baseScore: 74,
      mechanics:
        "Plant supported saplings on dirt/grass/coarse dirt/podzol/rooted dirt/mud/moss at light 9+ with headroom, keep at least one sapling reserve per species, harvest mature trunks and replant from sapling drops. Oak/spruce/birch/acacia/cherry use one sapling; jungle needs generous space; dark oak needs a 2x2 sapling square (4 saplings); mangrove uses mangrove_propagule. Axes speed harvesting; preserve a breeding stock of saplings before clearing.",
      versionNotes:
        "Modern Java 1.13+ ids; cherry and mangrove require newer Java versions (and are only feasible when observed). planTimberCycle computes reserve/harvest/plant counts; executors verify block state and inventory delta.",
      requires: {
        alternatives: [saplingItems],
        light: { min: 9 },
        soil: SAPLING_SOIL_NAMES,
        space: { minArea: 1, minHeight: 5, clear: true },
        support: [
          "reserve >=1 sapling per species",
          "dark oak 2x2 spacing",
          "open headroom for canopy",
        ],
      },
      checks,
      executors: ["plantSapling", "replantSaplings", "planTimberCycle"],
    });
  }

  {
    const checks: FarmRequirementCheck[] = [];
    const foodNames = [
      ...new Set(BREEDING_SPECIES.flatMap((species) => BREEDING_FOODS[species])),
    ];
    checks.push(
      ...registryChecks(facts, [], [], [{ kind: "item", names: foodNames }]),
    );
    if (!facts.animalsProvided)
      addRequirement(
        checks,
        "breeding_pair",
        false,
        "animal_survey_not_observed",
      );
    else {
      const paired = BREEDING_SPECIES.filter(
        (species) => (facts.animals[species] ?? 0) >= 2,
      );
      if (!paired.length)
        addRequirement(
          checks,
          "breeding_pair",
          false,
          "missing_breeding_pair",
        );
      else if (!facts.stockKnown)
        addRequirement(
          checks,
          "breeding_pair",
          false,
          "inventory_not_observed",
        );
      else {
        const fed = paired.find((species) =>
          BREEDING_FOODS[species].reduce(
            (sum, food) => sum + (facts.stock[food] ?? 0),
            0,
          ) >= 2,
        );
        addRequirement(
          checks,
          "breeding_pair",
          !!fed,
          "missing_breeding_food",
        );
      }
    }
    requireSoil(checks, facts, ANIMAL_SOIL_NAMES);
    requireSpace(checks, facts, 4, 2);
    drafts.push({
      family: "animals",
      title: "Animal breeding and wool pen",
      baseScore: 70,
      mechanics:
        "Keep two adults of the same species in a safe pen and feed each one breeding food (wheat for cow/sheep/mooshroom; carrot/potato/beetroot for pig; seeds for chicken; dandelion/carrot for rabbit). Each feeding consumes one item and has a ~5 minute cooldown; success is verified by two consumptions plus a baby/new entity, love state, XP or server observation. Shearing an unsheared adult sheep with shears consumes durability and yields wool; sheared sheep regrow wool after eating grass.",
      versionNotes:
        "Modern Java 1.13+ item/entity ids; breeding cooldown and love state are not always exposed in vanilla entity metadata, so unresolved cases report unverified rather than success. Shears durability and held item are preserved.",
      requires: {
        alternatives: [
          ...BREEDING_SPECIES.map((species) => [...BREEDING_FOODS[species]]),
        ],
        soil: ANIMAL_SOIL_NAMES,
        space: { minArea: 4, minHeight: 2, clear: true },
        support: [
          "safe contained pen with 2 adults per species",
          "2 breeding food per attempted pair",
          "shears optional for wool",
        ],
      },
      checks,
      executors: ["breedAnimals", "shearSheep"],
    });
  }

  {
    const checks: FarmRequirementCheck[] = [
      ...registryChecks(facts, ["fishing_rod"], ["water"]),
      ...(() => {
        const out: FarmRequirementCheck[] = [];
        requireStockAny(
          out,
          facts,
          ["fishing_rod"],
          "fishing_rod",
          "missing_fishing_rod",
        );
        requireWater(out, facts);
        if (!facts.shore.known)
          addRequirement(out, "shore", false, "shore_not_observed");
        else if (!facts.shore.present)
          addRequirement(out, "shore", false, "no_safe_shore");
        else if (facts.shore.safe === false)
          addRequirement(out, "shore", false, "unsafe_shore");
        else if (facts.shore.authorized === false)
          addRequirement(out, "shore", false, "unauthorized_shore");
        else addRequirement(out, "shore", true);
        return out;
      })(),
    ];
    drafts.push({
      family: "fishing",
      title: "Shore fishing",
      baseScore: 68,
      mechanics:
        "Stand on a dry safe authorized shore with air above and water within fishing reach, hold fishing_rod, cast and wait within a bounded timeout, then reel and verify an actual inventory gain (cod/salmon/pufferfish/tropical fish or junk/treasure). Full inventory, missing rod, unloaded water and unsafe/unauthorized stands are rejected; cancellation releases item use.",
      versionNotes:
        "Modern Java 1.13+ id fishing_rod; vanilla bobber/bite timing uses a bounded wait (30s default) or injected bite observer. Junk/treasure are accepted as verified gains, while full inventory fails honestly.",
      requires: {
        items: { fishing_rod: 1 },
        water: { required: true },
        support: [
          "safe authorized dry shore with air above",
          "water within fishing reach",
          "free inventory capacity for catch",
        ],
      },
      checks,
      executors: ["fishOnce", "fishBatch"],
    });
  }

  const ranked = drafts
    .map((draft) => finalizeFarmOption(facts, draft))
    .sort((a, b) => {
      if (a.feasible !== b.feasible) return a.feasible ? -1 : 1;
      if (b.score !== a.score) return b.score - a.score;
      return FAMILY_ORDER.indexOf(a.family) - FAMILY_ORDER.indexOf(b.family);
    })
    .map((option, index) => ({ ...option, rank: index + 1 }));
  const feasible = ranked
    .filter((option) => option.feasible)
    .map((option) => option.family);
  const unavailable = ranked
    .filter((option) => !option.feasible)
    .map((option) => option.family);
  return {
    version: facts.version,
    versionKnown: facts.versionKnown,
    registryChecked: facts.registryChecked,
    authorized: facts.authorized,
    options: ranked,
    feasible,
    unavailable,
    ...(feasible.length ? { best: feasible[0] } : {}),
  };
}

