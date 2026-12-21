import {setTimeout as delay} from "node:timers/promises";
import {Vec3} from "vec3";
import type {Skills} from "./skills.ts";
import {air,inside,pos,type Point} from "./world.ts";
import {checkBuilder,dryStand,walkHouse,type StandFilter} from "./house-approach.ts";

type Farmer={
  skills:Skills;plots:Point[];allowed:StandFilter;cooldowns:Map<string,number>;
  limit:number;deadline:number;halted:()=>boolean;radius?:number;origin:Vec3;
  /** Crop positions belonging to the house footprint: harvest to clear
   * them (even immature) and never replant there. */
  clear?:(p:Vec3)=>boolean;
};

/** A partial roof can leave a ripe plot visible but physically cut off.
 * Harvest from the dry edge and try the next registered plot if it fails. */
export async function harvestHomeWheat(job:Farmer){
  const {skills:s,cooldowns,plots,deadline,limit,origin,halted}=job,b=s.b;
  const before=s.count("wheat");
  const up=new Vec3(0,1,0);
  const allowed=(p:Vec3)=>job.allowed(p)&&inside(s.z.build,p);
  const key=(p:Vec3)=>"wheat:"+p;
  const ripe=(p:Vec3)=>{
    const block=b.blockAt(p);
    return block?.name==="wheat" && Number(block.getProperties().age)===7;
  };
  const safe=(p:Vec3)=>allowed(p)&&allowed(p.minus(up))&&s.read(p.minus(up))==="farmland";
  const clear=(p:Vec3)=>!!job.clear?.(p);
  const candidates=plots.map(pos).filter(p=>
    p.distanceTo(origin)<=(job.radius??24) && safe(p) &&
    (ripe(p)||air(s.read(p))||clear(p)) && (cooldowns.get(key(p))??0)<=Date.now()
  ).sort((p,q)=>Number(ripe(q))-Number(ripe(p)) ||
    p.distanceTo(b.entity.position)-q.distanceTo(b.entity.position));
  let harvested=0,cleared=0,replanted=0,skipped=0;
  const check=()=>checkBuilder(s,halted,8);
  for(const p of candidates){
    if(harvested+cleared>=limit || replanted>=limit || Date.now()>deadline || halted())break;
    if(!clear(p) && (!s.count("wheat_seeds") || !b.inventory.emptySlotCount()))break;
    check();
    try {
      const stands=[p,p.offset(1,0,0),p.offset(-1,0,0),p.offset(0,0,1),p.offset(0,0,-1)]
        .filter(q=>dryStand(b,q,allowed));
      if(!stands.length)throw Error("no dry harvest stand");
      await walkHouse(s,stands,allowed,Math.min(6500,Math.max(1,deadline-Date.now())),halted,8);
      check();
      if(!safe(p))throw Error("plot changed");
      const mustClear=clear(p);
      const mature=ripe(p);
      if(mature||mustClear){
        const block=b.blockAt(p)!;
        if(block.name==="wheat"){
          if(!b.canDigBlock(block) || b.entity.position.distanceTo(p.offset(0.5,0,0.5))>1.8)
            throw Error("wheat out of reach");
          await b.dig(block,true);
          await delay(350);
          if(!air(s.read(p)))throw Error("harvest unconfirmed");
          if(mature)harvested++; else cleared++;
        }
      }
      if(mustClear)continue;
      const seed=b.inventory.items().find(i=>i.name==="wheat_seeds");
      if(!seed||!air(s.read(p)))continue;
      await b.equip(seed,"hand");
      check();
      if(!safe(p)||!air(s.read(p)))throw Error("sowing site changed");
      await b.placeBlock(b.blockAt(p.minus(up))!,up);
      await delay(240);
      if(s.read(p)!=="wheat")throw Error("sowing unconfirmed");
      replanted++;
      cooldowns.delete(key(p));
    }catch(error){
      check();
      skipped++;
      cooldowns.set(key(p),Date.now()+90000);
      console.log("WHEAT_SKIP",String(error).slice(0,100));
    }
  }
  return {harvested,cleared,replanted,skipped,gained:s.count("wheat")-before};
}
