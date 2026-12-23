import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import type pf from "mineflayer-pathfinder";
import { setTimeout as delay } from "node:timers/promises";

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
) {
  let best = Number.POSITIVE_INFINITY;
  let bestAt = Date.now();
  const started = Date.now();
  while (true) {
    check();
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
    if (h <= 0.38 && Math.abs(dy) <= (ladder && dy > 0 ? 0.15 : 0.75)) return;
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
      await delay(50);
      continue;
    }
    const yaw = Math.atan2(-dx, -dz);
    if (Math.abs(angleDiff(yaw, b.entity.yaw)) > 0.12) {
      b.clearControlStates();
      await delay(100);
      await b.look(yaw, 0, true);
      await delay(60);
      best = Number.POSITIVE_INFINITY;
      bestAt = Date.now();
      continue;
    }
    if (h < best - 0.06) {
      best = h;
      bestAt = Date.now();
    }
    if (Date.now() - bestAt > 1400) {
      const ahead = p.offset(Math.sign(Math.round(dx)), 0, Math.sign(Math.round(dz))).floored();
      throw new WalkStall("walk stuck at " + p + " to " + [node.x, node.y, node.z].map((v) => Math.round(v * 100) / 100) +
        " ahead " + [0, 1, 2].map((y) => b.blockAt(ahead.offset(0, y, 0), false)?.name) + " above " + b.blockAt(p.floored().offset(0, 2, 0), false)?.name);
    }
    const inWater = (b.entity as unknown as { isInWater?: boolean }).isInWater;
    const water = !!inWater || feet?.name === "water";
    const jump = water || (inLadder && dy > 0.05) || (dy > 0.5 && b.entity.onGround);
    b.setControlState("sprint", sprint && h > 1.4 && !water && dy <= 0.5 && b.food >= 15);
    b.setControlState("jump", !!jump);
    b.setControlState("forward", true);
    await delay(50);
  }
}

/** A diagonal step past one solid block can catch on its corner, and the same
 * route is found again. Returns the free cell to go around through. */
export function aroundCorner(b: Bot, node: { x: number; y: number; z: number }) {
  const from = b.entity.position.floored(), x = Math.floor(node.x), z = Math.floor(node.z);
  if (Math.abs(x - from.x) !== 1 || Math.abs(z - from.z) !== 1) return;
  const solid = (p: Vec3, dy: number) => b.blockAt(p.offset(0, dy, 0))?.boundingBox !== "empty";
  const sides = [new Vec3(x, from.y, from.z), new Vec3(from.x, from.y, z)];
  const free = sides.filter((p) => !solid(p, 0) && !solid(p, 1) && solid(p, -1));
  return free.length === 1 ? free[0].offset(0.5, 0, 0.5) : undefined;
}

/** For walks over unknown country: no digging, no water or powder snow, and no
 * step beside a drop that would hurt. */
export function groundStep(b: Bot): NonNullable<WalkOptions["canStep"]> {
  const known = new Map<string, boolean>();
  const open = (p: Vec3) => b.blockAt(p, false)?.boundingBox === "empty";
  const safe = (p: Vec3) => {
    for (const q of [p, p.offset(0, -1, 0)])
      if (/^(water|lava|powder_snow|magma_block|cactus|sweet_berry_bush|.*fire)$/.test(b.blockAt(q, false)?.name ?? "water")) return false;
    return [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([x, z]) =>
      ![0, -1, -2, -3, -4].every((y) => open(p.offset(x, y, z))));
  };
  return (_from, to) => {
    if (to.toBreak.length || to.toPlace.length || to.parkour) return false;
    const p = new Vec3(Math.floor(to.x), Math.ceil(to.y), Math.floor(to.z)), key = String(p);
    let ok = known.get(key);
    if (ok === undefined) known.set(key, ok = safe(p));
    return ok;
  };
}

export async function walkGoal(
  b: Bot,
  goal: pf.goals.Goal,
  check: () => void,
  opts: WalkOptions = {},
) {
  let deadline = Date.now() + (opts.timeoutMs ?? 30000);
  let attempts = 0;
  try {
    const atGoal = () => {
      const p = b.entity.position.floored();
      if (goal.isEnd(p as unknown as pf.Move)) return true;
      const start = pathStartNode(b);
      return !start.equals(p) && goal.isEnd(start as unknown as pf.Move);
    };
    while (true) {
      check();
      if (opts.stop?.()) throw Error("walk stopped");
      if (atGoal()) {
        return;
      }
      if (Date.now() > deadline) throw Error("path timeout");
      const finder = b.pathfinder;
      let movements = finder.movements;
      if (opts.canStep) {
        const allowed = opts.canStep;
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
          Date.now() + (opts.searchMs ?? 900),
        );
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
          await delay(1);
          check();
          if (opts.stop?.()) throw Error("walk stopped");
          if (Date.now() >= until) throw Error("path timeout");
          if (b.entity.position.distanceTo(origin) > 0.4)
            throw Error("path origin changed");
        }
        if (!result) throw Error("path unavailable");
      } else {
        result = finder.getPathTo(movements, goal, opts.searchMs ?? 900);
      }
      // A* returns a path to the *closest* node even for noPath. Following
      // that prefix can take us away from shelter without reaching the goal.
      if (result.status !== "success" || !result.path.length) {
        if (result.status === "success" && atGoal()) return;
        throw Error("path " + result.status);
      }
      result.path = result.path.map((node) => passagePosition(b, node));
      if (opts.acceptPath && !opts.acceptPath(result.path)) throw Error("path rejected");
      try {
        for (let i = 0; i < result.path.length; i++) {
          let node = result.path[i];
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
            check();
            const start = Date.now();
            b.clearControlStates();
            await delay(180);
            check();
            await pause();
            deadline += Date.now() - start;
            check();
          }
          const corner = attempts ? aroundCorner(b, node) : undefined;
          const move = (p: Vec3) => ({ x: p.x, y: p.y, z: p.z, toBreak: [], toPlace: [] }) as unknown as pf.Move;
          if (corner && (!opts.canStep || opts.canStep(move(b.entity.position.floored()), move(corner.floored()))))
            await walkNode(b, corner, check, deadline, opts.stop);
          await walkNode(b, node, check, deadline, opts.stop, opts.sprint);
          if (goal.isEnd(b.entity.position.floored() as unknown as pf.Move)) {
            return;
          }
        }
      } catch (error) {
        const message = String(error);
        // Never retry an exception from the caller's safety/abort checks.
        if (!(error instanceof WalkStall) || Date.now() > deadline) throw error;
        if (++attempts > 4) throw error;
        opts.log?.("REPATH", message, b.entity.position.toString());
        b.clearControlStates();
        await delay(160);
        continue;
      }
      if (++attempts > 6)
        throw Error("movement stalled at " + b.entity.position);
      b.clearControlStates();
      await delay(80);
    }
  } finally {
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
