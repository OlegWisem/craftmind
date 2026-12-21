import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { setTimeout as delay } from "node:timers/promises";
import type { Skills } from "./skills.ts";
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
  const q = drop.floored();
  // A low ceiling can rule out standing on the drop itself. Include nearby
  // feet positions on the same level or one below, within pickup range.
  for (const dy of [0, -1])
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++) {
        const feet = q.offset(dx, dy, dz);
        if (
          !feet.equals(from) &&
          feet.distanceTo(from) <= 3.5 &&
          Math.abs(feet.x + 0.5 - drop.x) <= 1.15 &&
          Math.abs(feet.z + 0.5 - drop.z) <= 1.15 &&
          safe(feet)
        )
          candidates.push(feet);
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

export async function collectOre(
  s: Skills,
  ore: Vec3,
  loot: string,
  before: number,
  safe: Safe,
) {
  const b = s.b;
  const gained = () => s.count(loot) > before;
  const matches = (e: Entity) => {
    if (e.name !== "item" || e.getDroppedItem()?.name !== loot) return false;
    const d = e.position.minus(ore.offset(0.5, 0.5, 0.5));
    return Math.hypot(d.x, d.z) < 1.65 && d.y >= -3.5 && d.y <= 1;
  };
  // Allow drops to settle and the normal pickup delay to elapse.
  let seen: Entity | undefined;
  for (let i = 0; i < 14 && !gained(); i++) {
    await delay(100);
    s.check();
    if (i < 4 || gained()) continue;
    const drop = b.nearestEntity(matches);
    if (!drop) continue;
    seen = drop;
    const targets = pickupStands(
      b.entity.position.floored(),
      drop.position,
      safe,
    );
    if (!targets.length) continue;
    try {
      await walkGoal(
        b,
        new pf.goals.GoalCompositeAny(
          targets.map((p) => new pf.goals.GoalBlock(...xyz(p))),
        ),
        () => s.check(),
        {
          timeoutMs: 3500,
          stop: () => gained() || !drop.isValid || !matches(drop),
          ...orePath(b, targets, safe, 5),
        },
      );
    } catch (error) {
      s.check();
      if (!gained() && drop.isValid)
        console.log("DROP_SKIP", loot, String(error));
    }
    for (let j = 0; j < 6 && !gained(); j++) {
      await delay(100);
      s.check();
    }
    break;
  }
  if (!gained() && seen?.isValid) pending.set(seen, loot);
  return s.count(loot) - before;
}
