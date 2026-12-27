import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { air } from "./world.ts";
import { grown, natural } from "./house-ground.ts";
import { builtNear, soil } from "./land.ts";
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

type PocketPlan = { cuts: Vec3[]; dir: Vec3; exit: Vec3 };
type PocketBlock = NonNullable<ReturnType<Bot["blockAt"]>>;
const pocketHazard = /^(water|lava|flowing_water|flowing_lava|fire|soul_fire|magma_block|cactus|powder_snow|sweet_berry_bush|bubble_column)$/;
const pocketAir = (block: PocketBlock) =>
  block.boundingBox === "empty" && !pocketHazard.test(block.name);

function pocketCuttable(b: Bot, block: PocketBlock): boolean {
  const at = block.position;
  if (grown(b, at)) return true;
  if (!/_log$/.test(block.name)) return false;

  // Logs lack leaves' persistent flag. Require a rooted trunk and grown
  // crown, and reject signs of construction in the surrounding column.
  const read = (p: Vec3) => b.blockAt(p, false)?.name;
  let root = at;
  while (at.y - root.y < 24 && read(root.offset(0, -1, 0)) === block.name)
    root = root.offset(0, -1, 0);
  if (!soil.test(read(root.offset(0, -1, 0)) ?? "")) return false;
  let top = at;
  while (top.y - root.y < 24 && read(top.offset(0, 1, 0)) === block.name)
    top = top.offset(0, 1, 0);
  const height = top.y - root.y;
  if (height < 2 || builtNear(read, root, height)) return false;
  for (let dy = -2; dy <= 2; dy++) {
    if (grown(b, top.offset(0, dy, 0))) return true;
    for (const [dx, dz] of pocketDirs)
      if (grown(b, top.offset(dx, dy, dz))) return true;
  }
  return false;
}

/** A fresh natural spawn can land on ground inside a leaf pocket with no
 * standable exit. Search local ground (including one-block terrain steps)
 * for the cheapest path through natural foliage/logs to an open cell, without
 * touching placed leaves, constructed blocks or water. */
export function leafPocketPlan(
  b: Bot,
  feet: Vec3,
  allowed: (p: Vec3) => boolean,
): PocketPlan | undefined {
  const solid = (p: Vec3) => {
    const block = b.blockAt(p, false);
    return (
      !!block &&
      block.boundingBox === "block" &&
      !pocketHazard.test(block.name)
    );
  };
  const checked = new Map<string, { ok: boolean; cut: boolean }>();
  const inspectCell = (p: Vec3): { ok: boolean; cut: boolean } => {
    const block = b.blockAt(p, false);
    if (!block) return { ok: false, cut: false };
    if (pocketAir(block)) return { ok: true, cut: false };
    if (allowed(p) && pocketCuttable(b, block))
      return { ok: true, cut: true };
    return { ok: false, cut: false };
  };
  const clearCell = (p: Vec3) => {
    const key = p.toString();
    const known = checked.get(key);
    if (known) return known;
    const cell = inspectCell(p);
    checked.set(key, cell);
    return cell;
  };
  // A standing cell has two clear body blocks and solid ground below.
  const standable = (p: Vec3) => {
    const f = clearCell(p);
    const h = clearCell(p.offset(0, 1, 0));
    return f.ok && h.ok && !f.cut && !h.cut && solid(p.offset(0, -1, 0));
  };
  const openNeighbors = (p: Vec3) =>
    pocketDirs.filter(([dx, dz]) => standable(p.offset(dx, 0, dz))).length;
  type Node = { at: Vec3; cuts: Vec3[]; steps: number; prev?: Node };
  // Pathfinder checks both cells of the destination column while stepping
  // into it, before gravity drops the body. For a one-block drop that also
  // means the source head level above the landing column must be clear.
  const enter = (from: Vec3, to: Vec3) => {
    const cells = from.y < to.y
      ? [from.offset(0, 2, 0), to.offset(0, 1, 0), to]
      : from.y > to.y
        ? [to.offset(0, 2, 0), to.offset(0, 1, 0), to]
        : [to.offset(0, 1, 0), to];
    if (!solid(to.offset(0, -1, 0))) return;
    const cuts: Vec3[] = [];
    for (const cell of cells) {
      const status = clearCell(cell);
      if (!status.ok) return;
      if (status.cut && !cuts.some((p) => p.equals(cell))) cuts.push(cell);
    }
    return cuts;
  };
  const startNode: Node = { at: feet.clone(), cuts: [], steps: 0 };
  const queue: Node[] = [startNode];
  const seen = new Map<string, number>();
  seen.set(feet.toString(), 0);
  let best: Node | undefined;
  let bestScore = Infinity;
  while (queue.length) {
    queue.sort(
      (a, c) =>
        a.cuts.length - c.cuts.length ||
        a.steps - c.steps ||
        a.at.distanceTo(feet) - c.at.distanceTo(feet),
    );
    const node = queue.shift()!;
    if (node.steps > 16 || node.cuts.length > 16) continue;
    if (!node.at.equals(feet) && openNeighbors(node.at) >= 2) {
      const score = node.cuts.length * 100 + node.steps;
      if (score < bestScore) {
        best = node;
        bestScore = score;
      }
      if (node.cuts.length === 0) break;
      continue;
    }
    if (node.steps >= 12) continue;
    for (const [dx, dz] of pocketDirs) {
      for (const dy of [0, 1, -1]) {
        const target = node.at.offset(dx, dy, dz);
        if (target.distanceTo(feet) > 12) continue;
        const extra = enter(node.at, target);
        if (!extra) continue;
        const cuts = [...node.cuts, ...extra.filter((p) => !node.cuts.some((q) => q.equals(p)))];
        if (cuts.length > 16) continue;
        const key = target.toString();
        const score = cuts.length * 100 + node.steps + 1;
        if ((seen.get(key) ?? Infinity) <= score) continue;
        seen.set(key, score);
        queue.push({ at: target, cuts, steps: node.steps + 1, prev: node });
      }
    }
  }
  if (!best) return undefined;
  const delta = best.prev ? best.at.minus(best.prev.at) : new Vec3(1, 0, 0);
  const horizontal = new Vec3(delta.x, 0, delta.z);
  const dir = horizontal.norm() > 0 ? horizontal.normalize() : new Vec3(1, 0, 0);
  return { cuts: best.cuts, dir, exit: best.at };
}

