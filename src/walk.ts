import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import { setTimeout as delay } from "node:timers/promises";
import type { ControlLease } from "./supervisor.ts";

export const walkPauses = new WeakMap<
  Bot,
  () => undefined | (() => Promise<void>)
>();
export type WalkOptions = {
  urgent?: boolean;
  sprint?: boolean;
  timeoutMs?: number;
  // Total A* search budget for a complete path before giving up.
  searchMs?: number;
  stop?: () => boolean;
  // Extra synchronous hook checked alongside the required check callback.
  check?: () => void;
  // Cancel the walk promptly and release movement controls.
  signal?: AbortSignal;
  // Optional control lease: stale/aborted leases stop the walk; a held lease
  // pauses movement until resumed (or fails if invalidated while held).
  lease?: ControlLease;
  // Prune unsafe edges during A*. acceptPath still validates the final route.
  canStep?: (from: pf.Move, to: pf.Move) => boolean;
  // Require a complete, verified path on every attempt, including replans.
  acceptPath?: (path: readonly pf.Move[]) => boolean;
  log?: (message: string, ...args: unknown[]) => void;
};

export function openPassage(block: ReturnType<Bot["blockAt"]>) {
  return !!block && /_(door|trapdoor)$/.test(block.name) &&
    String(block.getProperties?.().open) === "true";
}

/** Pathfinder snaps a path onto the top of an open door's vertical plate,
 * even though its movement search considers the passage traversable. */
export function passagePosition(b: Bot, node: pf.Move): pf.Move {
  const p = new Vec3(node.x, node.y, node.z).floored();
  if (node.y !== p.y || !openPassage(b.blockAt(p.offset(0, -1, 0), false))) return node;
  return { ...node, x: p.x + 0.5, y: p.y - 1, z: p.z + 0.5 };
}

