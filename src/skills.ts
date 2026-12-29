import { choosePick, edible, selectFood } from "./expedition.ts";
import { durable } from "./survival-policy.ts";
import { eatOnce, interruptMeal } from "./meal.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { setTimeout as delay } from "node:timers/promises";
import {
  type Zone,
  type Point,
  air,
  inside,
  pos,
  xyz,
  sites,
  diff,
  materials,
  buildStage,
  house,
  stairs,
  ground,
} from "./world.ts";
import type { Job } from "./store.ts";
import { hostile } from "./survival-policy.ts";
import {
  farmSafeStep,
  openPassage,
  walkGoal,
  pathStartNode,
  type WalkOptions,
} from "./walk.ts";
import { unsafeStand } from "./land.ts";
import {
  ControlAbortedError,
  ControlClosedError,
  ControlConflictError,
  ControlStaleError,
  type ControlLease,
  type ControlSupervisor,
} from "./supervisor.ts";
import {
  CURRENT_VERSION,
  RecipeError,
  planAcquisition,
  recipeQuery,
  type AcquisitionStep,
  type PlanOptions,
  type PlannerIssue,
  type RecipeQuery,
  type Stock,
} from "./recipes.ts";
const { goals, Movements } = pf;
/** Stand where the block is actually visible from the player's eye.
 * mineflayer-pathfinder's GoalLookAtBlock measures vertical reach from the
 * block's y + 1.6 instead of the eye, rejecting tall trees and also stopping
 * too early when its reach is raised. */
class GoalReachBlock extends goals.Goal {
  pos: Vec3;
  world: Bot["world"];
  reach: number;
  constructor(pos: Vec3, world: Bot["world"], reach = 4.8) {
    super();
    this.pos = pos;
    this.world = world;
    this.reach = reach;
  }
  eye(node: { x: number; y: number; z: number }) {
    return new Vec3(node.x + 0.5, node.y + 1.62, node.z + 0.5);
  }
  faces(eye: Vec3) {
    const { x, y, z } = this.pos;
    const out: Vec3[] = [];
    if (eye.x <= x) out.push(new Vec3(x, y + 0.5, z + 0.5));
    else if (eye.x >= x + 1) out.push(new Vec3(x + 1, y + 0.5, z + 0.5));
    if (eye.y <= y) out.push(new Vec3(x + 0.5, y, z + 0.5));
    else if (eye.y >= y + 1) out.push(new Vec3(x + 0.5, y + 1, z + 0.5));
    if (eye.z <= z) out.push(new Vec3(x + 0.5, y + 0.5, z));
    else if (eye.z >= z + 1) out.push(new Vec3(x + 0.5, y + 0.5, z + 1));
    return out;
  }
  heuristic(node: { x: number; y: number; z: number }) {
    const eye = this.eye(node);
    const center = this.pos.offset(0.5, 0.5, 0.5);
    return Math.max(0, eye.distanceTo(center) - this.reach);
  }
  isEnd(node: { x: number; y: number; z: number }) {
    const eye = this.eye(node);
    const center = this.pos.offset(0.5, 0.5, 0.5);
    // Mineflayer 26.1 canDigBlock uses a 5.1-block centre check. Keep a
    // margin and test the face rays that the server/client actually use.
    if (eye.distanceTo(center) > 4.9) return false;
    for (const target of this.faces(eye)) {
      const distance = eye.distanceTo(target);
      if (distance > 5.0) continue;
      const hit = this.world.raycast(
        eye,
        target.minus(eye).normalize(),
        distance + 0.1,
      ) as { position?: Vec3 } | null;
      if (hit?.position?.equals(this.pos)) return true;
    }
    return false;
  }
}
const up = new Vec3(0, 1, 0);
const directions = [
  up,
  up.scaled(-1),
  new Vec3(1, 0, 0),
  new Vec3(-1, 0, 0),
  new Vec3(0, 0, 1),
  new Vec3(0, 0, -1),
];
export const food = edible;
const ores: Record<string, string[]> = {
  cobblestone: ["stone", "cobblestone"],
  diorite: ["diorite"],
  raw_iron: ["iron_ore", "deepslate_iron_ore"],
  raw_copper: ["copper_ore", "deepslate_copper_ore"],
  raw_gold: ["gold_ore", "deepslate_gold_ore"],
  diamond: ["diamond_ore", "deepslate_diamond_ore"],
  redstone: ["redstone_ore", "deepslate_redstone_ore"],
  lapis_lazuli: ["lapis_ore", "deepslate_lapis_ore"],
  emerald: ["emerald_ore", "deepslate_emerald_ore"],
  coal: ["coal_ore", "deepslate_coal_ore"],
};
const smelting: Record<string, string> = {
  iron_ingot: "raw_iron",
  gold_ingot: "raw_gold",
  copper_ingot: "raw_copper",
  glass: "sand",
  stone: "cobblestone",
  cooked_beef: "beef",
  cooked_chicken: "chicken",
  cooked_porkchop: "porkchop",
  cooked_mutton: "mutton",
  cooked_rabbit: "rabbit",
  cooked_cod: "cod",
  cooked_salmon: "salmon",
};
type BotRecipeLike = {
  result?: { id?: number; count?: number };
  inShape?: ({ id: number } | null)[][] | null;
  ingredients?: ({ id: number } | null)[] | null;
  requiresTable?: boolean;
};
const RAW_COLLECTABLES = new Set([
  "oak_log",
  "spruce_log",
  "birch_log",
  "jungle_log",
  "acacia_log",
  "dark_oak_log",
  "sand",
  "dirt",
]);
export function recipeVersion(b: Bot) {
  const version = (b as unknown as { version?: unknown }).version;
  return typeof version === "string" && version.trim()
    ? version.trim()
    : CURRENT_VERSION;
}
function recipeQueryFor(b: Bot, item: string): RecipeQuery {
  const version = recipeVersion(b);
  try {
    return recipeQuery(version, item);
  } catch (error) {
    if (
      error instanceof RecipeError &&
      error.code === "unsupported_version" &&
      version !== CURRENT_VERSION
    )
      return recipeQuery(CURRENT_VERSION, item);
    throw error;
  }
}
function planRecipesFor(
  b: Bot,
  item: string,
  count: number,
  stock: Stock,
  options: PlanOptions = {},
) {
  const version = recipeVersion(b);
  let plan = planAcquisition(version, item, count, stock, options);
  if (
    !plan.ok &&
    version !== CURRENT_VERSION &&
    plan.errors.some((error) => error.code === "unsupported_version")
  )
    plan = planAcquisition(CURRENT_VERSION, item, count, stock, options);
  return plan;
}
function recipeFailure(
  name: string,
  issue?: Pick<PlannerIssue, "code" | "message">,
): RecipeError {
  const code = issue?.code ?? "missing_recipe";
  const detail = issue?.message ?? "no recipe for " + name;
  return new RecipeError(
    code,
    "recipe unavailable " + name + " (" + code + "): " + detail,
    { item: name },
  );
}
function collectableRaw(item: string) {
  return Object.hasOwn(ores, item) || RAW_COLLECTABLES.has(item);
}
function registryItemName(b: Bot, id: number): string | undefined {
  if (!Number.isFinite(id) || id < 0) return undefined;
  const registry = b.registry as unknown as {
    items?: Record<number, { name?: string } | undefined>;
    itemsArray?: { id: number; name?: string }[];
    itemsByName?: Record<string, { id?: number } | undefined>;
  };
  if (registry.items?.[id]?.name) return registry.items[id]!.name;
  if (registry.itemsArray) {
    const found = registry.itemsArray.find((item) => item.id === id);
    if (found?.name) return found.name;
  }
  for (const [name, item] of Object.entries(registry.itemsByName ?? {}))
    if (item?.id === id) return name;
  return undefined;
}
function recipeIngredientCounts(
  b: Bot,
  recipe: BotRecipeLike,
): Record<string, number> {
  const counts: Record<string, number> = {};
  const add = (id: number | undefined) => {
    if (typeof id !== "number" || id < 0) return;
    const name = registryItemName(b, id);
    if (name) counts[name] = (counts[name] ?? 0) + 1;
  };
  if (Array.isArray(recipe.inShape)) {
    for (const row of recipe.inShape)
      for (const ingredient of row ?? []) add(ingredient?.id);
  } else if (Array.isArray(recipe.ingredients)) {
    for (const ingredient of recipe.ingredients) add(ingredient?.id);
  }
  return counts;
}
function missingRecipeIngredients(
  ingredients: Record<string, number>,
  stock: Stock,
) {
  return Object.entries(ingredients)
    .filter(([item, need]) => (stock[item] ?? 0) < need)
    .map(([item, need]) => ({
      item,
      need,
      have: stock[item] ?? 0,
      missing: need - (stock[item] ?? 0),
    }));
}
function preferredRecipeScore(
  ingredients: Record<string, number>,
  preferred: readonly string[],
) {
  let score = 0;
  for (const [item, need] of Object.entries(ingredients)) {
    const rank = preferred.indexOf(item);
    if (rank >= 0) score += need * (preferred.length - rank);
  }
  return score;
}
export function requiredPickaxe(item: string) {
  if (["raw_gold", "diamond", "redstone", "emerald"].includes(item))
    return "iron_pickaxe";
  if (["raw_iron", "raw_copper", "lapis_lazuli"].includes(item))
    return "stone_pickaxe";
  return "wooden_pickaxe";
}
export function canMine(item: string, tool: string) {
  const tiers = [
    "wooden_pickaxe",
    "stone_pickaxe",
    "iron_pickaxe",
    "diamond_pickaxe",
    "netherite_pickaxe",
  ];
  return tiers.indexOf(tool) >= tiers.indexOf(requiredPickaxe(item));
}
export function inventory(b: Bot) {
  const result: Record<string, number> = {};
  for (const it of b.inventory.items())
    result[it.name] = (result[it.name] ?? 0) + it.count;
  return result;
}
export function stop(b: Bot) {
  b.pathfinder?.setGoal(null);
  if (b.targetDigBlock) b.stopDigging();
  b.clearControlStates();
}

type BotLeaseScope = Map<Bot, ControlLease>;
const leaseScopes = new AsyncLocalStorage<BotLeaseScope>();
const botSupervisors = new WeakMap<Bot, ControlSupervisor>();

/** Associate a bot with its shared control supervisor so standalone helpers
 * that only receive the bot can still acquire protected leases. The binding
 * is per bot and never crosses client instances. */
export function bindBotSupervisor(
  bot: Bot,
  supervisor: ControlSupervisor | undefined,
) {
  if (supervisor) botSupervisors.set(bot, supervisor);
  else botSupervisors.delete(bot);
  return supervisor;
}

/** The supervisor explicitly bound to this bot, if any. */
export function supervisorForBot(bot: Bot): ControlSupervisor | undefined {
  return botSupervisors.get(bot);
}

/** The exclusive bot-control lease currently held by the active operation
 * chain for this bot, if any. Nested helpers call this to reuse the outer
 * lease instead of conflicting with it. */
export function currentControlLease(bot: Bot): ControlLease | undefined {
  return leaseScopes.getStore()?.get(bot);
}

export type ControlLeaseRequest = {
  category: string;
  label?: string;
  owner?: string;
  timeoutMs?: number;
  /** Wording used when this category loses control (defaults to category). */
  stop?: string;
};

