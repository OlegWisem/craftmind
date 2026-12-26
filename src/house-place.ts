import { setTimeout as delay } from "node:timers/promises";
import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import { air, inside, pos, type Point } from "./world.ts";
import { permitted, type Land } from "./land.ts";
import {
  runControlAction,
  supervisorForBot,
  withControlLease,
  type Skills,
} from "./skills.ts";
import { ControlStaleError, type ControlSupervisor } from "./supervisor.ts";
import { checkBuilder, dryStand, reachHouseBlock, sight, standPosition, walkHouse, walkHouseFallback, type StandFilter } from "./house-approach.ts";
import { alignTo } from "./walk.ts";
import {
  matchesHouseState,
  type CompiledCell,
  type HouseLayout,
} from "./house.ts";
import {
  isSupportName,
  houseBuildStep,
  loadBuildJournal,
  matchesBuildState,
  placementMeta,
  saveBuildJournal,
  HouseDropLost,
  type BuildPlan,
  type BuildJournal,
  type BuildStepResult,
  type HouseBuildIO,
} from "./house-build.ts";

import { acceptsLook, canOpenFrom, clickDelta, placementCandidates, type PosePlan } from "./house-pose.ts";
export { placementCandidates, type PosePlan } from "./house-pose.ts";

const UP = new Vec3(0, 1, 0);
const DOWN = new Vec3(0, -1, 0);

function cardinalFaceFromBlockTo(bot: Bot, blockPos: Vec3) {
  const dx = bot.entity.position.x - (blockPos.x + 0.5);
  const dy = bot.entity.position.y + 1.2 - (blockPos.y + 0.5);
  const dz = bot.entity.position.z - (blockPos.z + 0.5);
  if (Math.abs(dy) > Math.max(Math.abs(dx), Math.abs(dz)) * 1.5)
    return dy > 0 ? UP : DOWN;
  if (Math.abs(dx) >= Math.abs(dz)) return new Vec3(Math.sign(dx) || 1, 0, 0);
  return new Vec3(0, 0, Math.sign(dz) || 1);
}

async function emptyHand(bot: Bot) {
  const slot = bot.inventory.slots.slice(36, 45).findIndex((i) => !i);
  if (slot >= 0)
    await runControlAction(bot, () => bot.setQuickBarSlot(slot), {
      cleanup: "use",
    });
  else if (bot.inventory.emptySlotCount() > 0)
    await runControlAction(bot, () => bot.unequip("hand"), {
      cleanup: "use",
    });
  else throw Error("no free hand");
  await runControlAction(bot, () => delay(120), { cleanup: "use" });
}

async function equipItem(bot: Bot, name: string) {
  const item = bot.inventory.items().find((i) => i.name === name);
  if (!item) throw Error("missing item " + name);
  await runControlAction(bot, () => bot.equip(item, "hand"), {
    cleanup: "use",
  });
  await runControlAction(bot, () => delay(120), { cleanup: "use" });
}

function standCandidates(
  bot: Bot,
  target: Vec3,
  dir: Vec3,
  facePoint: Vec3,
  plan: PosePlan,
) {
  const out: { feet: Vec3; distance: number }[] = [];
  const anchor = target.minus(dir);
  for (let dy = -5; dy <= 3; dy++)
    for (let dx = -3; dx <= 3; dx++)
      for (let dz = -3; dz <= 3; dz++) {
        if (dx === 0 && dz === 0 && dy >= -1) continue;
        if (Math.hypot(dx, dz) > 3.6) continue;
        const feet = new Vec3(target.x + dx, target.y + dy, target.z + dz);
        if (feet.equals(target) || feet.equals(anchor)) continue;
        const eye = standPosition(bot,feet).offset(0, 1.27, 0);
        const delta = facePoint.minus(eye);
        const dist = delta.norm();
        if (dist > 4.35 || dist < 0.45) continue;
        if (!acceptsLook(plan, delta)) continue;
        const hd = Math.hypot(dx, dz);
        out.push({
          feet,
          distance:
            feet.distanceTo(bot.entity.position.floored()) +
            (hd < 1.85 ? 18 : 0) +
            (hd > 3.15 ? 6 : 0),
        });
      }
  out.sort((a, c) => a.distance - c.distance);
  return out;
}

