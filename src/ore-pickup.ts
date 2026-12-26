import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { setTimeout as delay } from "node:timers/promises";
import {
  runControlAction,
  supervisorForBot,
  withControlLease,
  type Skills,
} from "./skills.ts";
import type { ControlSupervisor } from "./supervisor.ts";
import { xyz } from "./world.ts";
import { safeApproach } from "./cave-survey.ts";
import { walkGoal, type WalkOptions } from "./walk.ts";

type Safe = (point: Vec3) => boolean;
const cell = (node: pf.Move) => new Vec3(node.x, node.y, node.z).floored();

export function orePath(
  b: Bot,
  targets: Vec3[],
  safe: Safe,
  maxSteps = 40,
): Pick<WalkOptions, "canStep" | "acceptPath"> {
  // Terrain scans check up to 125 surrounding blocks. Cache these only for
  // pruning one search and re-read the world when validating the actual path.
  const allowed = new Map<string, boolean>();
  return {
    canStep(from, to) {
      if (
        Math.abs(to.y - from.y) > 1 ||
        Math.abs(to.x - from.x) > 1 ||
        Math.abs(to.z - from.z) > 1 ||
        to.toBreak.length ||
        to.toPlace.length
      )
        return false;
      const p = cell(to),
        key = String(p);
      if (!allowed.has(key)) allowed.set(key, safe(p));
      return allowed.get(key)!;
    },
    acceptPath(path) {
      if (
        !path.length ||
        path.length > maxSteps ||
        path.some((v) => v.toBreak.length || v.toPlace.length)
      )
        return false;
      const steps = path.map(cell);
      const end = targets.find((q) => q.equals(steps.at(-1)!));
      return (
        !!end && safeApproach(b.entity.position.floored(), end, steps, safe)
      );
    },
  };
}

export function pickupStands(from: Vec3, drop: Vec3, safe: Safe) {
  const candidates: Vec3[] = [];
  const seen = new Set<string>();
  const q = drop.floored();
  // A low ceiling can rule out standing on the drop itself. Include nearby
  // feet positions on the same level, one below or one above (a drop in a
  // shallow hole), within pickup reach and inside the caller's safe bounds.
  for (const dy of [0, -1, 1])
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) {
        const feet = q.offset(dx, dy, dz);
        const key = feet.toString();
        if (seen.has(key)) continue;
        if (
          !feet.equals(from) &&
          feet.distanceTo(from) <= 3.5 &&
          Math.abs(feet.x + 0.5 - drop.x) <= 1.4 &&
          Math.abs(feet.z + 0.5 - drop.z) <= 1.4 &&
          Math.abs(feet.y + 0.5 - drop.y) <= 1.8 &&
          feet.offset(0.5, 0.5, 0.5).distanceTo(drop) <= 2.8 &&
          safe(feet)
        ) {
          seen.add(key);
          candidates.push(feet);
        }
      }
  return candidates;
}

type Entity = Bot["entity"];
const pending = new WeakMap<Entity, string>();

// A delayed collection packet identifies the item entity even when some
// other mining or smelting operation has since changed the inventory.
export function observeLatePickups(b: Bot, report: (item: string) => void) {
  const onCollect = (collector: Entity, drop: Entity) => {
    const item = pending.get(drop);
    if (!item) return;
    pending.delete(drop);
    if (collector === b.entity) report(item);
  };
  b.on("playerCollect", onCollect);
  return () => b.off("playerCollect", onCollect);
}

// Drops can fall below the ore, drift in flowing water, or be knocked a
// little away. Match a bounded neighbourhood of both the ore and the current
// player instead of only a tight radius around the original block.
export function matchesLootDrop(
  e: Entity | undefined,
  loot: string,
  ore: Vec3,
  from?: Vec3,
) {
  if (!e || e.isValid === false || e.name !== "item") return false;
  if (e.getDroppedItem()?.name !== loot) return false;
  const center = ore.offset(0.5, 0.5, 0.5);
  const d = e.position.minus(center);
  const nearOre =
    Math.hypot(d.x, d.z) <= 3.5 && d.y >= -4.5 && d.y <= 2;
  const nearPlayer = !!from && e.position.distanceTo(from) <= 4;
  return nearOre || nearPlayer;
}

export async function collectOre(
  s: Skills,
  ore: Vec3,
  loot: string,
  before: number,
  safe: Safe,
  supervisor?: ControlSupervisor,
) {
  const b = s.b;
  return await withControlLease(
    b,
    supervisor ?? s.supervisor ?? supervisorForBot(b),
    async (lease) => {
      const gained = () => s.count(loot) > before;
      const matches = (e: Entity) =>
        matchesLootDrop(e, loot, ore, b.entity.position);
      // Allow drops to settle and the normal pickup delay to elapse.
      let seen: Entity | undefined;
      let walks = 0;
      for (let i = 0; i < 14 && !gained(); i++) {
        await runControlAction(b, () => delay(100));
        s.check();
        lease?.check();
        if (i < 4 || gained()) continue;
        // Keep tracking the same entity if it drifts while falling or in water.
        const tracked = (e: Entity) =>
          matches(e) ||
          (!!seen &&
            e === seen &&
            e.isValid !== false &&
            e.getDroppedItem()?.name === loot &&
            e.position.distanceTo(b.entity.position) <= 6);
        const drop = b.nearestEntity(tracked);
        if (!drop) continue;
        seen = drop;
        if (walks >= 3) continue;
        const targets = pickupStands(
          b.entity.position.floored(),
          drop.position,
          safe,
        );
        if (!targets.length) continue;
        walks++;
        try {
          const goals = targets.map((p) => new pf.goals.GoalBlock(...xyz(p)));
          await walkGoal(
            b,
            goals.length === 1
              ? goals[0]
              : new pf.goals.GoalCompositeAny(goals),
            () => {
              s.check();
              lease?.check();
            },
            {
              timeoutMs: 3500,
              stop: () => gained() || drop.isValid === false || !tracked(drop),
              lease,
              signal: lease?.signal,
              ...orePath(b, targets, safe, 5),
            },
          );
        } catch (error) {
          s.check();
          lease?.check();
          if (!gained() && drop.isValid !== false)
            console.log("DROP_SKIP", loot, String(error));
        }
        for (let j = 0; j < 6 && !gained(); j++) {
          await runControlAction(b, () => delay(100));
          s.check();
          lease?.check();
        }
      }
      if (!gained() && seen && seen.isValid !== false)
        pending.set(seen, loot);
      return s.count(loot) - before;
    },
    { category: "move", label: "collect-ore" },
  );
}
