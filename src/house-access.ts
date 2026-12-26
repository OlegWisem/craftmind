import {setTimeout as delay} from "node:timers/promises";
import type {Vec3} from "vec3";
import {air,pos,xyz,type Point} from "./world.ts";
import {directions} from "./land.ts";
import {
  runControlAction,
  supervisorForBot,
  withControlLease,
  type Skills,
} from "./skills.ts";
import type {HouseLayout} from "./house.ts";
import type {HouseReader,Site} from "./house-site.ts";
import {accessRoute,removableSupport,temporaryCell,type ScaffoldBook} from "./house-scaffold.ts";
import {checkBuilder,dryStand,reachHouseBlock,sight,walkHouse} from "./house-approach.ts";
import {placeHouseCell} from "./house-place.ts";
import {alignTo} from "./walk.ts";

export type AccessWork = {
  s:Skills;reader:HouseReader;site:Site;book:ScaffoldBook;layout:HouseLayout;halted:()=>boolean;
};

export async function removeScaffold(work:AccessWork,at:Point) {
  const {s,site,reader,book,halted}=work;
  return await withControlLease(
    s.b,
    s.supervisor ?? supervisorForBot(s.b),
    async (lease) => {
  const p=pos(at),b=s.b;
  const allowed=(feet:Vec3)=> site.stand(feet) &&
    !(feet.x===p.x && feet.z===p.z && feet.y===p.y+1) &&
    ![feet,feet.offset(0,-1,0)].some(q=>/^(ladder|vine)$/.test(b.blockAt(q)?.name??""));
  if(!book.role(at)||!site.allowed(p)||site.protectedAccess(p))return false;
  const safe=()=>removableSupport(p,reader.readAt,[b.entity.position,...Object.values(b.entities)
    .filter(e=>e.isValid && (e.type==="player" || e.type==="mob")).map(e=>e.position)]);
  checkBuilder(s,halted);
  // Keep the line-of-sight requirement (so we never start an unsafe dig),
  // but let walkHouse fall back to the plain pathfinder when the strict
  // dryStand filter cannot route from the ground floor up to the deck.
  try {await reachHouseBlock(s,p,allowed,halted,()=>true,false,true);}
  catch(error) {
    checkBuilder(s,halted);
    if(!/path |walk stuck|walk stalled|out of reach|movement stalled/.test(String(error)))throw error;
    try {await reachHouseBlock(s,p,allowed,halted,()=>true,true,true);}
    catch(fallback) {
      checkBuilder(s,halted);
      if(!/path |walk stuck|walk stalled|out of reach|movement stalled/.test(String(fallback)))throw fallback;
      console.log("SCAFFOLD_REACH_FAIL", JSON.stringify(p), String(error).slice(0,160), "pos", JSON.stringify(xyz(b.entity.position)));
      return false;
    }
  }
  if(!safe())return false;
  const tool=["stone_pickaxe","iron_pickaxe","diamond_pickaxe"].map(name=>b.inventory.items().find(i=>i.name===name)).find(Boolean);
  if(!tool)return false;
  await runControlAction(b, () => b.equip(tool,"hand"), { cleanup: "use" });
  await runControlAction(b, () => b.lookAt(p.offset(0.5,0.5,0.5),true), {
    cleanup: "control",
  });
  try{
    await book.remove(at,async()=>{
      checkBuilder(s,halted);
      lease?.check();
      const block=b.blockAt(p);
      const eye=b.entity.position.offset(0,1.62,0);
      if(block?.name!=="cobblestone"||!safe()||
        (!sight(b,eye,p,p.offset(0.5,0.5,0.5)) && !b.canSeeBlock(block))||
        b.heldItem?.name!==tool.name || eye.distanceTo(p.offset(0.5,0.5,0.5))>4.6)
        throw Error("unsafe scaffold removal");
      await runControlAction(b, () => b.dig(block,true), { cleanup: "dig" });
      await runControlAction(b, () => delay(250), { cleanup: "dig" });
    });
  }catch(error){
    if(error instanceof Error && error.name === "ControlStaleError") throw error;
    if(/unsafe scaffold removal/.test(String(error))){
      const dbg=b.blockAt(p);
      console.log("SCAFFOLD_UNSAFE",JSON.stringify(p),"pos",JSON.stringify(xyz(b.entity.position)),"canSee",!!dbg&&b.canSeeBlock(dbg),"eye",b.entity.position.offset(0,1.62,0).distanceTo(p.offset(0.5,0.5,0.5)));
      return false;
    }
    throw error;
  }
  return true;
    },
    { category: "dig", label: "remove-scaffold" },
  );
}

/** Crouch on a full owned block to extend a horizontal walkway by one
 * block. No jump, sprint, digging, or water movement. */