function stoppedStale(error: ControlStaleError, stop: string) {
  if (error.message.startsWith(`${stop} stopped:`)) return error;
  // Keep the stale error type/reason for callers, while including the
  // ordinary "stopped" wording used by existing catch paths.
  return new ControlStaleError(`${stop} stopped: ${error.message}`, {
    reason: error.reason,
    epoch: error.epoch,
    lease: error.lease,
    cause: error,
  });
}

/** Run a bot-control operation under one exclusive lease from the shared
 * supervisor. Nested bot operations in the same async operation chain reuse
 * the outer lease (and its category/resource), while a separate top-level
 * operation acquires its own category. No supervisor means no lease. */
export async function withControlLease<T>(
  bot: Bot,
  supervisor: ControlSupervisor | undefined,
  run: (lease: ControlLease | undefined) => Promise<T>,
  request: ControlLeaseRequest,
): Promise<T> {
  const stop =
    request.stop ?? (request.category === "move" ? "movement" : request.category);
  const inherited = leaseScopes.getStore();
  const existing = inherited?.get(bot);
  if (existing) {
    try {
      existing.check();
      return await run(existing);
    } catch (error) {
      if (error instanceof ControlStaleError) throw stoppedStale(error, stop);
      throw error;
    }
  }
  if (!supervisor) return run(undefined);
  let lease: ControlLease;
  try {
    lease = supervisor.acquire({
      owner: request.owner ?? "skills",
      category: request.category,
      label: request.label ?? request.category,
      preempt: false,
      ...(request.timeoutMs === undefined
        ? {}
        : { timeoutMs: request.timeoutMs }),
    });
  } catch (error) {
    if (error instanceof ControlConflictError) {
      throw new Error(
        `${stop} stopped: control conflict on ${error.resources.join(", ") || "bot"} owned by ${error.holder}`,
        { cause: error },
      );
    }
    throw error;
  }
  const scope: BotLeaseScope = new Map(inherited ?? []);
  scope.set(bot, lease);
  try {
    lease.check();
    return await leaseScopes.run(scope, () => run(lease));
  } catch (error) {
    if (error instanceof ControlStaleError) throw stoppedStale(error, stop);
    throw error;
  } finally {
    scope.delete(bot);
    lease.release();
  }
}

/** Run work under an already-acquired lease so nested helpers reuse it. */
export async function withHeldControlLease<T>(
  bot: Bot,
  lease: ControlLease | undefined,
  run: () => Promise<T>,
): Promise<T> {
  if (!lease) return await run();
  const inherited = leaseScopes.getStore();
  const scope: BotLeaseScope = new Map(inherited ?? []);
  scope.set(bot, lease);
  try {
    lease.check();
    return await leaseScopes.run(scope, run);
  } finally {
    scope.delete(bot);
  }
}

/** Run an ordinary movement operation under one bot-wide move lease. Nested
 * movement calls reuse the outer lease instead of conflicting with it. */
export async function withMoveLease<T>(
  bot: Bot,
  supervisor: ControlSupervisor | undefined,
  run: (lease: ControlLease | undefined) => Promise<T>,
  options: { owner?: string; label?: string } = {},
): Promise<T> {
  return withControlLease(bot, supervisor, run, {
    owner: options.owner ?? "skills",
    category: "move",
    label: options.label ?? "move",
    stop: "movement",
  });
}

export type LeaseActionCleanup =
  | "control"
  | "dig"
  | "use"
  | "eat"
  | "window";

export type LeaseActionOptions<T> = {
  cleanup?: LeaseActionCleanup;
  /** Called if an action resolves after its lease was already cancelled. */
  onLate?: (value: T) => void;
};

function cleanupBotAction(bot: Bot, kind: LeaseActionCleanup) {
  try {
    if (kind === "dig") {
      if (typeof bot.stopDigging === "function") bot.stopDigging();
    } else if (kind === "use") {
      if (typeof (bot as { deactivateItem?: () => void }).deactivateItem === "function")
        (bot as { deactivateItem: () => void }).deactivateItem();
    } else if (kind === "eat") {
      interruptMeal(bot);
      if (typeof (bot as { deactivateItem?: () => void }).deactivateItem === "function")
        (bot as { deactivateItem: () => void }).deactivateItem();
    } else if (kind === "window") {
      const current = (bot as { currentWindow?: { close?: () => void } }).currentWindow;
      if (current && typeof (bot as { closeWindow?: (w: unknown) => void }).closeWindow === "function")
        (bot as { closeWindow: (w: unknown) => void }).closeWindow(current);
      else current?.close?.();
      return;
    }
    if (typeof bot.clearControlStates === "function")
      bot.clearControlStates();
  } catch {
    // Cancellation cleanup is best effort; the stale lease error still wins.
  }
}

/** Race one bot action against the active lease's abort signal. Preemption
 * stops dig/use/window work synchronously and rejects with the stale error. */
export async function runWithControlLease<T>(
  bot: Bot,
  lease: ControlLease | undefined,
  action: () => T | Promise<T>,
  options: LeaseActionOptions<T> = {},
): Promise<T> {
  if (!lease) return await action();
  return await new Promise<T>((resolve, reject) => {
    let done = false;
    const remove = () =>
      lease.signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      if (done) return;
      done = true;
      remove();
      cleanupBotAction(bot, options.cleanup ?? "control");
      let failure: unknown;
      try {
        lease.check();
      } catch (error) {
        failure = error;
      }
      reject(
        failure instanceof Error
          ? failure
          : new ControlStaleError("control lease ended", {
              lease,
            }),
      );
    };
    if (lease.signal.aborted) {
      onAbort();
      return;
    }
    lease.signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve()
      .then(() => {
        lease.check();
        return action();
      })
      .then(
        (value) => {
          if (done) {
            try {
              options.onLate?.(value);
            } catch {}
            return;
          }
          done = true;
          remove();
          resolve(value);
        },
        (error) => {
          if (done) return;
          done = true;
          remove();
          reject(error);
        },
      );
  });
}

/** Run one action under the current operation's bot-control lease. */
export async function runControlAction<T>(
  bot: Bot,
  action: () => T | Promise<T>,
  options: LeaseActionOptions<T> = {},
): Promise<T> {
  return runWithControlLease(bot, currentControlLease(bot), action, options);
}

/** Acquire one optional shared-resource lease (model/chat) for runner work.
 * Returns undefined when optional acquisition conflicts or the lease becomes
 * stale; otherwise releases the lease on every exit. */
