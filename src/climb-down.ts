import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { air } from "./world.ts";
import { grown, natural } from "./house-ground.ts";
import { soil } from "./land.ts";
import { walkGoal } from "./walk.ts";

/** A leaf-only descent must have a known natural landing for every drop,
 * including the last one onto ground. Never dig an unsupported canopy. */
export function leafDescent(b: Bot, start: Vec3, allowed: (p: Vec3) => boolean, maxDrop: number) {
  const cuts: Vec3[] = [];
  let at = start;
  for (let i=0; i<40 && grown(b,at) && allowed(at); i++) {
    cuts.push(at);
    let landing: NonNullable<ReturnType<Bot["blockAt"]>> | undefined;
    for (let depth=1; depth<=maxDrop; depth++) {
      const block = b.blockAt(at.offset(0,-depth,0),false);
      if (!block || /water|lava|fire|magma|cactus|powder_snow|berry_bush/.test(block.name)) return;
      if (block.boundingBox === "block") { landing = block; break; }
      if (block.boundingBox !== "empty" && block.name !== "vine") return;
    }
    if (!landing || !allowed(landing.position.offset(0,1,0))) return;
    if (natural.test(landing.name)) return cuts;
    at = landing.position;
  }
}

const pocketDirs: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** A fresh natural spawn can land on ground inside a leaf pocket with no
 * standable adjacent cell. Plan the fewest natural-leaf cuts that open one
 * same-level exit without touching placed leaves, logs or terrain. */
export function leafPocketPlan(
  b: Bot,
  feet: Vec3,
  allowed: (p: Vec3) => boolean,
) {
  const open = (p: Vec3) => {
    const block = b.blockAt(p, false);
    return !!block && block.boundingBox === "empty";
  };
  const solid = (p: Vec3) => {
    const block = b.blockAt(p, false);
    return (
      !!block &&
      block.boundingBox === "block" &&
      !/^(water|lava|fire|magma_block|cactus|powder_snow|sweet_berry_bush)$/.test(
        block.name,
      )
    );
  };
  const enterable = (at: Vec3) =>
    allowed(at) && solid(at.offset(0, -1, 0)) &&
    open(at) && open(at.offset(0, 1, 0));
  let best: { cuts: Vec3[]; dir: Vec3 } | undefined;
  for (const [dx, dz] of pocketDirs) {
    const at = feet.offset(dx, 0, dz);
    if (enterable(at)) return { cuts: [], dir: new Vec3(dx, 0, dz) };
    if (!allowed(at) || !allowed(at.offset(0, 1, 0)) || !solid(at.offset(0, -1, 0)))
      continue;
    const cuts: Vec3[] = [];
    let blocked = false;
    for (const cell of [at.offset(0, 1, 0), at]) {
      const block = b.blockAt(cell, false);
      if (!block) {
        blocked = true;
        break;
      }
      if (block.boundingBox === "empty") continue;
      if (!grown(b, cell)) {
        blocked = true;
        break;
      }
      cuts.push(cell);
    }
    if (!blocked && cuts.length &&
        (!best || cuts.length < best.cuts.length))
      best = { cuts, dir: new Vec3(dx, 0, dz) };
  }
  return best;
}

/** Open a natural-leaf pocket around the feet, bounded and guarded. */
export async function clearLeafPocket(
  b: Bot,
  ready: () => boolean,
  allowed: (p: Vec3) => boolean,
  maxCuts = 8,
) {
  let cuts = 0;
  const check = () => {
    if (!ready() || b.health <= 0) throw Error("leaf escape stopped");
  };
  while (cuts < maxCuts) {
    check();
    const plan = leafPocketPlan(b, b.entity.position.floored(), allowed);
    if (!plan?.cuts.length) return cuts;
    // Dig the head cell first so the feet cell stays reachable.
    for (const at of plan.cuts) {
      check();
      if (!grown(b, at) || !allowed(at)) throw Error("leaf escape changed");
      const block = b.blockAt(at, false);
      if (!block) throw Error("leaf escape unloaded");
      await b.dig(block, true);
      for (let n = 0; n < 20 && grown(b, at); n++) {
        await delay(50);
        check();
      }
      if (grown(b, at)) throw Error("leaf escape unconfirmed");
      console.log("LEAF_ESCAPE", at.toString());
      cuts++;
    }
  }
  return cuts;
}

/** A player may appear in a treetop. Prefer a verified sequence of small
 * drops through natural leaves or a reachable, naturally rooted trunk. */