async function extendFromEdge(work:AccessWork,p:Vec3) {
  const {s,site,halted,book}=work,b=s.b;
  const anchor=directions.map(d=>p.minus(d)).filter(q=>book.role(xyz(q)) &&
    b.blockAt(q)?.name==="cobblestone" && dryStand(b,q.offset(0,1,0),site.stand))
    .sort((a,c)=>a.distanceTo(b.entity.position)-c.distanceTo(b.entity.position))[0];
  if(!anchor)throw Error("no legal placement for extension");
  const dir=p.minus(anchor),stand=anchor.offset(0,1,0);
  await walkHouse(s,[stand],site.stand,22000,halted);
  await runControlAction(
    b,
    () => alignTo(b,stand.x+0.5,stand.z+0.5,()=>checkBuilder(s,halted),0.08,1800),
    { cleanup: "control" },
  );
  const item=b.inventory.items().find(i=>i.name==="cobblestone");
  if(!item)throw Error("no scaffold stock");
  await runControlAction(b, () => b.equip(item,"hand"), { cleanup: "use" });
  const check=()=>{
    checkBuilder(s,halted);
    if(!b.entity.onGround || !site.stand(b.entity.position) ||
      Math.abs(b.entity.position.y-stand.y)>0.05 || b.blockAt(anchor)?.name!=="cobblestone")
      throw Error("unsafe scaffold footing");
  };
  b.clearControlStates();
  const centre=stand.offset(0.5,0,0.5);
  const point=anchor.offset(0.5,0.5,0.5).plus(dir.scaled(0.5));
  try {
    b.setControlState("sneak",true);
    await runControlAction(b, () => delay(150), { cleanup: "control" });
    await runControlAction(b, () => b.look(Math.atan2(-dir.x,-dir.z),0,true), {
      cleanup: "control",
    });
    const deadline=Date.now()+2400;
    while(b.entity.position.minus(centre).dot(dir)<0.56){
      check();
      if(Date.now()>deadline)throw Error("scaffold edge inaccessible");
      b.setControlState("forward",true);
      await runControlAction(b, () => delay(40), { cleanup: "control" });
    }
    b.setControlState("forward",false);
    await runControlAction(b, () => delay(180), { cleanup: "control" });
    check();
    const support=b.blockAt(anchor);
    if(!support || !air(b.blockAt(p)?.name) || b.heldItem?.name!=="cobblestone" ||
        !sight(b,b.entity.position.offset(0,1.27,0),anchor,point))
      throw Error("scaffold edge changed");
    await runControlAction(b, () => b.placeBlock(support,dir), {
      cleanup: "use",
    });
    await runControlAction(b, () => delay(250), { cleanup: "use" });
  } finally {
    b.setControlState("forward",false);
    // Either the new block is underfoot or we must back up before
    // releasing sneak. The prior stand was checked before walking out.
    if(b.entity.onGround && b.blockAt(p)?.name!=="cobblestone" &&
        b.blockAt(anchor)?.name==="cobblestone" && !halted()){
      try {
        await runControlAction(b, () => b.look(Math.atan2(-dir.x,-dir.z),0,true), {
          cleanup: "control",
        });
        b.setControlState("back",true);
        await runControlAction(b, () => delay(360), { cleanup: "control" });
      } catch (error) {
        if (error instanceof Error && error.name === "ControlStaleError")
          throw error;
        // Cancellation cleanup must still clear controls below.
      }
    }
    b.clearControlStates();
  }
}

export async function addScaffold(work:AccessWork,at:Point,role:"access"|"support"){
  const {s,layout,site,book,halted}=work,b=s.b;
  return await withControlLease(
    b,
    s.supervisor ?? supervisorForBot(b),
    async (lease) => {
  const p=pos(at);
  if(!site.allowed(p)||!air(b.blockAt(p)?.name)||!s.count("cobblestone"))return false;
  await book.place(at,role,async()=>{
    checkBuilder(s,halted);
    lease?.check();
    const overhang = !b.blockAt(p.offset(0,-1,0))?.shapes.length &&
      directions.some(d=>book.role(xyz(p.minus(d))) && dryStand(b,p.minus(d).offset(0,1,0),site.stand));
    if(overhang && role==="access")await extendFromEdge(work,p);
    else await placeHouseCell(b,s,temporaryCell(layout,at),"cobblestone",undefined,undefined,site.stand,halted);
  });
  return true;
    },
    { category: "use", label: "add-scaffold" },
  );
}

export async function extendAccess(work:AccessWork) {
  const {s,layout,site,reader,book}=work;
  return await withControlLease(
    s.b,
    s.supervisor ?? supervisorForBot(s.b),
    async () => {
  for(const at of accessRoute(layout,site)) {
    if(book.role(at))continue;
    if(!air(reader.readAt(at)?.name))return false;
    return addScaffold(work,at,"access");
  }
  return false;
    },
    { category: "use", label: "extend-access" },
  );
}
