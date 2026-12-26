import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import { air } from "./world.ts";
import { alignTo, openPassage, walkGoal } from "./walk.ts";
import {
  currentControlLease,
  runControlAction,
  supervisorForBot,
  withControlLease,
  type Skills,
} from "./skills.ts";

export type StandFilter = (feet: Vec3) => boolean;
const unsafe = /^(water|lava|bubble_column|powder_snow|magma_block|cactus|.*fire|.*campfire|sweet_berry_bush|.*_fence|.*_wall|.*_fence_gate)$/;

export function dryStand(bot: Bot, feet: Vec3, allowed?: StandFilter, climb = false) {
  if (allowed && !allowed(feet)) return false;
  const climbable = (name?: string) => name === "ladder" || name === "vine";
  const clear = (p: Vec3) => {
    const b = bot.blockAt(p, false);
    if (!b || unsafe.test(b.name)) return false;
    return air(b.name) || b.boundingBox === "empty" ||
      openPassage(b) ||
      (climb && climbable(b.name));
  };
  if (!clear(feet) || !clear(feet.offset(0, 1, 0))) return false;
  if (climb && climbable(bot.blockAt(feet, false)?.name)) return true;
  const floor = bot.blockAt(feet.offset(0,-1,0), false);
  if (climb && climbable(floor?.name)) return true;
  return !!floor && floor.boundingBox === "block" && !unsafe.test(floor.name) &&
    !floor.name.endsWith("_door") && !climbable(floor.name) && String(floor.getProperties().open) !== "true";
}

/** Physical feet position at the centre of an integer path stand. */
export function standPosition(bot: Bot, feet: Vec3) {
  const floor = bot.blockAt(feet.offset(0, -1, 0), false);
  const tops = floor?.shapes?.filter(([x0, , z0, x1, , z1]) =>
    x0 <= 0.5 && x1 >= 0.5 && z0 <= 0.5 && z1 >= 0.5);
  const height = tops?.length ? Math.max(...tops.map((shape) => shape[4])) : 1;
  return feet.offset(0.5, height - 1, 0.5);
}

export function checkBuilder(s: Skills, halted?: () => boolean,minFood=14) {
  s.check();
  currentControlLease(s.b)?.check();
  if (halted?.()) throw Error("house stopped");
  if (s.b.health < 16 || s.b.food < minFood || s.threat())
    throw Error("unsafe house work");
  if ((s.b.entity as {isInWater?: boolean}).isInWater)
    throw Error("house work in water");
}

/** One bounded A* for a whole set of stands. A blocked face on the far
 * side of the wall should not consume 18 independent search budgets. */
export async function walkHouse(s: Skills, stands: Vec3[], allowed?: StandFilter,
    timeoutMs = 9000, halted?: () => boolean,minFood=14) {
  const b = s.b;
  return await withControlLease(
    b,
    s.supervisor ?? supervisorForBot(b),
    async (lease) => {
      const check = () => {
        checkBuilder(s,halted,minFood);
        lease?.check();
      };
      check();
      const goals = new pf.goals.GoalCompositeAny();
      const seen = new Set<string>();
      for (const p of stands) {
        if (seen.has(p.toString()) || !dryStand(b,p,allowed)) continue;
        seen.add(p.toString());
        goals.push(new pf.goals.GoalBlock(p.x,p.y,p.z));
      }
      if (!seen.size) throw Error("path no dry stand");
      // A* uses integer block coordinates, then pathfinder snaps each node to
      // the top of the actual collision shape (including beds and half slabs).
      const dry = (m: pf.Move) => !m.parkour && !m.toBreak.length && !m.toPlace.length &&
        dryStand(b, new Vec3(Math.floor(m.x), Math.ceil(m.y), Math.floor(m.z)),allowed,true);
      await walkGoal(b,goals,check,{
        // Climbing temporary scaffolds around a 15-block facade needs a wider
        // search than open ground; a 1.8s budget produced endless path timeouts.
        timeoutMs,searchMs: Math.min(timeoutMs,5000),
        canStep: (from,to) => Math.abs(to.y-from.y) <= 1 && dry(to),
        acceptPath: (path) => path.every(dry),
        lease,
        signal: lease?.signal,
      });
      check();
    },
    { category: "move", label: "house-walk" },
  );
}

export function sight(b: Bot, eye: Vec3, anchor: Vec3, point: Vec3) {
  const delta = point.minus(eye), dist = delta.norm();
  if (dist > 4.35 || dist < 0.35) return false;
  // Let prismarine intersect slab, stair and fence shapes. The selected
  // support may itself be thin, in which case the ray enters its space
  // before intersecting the actual surface.
  const hit = b.world.raycast(eye,delta.normalize(),dist + 1.05);
  if (!hit) return false;
  const p = (hit as { position?: Vec3 }).position ?? hit;
  return p.x === anchor.x && p.y === anchor.y && p.z === anchor.z;
}