const LOOSE_KEYS = new Set([
  "open",
  "powered",
  "shape",
  "north",
  "east",
  "south",
  "west",
  "up",
  "in_wall",
  "side_chain",
  "power",
  "occupied",
  "distance",
  "age",
  "slot_0_occupied",
  "slot_1_occupied",
  "slot_2_occupied",
  "slot_3_occupied",
  "slot_4_occupied",
  "slot_5_occupied",
  "has_bottle_0",
  "has_bottle_1",
  "has_bottle_2",
]);

function looseStateMatch(cell: CompiledCell, props: Record<string, string>) {
  return Object.entries(cell.state).every(
    ([key, value]) => LOOSE_KEYS.has(key) || String(props[key]) === value,
  );
}

/** Roll back only our own just-acknowledged, misoriented item. A timeout,
 * a foreign block, or inventory drift is never permission to start digging. */
export async function rollbackPlaced(
  bot: Bot, skills: Skills, cell: CompiledCell, item: string, before: number,
  allowedStand?: StandFilter, halted?: () => boolean,
  supervisor?: ControlSupervisor,
) {
  return await withControlLease(
    bot,
    supervisor ?? skills.supervisor ?? supervisorForBot(bot),
    async (lease) => {
      const target = pos(cell.at), meta = placementMeta(cell);
      const expected = meta.finish === "plant" ? "flower_pot" :
        meta.finish === "strip" ? item : cell.name;
      const block = bot.blockAt(target);
      const checkOwned = () => {
        checkBuilder(skills,halted);
        lease?.check();
        const current = bot.blockAt(target);
        if (!block || current?.name !== expected || current.stateId !== block.stateId ||
            skills.count(item) !== before-1 || !bot.canSeeBlock(current) ||
            bot.entity.position.offset(0,1.62,0).distanceTo(target.offset(0.5,0.5,0.5)) > 4.5 ||
            (allowedStand && !allowedStand(bot.entity.position.floored())) ||
            /^(chest|barrel|.*furnace|smoker|hopper|.*shulker_box)$/.test(expected) ||
            String(current.getProperties().occupied) === "true")
          throw Error("unsafe house rollback " + cell.local.join(","));
        return current;
      };
      checkOwned();
      const kind = /_(log|wood|trapdoor|door|fence|gate|planks|shelf)$/.test(item) ? "axe" : "pickaxe";
      const tool = ["diamond","iron","stone","wooden"].map(t=>t+"_"+kind)
        .find(n=>skills.count(n)>0);
      if (tool) await equipItem(bot,tool);
      else await emptyHand(bot);
      await runControlAction(bot, () => bot.lookAt(target.offset(0.5,0.5,0.5),true), {
        cleanup: "control",
      });
      checkOwned();
      // A paired bed or door breaks as a unit. Never dig an independent
      // second target, even when it happens to contain another bed/door.
      const owned = checkOwned();
      await runControlAction(bot, () => bot.dig(owned,true), { cleanup: "dig" });
      await runControlAction(bot, () => delay(350), { cleanup: "dig" });
      if (!air(bot.blockAt(target)?.name)) throw Error("house rollback unconfirmed");
      if (skills.count(item) < before) {
        const drop = bot.nearestEntity(e=>e.name==="item" &&
          e.getDroppedItem?.()?.name===item && e.position.distanceTo(target) < 4);
        if (drop && dryStand(bot,drop.position.floored(),allowedStand)) {
          try {
            await runControlAction(
              bot,
              () => walkHouse(skills,[drop.position.floored()],allowedStand,2200,halted),
              { cleanup: "control" },
            );
          } catch (error) {
            if (error instanceof ControlStaleError) throw error;
            lease?.check();
            checkBuilder(skills,halted);
          }
        }
        await runControlAction(bot, () => delay(400), { cleanup: "control" });
      }
      if (skills.count(item) < before)
        throw new HouseDropLost("house rollback stock mismatch " + cell.local.join(",") + " " + item);
      if (skills.count(item) !== before) throw Error("house inventory changed during rollback");
    },
    { category: "dig", label: "rollback-placed" },
  );
}