export async function withScopedLease<T>(
  supervisor: ControlSupervisor | undefined,
  request: {
    owner?: string;
    category: string;
    label?: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    optional?: boolean;
  },
  run: (lease: ControlLease | undefined, signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> {
  if (!supervisor)
    return await run(
      undefined,
      request.signal ?? new AbortController().signal,
    );
  let lease: ControlLease | undefined;
  try {
    const options = {
      owner: request.owner ?? "runner",
      category: request.category,
      label: request.label ?? request.category,
      preempt: false,
      ...(request.signal ? { signal: request.signal } : {}),
      ...(request.timeoutMs === undefined
        ? {}
        : { timeoutMs: request.timeoutMs }),
    };
    lease = request.optional
      ? supervisor.tryAcquire(options)
      : supervisor.acquire(options);
  } catch (error) {
    if (
      request.optional &&
      (error instanceof ControlStaleError ||
        error instanceof ControlClosedError ||
        error instanceof ControlAbortedError)
    )
      return undefined;
    throw error;
  }
  if (!lease) return undefined;
  try {
    lease.check();
    const signal = request.signal
      ? AbortSignal.any([request.signal, lease.signal])
      : lease.signal;
    return await run(lease, signal);
  } catch (error) {
    if (
      error instanceof ControlStaleError ||
      request.signal?.aborted ||
      !lease.isCurrent()
    )
      return undefined;
    throw error;
  } finally {
    lease.release();
  }
}

export class Skills {
  b: Bot;
  z: Zone;
  guard: () => boolean;
  supervisor?: ControlSupervisor;
  radius = 22;
  timberCabin = false;
  wood = "oak";
  skipped = new Map<string, number>();
  constructor(
    b: Bot,
    z: Zone,
    guard: () => boolean,
    supervisor?: ControlSupervisor,
  ) {
    this.b = b;
    this.z = z;
    this.guard = guard;
    if (supervisor) bindBotSupervisor(b, supervisor);
    this.supervisor = supervisor ?? supervisorForBot(b);
    // Use the plugin registered on this client, including its protocol data.
    const MovementClass = b.pathfinder.movements
      .constructor as typeof Movements;
    const m = new MovementClass(b);
    m.canDig = false;
    m.allow1by1towers = false;
    m.allowParkour = false;
    m.canOpenDoors = false;
    m.scafoldingBlocks = [];
    m.exclusionAreasStep = [
      (block) => (block.position && inside(z.travel, block.position) ? 0 : 100),
    ];
    m.exclusionAreasBreak = [() => 100];
    m.exclusionAreasPlace = [() => 100];
    m.maxDropDown = 3; // Includes the ground block. Allow a two-block descent.
    m.infiniteLiquidDropdownDistance = false;
    // Open doors and trapdoors have a thin collision plate, but the
    // pathfinder classifies their entire cell as a solid obstacle.
    // Set this on the actual movement instance so zone filtering and all
    // derived walk searches use the same classification.
    const getBlock = m.getBlock.bind(m);
    m.getBlock = (p, dx, dy, dz) => {
      const block = getBlock(p, dx, dy, dz);
      if (p && openPassage(block)) {
        block.safe = true;
        block.physical = false;
        block.height = p.y + dy;
      }
      return block;
    };
    const neighbors = m.getNeighbors.bind(m);
    m.getNeighbors = (node) =>
      neighbors(node).filter(
        (n) =>
          inside(z.travel, new Vec3(n.x, n.y, n.z)) &&
          farmSafeStep(b, node, n),
      );
    b.pathfinder.setMovements(m);
  }
  check() {
    if (
      !this.guard() ||
      !inside(this.z.travel, this.b.entity.position) ||
      this.b.game.dimension !== this.z.dimension
    )
      throw Error("outside zone or stopped");
    currentControlLease(this.b)?.check();
  }
  /** Run ordinary movement under this Skills supervisor, reusing an outer move
   * lease for nested calls. */
  withMove<T>(
    run: (lease: ControlLease | undefined) => Promise<T>,
    label = "move",
  ): Promise<T> {
    return withMoveLease(
      this.b,
      this.supervisor ?? supervisorForBot(this.b),
      run,
      { label },
    );
  }
  /** Run a bot operation under this Skills supervisor, reusing an outer
   * lease from the same operation chain for nested calls. */
  withControl<T>(
    category: string,
    label: string,
    run: (lease: ControlLease | undefined) => Promise<T>,
  ): Promise<T> {
    return withControlLease(
      this.b,
      this.supervisor ?? supervisorForBot(this.b),
      run,
      { category, label },
    );
  }
  /** walkGoal with supervisor lease/signal and the caller's safety check. */
  async walkGoalWithLease(
    goal: pf.goals.Goal,
    check: () => void,
    options: WalkOptions = {},
    label = "move",
  ): Promise<void> {
    await this.withMove(async (lease) => {
      const guarded = () => {
        check();
        lease?.check();
      };
      guarded();
      await walkGoal(this.b, goal, guarded, { ...options, lease });
      guarded();
    }, label);
  }
  read = (v: Vec3) => this.b.blockAt(v, false)?.name;
  count = (s: string) => inventory(this.b)[s] ?? 0;
  candidates = (w: number, l: number) =>
    sites(this.z, this.b.entity.position, w, l, this.read);
  safePickupStand(p: Vec3) {
    if (!inside(this.z.travel, p) || this.canHarvestAt?.(p) === false)
      return false;
    if (!air(this.read(p)) || !air(this.read(p.offset(0, 1, 0)))) return false;
    const floor = this.b.blockAt(p.offset(0, -1, 0));
    return (
      !!floor &&
      floor.boundingBox === "block" &&
      !unsafeStand.test(floor.name)
    );
  }
  pickupStandsNear(drop: Vec3, from = this.b.entity.position) {
    const q = drop.floored();
    const seen = new Set<string>();
    const out: Vec3[] = [];
    for (const dy of [0, -1, 1])
      for (let dx = -1; dx <= 1; dx++)
        for (let dz = -1; dz <= 1; dz++) {
          const stand = q.offset(dx, dy, dz);
          const key = stand.toString();
          if (seen.has(key)) continue;
          seen.add(key);
          if (
            !this.safePickupStand(stand) ||
            Math.abs(stand.x + 0.5 - drop.x) > 1.4 ||
            Math.abs(stand.z + 0.5 - drop.z) > 1.4 ||
            Math.abs(stand.y + 0.5 - drop.y) > 1.8 ||
            stand.offset(0.5, 0.5, 0.5).distanceTo(drop) > 2.8
          )
            continue;
          out.push(stand);
        }
    out.sort(
      (a, c) =>
        a.offset(0.5, 0.5, 0.5).distanceTo(drop) -
          c.offset(0.5, 0.5, 0.5).distanceTo(drop) ||
        a.distanceTo(from) - c.distanceTo(from),
    );
    return out;
  }
  async go(goal: pf.goals.Goal, timeoutMs = 30000, searchMs = 4000) {
    this.check();
    await this.withMove(async (lease) => {
      this.check();
      await walkGoal(this.b, goal, () => this.check(), {
        timeoutMs,
        searchMs,
        lease,
        signal: lease?.signal,
        sprint: true,
        log: (...args) => console.log("WALK", ...args),
      });
      this.check();
    }, "move");
  }
  async home() {
    await this.go(new goals.GoalNear(...this.z.home, 1));
    if (this.b.entity.position.distanceTo(pos(this.z.home)) > 2.25)
      throw Error("home unreachable");
  }
  threat() {
    const b = this.b;
    return (
      this.read(b.entity.position) === "lava" ||
      !!b.nearestEntity(
        (e) =>
          hostile.test(e.name ?? "") &&
          e.position.distanceTo(b.entity.position) < 7,
      )
    );
  }
  async eat() {
    return this.withControl("use", "eat", async (lease) => {
      const f = selectFood(this.b);
      if (!f) return false;
      const foodBefore = this.b.food;
      const before = this.count(f.name);
      const ate = await runWithControlLease(
        this.b,
        lease,
        () => eatOnce(this.b, f, () => { this.check(); return true; }),
        { cleanup: "eat" },
      );
      if (!ate) return false;
      await runWithControlLease(this.b, lease, () => delay(350));
      this.check();
      return this.b.food > foodBefore || this.count(f.name) < before;
    });
  }
  async reachable(goal: pf.goals.Goal, dry = false, timeoutMs = 900) {
    const pathfinder = this.b.pathfinder;
    const search = pathfinder.getPathFromTo(
      pathfinder.movements,
      this.b.entity.position,
      goal,
      { timeout: timeoutMs, tickTimeout: 30, optimizePath: false },
    );
    for (const { result } of search) {
      if (
        result.status === "success" &&
        (!dry ||
          result.path.every((node) => {
            const p = new Vec3(node.x, node.y, node.z).floored();
            return [p, p.plus(up), p.minus(up)].every((v) => {
              const name = this.read(v);
              return (
                name &&
                ![
                  "water",
                  "lava",
                  "fire",
                  "magma_block",
                  "powder_snow",
                  "campfire",
                ].includes(name)
              );
            });
          }))
      )
        return true;
      // The first result can be partial. Yield so health and night events run.
      await delay(1);
      this.check();
    }
    return false;
  }
  async collect(item: string, exposedOnly = false) {
    return this.withControl("dig", "collect", () =>
      this.collectInner(item, exposedOnly),
    );
  }
  private async collectInner(item: string, exposedOnly = false) {
    if (item === "white_wool") { await this.gatherWool("white_wool"); return; }
    const b = this.b,
      here = b.entity.position;
    if (
      b.inventory.emptySlotCount() === 0 &&
      !b.inventory.items().some((i) => i.name === item && i.count < i.stackSize)
    )
      throw Error("inventory full");
    const needsPick = !!ores[item];
    if (
      needsPick &&
      !b.inventory.items().some((i) => canMine(item, i.name) && durable(i))
    )
      return this.craft(requiredPickaxe(item));
    if (
      !needsPick &&
      ![
        "oak_log",
        "spruce_log",
        "birch_log",
        "jungle_log",
        "acacia_log",
        "dark_oak_log",
        "sand",
        "dirt",
      ].includes(item)
    )
      throw Error("not a raw material");
    if (item === "cobblestone" && (await this.preferredQuarry?.())) return;
    const names = ores[item] ?? [item];
    const safe = (p: Vec3) => {
      if (
        !inside(this.z.mine, p) ||
        this.canHarvestAt?.(p) === false ||
        (this.skipped.get(p.toString()) ?? 0) > Date.now()
      )
        return false;
      if (
        exposedOnly &&
        (directions.some((d) => !this.read(p.plus(d))) ||
          !directions.some((d) => d.y >= 0 && air(this.read(p.plus(d)))) ||
          b.blockAt(p.minus(up))?.boundingBox !== "block")
      )
        return false;
      const feet = b.entity.position.floored();
      if (p.x === feet.x && p.z === feet.z && p.y < feet.y) return false;
      if (
        ["sand", "gravel", "water", "lava"].includes(
          this.read(p.plus(up)) ?? "",
        )
      )
        return false;
      return (
        directions.some((d) => air(this.read(p.plus(d)))) &&
        !directions.some((d) =>
          ["lava", "water"].includes(this.read(p.plus(d)) ?? ""),
        )
      );
    };
    const ids = names
      .map((n) => b.registry.blocksByName[n]?.id)
      .filter((id): id is number => id != null);
    if (!ids.length) throw Error("unknown block for " + item);
    const candidates = b.findBlocks({
      matching: ids,
      maxDistance: this.radius,
      count: 64,
      useExtraInfo: (block) => safe(block.position),
    });
    candidates.sort((a, c) => a.distanceTo(here) - c.distanceTo(here));
    let p: Vec3 | undefined;
    const lookGoal = (target: Vec3) => new GoalReachBlock(target, b.world);
    for (const target of candidates.slice(0, 8)) {
      if (await this.reachable(lookGoal(target), exposedOnly)) {
        p = target;
        break;
      }
      this.skipped.set(target.toString(), Date.now() + 60000);
    }
    if (!p) {
      if (exposedOnly) throw Error("no accessible exposed " + item);
      if (
        item.endsWith("_log") &&
        this.relocateFor &&
        (await this.clearLeaves(names[0]))
      )
        return;
      if (this.relocateFor) return this.relocateFor(item);
      const center = pos([
        Math.floor((this.z.mine[0] + this.z.mine[3]) / 2),
        this.z.mine[1],
        Math.floor((this.z.mine[2] + this.z.mine[5]) / 2),
      ]);
      if (here.distanceTo(center) > 6) {
        await this.go(new goals.GoalNear(...xyz(center), 5));
        return;
      }
      throw Error("no exposed " + item);
    }
    try {
      await this.go(lookGoal(p));
      const block = b.blockAt(p);
      if (
        !block ||
        !names.includes(block.name) ||
        !safe(p) ||
        !b.canDigBlock(block)
      )
        throw Error("unreachable " + item);
      const items = b.inventory.items();
      const best = b.pathfinder.bestHarvestTool(block);
      const harvests = (i: { type: number }) => block.canHarvest(i.type);
      const harvestable = items.filter((i) => harvests(i) && durable(i));
      const tool = needsPick
        ? choosePick(
            harvestable.filter((i) => canMine(item, i.name)),
            block.name,
            harvests,
          )
        : best && durable(best) && harvests(best)
          ? best
          : harvestable.find((i) => i.name.endsWith("_axe")) ??
            harvestable[0];
      if (needsPick && !tool) throw Error("better tool required");
      if (tool)
        await runControlAction(this.b, () => b.equip(tool, "hand"), {
          cleanup: "use",
        });
      this.check();
      if (
        needsPick &&
        (!block.canHarvest(b.heldItem?.type ?? null) ||
          !canMine(item, b.heldItem?.name ?? ""))
      )
        throw Error("better tool required");
      if (this.read(p) !== block.name) throw Error("block changed");
      const before = this.count(item);
      try {
        await runControlAction(
          this.b,
          () => b.dig(block, true, "raycast"),
          { cleanup: "dig" },
        );
      } catch (error) {
        // Mineflayer's raycast face finder rejects a floating log or a block
        // beside an overhang when the exact centre ray grazes a neighbour.
        // Keep the verified target and use Mineflayer's normal look-at dig
        // (as mineflayer-collectblock does), then require the same receipt.
        if (
          !/Block not in view/.test(String(error)) ||
          this.read(p) !== block.name
        )
          throw error;
        await runControlAction(
          this.b,
          () => b.lookAt(p.offset(0.5, 0.5, 0.5), true),
          { cleanup: "control" },
        );
        await delay(120);
        this.check();
        await runControlAction(this.b, () => b.dig(block, true), {
          cleanup: "dig",
        });
      }
      // dig resolves on the server's block update; give the item entity a
      // few ticks to appear without adding a fixed half-second to every cut.
      for (let wait = 0; wait < 6 && this.count(item) === before; wait++)
        await delay(50);
      this.check();
      const walkToDrop = async (dropPos: Vec3) => {
        // Only walk to a verified safe stand inside the authorized travel
        // area. Never path to a drop over lava/water or into a blocked cell.
        const stands = this.pickupStandsNear(dropPos, b.entity.position.floored());
        for (const stand of stands.slice(0, 3)) {
          if (b.entity.position.floored().equals(stand)) return true;
          try {
            await this.go(
              new goals.GoalNear(
                stand.x + 0.5,
                stand.y,
                stand.z + 0.5,
                0.25,
              ),
            );
            return true;
          } catch (error) {
            if (/outside zone|stopped/.test(String(error))) throw error;
            this.check();
          }
        }
        return false;
      };
      if (this.count(item) === before) {
        const findDrop = (radius: number) =>
          b.nearestEntity(
            (e) =>
              e.name === "item" &&
              e.isValid !== false &&
              e.position.distanceTo(p) < radius &&
              e.getDroppedItem()?.name === item,
          );
        // A freshly mined high block drops an item that is still falling.
        // Pathfinding to its first airborne position can return noPath even
        // though the drop lands at our feet a moment later.
        let drop = findDrop(3.5);
        if (drop) {
          let settling: NonNullable<typeof drop> = drop;
          const rests = () => {
            const floor = settling.position.floored();
            return b.blockAt(floor.minus(up))?.boundingBox === "block";
          };
          for (let settle = 0; settle < 8 && !rests(); settle++) {
            await delay(100);
            this.check();
            if (this.count(item) > before) break;
            const current = findDrop(4);
            if (current) settling = current;
          }
          drop = settling;
        }
        if (this.count(item) === before) {
          const targetPos = drop?.position ?? p.offset(0.5, 0.5, 0.5);
          if (!drop || inside(this.z.travel, targetPos))
            await walkToDrop(targetPos);
          for (let wait = 0; wait < 6 && this.count(item) === before; wait++)
            await delay(100);
        }
      }
      if (this.count(item) === before) {
        const loose = b.nearestEntity(
          (e) =>
            e.name === "item" &&
            e.isValid !== false &&
            inside(this.z.travel, e.position) &&
            e.position.distanceTo(p) < 4 &&
            e.getDroppedItem()?.name === item,
        );
        if (loose) {
          await walkToDrop(loose.position);
          await delay(400);
        }
        if (this.count(item) === before) throw Error("drop not picked up");
      }
    } catch (e) {
      this.skipped.set(p.toString(), Date.now() + 60000);
      throw e;
    }
  }
  // Collect up to `count` of a material, allowing a tool craft or leaf
  // clearing step to return without gain while bounding repeated failures.
  async collectMany(item: string, count: number, exposedOnly = false) {
    return this.withControl("dig", "collect-many", () =>
      this.collectManyInner(item, count, exposedOnly),
    );
  }
  private async collectManyInner(
    item: string,
    count: number,
    exposedOnly = false,
  ) {
    if (!Number.isSafeInteger(count) || count <= 0) return 0;
    const before = this.count(item);
    let failures = 0;
    for (
      let attempt = 0;
      attempt < count * 2 + 4 && this.count(item) - before < count;
      attempt++
    ) {
      this.check();
      const current = this.count(item);
      try {
        await this.collect(item, exposedOnly);
      } catch (error) {
        this.check();
        failures++;
        if (failures >= 3 || /inventory full/.test(String(error))) throw error;
        continue;
      }
      if (this.count(item) > current) failures = 0;
      else if (++failures >= 3) break;
    }
    const gained = this.count(item) - before;
    if (gained < count) throw Error(`collected ${gained}/${count} ${item}`);
    return gained;
  }
  async clearLeaves(log: string) {
    return this.withControl("dig", "leaves", async () => {
      const b = this.b;
      const leaves = log.replace("_log", "_leaves");
      const id = b.registry.blocksByName[leaves]?.id;
      const logId = b.registry.blocksByName[log]?.id;
      if (!id || !logId) return false;
      const nearest = b.findBlocks({
        matching: id,
        maxDistance: 18,
        count: 8,
        useExtraInfo: (block) =>
          inside(this.z.mine, block.position) &&
          this.canHarvestAt?.(block.position) !== false &&
          block.getProperties().persistent === false &&
          (this.skipped.get(block.position.toString()) ?? 0) <= Date.now() &&
          directions.some((d) => this.read(block.position.plus(d)) === log) &&
          directions.some((d) => air(this.read(block.position.plus(d)))),
      });
      const target = nearest[0];
      if (!target) return false;
      try {
        await this.approach(target);
        this.check();
        const block = b.blockAt(target);
        if (block?.name !== leaves || block.getProperties().persistent !== false)
          return false;
        await runControlAction(
          this.b,
          () => b.dig(block, true, "raycast"),
          { cleanup: "dig" },
        );
        return true;
      } catch (e) {
        this.skipped.set(target.toString(), Date.now() + 60000);
        throw e;
      }
    });
  }
  async place(p: Vec3, name: string, expected = name) {
    return this.withControl("use", "place", () =>
      this.placeInner(p, name, expected),
    );
  }
  private async placeInner(p: Vec3, name: string, expected = name) {
    const b = this.b;
    if (
      this.canChange?.(p) === false ||
      !inside(this.z.build, p) ||
      !air(this.read(p))
    )
      throw Error("occupied or forbidden");
    const supportDirections = [
      ...directions,
      new Vec3(0, -1, 0),
      new Vec3(0, 1, 0),
    ];
    const faces = supportDirections.filter((d) => {
      const v = p.plus(d),
        n = this.read(v);
      return (
        n &&
        (ground.has(n) ||
          n.endsWith("terracotta") ||
          n.endsWith("_planks") ||
          n.endsWith("_log") ||
          n.endsWith("glass_pane") ||
          [
            "stone_bricks",
            "polished_diorite",
            "cobbled_deepslate",
            "blackstone",
            "deepslate_bricks",
            "deepslate_tiles",
            "polished_deepslate",
            "andesite",
            "cobblestone",
          ].includes(n) ||
          n === "glass") &&
        b.blockAt(v)?.boundingBox === "block"
      );
    });
    if (!faces.length) throw Error("no support");
    const goal = new goals.GoalPlaceBlock(p, b.world, {
      range: 4.3,
      LOS: true,
      faces,
    } as pf.GoalPlaceBlockOptions);
    const hit = () => {
      const feet = b.entity.position;
      if (
        Math.abs(feet.x - p.x - 0.5) < 0.81 &&
        Math.abs(feet.z - p.z - 0.5) < 0.81 &&
        feet.y < p.y + 1 &&
        feet.y + 1.8 > p.y
      )
        return null;
      return (
        goal as unknown as {
          getFaceAndRef: (eye: Vec3) => { ref: Vec3; face: Vec3 } | null;
        }
      ).getFaceAndRef(feet.offset(0, 1.62, 0));
    };
    // Pathfinder evaluates eyes at the centre of a voxel. A player near its
    // edge can miss the face or collide with the destination. Try alternatives.
    let ref = hit();
    const excluded = new Set<string>();
    const isEnd = goal.isEnd.bind(goal);
    goal.isEnd = (node) => !excluded.has(node.toString()) && isEnd(node);
    for (let tries = 0; !ref && tries < 5; tries++) {
      excluded.add(b.entity.position.floored().toString());
      excluded.add(pathStartNode(b).toString());
      await this.go(goal);
      await delay(180);
      this.check();
      ref = hit();
    }
    const item = b.inventory.items().find((i) => i.name === name);
    if (!ref || !item)
      throw Error(
        "missing face or " +
          name +
          " at " +
          p +
          " from " +
          b.entity.position.floored(),
      );
    const block = b.blockAt(ref.ref);
    if (!block) throw Error("unloaded");
    await runControlAction(this.b, () => b.equip(item, "hand"), {
      cleanup: "use",
    });
    this.check();
    if (
      !air(this.read(p)) ||
      this.read(ref.ref) !== block.name ||
      !ref.ref.minus(ref.face).equals(p)
    )
      throw Error("site changed");
    await runControlAction(
      this.b,
      () => b.placeBlock(block, ref.face.scaled(-1)),
      { cleanup: "use" },
    );
    if (this.read(p) !== expected) throw Error("place failed");
  }
  workbench?: Vec3;
  relocateFor?: (item: string) => Promise<void>;
  preferredQuarry?: () => Promise<boolean>;
  canChange?: (point: Vec3) => boolean;
  canHarvestAt?: (point: Vec3) => boolean;
  /** Where animals may be taken; the digging rule when absent. */
  canHuntAt?: (point: Vec3) => boolean;
  async approach(p: Vec3, reach = 3.8) {
    return this.withControl("move", "approach", async (lease) => {
      await this.approachInner(p, reach, lease);
    });
  }
  private async approachInner(
    p: Vec3,
    reach = 3.8,
    lease?: ControlLease,
  ) {
    this.check();
    const b = this.b;
    const block = b.blockAt(p);
    if (
      block &&
      b.entity.position.offset(0, 1.62, 0).distanceTo(p.offset(0.5, 0.5, 0.5)) <
        reach &&
      b.canSeeBlock(block)
    )
      return;
    // GoalLookAtBlock can spend a long time proving a route around partial
    // shells and water. Pick a plain open stand next to the target first;
    // walking there is a cheap GoalNear search and keeps the face visible.
    const stands: Vec3[] = [];
    for (const [dx, dz] of [
      [1, 0], [-1, 0], [0, 1], [0, -1],
      [1, 1], [1, -1], [-1, 1], [-1, -1],
    ])
      for (const dy of [0, -1, 1]) {
        const feet = p.offset(dx, dy, dz);
        if (
          !inside(this.z.build, feet) &&
          !inside(this.z.mine, feet) &&
          !inside(this.z.travel, feet)
        )
          continue;
        const at = this.read(feet),
          head = this.read(feet.offset(0, 1, 0));
        if (at == null || head == null || !air(at) || !air(head)) continue;
        const ground = b.blockAt(feet.offset(0, -1, 0));
        if (!ground || ground.boundingBox !== "block") continue;
        if (["water", "lava", "fire", "magma_block"].includes(ground.name))
          continue;
        if (feet.distanceTo(p) > Math.max(2.5, reach)) continue;
        stands.push(feet);
      }
    stands.sort(
      (a, c) => a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position),
    );
    for (const feet of stands.slice(0, 12)) {
      const goal = new goals.GoalNear(
        feet.x + 0.5, feet.y, feet.z + 0.5, 0.35,
      );
      try {
        if (!(await this.reachable(goal, true, 1500))) continue;
        await this.go(goal);
        const nowBlock = this.b.blockAt(p);
        if (nowBlock && this.b.canSeeBlock(nowBlock)) return;
        await runControlAction(
          this.b,
          () => b.lookAt(p.offset(0.5, 0.5, 0.5), true),
          { cleanup: "control" },
        );
        const seen = nowBlock ?? block;
        if (seen && this.b.canSeeBlock(seen)) return;
      } catch (error) {
        if (/stopped|outside zone/.test(String(error))) throw error;
      }
    }
    await this.go(new goals.GoalLookAtBlock(p, this.b.world, { reach }));
  }
  async emptyHand() {
    return this.withControl("use", "empty-hand", async () => {
      const b = this.b;
      const slot = b.inventory.slots.slice(36, 45).findIndex((i) => !i);
      if (slot >= 0) b.setQuickBarSlot(slot);
      else if (b.inventory.emptySlotCount() > 0)
        await runControlAction(this.b, () => b.unequip("hand"), {
          cleanup: "use",
        });
      else {
        const safe = b.inventory.slots
          .slice(36, 45)
          .findIndex(
            (i) => i?.name.endsWith("_pickaxe") || i?.name.endsWith("_sword"),
          );
        if (safe < 0) throw Error("no free hand");
        b.setQuickBarSlot(safe);
      }
      await delay(150);
    });
  }
  async craftAtBench(
    recipe: {
      inShape?: { id: number }[][];
      ingredients?: { id: number }[];
    },
    table: Vec3,
    name: string,
  ) {
    return this.withControl("window", "craft-at-bench", () =>
      this.craftAtBenchInner(recipe, table, name),
    );
  }
  private async craftAtBenchInner(
    recipe: {
      inShape?: { id: number }[][];
      ingredients?: { id: number }[];
    },
    table: Vec3,
    name: string,
  ) {
    const b = this.b;
    const bench = b.blockAt(table);
    if (bench?.name !== "crafting_table") throw Error("workbench changed");
    const faces = [
      new Vec3(1, 0, 0),
      new Vec3(-1, 0, 0),
      new Vec3(0, 0, 1),
      new Vec3(0, 0, -1),
    ];
    const solid = (p: Vec3) => {
      const n = this.read(p) ?? "";
      return n !== "" && !air(n) && n !== "water" && n !== "lava";
    };
    // Grass and fallen leaves do not keep anyone from standing there.
    const clear = (p: Vec3) => {
      const block = b.blockAt(p, false);
      return !!block && block.boundingBox === "empty" && !/^(water|lava|powder_snow|cobweb|sweet_berry_bush|.*fire)$/.test(block.name);
    };
    let w: NonNullable<typeof b.currentWindow> | undefined;
    let reason = "no free side";
    for (const yOff of [-1, 0]) {
      const spots = faces
        .map((face) => ({
          face,
          feet: table.offset(face.x, yOff, face.z),
        }))
        .filter(
          ({ feet }) =>
            clear(feet) &&
            clear(feet.offset(0, 1, 0)) &&
            solid(feet.offset(0, -1, 0)),
        )
        .sort(
          (a, c) =>
            a.feet.distanceTo(b.entity.position) -
            c.feet.distanceTo(b.entity.position),
        );
      for (const { face, feet } of spots) {
        try {
          await this.go(
            new goals.GoalNear(feet.x + 0.5, feet.y, feet.z + 0.5, 0.6),
          );
          if (
            b.entity.position.distanceTo(
              new Vec3(feet.x + 0.5, feet.y, feet.z + 0.5),
            ) > 1.6
          )
            continue;
          await this.emptyHand();
          this.check();
          await runControlAction(
            this.b,
            () => b.activateBlock(bench, face),
            { cleanup: "window" },
          );
          for (let i = 0; i < 60 && !b.currentWindow; i++) {
            this.check();
            await runControlAction(this.b, () => delay(100));
          }
          if (
            b.currentWindow &&
            String(b.currentWindow.type).startsWith("minecraft:crafting")
          ) {
            w = b.currentWindow;
            break;
          }
          reason = "no menu";
        } catch (error) {
          this.check();
          reason = String(error).slice(0, 120);
          continue;
        }
      }
      if (w) break;
    }
    if (!w) throw Error("workbench unavailable: " + reason);
    const before = this.count(name);
    let crafted = false;
    try {
      await delay(350);
      const grid = new Map<number, number[]>();
      if (recipe.inShape) {
        for (const [y, row] of recipe.inShape.entries())
          for (const [x, ing] of row.entries()) {
            if (ing.id < 0) continue;
            const slots = grid.get(ing.id) ?? [];
            slots.push(1 + x + y * 3);
            grid.set(ing.id, slots);
          }
      } else {
        for (const [i, ing] of (recipe.ingredients ?? []).entries()) {
          const slots = grid.get(ing.id) ?? [];
          slots.push(1 + i);
          grid.set(ing.id, slots);
        }
      }
      if (!grid.size) throw Error("empty recipe");
      for (const [id, slots] of grid) {
        while (slots.length) {
          const item = w.findInventoryItem(id, null, false);
          if (!item) throw Error("missing ingredient " + id);
          const source = item.slot;
          const amount = Math.min(item.count, slots.length);
          this.check();
          await runControlAction(
            this.b,
            () => b.clickWindow(source, 0, 0),
            { cleanup: "window" },
          );
          await delay(120);
          for (const slot of slots.splice(0, amount)) {
            this.check();
            await runControlAction(
              this.b,
              () => b.clickWindow(slot, 1, 0),
              { cleanup: "window" },
            );
            await delay(120);
          }
          if (w.selectedItem)
            await runControlAction(
              this.b,
              () => b.clickWindow(source, 0, 0),
              { cleanup: "window" },
            );
          await delay(180);
        }
      }
      const until = Date.now() + 3000;
      while (w.slots[0]?.name !== name && Date.now() < until) {
        this.check();
        await runControlAction(this.b, () => delay(100));
      }
      if (w.slots[0]?.name !== name)
        throw Error(
          "unexpected result " +
            w.slots
              .slice(0, 10)
              .map((i) => i?.name)
              .join(","),
        );
      this.check();
      await runControlAction(this.b, () => b.putAway(0), {
        cleanup: "window",
      });
      await delay(450);
      crafted = true;
    } finally {
      if (b.currentWindow === w) b.closeWindow(w);
    }
    if (crafted) {
      await delay(300);
      if (this.count(name) <= before)
        throw Error("craft result not received " + name);
    }
  }
  choosePlanks?: (quantity: number) => string;
  furnaceSite?: Vec3;
  /** Nested craft targets in the current acquisition chain (cycle guard). */
  private craftingStack: string[] = [];
  recipeStock(extra: Iterable<string> = []) {
    const stock: Stock = {};
    try {
      const items = this.b.inventory?.items?.() ?? [];
      for (const item of items) {
        if (!item?.name || typeof item.count !== "number" || item.count <= 0)
          continue;
        stock[item.name] = (stock[item.name] ?? 0) + item.count;
      }
    } catch {}
    const names = new Set<string>([...Object.keys(stock), ...extra]);
    for (const name of names) {
      if (!name) continue;
      try {
        const count = this.count(name);
        if (Number.isFinite(count) && count > 0) stock[name] = count;
        else if (Object.hasOwn(stock, name)) delete stock[name];
      } catch {}
    }
    return stock;
  }
  pickCraftRecipe(
    b: Bot,
    recipes: BotRecipeLike[],
    stock: Stock,
    preferred: readonly string[],
  ) {
    let best: BotRecipeLike | undefined;
    let bestScore:
      | {
          missing: number;
          distinct: number;
          preferred: number;
          output: number;
          index: number;
        }
      | undefined;
    recipes.forEach((recipe, index) => {
      const ingredients = recipeIngredientCounts(b, recipe);
      if (!Object.keys(ingredients).length) return;
      const missing = missingRecipeIngredients(ingredients, stock);
      const score = {
        missing: missing.reduce((sum, item) => sum + item.missing, 0),
        distinct: missing.length,
        preferred: preferredRecipeScore(ingredients, preferred),
        output: recipe.result?.count ?? 1,
        index,
      };
      if (
        !bestScore ||
        score.missing < bestScore.missing ||
        (score.missing === bestScore.missing &&
          (score.distinct < bestScore.distinct ||
            (score.distinct === bestScore.distinct &&
              (score.preferred > bestScore.preferred ||
                (score.preferred === bestScore.preferred &&
                  (score.output > bestScore.output ||
                    (score.output === bestScore.output &&
                      score.index < bestScore.index)))))))
      ) {
        best = recipe;
        bestScore = score;
      }
    });
    return best;
  }
  async performCraftRecipe(
    b: Bot,
    recipe: BotRecipeLike,
    name: string,
    table: Vec3 | undefined,
    bench: { name?: string } | null,
  ) {
    return this.withControl("window", "craft", () =>
      this.performCraftRecipeInner(b, recipe, name, table, bench),
    );
  }
  private async performCraftRecipeInner(
    b: Bot,
    recipe: BotRecipeLike,
    name: string,
    table: Vec3 | undefined,
    bench: { name?: string } | null,
  ) {
    if (bench && bench.name !== "crafting_table") throw Error("invalid table");
    if (table) {
      await this.approach(table, 3.5);
      if (this.read(table) !== "crafting_table")
        throw Error("workbench changed");
    }
    this.check();
    if (bench && table)
      await this.craftAtBench(
        recipe as unknown as Parameters<Skills["craftAtBench"]>[0],
        table,
        name,
      );
    else await b.craft(recipe as unknown as Parameters<Bot["craft"]>[0], 1);
    await delay(400);
    await this.settleCursor();
  }
  async executePlanStep(step: AcquisitionStep) {
    if (step.kind === "smelt") {
      const input =
        Object.keys(step.ingredients)
          .sort()
          .find((item) => step.ingredients[item] > 0) ?? "";
      if (!input)
        throw recipeFailure(step.item, {
          code: "missing_recipe",
          message: "smelt step has no input",
        });
      return this.smelt(step.item, input);
    }
    return this.craft(step.item);
  }
  async acquireCraftPrerequisite(item: string) {
    if (collectableRaw(item)) return this.collect(item);
    const b = this.b;
    if (!b.registry.itemsByName[item])
      throw recipeFailure(item, {
        code: "unknown_item",
        message: "unknown item " + item,
      });
    const query = recipeQueryFor(b, item);
    if (query.recipes.some((recipe) => recipe.kind === "craft" || recipe.kind === "smelt"))
      return this.craft(item);
    throw recipeFailure(
      item,
      query.error ?? { code: "missing_recipe", message: "no way to acquire " + item },
    );
  }
  smeltGuidance(output: string, requestedInput = "") {
    const b = this.b;
    const query = recipeQueryFor(b, output);
    const smeltPatterns = query.recipes.filter((recipe) => recipe.kind === "smelt");
    if (!smeltPatterns.length && !Object.hasOwn(smelting, output))
      throw recipeFailure(
        output,
        query.error ?? { code: "missing_recipe", message: "no smelt recipe for " + output },
      );
    const extra = new Set<string>([output]);
    if (requestedInput) extra.add(requestedInput);
    for (const pattern of smeltPatterns)
      for (const group of pattern.ingredientGroups)
        for (const alternative of group.alternatives) extra.add(alternative);
    const stock = this.recipeStock(extra);
    const planStock = { ...stock };
    delete planStock[output];
    const plan = planRecipesFor(b, output, 1, planStock, {
      prefer: requestedInput ? [requestedInput] : [],
    });
    if (!plan.ok && !smeltPatterns.length) throw recipeFailure(output, plan.errors[0]);
    const alternatives = [
      ...new Set(
        smeltPatterns.flatMap((pattern) =>
          pattern.ingredientGroups.flatMap((group) => group.alternatives),
        ),
      ),
    ];
    const allowed = alternatives.length
      ? alternatives
      : Object.hasOwn(smelting, output)
        ? [smelting[output]]
        : [];
    let planInput = "";
    if (plan.ok) {
      const step = [...plan.steps]
        .reverse()
        .find((item) => item.item === output && item.kind === "smelt");
      if (step)
        planInput =
          Object.keys(step.ingredients)
            .sort()
            .find((item) => step.ingredients[item] > 0) ?? "";
    }
    let input =
      requestedInput || (Object.hasOwn(smelting, output) ? smelting[output] : "");
    if (
      planInput &&
      (!input ||
        !allowed.includes(input) ||
        ((stock[input] ?? 0) <= 0 && (stock[planInput] ?? 0) > 0))
    )
      input = planInput;
    if (!input)
      input = allowed.find((item) => (stock[item] ?? 0) > 0) ?? allowed[0] ?? "";
    if (!input || (!allowed.includes(input) && !Object.hasOwn(smelting, output)))
      throw recipeFailure(output, {
        code: "missing_recipe",
        message: "no smelt input for " + output,
      });
    const fuelCandidates: string[] = [];
    let rawFuel: string | undefined;
    for (const use of plan.fuel) {
      if (!fuelCandidates.includes(use.item)) fuelCandidates.push(use.item);
      if (use.raw > 0 && !rawFuel) rawFuel = use.item;
    }
    return { input, alternatives: allowed, fuelCandidates, rawFuel };
  }
  async smelt(
    output: string,
    input = "",
    ownedBatch = false,
  ): Promise<void> {
    return this.withControl("window", "smelt", () =>
      this.smeltInner(output, input, ownedBatch),
    );
  }
  private async smeltInner(
    output: string,
    input = "",
    ownedBatch = false,
  ): Promise<void> {
    const b = this.b;
    const guidance = this.smeltGuidance(output, input);
    input = guidance.input;
    if (!b.registry.itemsByName[input])
      throw recipeFailure(output, {
        code: "unknown_item",
        message: "unknown smelt input " + input,
      });
    if (this.timberCabin && !this.furnaceSite)
      throw Error("no free furnace site");
    const site = this.furnaceSite ?? pos(this.z.home).offset(1, 0, 3);
    if (!inside(this.z.build, site)) throw Error("furnace outside build zone");
    if (this.read(site) !== "furnace") {
      if (!air(this.read(site))) throw Error("furnace site obstructed");
      if (!this.count("furnace")) return this.craft("furnace");
      return this.place(site, "furnace");
    }
    await this.approach(site, 3);
    this.check();
    const furnace = await runControlAction(
      this.b,
      () => b.openFurnace(b.blockAt(site)!),
      {
        cleanup: "window",
        onLate: (late) => {
          try {
            void late?.close?.();
          } catch {}
        },
      },
    );
    let missing = "";
    try {
      const result = furnace.outputItem();
      if (result) {
        if (result.name !== output) {
          if (ownedBatch) throw Error("furnace occupied");
          throw Error("furnace in use: " + result.name);
        }
        await runControlAction(this.b, () => furnace.takeOutput(), {
          cleanup: "window",
        });
        return;
      }
      const active = furnace.inputItem();
      if (active && active.name !== input) {
        if (ownedBatch) throw Error("furnace occupied");
        if (!furnace.fuelItem() && !furnace.fuel)
          throw Error("furnace busy with " + active.name);
        await runControlAction(this.b, () => delay(2400));
        this.check();
        return;
      }
      const baseFuel = [
        ...guidance.fuelCandidates,
        "coal",
        "charcoal",
        ...["jungle", "oak", "spruce", "birch", "acacia", "dark_oak"].flatMap(
          (w) => [w + "_planks", w + "_log", w + "_door"],
        ),
      ];
      const fuel =
        [...new Set(baseFuel)].find(
          (name) =>
            (!ownedBatch || !name.endsWith("_door")) && this.count(name) > 0,
        ) ?? (!ownedBatch && this.count("stick") >= 2 ? "stick" : undefined);
      if (ownedBatch && !active && !this.count(input))
        throw Error("empty furnace");
      if (!active && !this.count(input)) missing = input;
      else if (!furnace.fuelItem() && !furnace.fuel && !fuel)
        missing = guidance.rawFuel ?? this.wood + "_planks";
      else {
        if (!active)
          await runControlAction(
            this.b,
            () => furnace.putInput(b.registry.itemsByName[input].id, null, 1),
            { cleanup: "window" },
          );
        this.check();
        if (!furnace.fuelItem() && !furnace.fuel && fuel)
          await runControlAction(
            this.b,
            () =>
              furnace.putFuel(
                b.registry.itemsByName[fuel].id,
                null,
                fuel === "stick" ? 2 : 1,
              ),
            { cleanup: "window" },
          );
        const until = Date.now() + 14000;
        while (!furnace.outputItem() && Date.now() < until) {
          await runControlAction(this.b, () => delay(400));
          this.check();
        }
        if (furnace.outputItem()?.name !== output)
          throw Error("smelting pending " + output);
        await runControlAction(this.b, () => furnace.takeOutput(), {
          cleanup: "window",
        });
        return;
      }
    } finally {
      try {
        await furnace.close();
      } catch {}
    }
    this.check();
    if (missing === input) {
      if (collectableRaw(input)) return this.collect(input);
      if (b.registry.itemsByName[input]) {
        const inputQuery = recipeQueryFor(b, input);
        if (
          inputQuery.recipes.some(
            (recipe) => recipe.kind === "craft" || recipe.kind === "smelt",
          )
        )
          return this.craft(input);
      }
      try {
        return await this.collect(input);
      } catch (error) {
        if (!/not a raw material/.test(String(error))) throw error;
        throw recipeFailure(output, {
          code: "unavailable_ingredient",
          message: "missing smelt input " + input,
        });
      }
    }
    return collectableRaw(missing) ? this.collect(missing) : this.craft(missing);
  }
  async settleCursor() {
    return this.withControl("window", "settle-cursor", async () => {
      const b = this.b;
      if (b.currentWindow) return;
    const cursor = b.inventory.selectedItem;
    if (!cursor) return;
    const name = cursor.name;
    const count = cursor.count;
    const stack = b.inventory.slots.find(
      (i) => i && i.name === name && i.count < i.stackSize,
    );
      const slot = stack?.slot ?? b.inventory.firstEmptyInventorySlot();
      if (slot == null || slot < 0)
        throw Error("no inventory room for leftover " + name);
      await runControlAction(this.b, () => b.clickWindow(slot, 0, 0), {
        cleanup: "window",
      });
      await delay(300);
      const placed = b.inventory.slots[slot];
      if (
        b.inventory.selectedItem ||
        placed?.name !== name ||
        placed.count < count
      )
        throw Error("unconfirmed cursor transfer " + name);
    });
  }
  /** The sheep that gatherWool would use. */
  woolSheep() {
    const allowed = (p: Vec3) => inside(this.z.travel,p) && (this.canHuntAt ?? this.canHarvestAt)?.(p)!==false;
    return this.b.nearestEntity(e => e.name === "sheep" && e.isValid && allowed(e.position) && e.position.distanceTo(this.b.entity.position)<40) ?? undefined;
  }
  private woolCounts() {
    const counts: Record<string, number> = {};
    for (const item of this.b.inventory.items()) {
      if (!item?.name?.endsWith("_wool") || !item.count) continue;
      counts[item.name] = (counts[item.name] ?? 0) + item.count;
    }
    return counts;
  }
  async gatherWool(requiredColor?: string) {
    return this.withControl("use", "gather-wool", async () => {
    this.check();
    const b = this.b;
    if (b.health < 8 || b.food < 10)
      throw Error("Unsafe wool gathering conditions: health or food");
    if (this.threat())
      throw Error("Unsafe wool gathering conditions: threat");
    if (b.time.timeOfDay >= 12000)
      throw Error("Unsafe wool gathering conditions: night");
    const allowed = (p: Vec3) => inside(this.z.travel,p) && (this.canHuntAt ?? this.canHarvestAt)?.(p)!==false;
    const sheep = this.woolSheep();
    if (!sheep) throw Error("No sheep found in the authorized gathering area");
    const approachSheep = async () => {
      for (let attempt = 0; attempt < 4; attempt++) {
        this.check();
        if (!sheep.isValid) return;
        if (!allowed(sheep.position)) throw Error("Sheep moved beyond reach");
        if (sheep.position.distanceTo(b.entity.position) <= 3.3) return;
        try {
          await this.go(new goals.GoalNear(...xyz(sheep.position), 2));
        } catch (error) {
          this.check();
          if (/outside zone|stopped|inventory full/.test(String(error))) throw error;
        }
        await delay(150);
      }
      if (!sheep.isValid) return;
      if (!allowed(sheep.position) || sheep.position.distanceTo(b.entity.position) > 3.8)
        throw Error("Sheep moved beyond reach");
    };
    await approachSheep();
    if (!sheep.isValid) throw Error("Sheep moved beyond reach");
    const shears = b.inventory.items().find(item=>item.name === "shears");
    const before = this.woolCounts();
    const deathSite = sheep.position.clone();
    if (shears) {
      await runControlAction(this.b, () => b.equip(shears,"hand"), { cleanup: "use" });
      await approachSheep();
      await runControlAction(this.b, () => b.activateEntity(sheep), { cleanup: "use" });
    }
    else {
      const sword = b.inventory.items().find(item=>item.name.endsWith("_sword"));
      if (sword) await runControlAction(this.b, () => b.equip(sword,"hand"), { cleanup: "use" });
      // Eight hits by hand, and a hurt sheep runs; retry approach without
      // consuming the attack budget when it slips out of reach.
      const until = Date.now()+45000;
      let hits = 0;
      while (hits < 24 && sheep.isValid && Date.now() < until) {
        this.check();
        if (!allowed(sheep.position) || this.threat()) break;
        if (sheep.position.distanceTo(b.entity.position) > 3.2) {
          try { await approachSheep(); }
          catch (error) {
            if (/Sheep moved beyond reach/.test(String(error))) {
              await delay(250);
              continue;
            }
            throw error;
          }
          if (!sheep.isValid) break;
        }
        await runControlAction(this.b, () => b.lookAt(sheep.position.offset(0,0.8,0),true), { cleanup: "control" });
        this.check();
        if (!sheep.isValid) break;
        if (sheep.position.distanceTo(b.entity.position) > 4) continue;
        b.attack(sheep); hits++;
        deathSite.set(sheep.position.x, sheep.position.y, sheep.position.z);
        await runControlAction(this.b, () => delay(700));
      }
      await delay(600);
    }
    // Natural sheep can drop any wool colour. Collect every nearby wool drop
    // and confirm an actual inventory delta instead of assuming white wool.
    const drops = (Object.values(b.entities) as typeof b.entities[keyof typeof b.entities][])
      .filter((e: any) =>
        e.name === "item" &&
        e.isValid &&
        /_wool$/.test(e.getDroppedItem?.()?.name ?? "") &&
        allowed(e.position) &&
        (e.position.distanceTo(deathSite) < 8 ||
          e.position.distanceTo(b.entity.position) < 8),
      )
      .sort((a: any, c: any) => a.position.distanceTo(b.entity.position) - c.position.distanceTo(b.entity.position));
    for (const drop of drops.slice(0, 4)) {
      for (let attempt = 0; attempt < 2 && drop.isValid; attempt++) {
        try {
          await this.go(new goals.GoalNear(...xyz(drop.position), 0.4));
        } catch {
          this.check();
        }
        for (let i = 0; i < 15 && drop.isValid; i++) {
          this.check();
          await delay(100);
        }
        if (!drop.isValid) break;
      }
    }
    await delay(500);
    const after = this.woolCounts();
    const gained = Object.keys({ ...before, ...after }).filter((name) => (after[name] ?? 0) > (before[name] ?? 0));
    if (requiredColor && (after[requiredColor] ?? 0) <= (before[requiredColor] ?? 0))
      throw Error(
        `No ${requiredColor === "white_wool" ? "white wool" : requiredColor.replaceAll("_", " ")} collected`,
      );
    if (!gained.length) throw Error("No wool collected");
    console.log(
      "WOOL_GATHERED",
      JSON.stringify(Object.fromEntries(gained.map((name) => [name, (after[name] ?? 0) - (before[name] ?? 0)]))),
    );
    });
  }
  async craft(name: string): Promise<void> {
    const craftStack = (this.craftingStack ??= []);
    if (craftStack.includes(name)) {
      const cycle = [...craftStack, name].join(" -> ");
      throw recipeFailure(name, {
        code: "recipe_cycle",
        message: "crafting dependency cycle: " + cycle,
      });
    }
    craftStack.push(name);
    try {
      return await this.withControl("window", "craft", () =>
        this.craftInner(name),
      );
    } finally {
      craftStack.pop();
    }
  }
  /** Dye one wool stack with one dye stack. The recipe database collapses
   * vanilla's any-wool ingredient tag to a single wool species, so compose the
   * server-valid shapeless recipe from the carried dye and source wool and
   * verify both inventory deltas. */
  async dyeWool(dye: string, sourceWool: string, targetWool: string): Promise<void> {
    const b = this.b;
    if (
      !dye.endsWith("_dye") ||
      !sourceWool.endsWith("_wool") ||
      !targetWool.endsWith("_wool") ||
      sourceWool === targetWool ||
      !b.registry.itemsByName[dye] ||
      !b.registry.itemsByName[sourceWool] ||
      !b.registry.itemsByName[targetWool]
    )
      throw Error("invalid wool dye recipe");
    await this.withControl("window", "dye-wool", async () => {
      this.check();
      const before = {
        dye: this.count(dye),
        source: this.count(sourceWool),
        target: this.count(targetWool),
      };
      if (before.dye < 1 || before.source < 1)
        throw Error(`missing wool dye ingredients: ${dye} ${before.dye}, ${sourceWool} ${before.source}`);
      const recipe = {
        result: {
          id: b.registry.itemsByName[targetWool].id,
          count: 1,
          metadata: null,
        },
        inShape: null,
        ingredients: [
          { id: b.registry.itemsByName[dye].id, metadata: null, count: -1 },
          { id: b.registry.itemsByName[sourceWool].id, metadata: null, count: -1 },
        ],
        requiresTable: false,
      };
      await runControlAction(
        this.b,
        () => b.craft(recipe as unknown as Parameters<Bot["craft"]>[0], 1),
        { cleanup: "window" },
      );
      await delay(400);
      await this.settleCursor();
      this.check();
      const after = {
        dye: this.count(dye),
        source: this.count(sourceWool),
        target: this.count(targetWool),
      };
      if (
        before.dye - after.dye !== 1 ||
        before.source - after.source !== 1 ||
        after.target - before.target !== 1
      )
        throw Error(
          `dye wool receipt mismatch: ${dye} ${before.dye}->${after.dye}, ${sourceWool} ${before.source}->${after.source}, ${targetWool} ${before.target}->${after.target}`,
        );
    });
  }
  private async craftInner(name: string): Promise<void> {
    if (name === "white_wool") { await this.gatherWool("white_wool"); return; }
    const b = this.b;
    const info = b.registry.itemsByName[name];
    if (!info)
      throw new RecipeError("unknown_item", "unknown recipe " + name, { item: name });
    const query = recipeQueryFor(b, name);
    const flexible: Record<string, number> = {
      chest: 8,
      crafting_table: 4,
      stick: 2,
      wooden_pickaxe: 3,
      wooden_hoe: 2,
    };
    const planks =
      Object.hasOwn(flexible, name) && this.choosePlanks
        ? this.choosePlanks(flexible[name])
        : this.wood + "_planks";
    const preferred = [
      ...new Set([
        planks,
        this.wood + "_planks",
        this.wood + "_log",
        "stick",
        "cobblestone",
      ]),
    ];

    // Dynamic smelting: let the versioned planner choose between a smelt and
    // a craft, select the concrete input, and expose the next prerequisite.
    const smeltPatterns = query.recipes.filter((recipe) => recipe.kind === "smelt");
    if (smeltPatterns.length) {
      const smeltNames = new Set<string>([name]);
      for (const pattern of smeltPatterns)
        for (const group of pattern.ingredientGroups)
          for (const alternative of group.alternatives)
            smeltNames.add(alternative);
      const stock = this.recipeStock(smeltNames);
      const planStock = { ...stock };
      delete planStock[name];
      const plan = planRecipesFor(b, name, 1, planStock, {
        prefer: preferred,
      });
      if (plan.ok) {
        const first = plan.steps[0];
        if (first && first.item !== name) {
          await this.executePlanStep(first);
          return;
        }
        if (first && first.item === name && first.kind === "smelt") {
          const input =
            Object.keys(first.ingredients)
              .sort()
              .find((item) => first.ingredients[item] > 0) ?? "";
          if (!input)
            throw recipeFailure(name, {
              code: "missing_recipe",
              message: "smelt plan has no input",
            });
          return this.smelt(name, input);
        }
      } else if (!query.recipes.some((recipe) => recipe.kind === "craft")) {
        throw recipeFailure(name, plan.errors[0]);
      }
    } else if (Object.hasOwn(smelting, name)) {
      return this.smelt(name, smelting[name]);
    }

    if (!query.recipes.some((recipe) => recipe.kind === "craft")) {
      if (!query.recipes.length) throw recipeFailure(name, query.error);
      throw recipeFailure(name, {
        code: "missing_recipe",
        message: "no crafting recipe for " + name,
      });
    }

    const parts: Record<string, Record<string, number>> = {
      stick: { [planks]: 2 },
      crafting_table: { [planks]: 4 },
      chest: { [planks]: 8 },
      furnace: { cobblestone: 8 },
      wooden_hoe: { [planks]: 2, stick: 2 },
      stone_hoe: { cobblestone: 2, stick: 2 },
      bread: { wheat: 3 },
      [this.wood + "_door"]: { [planks]: 6 },
      white_bed: { [planks]: 3, white_wool: 3 },
      shears: { iron_ingot: 2 },
      torch: { [this.count("charcoal") ? "charcoal" : "coal"]: 1, stick: 1 },
      wooden_pickaxe: { [planks]: 3, stick: 2 },
      wooden_sword: { [planks]: 2, stick: 1 },
      wooden_shovel: { [planks]: 1, stick: 2 },
      wooden_axe: { [planks]: 3, stick: 2 },
      stone_pickaxe: { cobblestone: 3, stick: 2 },
      stone_axe: { cobblestone: 3, stick: 2 },
      stone_sword: { cobblestone: 2, stick: 1 },
      stone_shovel: { cobblestone: 1, stick: 2 },
      iron_pickaxe: { iron_ingot: 3, stick: 2 },
      iron_axe: { iron_ingot: 3, stick: 2 },
      iron_shovel: { iron_ingot: 1, stick: 2 },
      iron_hoe: { iron_ingot: 2, stick: 2 },
      iron_helmet: { iron_ingot: 5 },
      iron_chestplate: { iron_ingot: 8 },
      iron_leggings: { iron_ingot: 7 },
      iron_boots: { iron_ingot: 4 },
      bucket: { iron_ingot: 3 },
      diamond_pickaxe: { diamond: 3, stick: 2 },
      iron_sword: { iron_ingot: 2, stick: 1 },
      diamond_sword: { diamond: 2, stick: 1 },
      diamond_axe: { diamond: 3, stick: 2 },
      diamond_shovel: { diamond: 1, stick: 2 },
      diamond_hoe: { diamond: 2, stick: 2 },
      diamond_chestplate: { diamond: 8 },
      diamond_leggings: { diamond: 7 },
      diamond_boots: { diamond: 4 },
      diamond_helmet: { diamond: 5 },
      glass_pane: { glass: 6 },
    };
    const tableNeeded =
      [
        "chest",
        "furnace",
        "wooden_pickaxe",
        "wooden_sword",
        "wooden_shovel",
        "wooden_axe",
        "stone_pickaxe",
        "stone_axe",
        "stone_sword",
        "stone_shovel",
        "iron_pickaxe",
        "iron_axe",
        "iron_shovel",
        "iron_hoe",
        "iron_helmet",
        "iron_chestplate",
        "iron_leggings",
        "iron_boots",
        "diamond_pickaxe",
        "iron_sword",
        "diamond_sword",
        "diamond_axe",
        "diamond_shovel",
        "diamond_hoe",
        "diamond_chestplate",
        "diamond_leggings",
        "diamond_boots",
        "diamond_helmet",
        "bucket",
        "ladder",
        "glass_pane",
        "wooden_hoe",
        "stone_hoe",
        "bread",
        "white_bed",
        "shears",
        this.wood + "_door",
      ].includes(name) ||
      query.recipes.some(
        (recipe) =>
          recipe.kind === "craft" &&
          (recipe.requiresTable || recipe.station === "crafting_table"),
      );
    let table: Vec3 | undefined;
    if (tableNeeded && this.timberCabin && !this.workbench)
      throw Error("no free workbench site");
    if (tableNeeded && this.workbench) {
      const t = this.workbench;
      if (this.read(t) === undefined)
        await this.go(new goals.GoalNear(...xyz(t), 3));
      if (this.read(t) === "crafting_table") table = t;
      else if (!air(this.read(t))) throw Error("workbench position obstructed");
    } else if (tableNeeded) {
      table = b
        .findBlocks({
          matching: b.registry.blocksByName.crafting_table.id,
          maxDistance: 32,
          count: 30,
        })
        .find((v) => inside(this.z.build, v));
    }
    if (tableNeeded && !table) {
      if (!this.count("crafting_table")) return this.craft("crafting_table");
      const t = this.workbench ?? pos(this.z.home).offset(0, 0, 3);
      if (this.workbench && b.entity.position.distanceTo(t) > 4)
        await this.go(new goals.GoalNear(...xyz(t), 3));
      return this.place(t, "crafting_table");
    }

    const bench = table ? b.blockAt(table) : null;
    const directRecipe =
      typeof b.recipesFor === "function"
        ? b.recipesFor(info.id, null, 1, bench)?.[0]
        : undefined;
    let candidates: BotRecipeLike[] = [];
    if (!directRecipe && typeof b.recipesAll === "function") {
      try {
        candidates = (b.recipesAll(info.id, null, bench) ?? []).filter(
          (recipe) => !recipe.requiresTable || !!bench,
        );
      } catch {
        candidates = [];
      }
    }
    const extraNames = new Set<string>();
    for (const pattern of query.recipes)
      for (const group of pattern.ingredientGroups)
        for (const alternative of group.alternatives)
          extraNames.add(alternative);
    for (const item of Object.keys(parts[name] ?? {})) extraNames.add(item);
    if (directRecipe)
      for (const item of Object.keys(recipeIngredientCounts(b, directRecipe)))
        extraNames.add(item);
    for (const recipe of candidates)
      for (const item of Object.keys(recipeIngredientCounts(b, recipe)))
        extraNames.add(item);
    const stock = this.recipeStock(extraNames);
    if (directRecipe) {
      await this.performCraftRecipe(b, directRecipe, name, table, bench);
      return;
    }
    const chosen = this.pickCraftRecipe(b, candidates, stock, preferred);
    const chosenMissing = chosen
      ? missingRecipeIngredients(recipeIngredientCounts(b, chosen), stock)
      : [];
    if (chosen && chosenMissing.length === 0) {
      await this.performCraftRecipe(b, chosen, name, table, bench);
      return;
    }

    const planStock = { ...stock };
    delete planStock[name];
    const plan = planRecipesFor(b, name, 1, planStock, { prefer: preferred });
    if (!plan.ok) throw recipeFailure(name, plan.errors[0]);
    const firstStep = plan.steps[0];
    if (firstStep && firstStep.item !== name) {
      await this.executePlanStep(firstStep);
      return;
    }
    if (firstStep && firstStep.item === name && firstStep.kind === "smelt") {
      const input =
        Object.keys(firstStep.ingredients)
          .sort()
          .find((item) => firstStep.ingredients[item] > 0) ?? "";
      if (!input)
        throw recipeFailure(name, {
          code: "missing_recipe",
          message: "smelt plan has no input",
        });
      return this.smelt(name, input);
    }
    // The versioned planner already selected a concrete base recipe and
    // cycle-free ingredient chain. Follow its missing ingredients before the
    // raw Mineflayer recipe heuristic, which can prefer recolor/dye variants
    // (for example white_bed -> black_bed -> blue_bed ...) that cycle.
    if (firstStep && firstStep.item === name && firstStep.kind === "craft") {
      const plannedMissing = missingRecipeIngredients(
        firstStep.ingredients,
        stock,
      );
      if (plannedMissing.length) {
        await this.acquireCraftPrerequisite(plannedMissing[0].item);
        return;
      }
    }
    if (chosen && chosenMissing.length) {
      await this.acquireCraftPrerequisite(chosenMissing[0].item);
      return;
    }
    const missingRaw = Object.entries(plan.raw)
      .filter(
        ([item, need]) =>
          need > 0 && item !== name && (stock[item] ?? 0) < need,
      )
      .sort(([a], [c]) => a.localeCompare(c));
    if (missingRaw.length) {
      await this.acquireCraftPrerequisite(missingRaw[0][0]);
      return;
    }
    if (typeof b.recipesAll !== "function") {
      if (name.endsWith("_planks"))
        return this.collect(name.replace("_planks", "_log"));
      for (const [item, n] of Object.entries(parts[name] ?? {})) {
        if (this.count(item) < n)
          return Object.hasOwn(ores, item)
            ? this.collect(item)
            : this.craft(item);
      }
    }
    throw recipeFailure(name, {
      code: "missing_recipe",
      message: "no concrete crafting recipe available",
    });
  }
  async step(j: Job, save: () => void): Promise<boolean> {
    this.check();
    const d = j.plan!,
      b = this.b;
    this.radius = d.radius;
    this.wood = d.wood;
    if (d.action === "home") {
      await this.home();
      return true;
    }
    if (d.action === "survive") {
      for (const [item, count] of [
        [this.wood + "_log", 4],
        ["stone_pickaxe", 1],
        ["stone_axe", 1],
        ["cobblestone", 8],
      ] as const) {
        if (this.count(item) >= count) continue;
        j.progress = item + " " + this.count(item) + "/" + count;
        save();
        if (item.endsWith("_log") || item === "cobblestone")
          await this.collect(item);
        else await this.craft(item);
        return false;
      }
      await this.home();
      j.progress = "starter kit ready";
      return true;
    }
    if (d.action === "explore") {
      // Exploration is surface travel, not house construction: the local
      // build cube around the cabin is usually full and has no 5x5 clearings.
      const candidates = sites(
        { ...this.z, build: this.z.travel },
        this.b.entity.position,
        5,
        5,
        this.read,
      );
      const visited = (j.visited ??= []);
      const next = candidates.find(
        (v) => !visited.some((p) => pos(p).distanceTo(pos(v.at)) < 3),
      );
      if (!next) {
        if (visited.length) return true;
        throw Error("no flat sites");
      }
      await this.go(new goals.GoalNear(...next.at, 1));
      visited.push(next.at);
      j.progress = visited.length + " sites";
      return visited.length >= 3;
    }
    if (d.action === "collect" || d.action === "craft") {
      j.target ??= this.count(d.item) + d.count;
      j.progress = this.count(d.item) + "/" + j.target + " " + d.item;
      save();
      if (this.count(d.item) >= j.target) return true;
      if (d.action === "collect") await this.collect(d.item);
      else await this.craft(d.item);
      j.progress = this.count(d.item) + "/" + j.target + " " + d.item;
      return this.count(d.item) >= j.target;
    }
    if (d.action !== "build") throw Error("unsupported goal");
    if (
      j.base &&
      !this.timberCabin &&
      !j.scaffold?.length &&
      house(j.base, d).every((cell) => air(this.read(pos(cell.at))))
    ) {
      // Re-evaluate access if the site changed while gathering materials.
      const rear = pos(j.base).offset(0, 0, d.length + 1);
      if (
        [0, 1, 2, 3].some(
          (x) =>
            !air(this.read(rear.offset(x, 0, 0))) ||
            !air(this.read(rear.offset(x, 1, 0))),
        )
      ) {
        j.base = undefined;
      }
    }
    if (!j.base) {
      const choices = sites(
        this.z,
        pos(this.z.home),
        d.width,
        d.length,
        this.read,
      );
      j.base = (choices[d.site] ?? choices[0])?.at;
      if (!j.base) throw Error("no flat building site");
      save();
    }
    const cells = house(j.base, d, this.timberCabin),
      steps = stairs(j.base, d, this.timberCabin);
    const { todo, conflict, unknown } = diff(cells, this.read);
    const access = diff(steps, this.read);
    if (
      access.conflict.length ||
      steps.some((c) => !inside(this.z.build, pos(c.at)))
    )
      throw Error("stairs obstructed");
    if (conflict.length) throw Error("site occupied " + conflict[0].at);
    if (unknown.length || access.unknown.length) {
      await this.go(new goals.GoalNear(...j.base, 3));
      return false;
    }
    j.progress = cells.length - todo.length + "/" + cells.length + " blocks";
    if (!todo.length) {
      // Only remove temporary blocks whose placements we recorded.
      const last = j.scaffold?.at(-1);
      if (!last) {
        if (access.todo.length !== steps.length)
          throw Error("unverified scaffold remains");
        return true;
      }
      const p = pos(last);
      const stairMaterial = steps[0].name;
      if (this.read(p) === stairMaterial) {
        // Descend while the staircase is intact. Dismantle each column
        // from the outside so the player never mines the floor below them.
        // Pick any open ground cell next to the stair block: the usual
        // south cell can be occupied by a field crop or terrain.
        const stands: Vec3[] = [];
        for (const [dx, dz] of [
          [0, 1], [1, 1], [-1, 1], [1, 0], [-1, 0],
          [0, -1], [1, -1], [-1, -1], [0, 2], [2, 1], [-2, 1],
        ]) {
          const stand = new Vec3(p.x + dx, j.base[1], p.z + dz);
          if (!inside(this.z.travel, stand)) continue;
          const passable = (q: Vec3) => {
            const block = b.blockAt(q, false);
            return !!block && block.boundingBox === "empty" &&
              !/water|lava|fire|soul_fire|magma_block|cactus|sweet_berry_bush|powder_snow|bubble_column|vine/.test(block.name);
          };
          if (!passable(stand) || !passable(stand.offset(0, 1, 0)))
            continue;
          const floor = b.blockAt(stand.offset(0, -1, 0));
          if (!floor || floor.boundingBox !== "block" ||
              /^(water|lava|fire|magma_block|cactus|sweet_berry_bush|powder_snow)$/.test(floor.name))
            continue;
          stands.push(stand);
        }
        stands.sort((a, c) =>
          (a.z === p.z + 1 ? 0 : 1) - (c.z === p.z + 1 ? 0 : 1) ||
          a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position));
        let grounded = false;
        for (const stand of stands) {
          if (b.entity.position.floored().equals(stand)) {
            grounded = true;
            break;
          }
          try {
            await this.go(new goals.GoalBlock(...xyz(stand)));
            await delay(200);
          } catch (error) {
            if (/outside zone|stopped|control/.test(String(error))) throw error;
          }
          if (b.entity.position.floored().equals(stand)) {
            grounded = true;
            break;
          }
        }
        if (!grounded) throw Error("need ground position");
        const block = b.blockAt(p);
        if (
          this.canChange?.(p) === false ||
          !block ||
          block.name !== stairMaterial ||
          !inside(this.z.build, p)
        )
          throw Error("stairs changed");
        const tool = b.pathfinder.bestHarvestTool(block);
        await this.withControl("dig", "build-clear", async () => {
          if (tool)
            await runControlAction(
              this.b,
              () => b.equip(tool, "hand"),
              { cleanup: "use" },
            );
          this.check();
          await runControlAction(
            this.b,
            () => b.lookAt(block.position.offset(0.5, 0.5, 0.5), true),
            { cleanup: "control" },
          );
          await delay(100);
          this.check();
          await runControlAction(
            this.b,
            () => b.dig(block, true, "raycast"),
            { cleanup: "dig" },
          );
        });
        await delay(250);
        if (!air(this.read(p))) throw Error("stairs still present");
      }
      j.scaffold!.pop();
      return false;
    }
    const layer = todo.filter((c) => c.at[1] === todo[0].at[1]);
    const need = materials(
      buildStage(todo, access.todo, j.base[1], this.timberCabin),
    );
    if (
      (need[this.wood + "_log"] ?? 0) >= 8 &&
      !b.inventory.items().some((i) => i.name.endsWith("_axe")) &&
      this.count("cobblestone") >= 3
    ) {
      j.progress += "; crafting stone axe";
      await this.craft("stone_axe");
      return false;
    }
    for (const [name, n] of Object.entries(need)) {
      if (this.count(name) >= n) continue;
      j.progress += "; " + name + " " + this.count(name) + "/" + n;
      if (name.endsWith("_planks")) await this.craft(name);
      else await this.collect(name);
      return false;
    }
    if (access.todo.length && todo[0].at[1] > j.base[1]) {
      const cell = access.todo[0];
      await this.place(pos(cell.at), cell.name);
      (j.scaffold ??= []).push(cell.at);
      save();
      return false;
    }
    const targets = layer.filter((c) =>
      directions.some(
        (v) => b.blockAt(pos(c.at).plus(v))?.boundingBox === "block",
      ),
    );
    // Fill reachable cells before spending time moving to a new vantage point.
    const reachable = this.timberCabin
      ? targets.filter((cell) => {
          const p = pos(cell.at);
          const feet = b.entity.position;
          if (
            Math.abs(feet.x - p.x - 0.5) < 0.81 &&
            Math.abs(feet.z - p.z - 0.5) < 0.81 &&
            feet.y < p.y + 1 &&
            feet.y + 1.8 > p.y
          )
            return false;
          const goal = new goals.GoalPlaceBlock(p, b.world, {
            range: 4.3,
            LOS: true,
          } as pf.GoalPlaceBlockOptions);
          return (
            goal as unknown as { getFaceAndRef: (eye: Vec3) => unknown }
          ).getFaceAndRef(feet.offset(0, 1.62, 0));
        })
      : [];
    const choices = reachable.length ? reachable : targets;
    const next = choices.sort(
      (a, c) =>
        pos(a.at).distanceTo(b.entity.position) -
        pos(c.at).distanceTo(b.entity.position),
    )[j.failures % Math.max(1, choices.length)];
    if (!next) throw Error("no support in layer");
    await this.place(pos(next.at), next.name);
    return false;
  }
}