export async function climbDown(b: Bot, ready: () => boolean, allowed: (p: Vec3) => boolean) {
  const under = () => b.blockAt(b.entity.position.offset(0, -0.5, 0), false);
  const knownTrunks = new Set<string>();
  const rootedLog = (p: Vec3) => {
    const key = p.x+","+p.z;
    if (knownTrunks.has(key)) return true;
    const name=b.blockAt(p,false)?.name;
    if (!name?.endsWith("_log")) return false;
    let below=p.offset(0,-1,0);
    for (let i=0;i<32 && b.blockAt(below,false)?.name===name;i++) below=below.offset(0,-1,0);
    if (!soil.test(b.blockAt(below,false)?.name??"")) return false;
    // The top of a naturally grown trunk has natural leaves around it.
    for (let y=0;y<=4;y++) for (const [x,z] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      if (grown(b,p.offset(x,y,z))) {
        knownTrunks.add(key);
        return true;
      }
    }
    return false;
  };
  const inTree = () => {
    const block = under();
    return !!block && (grown(b, block.position) || (/_log$/.test(block.name) && rootedLog(block.position)));
  };
  if (!inTree()) return false;
  const check = () => { if (!ready()) throw Error("climb down stopped"); };
  const descendLeaves = async (maxDrop: number) => {
    const block=under();
    if (!block) return false;
    const plan = leafDescent(b,block.position,allowed,maxDrop);
    if (!plan?.length) return false;
    for (const at of plan) {
      check();
      const block=under();
      if (!block || !block.position.equals(at) || !grown(b,at) || !allowed(at) || b.health<14)
        throw Error("canopy descent changed");
      const before = b.entity.position.y;
      await b.dig(block,true);
      for (let n=0;n<30 && (b.entity.position.y>=before || !b.entity.onGround);n++) {
        await delay(100);
        check();
      }
      if (!b.entity.onGround || b.entity.position.y>=before)
        throw Error("canopy landing unconfirmed");
    }
    console.log("CLIMBED_DOWN",b.entity.position.floored().toString(),under()?.name);
    return !inTree();
  };
  if (await descendLeaves(3)) return true;
  const logs = b.findBlocks({
    matching: Object.values(b.registry.blocksByName).filter((x) => /_log$/.test(x.name)).map((x) => x.id),
    maxDistance: 16, count: 200,
  });
  // The top log of each trunk, and the first free cell above it.
  const tops = logs.filter((p) => !logs.some((q) => q.x === p.x && q.z === p.z && q.y > p.y) && rootedLog(p));
  const stands = tops.flatMap((p) => {
    for (let y = 1; y <= 4; y++) {
      const at = p.offset(0, y, 0), name = b.blockAt(at, false)?.name;
      if (air(name) && air(b.blockAt(at.offset(0, 1, 0), false)?.name) && allowed(at)) return [at];
      if (!grown(b, at)) return [];
    }
    return [];
  });
  if (stands.length) {
    try {
      await walkGoal(b, new pf.goals.GoalCompositeAny(stands.map((p) => new pf.goals.GoalBlock(p.x, p.y, p.z))), check, {
        timeoutMs: 20000, searchMs: 5000,
        acceptPath: (path) => path.every((m) => !m.toBreak.length && !m.toPlace.length),
      });
    } catch (error) {
      check();
      if (!/path |walk stuck|walk stalled/.test(String(error))) throw error;
      // Separate treetops may have no route between them. A short fall onto
      // a known leaf/ground block is preferable to an unbounded retry here.
      if (!inTree() || b.health>=18 && await descendLeaves(5)) return true;
      throw Error("no safe route down from the canopy");
    }
  } else return b.health>=18 && await descendLeaves(5);
  for (let i = 0; i < 40 && inTree(); i++) {
    check();
    const block = under()!, before = b.entity.position.y;
    if (!allowed(block.position)) throw Error("canopy outside authorized land");
    // With nothing below, stepping off is safer decided by the pathfinder.
    const drop = [1, 2, 3].some((d) => b.blockAt(block.position.offset(0, -d, 0), false)?.boundingBox === "block");
    if (!drop || /^(water|lava)$/.test(b.blockAt(block.position.offset(0, -1, 0), false)?.name ?? "")) break;
    await b.dig(block, true);
    for (let n = 0; n < 15 && (b.entity.position.y >= before || !b.entity.onGround); n++) await delay(100);
  }
  console.log("CLIMBED_DOWN", b.entity.position.floored().toString(), under()?.name);
  return true;
}