function overlaps(feet: Vec3, p: Vec3) {
  return Math.abs(feet.x - p.x - 0.5) < 0.8 && Math.abs(feet.z - p.z - 0.5) < 0.8 &&
    feet.y < p.y+1 && feet.y+1.8 > p.y;
}

/** Find all physically usable faces before walking. This includes stands
 * outside the footprint but inside the already confirmed claim. */
export async function placeHouseCell(
  bot: Bot, skills: Skills, cell: CompiledCell, item: string,
  plan?: BuildPlan, onAttempt?: (text:string)=>void,
  allowedStand?: StandFilter, halted?: () => boolean,
  supervisor?: ControlSupervisor,
) {
  return await withControlLease(
    bot,
    supervisor ?? skills.supervisor ?? supervisorForBot(bot),
    async (lease) => {
  const check = () => { checkBuilder(skills,halted); lease?.check(); };
  check();
  const target = pos(cell.at), meta = placementMeta(cell);
  const pair = plan?.pairPrimary.get(plan.cells.indexOf(cell));
  const other = pair != null ? plan!.cells[pair] : undefined;
  const targets = other ? [target,pos(other.at)] : [target];
  const free = () => targets.every(p=>air(bot.blockAt(p)?.name));
  const clear = (feet:Vec3) => !targets.some(p=>overlaps(feet,p)) &&
    (!allowedStand || allowedStand(feet.floored()));
  if (!free()) throw Error("house target occupied " + cell.local.join(","));
  const until = Date.now()+50000;
  let lastError = "";
  const faces = placementCandidates(cell).flatMap(pose=>{
    const anchor = target.minus(pose.dir);
    const support = bot.blockAt(anchor);
    if (!support || !isSupportName(support.name)) return [];
    const delta = clickDelta(pose), point = anchor.plus(delta);
    const usable = (feet:Vec3) => {
      if (!clear(feet)) return false;
      const eye = feet.offset(0,1.27,0);
      return acceptsLook(pose,point.minus(eye)) && sight(bot,eye,anchor,point);
    };
    // Fallback for tight rooms / stair-shaped supports where the local
    // raycast cannot reproduce the server's interaction face. The server
    // still validates the click and refuses an occluded face safely.
    const loose = (feet:Vec3) => {
      if (!clear(feet)) return false;
      const eye = feet.offset(0,1.27,0);
      const delta = point.minus(eye);
      return delta.norm() <= 4.35 && acceptsLook(pose,delta);
    };
    return [{pose,anchor,delta,point,usable,loose}];
  });
  const tried = new Set<string>();
  while (faces.length && Date.now()<until) {
    check();
    let index = faces.findIndex(f=>f.usable(bot.entity.position));
    let relaxed = false;
    if(index < 0) {
      // The server is the authority on the clicked support face. Trying a
      // locally "loose" face from the current valid stand avoids long and
      // often impossible walks around stairs/scaffolds; a refusal is safe.
      const looseNow = faces.findIndex(f=>f.loose(bot.entity.position));
      if(looseNow >= 0){ index = looseNow; relaxed = true; }
    }
    if(index < 0) {
      const collect = (strict:boolean) => {
        const stands = new Map<string,Vec3>();
        for (const f of faces) for (const {feet} of standCandidates(bot,target,f.pose.dir,f.point,f.pose)) {
          const key = feet.toString();
          const actual=standPosition(bot,feet);
          if (tried.has(key) || tried.has(actual.floored().toString()) ||
              stands.has(key) || !dryStand(bot,feet,allowedStand)) continue;
          if((strict?f.usable:f.loose)(actual)) stands.set(key,feet);
        }
        return stands;
      };
      const stands = collect(true);
      // Add reachable dry stands for loose faces alongside strict ones: a
      // strict stand can exist inside a sealed room while the accessible
      // stand outside only has a stair/occluder the raycast misreads.
      for(const [key,feet] of collect(false)) if(!stands.has(key)) stands.set(key,feet);
      // Already in a valid stand block but too close to its edge: pathfinder
      // considers the block reached without centring the body, while the
      // placement clearance check still sees a tiny overlap with the target.
      const hereKey = bot.entity.position.floored().toString();
      const hereStand = [...stands.values()].find(feet=>standPosition(bot,feet).floored().toString()===hereKey);
      if (hereStand) {
        stands.delete(hereStand.toString());
        try {
          await runControlAction(
            bot,
            () => alignTo(bot,hereStand.x+0.5,hereStand.z+0.5,check,0.08,1800),
            { cleanup: "control" },
          );
        } catch (error) {
          if (error instanceof ControlStaleError) throw error;
          lease?.check();
        }
        await runControlAction(bot, () => delay(80), { cleanup: "control" });
        check();
        tried.add(hereKey);
        index = faces.findIndex(f => f.usable(bot.entity.position));
      }
      if (index < 0) {
        if (!stands.size || tried.size >= 4) break;
        try {
          await runControlAction(
            bot,
            () => walkHouse(skills,[...stands.values()],allowedStand,Math.min(18000,until-Date.now()),halted),
            { cleanup: "control" },
          );
        } catch(error) {
          if (error instanceof ControlStaleError) throw error;
          check();
          lease?.check();
          if (!/path |walk stuck|walk stalled|no dry stand/.test(String(error))) throw error;
          lastError = String(error);
          try {
            await runControlAction(
              bot,
              () => walkHouseFallback(skills,[...stands.values()],allowedStand,Math.min(12000,Math.max(1500,until-Date.now())),halted),
              { cleanup: "control" },
            );
          } catch (fallbackError) {
            if (fallbackError instanceof ControlStaleError) throw fallbackError;
            check();
            lease?.check();
            lastError = String(fallbackError);
            // A composite search can time out on one obstructed stand.
            // Try a few nearby individual goals under the same site filter.
            let reached = false;
            const alternatives = /path noPath/.test(lastError) ? [] :
              [...stands.values()].sort((a,c)=>a.distanceTo(bot.entity.position)-c.distanceTo(bot.entity.position)).slice(0,3);
            for (const feet of alternatives) {
              const time = Math.min(3500,until-Date.now());
              if (time<1200) break;
              try {
                await runControlAction(
                  bot,
                  () => walkHouseFallback(skills,[feet],allowedStand,time,halted),
                  { cleanup: "control" },
                );
                reached = true;
                break;
              } catch (error) {
                if (error instanceof ControlStaleError) throw error;
                check();
                lease?.check();
                lastError = String(error);
              }
            }
            if (!reached) break;
          }
        }
        await runControlAction(bot, () => delay(100), { cleanup: "control" });
        check();
        const arrived=bot.entity.position.floored();
        tried.add(arrived.toString());
        // On a slab or bed the path node is the cell above the feet.
        if (bot.entity.position.y > arrived.y+0.01) tried.add(arrived.offset(0,1,0).toString());
        index = faces.findIndex(f=>f.usable(bot.entity.position));
        if(index<0) index = faces.findIndex(f=>f.loose(bot.entity.position));
          if(index<0 && [...stands.values()].some(feet=>standPosition(bot,feet).floored().equals(arrived))){
          try {
            await runControlAction(
              bot,
              () => alignTo(bot,arrived.x+0.5,arrived.z+0.5,check,0.08,1800),
              { cleanup: "control" },
            );
          } catch (error) {
            if (error instanceof ControlStaleError) throw error;
            lease?.check();
            check();
          }
          index=faces.findIndex(f=>f.usable(bot.entity.position));
          if(index<0) index=faces.findIndex(f=>f.loose(bot.entity.position));
        }
      }
      if (index < 0) continue;
      if (!faces[index].usable(bot.entity.position)) relaxed = true;
    }
    const {pose,anchor,delta,point,usable,loose} = faces.splice(index,1)[0];
    const countBefore = skills.count(item);
    await equipItem(bot,item);
    const wasSneaking = bot.getControlState("sneak");
    if (!wasSneaking) bot.setControlState("sneak",true);
    let accepted = false;
    try {
      await runControlAction(bot, () => delay(100), { cleanup: "control" });
      await runControlAction(bot, () => bot.lookAt(point,true), { cleanup: "control" });
      await runControlAction(bot, () => delay(110), { cleanup: "control" });
      check();
      if (!free() || bot.heldItem?.name !== item || skills.count(item) !== countBefore)
        throw Error("house target or held item changed");
      const support = bot.blockAt(anchor);
      if (!support || !isSupportName(support.name) ||
          !(relaxed ? loose(bot.entity.position) : usable(bot.entity.position))) continue;
      onAttempt?.([cell.local.join(","),cell.name,"face",pose.dir.toString(),
        "half",pose.half??"-","stand",bot.entity.position.floored().toString()].join(" "));
      const raw = bot as unknown as {
        _placeBlockWithOptions(ref: typeof support,face: Vec3,
          opts:{delta: Vec3; swingArm: "right"; forceLook:"ignore"}):Promise<void>;
      };
      try {
        await runControlAction(
          bot,
          () => raw._placeBlockWithOptions(support,pose.dir,{delta,swingArm:"right",forceLook:"ignore"}),
          { cleanup: "use" },
        );
        accepted = true;
      } catch(error) {
        if (error instanceof ControlStaleError) throw error;
        lease?.check();
        lastError = String(error).slice(0,180);
      }
    } finally {
      if(!wasSneaking) bot.setControlState("sneak",false);
    }
    await runControlAction(bot, () => delay(220), { cleanup: "control" });
    // The block and the inventory arrive in separate packets, late on a busy
    // server. Wait for both before calling the outcome ambiguous.
    const refused = () => !accepted && /Server refused/.test(lastError);
    for (const settled = Date.now()+2500; Date.now()<settled && !refused() &&
        (skills.count(item)!==countBefore-1 || air(bot.blockAt(target)?.name ?? "air"));) {
      await runControlAction(bot, () => delay(50), { cleanup: "control" });
      check();
    }
    const placed = bot.blockAt(target);
    if (!placed) throw Error("house placement unloaded");
    if(air(placed.name)) {
      if(!free() || skills.count(item)!==countBefore || !/Server refused/.test(lastError))
        throw Error("house placement unconfirmed " + lastError);
      continue;
    }
    const props = placed.getProperties();
    let ok = matchesBuildState(cell,placed.name,props);
    if (meta.finish === "strip" && placed.name===meta.item)
      ok = !cell.state.axis || String(props.axis)===cell.state.axis;
    if (meta.finish === "plant" && placed.name==="flower_pot") ok = true;
    if ((meta.finish==="open" || meta.finish==="toggle") && placed.name===cell.name)
      ok = looseStateMatch(cell,props as Record<string,string>);
    if(other) {
      const second = bot.blockAt(pos(other.at));
      ok = ok && !!second && matchesBuildState(other,second.name,second.getProperties());
    }
    // Even an ambiguous timeout can be an accepted placement. Reconcile
    // it in the journal instead of tearing down a successful block.
    if(ok && skills.count(item)===countBefore-1) return;
    if(!accepted || ok) throw Error("house placement needs reconciliation " + cell.local.join(","));
    lastError = "state mismatch " + placed.name + " " + JSON.stringify(props);
    await rollbackPlaced(bot,skills,cell,item,countBefore,allowedStand,halted);
  }
  console.log("PLACE_FAIL", cell.local.join(","), cell.name, JSON.stringify({faces:faces.length,
    tried:tried.size, ms:50000-(until-Date.now()), lastError, pos:bot.entity.position.floored().toArray(), y:bot.entity.position.y}));
  throw Error("no legal placement for " + cell.local.join(",") + " " + cell.name +
    (lastError ? " " + lastError : " (no reachable support face)"));
    },
    { category: "use", label: "place-house-cell" },
  );
}