/** Open a natural foliage or trunk pocket around the feet. */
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
  for (let attempt = 0; attempt < maxCuts && cuts < maxCuts; attempt++) {
    check();
    const plan = leafPocketPlan(b, b.entity.position.floored(), allowed);
    if (!plan?.cuts.length) return cuts;
    // Validate the full trunk before any of our own cuts disconnect it from
    // its crown. Check each block again immediately before digging.
    const planned = plan.cuts.map((at) => {
      const block = b.blockAt(at, false);
      return { at, expected: block && pocketCuttable(b, block) ? block : null };
    });
    // Dig the head cell first so the feet cell stays reachable.
    for (const { at, expected } of planned) {
      check();
      if (cuts === maxCuts) return cuts;
      let block = b.blockAt(at, false);
      if (block && pocketAir(block)) continue;
      if (!block || !expected || !allowed(at) ||
        block.name !== expected.name || block.stateId !== expected.stateId) break;
      await b.dig(block, true);
      for (let n = 0; n < 20 && (!block || !pocketAir(block)); n++) {
        await delay(50);
        check();
        block = b.blockAt(at, false);
      }
      if (!block || !pocketAir(block)) throw Error("leaf escape unconfirmed");
      console.log("LEAF_ESCAPE", at.toString());
      cuts++;
    }
  }
  return cuts;
}

/** A player may appear in a treetop. Prefer a verified sequence of small
 * drops through natural leaves or a reachable, naturally rooted trunk. */
