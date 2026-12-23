import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import { air } from "./world.ts";
import { grown } from "./house-ground.ts";
import { walkGoal } from "./walk.ts";

/** A player may appear in a treetop, where every path ends. Walk over the
 * leaves to the trunk and dig straight down through it: each block taken
 * lowers the player by one, so there is never a fall. */
export async function climbDown(b: Bot, ready: () => boolean) {
  const under = () => b.blockAt(b.entity.position.offset(0, -0.5, 0), false);
  const inTree = () => {
    const block = under();
    return !!block && (grown(b, block.position) || /_log$/.test(block.name));
  };
  if (!inTree()) return false;
  const check = () => { if (!ready()) throw Error("climb down stopped"); };
  const logs = b.findBlocks({
    matching: Object.values(b.registry.blocksByName).filter((x) => /_log$/.test(x.name)).map((x) => x.id),
    maxDistance: 16, count: 200,
  });
  // The top log of each trunk, and the first free cell above it.
  const tops = logs.filter((p) => !logs.some((q) => q.x === p.x && q.z === p.z && q.y > p.y));
  const stands = tops.flatMap((p) => {
    for (let y = 1; y <= 4; y++) {
      const at = p.offset(0, y, 0), name = b.blockAt(at, false)?.name;
      if (air(name) && air(b.blockAt(at.offset(0, 1, 0), false)?.name)) return [at];
      if (!grown(b, at)) return [];
    }
    return [];
  });
  if (!stands.length) return false;
  await walkGoal(b, new pf.goals.GoalCompositeAny(stands.map((p) => new pf.goals.GoalBlock(p.x, p.y, p.z))), check, {
    timeoutMs: 20000, searchMs: 5000,
    acceptPath: (path) => path.every((m) => !m.toBreak.length && !m.toPlace.length),
  });
  for (let i = 0; i < 40 && inTree(); i++) {
    check();
    const block = under()!, before = b.entity.position.y;
    // With nothing below, stepping off is safer decided by the pathfinder.
    const drop = [1, 2, 3].some((d) => b.blockAt(block.position.offset(0, -d, 0), false)?.boundingBox === "block");
    if (!drop || /^(water|lava)$/.test(b.blockAt(block.position.offset(0, -1, 0), false)?.name ?? "")) break;
    await b.dig(block, true);
    for (let n = 0; n < 15 && (b.entity.position.y >= before || !b.entity.onGround); n++) await delay(100);
  }
  console.log("CLIMBED_DOWN", b.entity.position.floored().toString(), under()?.name);
  return true;
}