/** Run the strip/open/toggle/plant finishing interaction for a placed cell. */
export async function finishHouseCell(
  bot: Bot,
  skills: Skills,
  cell: CompiledCell,
  action: "strip" | "open" | "toggle" | "plant",
  item?: string,
  allowedStand?: StandFilter, halted?: () => boolean,
  supervisor?: ControlSupervisor,
) {
  return await withControlLease(
    bot,
    supervisor ?? skills.supervisor ?? supervisorForBot(bot),
    async (lease) => {
  const target = pos(cell.at);
  lease?.check();
  await runControlAction(
    bot,
    () => reachHouseBlock(skills,target,allowedStand,halted,feet=>action!=="open"||canOpenFrom(cell,feet),true,true),
    { cleanup: "control" },
  );
  const block = bot.blockAt(target);
  const expected = action === "plant" ? "flower_pot" : action === "strip" ? placementMeta(cell).item : cell.name;
  if (!block || block.name!==expected) throw Error("house finish changed");
  const checked = () => {
    checkBuilder(skills,halted);
    lease?.check();
    const current = bot.blockAt(target);
    const eye = bot.entity.position.offset(0, 1.62, 0);
    // Thin blocks (open/closed trapdoors, doors, slabs) do not cover their
    // cell centre, so canSeeBlock()/centre-raycast can return null from a
    // perfectly valid stand. Reach and unchanged state are sufficient here;
    // the server validates line of sight for the actual activation.
    if(!current || current.stateId!==block.stateId ||
       eye.distanceTo(target.offset(0.5,0.5,0.5))>4.7)
      throw Error("house finish changed");
    return current;
  };
  await runControlAction(bot, () => bot.lookAt(target.offset(0.5, 0.5, 0.5), true), {
    cleanup: "control",
  });
  await runControlAction(bot, () => delay(120), { cleanup: "control" });
  if (action === "strip") {
    const axe = ["diamond_axe", "iron_axe", "stone_axe", "wooden_axe"].find(
      (name) => bot.inventory.items().some((i) => i.name === name),
    );
    if (!axe) throw Error("no axe for stripping");
    await equipItem(bot, axe);
    const face = cardinalFaceFromBlockTo(bot, target);
    const blockToUse = checked();
    await runControlAction(bot, () => bot.activateBlock(blockToUse, face), {
      cleanup: "use",
    });
    await runControlAction(bot, () => delay(650), { cleanup: "use" });
    const after = bot.blockAt(target);
    if (
      after?.name !== cell.name ||
      !matchesHouseState(cell, after.getProperties())
    )
      throw Error(
        "strip failed " + cell.local.join(",") + " got " + after?.name,
      );
    return;
  }
  if (action === "plant") {
    if (!item) throw Error("missing plant item");
    await equipItem(bot, item);
    const face = new Vec3(0, 1, 0);
    const blockToUse = checked();
    await runControlAction(bot, () => bot.activateBlock(blockToUse, face), {
      cleanup: "use",
    });
    await runControlAction(bot, () => delay(450), { cleanup: "use" });
    const after = bot.blockAt(target);
    if (after?.name !== cell.name)
      throw Error("pot plant failed " + cell.local.join(",") + " got " + after?.name);
    return;
  }
  if (action === "open" || action === "toggle") {
    const before = block.getProperties();
    const already =
      action === "toggle"
        ? cell.name === "lever"
          ? String(before.powered) === cell.state.powered
          : false
        : String(before.open) === "true";
    if (already && matchesBuildState(cell, block.name, before)) return;
    await emptyHand(bot);
    const face = cardinalFaceFromBlockTo(bot, target);
    const blockToUse = checked();
    await runControlAction(bot, () => bot.activateBlock(blockToUse, face), {
      cleanup: "use",
    });
    await runControlAction(bot, () => delay(500), { cleanup: "use" });
    const after = bot.blockAt(target);
    if (
      !after ||
      after.name !== cell.name ||
      !matchesBuildState(cell, after.name, after.getProperties())
    )
      throw Error(
        "activate failed " + cell.local.join(",") + " " + cell.name + " got " +
          after?.name + " " + JSON.stringify(after?.getProperties()),
      );
    return;
  }
    },
    { category: "use", label: "finish-house-cell" },
  );
}