export async function climbDown(b: Bot, ready: () => boolean, allowed: (p: Vec3) => boolean) {
  const under = () => {
    const p = b.entity.position;
    const y = Math.floor(p.y - 0.01);
    for (const [dx, dz] of [
      [0, 0],
      [0.27, 0],
      [-0.27, 0],
      [0, 0.27],
      [0, -0.27],
      [0.27, 0.27],
      [-0.27, 0.27],
      [0.27, -0.27],
      [-0.27, -0.27],
    ]) {
      const block = b.blockAt(
        new Vec3(Math.floor(p.x + dx), y, Math.floor(p.z + dz)),
        false,
      );
      if (block && block.boundingBox === "block") return block;
    }
    return undefined;
  };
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
    if (!block) return false;
    if (grown(b, block.position)) return true;
    if (!/_log$/.test(block.name)) return false;
    if (rootedLog(block.position)) return true;
    // A natural branch log may be the support under a canopy top without a
    // straight rooted trunk below that exact column.
    for (let dx = -3; dx <= 3; dx++)
      for (let dz = -3; dz <= 3; dz++)
        for (let dy = 0; dy <= 3; dy++)
          if (grown(b, block.position.offset(dx, dy, dz))) return true;
    return false;
  };
  if (!inTree()) return false;
  const check = () => { if (!ready()) throw Error("climb down stopped"); };
  // Fall damage leaves at least ~5 health even from the maximum planned drop.
  const safeFall = () => Math.max(3, Math.min(18, b.health - 2));
  const descendLeaves = async (maxDrop: number) => {
    for (let round = 0; round < 12; round++) {
      check();
      if (!inTree()) {
        console.log("CLIMBED_DOWN", b.entity.position.floored().toString(), under()?.name);
        return true;
      }
      const block = under();
      if (!block) return false;
      const plan = leafDescent(b, block.position, allowed, maxDrop);
      if (!plan?.length) return false;
      let replan = false;
      for (const at of plan) {
        check();
        const current = under();
        if (
          !current ||
          !current.position.equals(at) ||
          !grown(b, at) ||
          !allowed(at) ||
          b.health < 14
        ) {
          replan = true;
          break;
        }
        const before = b.entity.position.y;
        await b.dig(current, true);
        for (
          let n = 0;
          n < 30 &&
          (b.entity.position.y >= before || !b.entity.onGround);
          n++
        ) {
          await delay(100);
          check();
        }
        if (!b.entity.onGround || b.entity.position.y >= before)
          throw Error("canopy landing unconfirmed");
      }
      if (replan) continue;
      if (!inTree()) {
        console.log("CLIMBED_DOWN", b.entity.position.floored().toString(), under()?.name);
        return true;
      }
    }
    return false;
  };
  // A tall natural canopy may have leaf layers separated by air or a branch
  // log, or a drop beyond the gentle leaf chain. Plan the whole sequence of
  // natural support cuts first, landing on a natural block each step within a
  // survivable fall, then execute it; if edge support changes the landing,
  // re-plan from the actual supporting leaf/log instead of sleeping on air.
  const descendColumn = async () => {
    const maxFall = safeFall();
    const cuttable = (block: NonNullable<ReturnType<Bot["blockAt"]>>) => {
      if (!allowed(block.position) || !b.canDigBlock(block)) return false;
      if (grown(b, block.position)) return true;
      return (
        /_log$/.test(block.name) &&
        !builtNear((p) => b.blockAt(p, false)?.name, block.position, 4)
      );
    };
    const supported = (block: NonNullable<ReturnType<Bot["blockAt"]>>) =>
      natural.test(block.name) ||
      grown(b, block.position) ||
      /_log$/.test(block.name);
    for (let round = 0; round < 8; round++) {
      check();
      if (!inTree()) return true;
      const plan: NonNullable<ReturnType<Bot["blockAt"]>>[] = [];
      let support = under();
      let feetY = b.entity.position.y;
      let landed = false;
      for (let i = 0; i < 40; i++) {
        if (!support) break;
        const block = b.blockAt(support.position, false);
        if (!block) break;
        if (!grown(b, block.position) && !/_log$/.test(block.name)) break;
        if (!cuttable(block)) break;
        let landing: NonNullable<ReturnType<Bot["blockAt"]>> | undefined;
        for (let d = 1; d <= maxFall + 2; d++) {
          const below = b.blockAt(block.position.offset(0, -d, 0), false);
          if (!below) break;
          if (/water|lava|flowing_water|flowing_lava|fire|soul_fire|magma_block|cactus|powder_snow|sweet_berry_bush|bubble_column/.test(below.name))
            break;
          if (below.boundingBox === "block") {
            landing = below;
            break;
          }
          if (below.boundingBox !== "empty" && below.name !== "vine") break;
        }
        if (!landing) break;
        const drop = feetY - (landing.position.y + 1);
        if (drop < 0.1 || drop > maxFall) break;
        if (!supported(landing)) break;
        const feet = landing.position.offset(0, 1, 0);
        if (!allowed(feet) || !allowed(feet.offset(0, 1, 0))) break;
        plan.push(block);
        if (natural.test(landing.name)) {
          landed = true;
          break;
        }
        support = landing;
        feetY = landing.position.y + 1;
      }
      if (!landed || !plan.length) return false;
      let replan = false;
      for (const block of plan) {
        check();
        const current = under();
        const fresh = b.blockAt(block.position, false);
        if (
          !current ||
          !current.position.equals(block.position) ||
          !fresh ||
          fresh.name !== block.name ||
          !cuttable(fresh)
        ) {
          replan = true;
          break;
        }
        const before = b.entity.position.y;
        await b.dig(current, true);
        for (
          let n = 0;
          n < 60 &&
          (!b.entity.onGround || b.entity.position.y >= before - 0.1);
          n++
        ) {
          await delay(100);
          check();
          if (b.health <= 0) throw Error("canopy fall fatal");
        }
        if (!b.entity.onGround || b.entity.position.y >= before - 0.1)
          throw Error("canopy landing unconfirmed");
      }
      if (replan) continue;
      if (!inTree()) {
        console.log("CLIMBED_DOWN", b.entity.position.floored().toString(), under()?.name);
        return true;
      }
    }
    return false;
  };
  // Last resort: step straight down one supporting leaf/log at a time. This
  // adapts after every landing, so an unexpected side landing or offset
  // support cannot invalidate a long precomputed column plan.
  const digDownSupport = async () => {
    const maxFall = safeFall();
    const cuttableOne = (block: NonNullable<ReturnType<Bot["blockAt"]>>) => {
      if (!allowed(block.position) || !b.canDigBlock(block)) return false;
      if (grown(b, block.position)) return true;
      return /_log$/.test(block.name) &&
        !builtNear((p) => b.blockAt(p, false)?.name, block.position, 4);
    };
    for (let round = 0; round < 80; round++) {
      check();
      if (!inTree()) {
        console.log("CLIMBED_DOWN", b.entity.position.floored().toString(), under()?.name);
        return true;
      }
      const support = under();
      if (!support || !cuttableOne(support)) return false;
      let landing: NonNullable<ReturnType<Bot["blockAt"]>> | undefined;
      for (let d = 1; d <= maxFall + 2; d++) {
        const below = b.blockAt(support.position.offset(0, -d, 0), false);
        if (!below) return false;
        if (/water|lava|flowing_water|flowing_lava|fire|soul_fire|magma_block|cactus|powder_snow|sweet_berry_bush|bubble_column/.test(below.name))
          return false;
        if (below.boundingBox === "block") { landing = below; break; }
        if (below.boundingBox !== "empty" && below.name !== "vine") return false;
      }
      if (!landing || !(natural.test(landing.name) || grown(b, landing.position) || /_log$/.test(landing.name)))
        return false;
      const drop = b.entity.position.y - (landing.position.y + 1);
      if (drop < 0.1 || drop > maxFall) return false;
      const feet = landing.position.offset(0, 1, 0);
      if (!allowed(feet) || !allowed(feet.offset(0, 1, 0))) return false;
      const before = b.entity.position.y;
      await b.dig(support, true);
      let landed = false;
      for (let n = 0; n < 90; n++) {
        await delay(100);
        check();
        if (b.health <= 0) throw Error("canopy fall fatal");
        if (b.entity.onGround && b.entity.position.y < before - 0.1) {
          landed = true;
          break;
        }
      }
      if (!landed) return false;
      if (!inTree()) {
        console.log("CLIMBED_DOWN", b.entity.position.floored().toString(), under()?.name);
        return true;
      }
    }
    return !inTree();
  };
  if (await descendLeaves(3)) return true;
  if (!inTree() || await descendColumn()) return true;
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
      if (!inTree()) return true;
      if (await descendLeaves(safeFall())) return true;
      if (!inTree()) return true;
      if (await descendColumn()) return true;
      if (await digDownSupport()) return true;
      throw Error("no safe route down from the canopy");
    }
  } else {
    if (!inTree()) return true;
    if (await descendLeaves(safeFall())) return true;
    if (!inTree()) return true;
    if (await descendColumn()) return true;
    if (await digDownSupport()) return true;
    throw Error("no safe route down from the canopy");
  }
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
  if (inTree() && !(await descendColumn()) && !(await digDownSupport()))
    throw Error("no safe route down from the canopy");
  console.log("CLIMBED_DOWN", b.entity.position.floored().toString(), under()?.name);
  return true;
}