function angleDiff(a: number, b: number) {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

// Blocks that hurt, drown or trap the bot while walking. Keep one predicate
// for dry/safe ground checks, path acceptance and block-update invalidation so
// cactus, berry bushes, fire, campfires, bubble columns and powder snow are
// classified consistently.
const HAZARDOUS_BLOCK =
  /^(?:water|flowing_water|lava|flowing_lava|bubble_column|powder_snow|magma_block|cactus|sweet_berry_bush|.*fire)$/;

export function isHazardousBlock(
  block: string | { name?: string } | null | undefined,
) {
  const name = typeof block === "string" ? block : block?.name;
  return !!name && HAZARDOUS_BLOCK.test(name);
}

function abortError(signal: AbortSignal): Error {
  const reason = signal.reason as unknown;
  if (reason instanceof Error) return reason;
  if (
    reason &&
    typeof reason === "object" &&
    (reason as { name?: string }).name === "AbortError"
  )
    return reason as Error;
  const error = new Error(
    reason === undefined ? "walk aborted" : "walk aborted: " + String(reason),
  );
  error.name = "AbortError";
  return error;
}

function combineSignals(...signals: (AbortSignal | undefined)[]) {
  const active = signals.filter((signal): signal is AbortSignal => !!signal);
  if (!active.length) return undefined;
  return active.length === 1 ? active[0] : AbortSignal.any(active);
}

async function delayOrAbort(ms: number, signal?: AbortSignal) {
  if (!signal) return delay(ms);
  if (signal.aborted) throw abortError(signal);
  try {
    await delay(ms, undefined, { signal });
  } catch (error) {
    if (signal.aborted) throw abortError(signal);
    throw error;
  }
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(abortError(signal));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(abortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}

/** Yaw toward the next path node. When a node is nearly directly below or
 * above the bot the horizontal vector is too small to define a direction;
 * keep looking along the following node instead of spinning to an arbitrary
 * angle. */
export function steeringYaw(
  p: { x: number; z: number },
  node: { x: number; z: number },
  next?: { x: number; z: number },
) {
  const dx = node.x - p.x;
  const dz = node.z - p.z;
  if (Math.hypot(dx, dz) > 0.12) return Math.atan2(-dx, -dz);
  if (next) {
    const nx = next.x - p.x;
    const nz = next.z - p.z;
    if (Math.hypot(nx, nz) > 0.2) return Math.atan2(-nx, -nz);
  }
  return undefined;
}

/** Farmland is destroyed by landing on it from a jump or a fall. Same-level
 * walking between plots is safe, so only reject vertical transitions onto or
 * off a farmland support block. */
export function farmSafeStep(
  b: Bot,
  from: { x: number; y: number; z: number },
  to: { x: number; y: number; z: number },
) {
  const farmland = (n: { x: number; y: number; z: number }) =>
    b.blockAt(
      new Vec3(Math.floor(n.x), Math.floor(n.y) - 1, Math.floor(n.z)),
      false,
    )?.name === "farmland";
  const fromFarm = farmland(from);
  const toFarm = farmland(to);
  if (!fromFarm && !toFarm) return true;
  // Jumping/falling onto a plot, or jumping off one, tramples it.
  if (toFarm && Math.abs(to.y - from.y) > 0.01) return false;
  if (fromFarm && to.y > from.y + 0.01) return false;
  return true;
}

// The server answers combined movement+rotation packets with position
// corrections. Rotate only while standing still, then walk with fixed yaw so
// every moving tick sends a plain position update.
export async function face(b: Bot, yaw: number, pitch = 0) {
  b.clearControlStates();
  await delay(110);
  await b.look(yaw, pitch, true);
  await delay(60);
}

class WalkStall extends Error {}
class WalkReplan extends Error {}

type Cell = { x: number; y: number; z: number };
const cellKey = (p: Cell) => [Math.floor(p.x), Math.ceil(p.y - 0.01), Math.floor(p.z)].join();

/** Steps that failed twice within two minutes. The same search from the same
 * place returns the same route, so without this the bot repeats it forever. */
export class BadSteps {
  private failures = new Map<string, { count: number; at: number }>();
  private live(key: string) {
    const entry = this.failures.get(key);
    if (entry && Date.now() - entry.at > 120000) this.failures.delete(key);
    return this.failures.get(key);
  }
  fail(from: Cell, to: Cell) {
    const key = cellKey(from) + ">" + cellKey(to);
    this.failures.set(key, { count: (this.live(key)?.count ?? 0) + 1, at: Date.now() });
  }
  has(from: Cell, to: Cell) {
    return this.failures.size > 0 && (this.live(cellKey(from) + ">" + cellKey(to))?.count ?? 0) >= 2;
  }
  get any() {
    return [...this.failures.keys()].some((key) => (this.live(key)?.count ?? 0) >= 2);
  }
  clear() {
    this.failures.clear();
  }
}
const badSteps = new WeakMap<Bot, BadSteps>();

// Match the start node used by pathfinder itself. On farmland and other
// non-full blocks the feet are slightly above the floored block; pathfinder
// offsets the start by one, so an empty "success" path can still mean the
// goal was reached. Only accept that when the player is actually grounded.
export function pathStartNode(b: Bot) {
  const pos = b.entity.position;
  const p = pos.floored();
  const dy = pos.y - p.y;
  const below = b.blockAt(p);
  const emptyBlocks = (
    b.pathfinder?.movements as unknown as { emptyBlocks?: Set<number> } | undefined
  )?.emptyBlocks;
  const offset =
    below &&
    below.boundingBox === "block" &&
    dy > 0.001 &&
    b.entity.onGround &&
    !emptyBlocks?.has(below.type)
      ? 1
      : 0;
  return p.offset(0, offset, 0);
}

async function walkNode(
  b: Bot,
  node: { x: number; y: number; z: number },
  check: () => void,
  deadline: number,
  stop?: () => boolean,
  sprint = false,
  next?: { x: number; y: number; z: number },
  control?: { signal?: AbortSignal; lease?: ControlLease },
) {
  let best = Number.POSITIVE_INFINITY;
  let bestAt = Date.now();
  const started = Date.now();
  const signal = control?.signal;
  while (true) {
    check();
    if (control?.lease?.held) {
      b.clearControlStates();
      await raceAbort(control.lease.checkpoint(), signal);
      check();
    }
    if (stop?.()) throw Error("walk stopped");
    const p = b.entity.position;
    const climbable = (name?: string) => name === "ladder" || name === "vine";
    const feet = b.blockAt(p.floored());
    const target = new Vec3(node.x, node.y, node.z).floored();
    const ladder = [b.blockAt(target), b.blockAt(target.offset(0, -1, 0))]
      .find((block) => climbable(block?.name));
    // Pathfinder may centre a node on the thin ladder collision shape.
    // Aim into the cell, away from the supporting wall.
    const facing = String(ladder?.getProperties?.().facing ?? "");
    const tx = ladder ? target.x + (facing === "east" ? 0.64 : facing === "west" ? 0.36 : 0.5) : node.x;
    const tz = ladder ? target.z + (facing === "south" ? 0.64 : facing === "north" ? 0.36 : 0.5) : node.z;
    const dx = tx - p.x;
    const dz = tz - p.z;
    const h = Math.hypot(dx, dz);
    const dy = node.y - p.y;
    const inLadder = climbable(feet?.name) || climbable(b.blockAt(p.offset(0, 1, 0).floored())?.name);
    const grounded = b.entity.onGround !== false;
    const inWater = (b.entity as unknown as { isInWater?: boolean }).isInWater;
    const water = !!inWater || feet?.name === "water";
    // A drop is complete only after landing: returning while still falling
    // made the next node turn the bot around in mid-air.
    if (
      h <= 0.38 &&
      Math.abs(dy) <= (ladder && dy > 0 ? 0.15 : 0.75) &&
      (dy >= -0.05 || grounded || !!ladder || water)
    ) {
      b.setControlState("sneak", false);
      return;
    }
    if (Date.now() > deadline) throw Error("path timeout");
    if (Date.now() - started > 7000) {
      throw new WalkStall("walk stalled at " + p);
    }
    // Hold jump continuously while ascending in the same column. Repeated
    // yaw corrections at almost zero horizontal distance cancel the climb.
    if (inLadder && dy > 0.05 && h <= 0.45) {
      b.setControlState("sprint", false);
      b.setControlState("forward", false);
      b.setControlState("jump", true);
      await delayOrAbort(50, signal);
      continue;
    }
    // Turn only with firm footing. While falling keep the current heading
    // toward the landing spot instead of spinning mid-air.
    const yaw = steeringYaw(p, node, next);
    if (
      (grounded || !!ladder || water) &&
      yaw !== undefined &&
      Math.abs(angleDiff(yaw, b.entity.yaw)) > 0.12
    ) {
      b.clearControlStates();
      await delayOrAbort(100, signal);
      await b.look(yaw, 0, true);
      await delayOrAbort(60, signal);
      best = Number.POSITIVE_INFINITY;
      bestAt = Date.now();
      continue;
    }
    if (h < best - 0.06) {
      best = h;
      bestAt = Date.now();
    }
    const stall = () => {
      const ahead = p.offset(Math.sign(Math.round(dx)), 0, Math.sign(Math.round(dz))).floored();
      throw new WalkStall("walk stuck at " + p + " to " + [node.x, node.y, node.z].map((v) => Math.round(v * 100) / 100) +
        " ahead " + [0, 1, 2].map((y) => b.blockAt(ahead.offset(0, y, 0), false)?.name) + " above " + b.blockAt(p.floored().offset(0, 2, 0), false)?.name);
    };
    // Slid off the route into a lower cell: no jump reaches the node from here.
    if (dy > 1.3 && grounded && !inLadder && !ladder && !water) stall();
    // While falling keep the current heading and let momentum carry the bot
    // to the landing block; steering or running in mid-air overshoots the
    // path node and causes a visible turnaround on landing.
    if (dy < -0.5 && !grounded && !ladder && !water) {
      b.setControlState("sneak", false);
      b.setControlState("sprint", false);
      b.setControlState("jump", false);
      b.setControlState("forward", false);
      await delayOrAbort(50, signal);
      continue;
    }
    // Descending a full block: sneak up to the edge, then take a short
    // low-speed step off it while still facing the landing direction.
    if (dy < -0.75 && grounded && !ladder && !water) {
      const dirX = h > 0.12 ? dx / h : -Math.sin(b.entity.yaw);
      const dirZ = h > 0.12 ? dz / h : -Math.cos(b.entity.yaw);
      const ahead = new Vec3(
        Math.floor(p.x + dirX * 0.35),
        Math.floor(p.y - 0.05),
        Math.floor(p.z + dirZ * 0.35),
      );
      const aheadBlock = b.blockAt(ahead, false);
      const edge =
        !aheadBlock ||
        aheadBlock.name === "air" ||
        aheadBlock.name === "cave_air" ||
        aheadBlock.boundingBox === "empty";
      if (!edge && h > 0.15) {
        if (Date.now() - bestAt > 1400) stall();
        b.setControlState("sneak", true);
        b.setControlState("sprint", false);
        b.setControlState("jump", false);
        b.setControlState("forward", true);
        await delayOrAbort(50, signal);
        continue;
      }
      if (Date.now() - bestAt > 2500) stall();
      b.setControlState("sneak", false);
      b.setControlState("sprint", false);
      b.setControlState("jump", false);
      b.setControlState("forward", true);
      await delayOrAbort(45, signal);
      b.setControlState("forward", false);
      await delayOrAbort(35, signal);
      continue;
    }
    if (Date.now() - bestAt > 1400) stall();
    const supportAt = (q: { x: number; y: number; z: number }) =>
      b.blockAt(
        new Vec3(Math.floor(q.x), Math.floor(q.y - 0.05), Math.floor(q.z)),
        false,
      )?.name;
    // Never jump on or off farmland: jumping destroys the plot and crop.
    const fragile =
      supportAt(p) === "farmland" ||
      b.blockAt(target, false)?.name === "farmland" ||
      b.blockAt(target.offset(0, 1, 0), false)?.name === "farmland" ||
      supportAt(node) === "farmland";
    const jump =
      water ||
      (inLadder && dy > 0.05) ||
      (dy > 0.5 && b.entity.onGround && !fragile);
    b.setControlState(
      "sprint",
      sprint && h > 1.4 && !water && dy >= -0.05 && dy <= 0.5 && b.food >= 15,
    );
    b.setControlState("jump", !!jump);
    b.setControlState("forward", true);
    await delayOrAbort(50, signal);
  }
}

/** A diagonal step past one solid block can catch on its corner, and the same
 * route is found again. Returns the free cell to go around through. */
export function aroundCorner(b: Bot, node: { x: number; y: number; z: number }) {
  const from = b.entity.position.floored(), x = Math.floor(node.x), z = Math.floor(node.z);
  if (Math.abs(x - from.x) !== 1 || Math.abs(z - from.z) !== 1) return;
  const solid = (p: Vec3, dy: number) => b.blockAt(p.offset(0, dy, 0))?.boundingBox !== "empty";
  const sides = [new Vec3(x, from.y, from.z), new Vec3(from.x, from.y, z)];
  // The free side may lie one step lower.
  const free = sides.filter((p) => !solid(p, 0) && !solid(p, 1) && (solid(p, -1) || solid(p, -2)));
  if (free.length !== 1) return;
  const lower = !solid(free[0], -1);
  // From the lower step a node above this level is out of reach.
  if (lower && node.y > from.y + 0.3) return;
  return free[0].offset(0.5, lower ? -1 : 0, 0.5);
}

/** For walks over unknown country: no digging, no water or powder snow, and no
 * step beside a drop of this many blocks or more. */
export function groundStep(b: Bot, drop = 4): NonNullable<WalkOptions["canStep"]> {
  const known = new Map<string, boolean>();
  const open = (p: Vec3) => b.blockAt(p, false)?.boundingBox === "empty";
  const safe = (p: Vec3) => {
    for (const q of [p, p.offset(0, -1, 0)]) {
      const block = b.blockAt(q, false);
      if (!block || isHazardousBlock(block.name ?? "water")) return false;
    }
    return [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([x, z]) =>
      !Array.from({ length: drop + 1 }, (_, y) => -y).every((y) => open(p.offset(x, y, z))));
  };
  return (from, to) => {
    if (to.toBreak.length || to.toPlace.length || to.parkour) return false;
    if (!farmSafeStep(b, from, to)) return false;
    const p = new Vec3(Math.floor(to.x), Math.ceil(to.y), Math.floor(to.z)), key = String(p);
    let ok = known.get(key);
    if (ok === undefined) known.set(key, ok = safe(p));
    return ok;
  };
}

function climbableOrFluid(b: Bot) {
  const feet = b.entity.position.floored();
  const names = [b.blockAt(feet)?.name, b.blockAt(feet.offset(0, 1, 0))?.name];
  return (
    !!(b.entity as unknown as { isInWater?: boolean }).isInWater ||
    names.some(
      (name) =>
        name === "water" ||
        name === "lava" ||
        name === "ladder" ||
        name === "vine",
    )
  );
}

// Pathfinder derives its A* start node from the position it is given. While
// a jump or fall is in progress the floored Y is a block above the real
// support, so the search can imagine a one-block step onto a ledge that is
// actually a two-block climb from the ground. Replanning from that airborne
// state repeats the same impossible jump ("walk stuck ... ahead grass_block").
// Let physics land and shed horizontal momentum before asking for a path.
async function settleForPath(
  b: Bot,
  check: () => void,
  stop: (() => boolean) | undefined,
  urgent: boolean,
  timeoutMs: number,
  signal?: AbortSignal,
) {
  const speed = () => {
    const v = (
      b.entity as unknown as {
        velocity?: { x?: number; z?: number };
      }
    ).velocity;
    return v ? Math.hypot(v.x ?? 0, v.z ?? 0) : 0;
  };
  const settled = () =>
    climbableOrFluid(b) ||
    (b.entity.onGround !== false && (urgent || speed() < 0.08));
  if (settled() || timeoutMs <= 0) return;
  b.clearControlStates();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    check();
    if (stop?.()) throw Error("walk stopped");
    if (settled()) return;
    await delayOrAbort(25, signal);
  }
}

/** In the air with nothing to hold on to. */
export function airborne(b: Bot) {
  if (b.entity.onGround !== false) return false;
  const p = b.entity.position.floored();
  return ![p, p.offset(0, -1, 0)].some((q) => /^(water|lava|ladder|vine|scaffolding)$/.test(b.blockAt(q, false)?.name ?? ""));
}

/** Go most of a long way in legs. A single search over natural ground runs
 * out of time, and cannot see a goal beyond the loaded chunks at all. */
export async function walkLegs(b: Bot, goal: pf.goals.Goal, check: () => void) {
  const { x, z } = goal as unknown as { x?: number; z?: number };
  if (x === undefined || z === undefined) return;
  const left = () => Math.hypot(x - b.entity.position.x, z - b.entity.position.z);
  for (let leg = 0; leg < 16 && left() > 56; leg++) {
    const from = left(), p = b.entity.position.clone(), course = Math.atan2(z - p.z, x - p.x);
    let failure: unknown;
    for (const turn of [0, 0.6, -0.6, 1.2, -1.2]) {
      const at = new pf.goals.GoalNearXZ(p.x + Math.cos(course + turn) * 36, p.z + Math.sin(course + turn) * 36, 8);
      try {
        await walkGoal(b, at, check, { timeoutMs: 45000, searchMs: 5000 });
      } catch (error) {
        check();
        failure = error;
      }
      if (left() < from - 6) break;
    }
    if (left() >= from - 6) throw failure ?? Error("path noPath on a long way");
  }
}

export async function walkGoal(
  b: Bot,
  goal: pf.goals.Goal,
  check: () => void,
  opts: WalkOptions = {},
) {
  let deadline = Date.now() + (opts.timeoutMs ?? 30000);
  let attempts = 0;
  let replans = 0;
  let bad = badSteps.get(b);
  if (!bad) badSteps.set(b, bad = new BadSteps());
  const signal = combineSignals(opts.signal, opts.lease?.signal);
  let activeRoute:
    | { path: readonly pf.Move[]; from: number }
    | undefined;
  let invalidRoute: string | undefined;
  const onBlockUpdate = (oldBlock: unknown, newBlock: unknown) => {
    if (!activeRoute || invalidRoute) return;
    const next = newBlock as
      | { name?: string; position?: { x: number; y: number; z: number } }
      | null
      | undefined;
    const previous = oldBlock as
      | { name?: string; position?: { x: number; y: number; z: number } }
      | null
      | undefined;
    const position = next?.position ?? previous?.position;
    if (!position) return;
    const x = Math.floor(position.x);
    const y = Math.floor(position.y);
    const z = Math.floor(position.z);
    for (
      let index = activeRoute.from;
      index < activeRoute.path.length;
      index++
    ) {
      const node = activeRoute.path[index];
      const nx = Math.floor(node.x);
      const ny = Math.floor(node.y);
      const nz = Math.floor(node.z);
      // The path cell, headroom and support block all affect the step.
      if (x === nx && z === nz && (y === ny - 1 || y === ny || y === ny + 1)) {
        const name = next?.name ?? previous?.name;
        invalidRoute =
          `block update at ${x},${y},${z} invalidates node ${index}` +
          (isHazardousBlock(name) ? ` (${name})` : "");
        return;
      }
    }
  };
  const events = b as unknown as {
    on?: (event: string, listener: (...args: unknown[]) => void) => void;
    off?: (event: string, listener: (...args: unknown[]) => void) => void;
    removeListener?: (
      event: string,
      listener: (...args: unknown[]) => void,
    ) => void;
  };
  const listening = typeof events.on === "function";
  if (listening) events.on?.("blockUpdate", onBlockUpdate);
  const checkAbort = () => {
    if (signal?.aborted) throw abortError(signal);
    if (invalidRoute) throw new WalkReplan(invalidRoute);
  };
  const checkAll = () => {
    check();
    opts.check?.();
    opts.lease?.check();
    checkAbort();
  };
  try {
    const atGoal = () => {
      const p = b.entity.position.floored();
      if (goal.isEnd(p as unknown as pf.Move)) return true;
      const start = pathStartNode(b);
      return !start.equals(p) && goal.isEnd(start as unknown as pf.Move);
    };
    while (true) {
      checkAll();
      if (opts.stop?.()) throw Error("walk stopped");
      if (atGoal()) {
        return;
      }
      if (Date.now() > deadline) throw Error("path timeout");
      // Seen from the top of a jump, a ledge two blocks up looks like one step.
      for (let i = 0; i < 20 && airborne(b); i++) {
        await delayOrAbort(50, signal);
        checkAll();
      }
      if (opts.lease?.held) {
        b.clearControlStates();
        await raceAbort(opts.lease.checkpoint(), signal);
        checkAll();
      }
      activeRoute = undefined;
      invalidRoute = undefined;
      await settleForPath(
        b,
        checkAll,
        opts.stop,
        !!opts.urgent,
        Math.min(1200, Math.max(0, deadline - Date.now())),
        signal,
      );
      const finder = b.pathfinder;
      let movements = finder.movements;
      const avoiding = bad.any;
      if (opts.canStep || avoiding) {
        const allowed = (from: pf.Move, to: pf.Move) =>
          !bad.has(from, to) && (opts.canStep?.(from, to) ?? true);
        const original = movements;
        // Keep the original movements, including the guard's risk filtering,
        // untouched for other walks and for emergency retreats.
        movements = Object.create(original) as pf.Movements;
        if (original.allowEntityDetection) {
          movements.clearCollisionIndex = original.clearCollisionIndex.bind(original);
          movements.updateCollisionIndex = original.updateCollisionIndex.bind(original);
        }
        movements.getNeighbors = (from) =>
          original.getNeighbors(from).filter((to) => allowed(from, to));
      }
      let result: pf.PartiallyComputedPath | undefined;
      if (!opts.urgent && finder.getPathFromTo) {
        // getPathTo returns only the first time slice, which can even be
        // empty. Complete the search for ordinary farm and storage walks too.
        const origin = b.entity.position.clone();
        const until = Math.min(
          deadline,
          // The search gives way every tick, so a long one on natural ground
          // costs nothing but time; an impossible goal ends sooner by itself.
          Date.now() + (opts.searchMs ?? 4000),
        );
        let shifted = false;
        for (const step of finder.getPathFromTo(
          movements,
          origin,
          goal,
          {
            timeout: Math.max(1, until - Date.now()),
            tickTimeout: 30,
          },
        )) {
          result = step.result;
          if (result.status !== "partial") break;
          await delayOrAbort(1, signal);
          checkAll();
          if (opts.stop?.()) throw Error("walk stopped");
          if (Date.now() >= until) {
            if (avoiding) bad.clear();
            throw Error("path timeout");
          }
          if (b.entity.position.distanceTo(origin) > 0.4) {
            // Water currents or a shove moved the start while A* was slicing.
            // The computed prefix starts at a stale square; search again from
            // where the bot actually is instead of failing the whole walk.
            shifted = true;
            break;
          }
        }
        if (shifted) continue;
        if (!result) throw Error("path unavailable");
      } else {
        result = finder.getPathTo(movements, goal, opts.searchMs ?? 4000);
      }
      // A* returns a path to the *closest* node even for noPath. Following
      // that prefix can take us away from shelter without reaching the goal.
      if (result.status !== "success" || !result.path.length) {
        if (result.status === "success" && atGoal()) return;
        // A step that failed twice may still be the only way.
        if (avoiding) {
          bad.clear();
          continue;
        }
        throw Error("path " + result.status);
      }
      result.path = result.path.map((node) => passagePosition(b, node));
      if (opts.acceptPath && !opts.acceptPath(result.path)) throw Error("path rejected");
      activeRoute = { path: result.path, from: 0 };
      invalidRoute = undefined;
      let last: Cell = pathStartNode(b), aim = last;
      try {
        for (let i = 0; i < result.path.length; i++) {
          activeRoute.from = i;
          let node = result.path[i];
          last = i ? result.path[i - 1] : last;
          aim = node;
          // On validated flat paths, hold the sprint key through a straight
          // run instead of braking at every block. Corners keep exact nodes.
          if (opts.sprint && b.food >= 15) {
            const first = node;
            const next = result.path[i + 1];
            if (next && first.y === next.y) {
              const dx = next.x - first.x, dz = next.z - first.z;
              for (let steps = 0; steps < 5; steps++) {
                const candidate = result.path[i + 1];
                if (!candidate || candidate.y !== node.y ||
                    candidate.x - node.x !== dx || candidate.z - node.z !== dz) break;
                node = candidate;
                i++;
              }
            }
          }
          const pause = !opts.urgent && walkPauses.get(b)?.();
          if (pause && b.entity.onGround && !b.controlState.sneak) {
            checkAll();
            const start = Date.now();
            b.clearControlStates();
            await delayOrAbort(180, signal);
            checkAll();
            await raceAbort(pause(), signal);
            deadline += Date.now() - start;
            checkAll();
          }
          const corner = attempts ? aroundCorner(b, node) : undefined;
          const move = (p: Vec3) => ({ x: p.x, y: p.y, z: p.z, toBreak: [], toPlace: [] }) as unknown as pf.Move;
          if (corner && (!opts.canStep || opts.canStep(move(b.entity.position.floored()), move(corner.floored()))))
            await walkNode(b, corner, checkAll, deadline, opts.stop, false, node, {
              signal,
              lease: opts.lease,
            });
          await walkNode(
            b,
            node,
            checkAll,
            deadline,
            opts.stop,
            opts.sprint,
            result.path[i + 1],
            { signal, lease: opts.lease },
          );
          if (goal.isEnd(b.entity.position.floored() as unknown as pf.Move)) {
            activeRoute = undefined;
            return;
          }
        }
        activeRoute = undefined;
      } catch (error) {
        activeRoute = undefined;
        if (error instanceof WalkReplan) {
          if (++replans > 24) throw error;
          invalidRoute = undefined;
          opts.log?.("REPLAN", error.message, b.entity.position.toString());
          b.clearControlStates();
          await delayOrAbort(60, signal);
          continue;
        }
        const message = String(error);
        // Never retry an exception from the caller's safety/abort checks.
        if (!(error instanceof WalkStall) || Date.now() > deadline) throw error;
        bad.fail(last, aim);
        if (++attempts > 4) throw error;
        invalidRoute = undefined;
        opts.log?.("REPATH", message, b.entity.position.toString());
        b.clearControlStates();
        await delayOrAbort(160, signal);
        continue;
      }
      if (++attempts > 6)
        throw Error("movement stalled at " + b.entity.position);
      b.clearControlStates();
      await delayOrAbort(80, signal);
    }
  } finally {
    activeRoute = undefined;
    invalidRoute = undefined;
    if (listening) {
      if (typeof events.off === "function")
        events.off("blockUpdate", onBlockUpdate);
      else events.removeListener?.("blockUpdate", onBlockUpdate);
    }
    b.clearControlStates();
  }
}

// Walk to an exact point (used for doorway alignment). Momentum is damped by
// crouching near the target and by stopping to turn before each correction.
export async function alignTo(
  b: Bot,
  x: number,
  z: number,
  check: () => void,
  tolerance = 0.12,
  timeoutMs = 5000,
) {
  const deadline = Date.now() + timeoutMs;
  try {
    while (true) {
      check();
      if (Date.now() > deadline)
        throw Error("align timeout at " + b.entity.position);
      const p = b.entity.position;
      const dx = x - p.x;
      const dz = z - p.z;
      const distance = Math.hypot(dx, dz);
      if (distance <= tolerance) {
        // Coast to a stop and confirm we did not drift out of tolerance.
        b.clearControlStates();
        await delay(180);
        const settled = b.entity.position;
        if (Math.hypot(x - settled.x, z - settled.z) <= tolerance + 0.025)
          return;
        continue;
      }
      const yaw = Math.atan2(-dx, -dz);
      if (Math.abs(angleDiff(yaw, b.entity.yaw)) > 0.1) {
        b.clearControlStates();
        await delay(100);
        await b.look(yaw, 0, true);
        await delay(60);
        continue;
      }
      const fine = distance < 0.75;
      b.setControlState("sneak", fine);
      b.setControlState(
        "jump",
        !fine && !!(b.entity as unknown as { isInWater?: boolean }).isInWater,
      );
      b.setControlState("forward", true);
      await delay(fine ? 45 : 50);
      if (distance < 0.25) {
        // One short crouched pulse at a time near the target; let friction
        // settle before measuring again.
        b.clearControlStates();
        await delay(140);
      }
    }
  } finally {
    b.clearControlStates();
  }
}