export type RuntimeHouseOptions = {
  bot: Bot;
  skills: Skills;
  layout: HouseLayout;
  plan: BuildPlan;
  journalFile: string;
  journal?: BuildJournal;
  zones: Land;
  /** Withdraw missing items from owned storage before a placement. */
  ensureItem?: HouseBuildIO["ensureItem"];
  priority?: HouseBuildIO["priority"];
  scaffold?: HouseBuildIO["scaffold"];
  deferred?: (cell: CompiledCell) => boolean;
  available?: (item: string, cell: CompiledCell) => boolean;
  allowedStand?: (feet: Vec3) => boolean;
  skipFailed?: (cell: CompiledCell, error: unknown) => boolean;
  onSkipped?: (cell: CompiledCell, error: unknown) => void;
  onAttempt?: (text: string) => void;
  onProgress?: (result: BuildStepResult) => void;
  halted?: () => boolean;
  /** Explicit supervisor override for standalone slices. */
  supervisor?: ControlSupervisor;
};

export function runtimeHouseReader(bot: Bot,layout:HouseLayout,zones:Land) {
  const readAt=(p:Point)=>{
    const block=bot.blockAt(pos(p),false);
    return block ? {name:block.name,state:block.getProperties()} : undefined;
  };
  return {
    allowed:(cell:CompiledCell)=>inside(layout.bounds,pos(cell.at)) && permitted(zones,pos(cell.at),"home"),
    read:(cell:CompiledCell)=>readAt(cell.at),
    readAt,
  };
}

