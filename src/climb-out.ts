import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import { setTimeout as delay } from "node:timers/promises";
import { Vec3 } from "vec3";
import { pathStartNode, walkGoal } from "./walk.ts";

type Node = { x: number; y: number; z: number };

/** The few cells every walk from here ends in, or nothing on open ground. */
export function pocket(start: Node, neighbors: (from: Node) => Node[], limit = 60) {
  const key = (p: Node) => [p.x, p.y, p.z].join();
  const seen = new Map([[key(start), start]]), queue = [start];
  for (let next = queue.pop(); next; next = queue.pop())
    for (const to of neighbors(next)) {
      if (seen.has(key(to))) continue;
      if (seen.size >= limit) return;
      seen.set(key(to), to);
      queue.push(to);
    }
  return [...seen.values()];
}

/** The cell beside the wall where the fewest blocks underfoot bring the rim
 * within one jump. */
export function pitExit(cells: Node[], solid: (p: Vec3) => boolean, clear: (p: Vec3) => boolean) {
  for (let raise = 1; raise <= 8; raise++)
    for (const { x, y, z } of cells) {
      const at = new Vec3(x, y, z);
      if (!solid(at.offset(0, -1, 0)) || !Array.from({ length: raise + 3 }, (_, i) => i).every((i) => clear(at.offset(0, i, 0)))) continue;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]])
        if (solid(at.offset(dx, raise, dz)) && clear(at.offset(dx, raise + 1, dz)) && clear(at.offset(dx, raise + 2, dz)))
          return { at, raise };
    }
}

/** Get out of a hole two or more blocks deep on dirt from the inventory. */
export async function climbOut(b: Bot, check: () => void, can: (p: Vec3) => boolean) {
  const moves = b.pathfinder.movements, start = pathStartNode(b);
  const cells = pocket({ x: start.x, y: start.y, z: start.z, remainingBlocks: 0 } as Node,
    (from) => moves.getNeighbors(from as pf.Move) as unknown as Node[]);
  if (!cells) return false;
  const block = (p: Vec3) => b.blockAt(p, false);
  const clear = (p: Vec3) => /^(air|cave_air|short_grass|tall_grass|fern|leaf_litter)$/.test(block(p)?.name ?? "");
  const exit = pitExit(cells.filter((p) => can(new Vec3(p.x, p.y, p.z))), (p) => block(p)?.boundingBox === "block", clear);
  const scaffold = (name: string) =>
    name === "dirt" || name === "cobblestone" || name === "stone" ||
    name === "cobbled_deepslate" || name === "deepslate" || name === "sand" ||
    name === "red_sand" || name === "gravel" || name === "andesite" ||
    name === "diorite" || name === "granite" || name === "tuff" ||
    name === "netherrack" || /_(?:planks|log|wood)$/.test(name);
  const dirt = () => b.inventory.items().find((i) => scaffold(i.name));
  const held = b.inventory.items().reduce((n, i) => n + (scaffold(i.name) ? i.count : 0), 0);
  if (!exit || held < exit.raise) return false;
  await walkGoal(b, new pf.goals.GoalBlock(exit.at.x, exit.at.y, exit.at.z), check, { timeoutMs: 15000 });
  let placedName = "";
  for (let i = 0; i < exit.raise; i++) {
    const feet = exit.at.offset(0, i, 0), below = block(feet.offset(0, -1, 0)), item = dirt();
    if (!below || !item) return false;
    placedName = item.name;
    await b.equip(item, "hand");
    b.clearControlStates();
    await b.look(b.entity.yaw, -Math.PI / 2, true);
    await delay(150);
    check();
    try {
      b.setControlState("jump", true);
      for (const until = Date.now() + 1000; b.entity.position.y < feet.y + 1.05 && Date.now() < until;) await delay(10);
      check();
      if (b.entity.position.y < feet.y + 1) return false;
      await b.placeBlock(below, new Vec3(0, 1, 0)).catch(() => {});
    } finally {
      b.setControlState("jump", false);
    }
    await delay(600);
    check();
    if (block(feet)?.name !== placedName) return false;
  }
  console.log("PIT_OUT", exit.at.toArray(), exit.raise);
  return true;
}