export async function walkHouseFallback(
  s: Skills, stands: Vec3[], allowed?: StandFilter, timeoutMs = 7500,
  halted?: () => boolean,
) {
  const b = s.b;
  return await withControlLease(
    b,
    s.supervisor ?? supervisorForBot(b),
    async (lease) => {
      const goals = new pf.goals.GoalCompositeAny();
      for (const p of stands) goals.push(new pf.goals.GoalBlock(p.x, p.y, p.z));
      const check = () => {
        checkBuilder(s, halted);
        lease?.check();
      };
      await walkGoal(b, goals, check, {
        timeoutMs,
        searchMs: Math.min(timeoutMs, 4000),
        lease,
        signal: lease?.signal,
        acceptPath: (path) =>
          path.every(
            (m) =>
              !m.parkour && !m.toBreak.length && !m.toPlace.length &&
              [0, 1, -1].every((d) => {
                const q = new Vec3(
                  Math.floor(m.x),
                  Math.floor(m.y) + d,
                  Math.floor(m.z),
                );
                const block = b.blockAt(q);
                return (
                  !!block && (!allowed || allowed(q)) && !unsafe.test(block.name)
                );
              }),
          ),
      });
      check();
    },
    { category: "move", label: "house-walk-fallback" },
  );
}

/** Used for a resumed finish and for inspecting/removing our scaffolding.
 * Never use an unrestricted approach here, including when a drop is lost. */
export async function reachHouseBlock(s: Skills,target: Vec3,allowed?: StandFilter,halted?: () => boolean,canUse:StandFilter=()=>true,relaxed=false,walkFallback=false) {
  const b = s.b;
  return await withControlLease(
    b,
    s.supervisor ?? supervisorForBot(b),
    async (lease) => {
  const check = () => {
    checkBuilder(s,halted);
    lease?.check();
  };
  const visible = () => {
    const block = b.blockAt(target);
    const eye = b.entity.position.offset(0,1.62,0);
    // canSeeBlock() casts only to block.position (the corner), so it returns
    // null from some perfectly valid angles. Cast to the block centre instead.
    // Thin blocks (levers, open trapdoors, doors) may not intersect a ray to
    // their cell centre; callers that only need reach (finish interactions)
    // pass relaxed=true and let the server validate line of sight.
    return !!block && canUse(b.entity.position) && !air(block.name) &&
      (relaxed || sight(b,eye,target,target.offset(0.5,0.5,0.5))) &&
      eye.distanceTo(target.offset(0.5,0.5,0.5)) <= 4.35 &&
      (!allowed || allowed(b.entity.position.floored()));
  };
  check();
  if (visible()) return;
  const stands: Vec3[] = [];
  for (let x = -4; x<=4; x++) for(let y=-5;y<=3;y++) for(let z=-4;z<=4;z++) {
    if (!x && !z && y >= -1) continue;
    const feet = target.offset(x,y,z);
    const actual = standPosition(b, feet);
    const eye = actual.offset(0,1.62,0);
    const reach = eye.distanceTo(target.offset(0.5,0.5,0.5));
    // Corner cells of the 9x9x9 box can be 6+ blocks away; relaxed mode has
    // no sight() call to enforce the 4.35 reach limit, so check it here.
    if (reach < 0.35 || reach > 4.35) continue;
    if (canUse(actual) && dryStand(b,feet,allowed) &&
        (relaxed || sight(b,eye,target,target.offset(0.5,0.5,0.5))))
      stands.push(feet);
  }
  // A stand at the very limit of reach fails when the walk ends a little off.
  const near = stands.filter((p) => standPosition(b,p).offset(0,1.62,0).distanceTo(target.offset(0.5,0.5,0.5)) <= 4.1);
  if (near.length) stands.splice(0, stands.length, ...near);
  try {
    await walkHouse(s,stands,allowed,35000,halted);
  } catch (error) {
    if ((!relaxed && !walkFallback) || !stands.length) throw error;
    check();
    // Some roof/deck slabs and scaffold stairs do not satisfy the strict
    // dryStand filter used by walkHouse, although plain pathfinder can
    // traverse them safely inside the confirmed plot. Fall back to it for
    // reach-only finish interactions.
    await walkHouseFallback(s, stands, allowed, 25000, halted);
  }
  if(!visible()){
    const stand=stands.find(p=>standPosition(b,p).floored().equals(b.entity.position.floored()));
    if(stand)await runControlAction(
      b,
      () => alignTo(b,stand.x+0.5,stand.z+0.5,check,0.09,1800),
      { cleanup: "control" },
    );
  }
  check();
  if (!visible()) throw Error("house target out of reach");
    },
    { category: "move", label: "house-reach" },
  );
}