export function runtimeHouseIO(opts: RuntimeHouseOptions) {
  const { bot, skills, layout, plan, journalFile, zones } = opts;
  const supervisorOf = () =>
    opts.supervisor ?? skills.supervisor ?? supervisorForBot(bot);
  const io: HouseBuildIO = {
    ...runtimeHouseReader(bot,layout,zones),
    bot,
    get supervisor() {
      return supervisorOf();
    },
    count: (item) => skills.count(item),
    async place(cell, item) {
      await placeHouseCell(bot, skills, cell, item, plan, opts.onAttempt, opts.allowedStand,opts.halted);
    },
    async finish(cell, action, item) {
      await finishHouseCell(bot, skills, cell, action, item,opts.allowedStand,opts.halted);
    },
    save: (journal) => saveBuildJournal(journalFile, journal),
    deferred: opts.deferred,
    available: opts.available,
    ensureItem: opts.ensureItem,
    priority: opts.priority,
    scaffold: opts.scaffold,
    skipFailed: opts.skipFailed,
  };
  const journal = opts.journal ?? loadBuildJournal(plan, journalFile);
  return { io, journal };
}

export async function runHouseBuildSlice(opts: RuntimeHouseOptions, seconds: number) {
  const { plan, layout, bot, skills } = opts;
  return await withControlLease(
    bot,
    opts.supervisor ?? skills.supervisor ?? supervisorForBot(bot),
    async (lease) => {
      const { io, journal } = runtimeHouseIO(opts);
      const until = Date.now() + Math.max(1, seconds) * 1000;
      let last: BuildStepResult = { status: "continue" };
      let steps = 0, progress = 0;
      const skipped = new Set<CompiledCell>();
      io.deferred = c => skipped.has(c) || !!opts.deferred?.(c);
      while (Date.now() < until && !opts.halted?.()) {
        lease?.check();
        last = await houseBuildStep(layout, journal, io, plan);
        lease?.check();
        steps++;
        opts.onProgress?.(last);
        if (last.status === "progress" || last.status === "reconciled") progress++;
        if (last.status === "skipped" && last.cell) {
          skipped.add(last.cell);
          opts.onSkipped?.(last.cell, new Error(last.error ?? "skipped"));
        }
        if (last.status === "complete" || last.status === "waiting") break;
      }
      return { ...last, steps, progress, verified: journal.verified.length };
    },
    { category: "use", label: "house-build" },
  );
}
