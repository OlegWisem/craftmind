import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import type { Movements } from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { setTimeout as delay } from "node:timers/promises";
import type { Prove } from "./survey.ts";

const harmful = ["water", "lava", "fire", "magma_block", "powder_snow"];
const around = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];
const steps = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

// Asks the path generator whether a route exists. Nothing moves, digs or
// places, and the bot's own movement settings are not touched.
export function pathProver(b: Bot): Prove {
  const Type = b.pathfinder.movements.constructor as typeof Movements;
  let unloaded = false;
  const movements = () => {
    const m = new Type(b);
    m.canDig = false;
    m.allow1by1towers = false;
    m.allowParkour = false;
    m.canOpenDoors = false;
    m.allowEntityDetection = false;
    m.scafoldingBlocks = [];
    m.maxDropDown = 3;
    m.infiniteLiquidDropdownDistance = false;
    for (const name of ["water", "lava"])
      m.blocksToAvoid.add(b.registry.blocksByName[name].id);
    const raw = m as any;
    const get = raw.getBlock.bind(m);
    raw.getBlock = (p: any, x: number, y: number, z: number) => {
      if (p && !b.blockAt(new Vec3(p.x + x, p.y + y, p.z + z), false))
        unloaded = true;
      return get(p, x, y, z);
    };
    return m;
  };
  const forward = movements(),
    back = movements() as any;
  // Searching back from a target has to climb what a walk there drops down.
  const neighbors = back.getNeighbors.bind(back);
  back.getNeighbors = (n: any) => {
    const found = neighbors(n);
    for (const [x, z] of steps)
      if (
        back.getBlock(n, x, 1, z).physical &&
        back.getBlock(n, x, 2, z).safe &&
        back.getBlock(n, x, 3, z).safe
      ) {
        const to = { x: n.x + x, y: n.y + 2, z: n.z + z };
        found.push({ ...to, hash: to.x + "," + to.y + "," + to.z, remainingBlocks: 0, cost: 2, toBreak: [], toPlace: [] });
      }
    return found;
  };

  const passable = (p: Vec3) => {
    const block = b.blockAt(p, false);
    return block?.boundingBox === "empty" && !harmful.includes(block.name);
  };
  // Cells from which a block can be worked on.
  const standing = (target: Vec3) =>
    around.flatMap(([x, z]) =>
      [1, 0, -1, -2]
        .map((y) => target.offset(x, y, z))
        .filter(
          (p) =>
            b.blockAt(p.offset(0, -1, 0), false)?.boundingBox === "block" &&
            passable(p) &&
            passable(p.offset(0, 1, 0)),
        ),
    );

  async function search(
    m: Movements,
    from: Vec3,
    goal: pf.goals.Goal,
    until: number,
  ) {
    unloaded = false;
    const timeout = Math.max(1, until - Date.now());
    for (const { result } of b.pathfinder.getPathFromTo(m, from, goal, {
      timeout,
      tickTimeout: 30,
      optimizePath: false,
    })) {
      if ((result.status as string) !== "partial") return result.status;
      // Yield so that health and chat events still run.
      await delay(1);
    }
    return "timeout";
  }

  return async (target, kind, timeoutMs) => {
    const until = Date.now() + timeoutMs;
    const cells = kind === "site" ? [target] : standing(target);
    if (!cells.length) return "unknown";
    const here = b.entity.position.floored();
    // Flood back from the target first: a closed pocket is exhausted at once,
    // while a search towards it would only run out of time.
    let closed = true;
    for (const cell of cells) {
      const status = await search(
        back,
        cell.offset(0.5, 0, 0.5),
        new pf.goals.GoalNear(here.x, here.y, here.z, 1),
        Math.min(until, Date.now() + 300),
      );
      if (status !== "noPath" || unloaded) {
        closed = false;
        break;
      }
    }
    if (closed) return false;
    const status = await search(
      forward,
      b.entity.position,
      new pf.goals.GoalCompositeAny(
        cells.map((c) => new pf.goals.GoalBlock(c.x, c.y, c.z)),
      ),
      until,
    );
    if (status === "success") return true;
    return status === "noPath" && !unloaded ? false : "unknown";
  };
}
