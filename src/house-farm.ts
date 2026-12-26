import {setTimeout as delay} from "node:timers/promises";
import {Vec3} from "vec3";
import {
  runControlAction,
  supervisorForBot,
  withControlLease,
  type Skills,
} from "./skills.ts";
import type {ControlLease, ControlSupervisor} from "./supervisor.ts";
import {air,inside,pos,type Point} from "./world.ts";
import {checkBuilder,dryStand,walkHouse,type StandFilter} from "./house-approach.ts";
import {
  CROPS,CROP_LIST,chooseFoodCrop,cropFor,
  type CropDefinition,type CropName,type CropTally,
} from "./survival.ts";

export type Farmer={
  skills:Skills;plots:Point[];allowed:StandFilter;cooldowns:Map<string,number>;
  limit?:number;deadline:number;halted:()=>boolean;radius?:number;origin:Vec3;
  /** Crop positions belonging to the house footprint: harvest to clear
   * them (even immature) and never replant there. */
  clear?:(p:Vec3)=>boolean;
  /** Explicit supervisor override for standalone calls. */
  supervisor?:ControlSupervisor;
};
export type HomeCropJob=Farmer&{
  /** Crop to manage; defaults to every supported crop in the plots. */
  crop?:CropDefinition|CropName|"mixed"|"auto"|string;
  /** Seed/produce units kept back from planting. Defaults to one. */
  reserve?:number;
  /** Legacy wheat behaviour: stop rather than harvest without replant stock. */
  requireSeedsToHarvest?:boolean;
  /** Count immature plots as skipped (legacy wheat did not). */
  countImmatureSkipped?:boolean;
  log?:(kind:string,message:string)=>void;
};
export type HarvestHomeCropResult={
  harvested:number;cleared:number;replanted:number;skipped:number;gained:number;
  deltas:Record<string,number>;
  byCrop:Record<CropName,CropTally>;
};

function cropMature(block:{name?:string;getProperties?:()=>Record<string,unknown>}|null|undefined,crop:CropDefinition){
  if(!block||block.name!==crop.block)return false;
  const age=Number(block.getProperties?.()?.age);
  return Number.isFinite(age)&&age>=crop.age;
}
function emptyTally():Record<CropName,CropTally>{
  return {
    wheat:{harvested:0,replanted:0,skipped:0,gained:0},
    carrot:{harvested:0,replanted:0,skipped:0,gained:0},
    potato:{harvested:0,replanted:0,skipped:0,gained:0},
    beetroot:{harvested:0,replanted:0,skipped:0,gained:0},
  };
}
function fieldCropCounts(s:Skills,plots:Vec3[]):Record<CropName,number>{
  const out:Record<CropName,number>={wheat:0,carrot:0,potato:0,beetroot:0};
  for(const p of plots){
    const crop=cropFor(s.b.blockAt(p)?.name??s.read(p));
    if(crop)out[crop.name]++;
  }
  return out;
}
function availableCropSeeds(s:Skills):Record<string,number>{
  const out:Record<string,number>={};
  for(const crop of CROP_LIST){
    for(const item of new Set([crop.seed,crop.replant])){
      const count=s.count(item);
      if(count>0)out[item]=Math.max(out[item]??0,count);
    }
  }
  return out;
}

/** Collect nearby crop drops when the client exposes item entities. Fake
 * clients and already-auto-collected drops simply skip this bounded check. */
async function collectHomeDrops(job:HomeCropJob,p:Vec3,crop:CropDefinition,
  allowed:(p:Vec3)=>boolean,lease?:ControlLease){
  const {skills:s,halted,deadline}=job,b=s.b;
  if(typeof b.nearestEntity!=="function")return;
  for(let pass=0;pass<2;pass++){
    let found=false;
    for(const item of new Set([crop.produce,crop.seed])){
      const drop=b.nearestEntity((e:any)=>
        e?.name==="item"&&e.isValid!==false&&
        e.getDroppedItem?.()?.name===item&&
        e.position.distanceTo(p)<4);
      if(!drop)continue;
      found=true;
      const feet=drop.position.offset(0,0.15,0).floored();
      try{
        if(dryStand(b,feet,allowed))
          await runControlAction(b,
            () => walkHouse(s,[feet],allowed,Math.min(3000,Math.max(1,deadline-Date.now())),
              ()=>halted()||Date.now()>deadline,8),
            { cleanup: "control" });
        await runControlAction(b, () => delay(300), { cleanup: "control" });
      }catch{
        lease?.check();
        await delay(200);
      }
    }
    if(!found)break;
  }
}

/** Harvest every mature crop in the registered plots, clear footprint crops,
 * collect drops and immediately replant from seed/produce stock while keeping
 * the configured reserve. Immature and unreachable plots are skipped. */
export async function harvestHomeCrop(job:HomeCropJob):Promise<HarvestHomeCropResult>{
  const {skills:s}=job;
  return await withControlLease(
    s.b,
    job.supervisor??s.supervisor??supervisorForBot(s.b),
    async (lease):Promise<HarvestHomeCropResult>=>{
  const {cooldowns,plots,deadline,origin,halted}=job,b=s.b;
  let explicit:CropDefinition|undefined;
  if(job.crop){
    const requested=String(typeof job.crop==="string"?job.crop:job.crop.name).toLowerCase();
    if(requested!=="mixed"&&requested!=="auto"){
      explicit=typeof job.crop==="string"?cropFor(job.crop):job.crop;
      if(!explicit)throw Error("unknown crop: "+String(job.crop));
    }
  }
  const reserve=Math.max(0,Math.floor(job.reserve??1));
  const limit=job.limit??Number.POSITIVE_INFINITY;
  const log=job.log??(()=>{});
  const clear=(p:Vec3)=>!!job.clear?.(p);
  const allowed=(p:Vec3)=>job.allowed(p)&&inside(s.z.build,p);
  const safe=(p:Vec3)=>allowed(p)&&allowed(p.minus(new Vec3(0,1,0)))&&
    s.read(p.minus(new Vec3(0,1,0)))==="farmland";
  const check=()=>{checkBuilder(s,halted,8);lease?.check();};
  const key=(crop:CropDefinition|undefined,p:Vec3)=>(crop?.name??"crop")+":"+p;
  const tracked=explicit?[explicit]:CROP_LIST;
  const trackedItems=new Set<string>();
  for(const crop of tracked){
    trackedItems.add(crop.seed);
    trackedItems.add(crop.produce);
    trackedItems.add(crop.replant);
  }
  const before=new Map<string,number>();
  for(const item of trackedItems)before.set(item,s.count(item));
  const byCrop=emptyTally();
  let harvested=0,cleared=0,replanted=0,skipped=0;

  const plotsVec=plots.map(pos);
  const maturity=(p:Vec3)=>{
    const raw=b.blockAt(p);
    const crop=cropFor(raw?.name??s.read(p));
    return crop&&cropMature(raw,crop)?1:0;
  };
  const candidates=plotsVec.filter(p=>
    p.distanceTo(origin)<=(job.radius??24)&&safe(p)&&inside(s.z.build,p)
  ).sort((p,q)=>maturity(q)-maturity(p)||
    p.distanceTo(b.entity.position)-q.distanceTo(b.entity.position));

  for(const p of candidates){
    if(harvested+cleared>=limit||replanted>=limit||Date.now()>deadline||halted())break;
    const raw=b.blockAt(p);
    const name=raw?.name??s.read(p)??"air";
    const crop=cropFor(raw?.name??name);
    const mustClear=clear(p);
    if(explicit&&crop&&crop.name!==explicit.name&&!mustClear)continue;
    if(!crop&&!air(name)){
      // Old wheat behaviour only handled crop cells, air cells and clear marks.
      continue;
    }
    const mature=crop?cropMature(raw,crop):false;
    if(crop&&!mature&&!mustClear){
      if(job.countImmatureSkipped!==false){
        skipped++;
        byCrop[crop.name].skipped++;
      }
      continue;
    }
    let selectedCrop:CropDefinition|undefined=crop??explicit;
    if(!selectedCrop&&air(name)){
      const stockNow=availableCropSeeds(s);
      const existing=fieldCropCounts(s,plotsVec);
      let plan=chooseFoodCrop({availableSeeds:stockNow,existingCrops:existing,foodStock:0,plots:1,reserve});
      if(!plan||plan.plantable<=0)
        plan=chooseFoodCrop({availableSeeds:stockNow,existingCrops:{},foodStock:0,plots:1,reserve});
      if(!plan||plan.plantable<=0){
        if(job.requireSeedsToHarvest)break;
        if(job.countImmatureSkipped!==false)skipped++;
        continue;
      }
      selectedCrop=plan.crop;
    }
    if(!selectedCrop){
      if(job.requireSeedsToHarvest)break;
      continue;
    }
    if((cooldowns.get(key(selectedCrop,p))??0)>Date.now())continue;
    if(job.requireSeedsToHarvest&&!mustClear){
      if(s.count(selectedCrop.replant)<=reserve)break;
    }
    if(!mustClear){
      const slots=typeof b.inventory.emptySlotCount==="function"?b.inventory.emptySlotCount():1;
      if(slots<=0)break;
    }
    if(!crop&&s.count(selectedCrop.replant)<=reserve){
      if(job.requireSeedsToHarvest)break;
      if(job.countImmatureSkipped!==false){
        skipped++;
        byCrop[selectedCrop.name].skipped++;
      }
      continue;
    }
    try{
      check();
      const stands=[p,p.offset(1,0,0),p.offset(-1,0,0),p.offset(0,0,1),p.offset(0,0,-1)]
        .filter(q=>dryStand(b,q,allowed));
      if(!stands.length)throw Error("no dry harvest stand");
      await runControlAction(b,
        () => walkHouse(s,stands,allowed,Math.min(6500,Math.max(1,deadline-Date.now())),halted,8),
        { cleanup: "control" });
      check();
      if(!safe(p))throw Error("plot changed");
      const mustClearNow=clear(p);
      const rawNow=b.blockAt(p);
      const nameNow=rawNow?.name??s.read(p)??"air";
      const cropNow=cropFor(rawNow?.name??nameNow);
      const matureNow=cropNow?cropMature(rawNow,cropNow):false;
      if((matureNow||mustClearNow)&&cropNow){
        const block=b.blockAt(p)!;
        if(!b.canDigBlock(block)||b.entity.position.distanceTo(p.offset(0.5,0,0.5))>1.8)
          throw Error(cropNow.block+" out of reach");
        await runControlAction(b, () => b.dig(block,true), { cleanup: "dig" });
        await runControlAction(b, () => delay(350), { cleanup: "dig" });
        if(!air(s.read(p)))throw Error("harvest unconfirmed");
        await collectHomeDrops(job,p,cropNow,allowed,lease);
        if(matureNow){
          harvested++;
          byCrop[cropNow.name].harvested++;
          log("harvest",cropNow.name+" "+p);
        }else{
          cleared++;
        }
      }
      if(mustClearNow)continue;
      const sowCrop=cropNow??selectedCrop;
      if(!sowCrop)continue;
      if(s.count(sowCrop.replant)<=reserve){
        if(!cropNow&&job.countImmatureSkipped!==false){
          skipped++;
          byCrop[sowCrop.name].skipped++;
        }
        continue;
      }
      const seed=b.inventory.items().find(i=>i.name===sowCrop.replant);
      if(!seed||!air(s.read(p))){
        if(cropNow)continue;
        skipped++;
        byCrop[sowCrop.name].skipped++;
        continue;
      }
      await runControlAction(b, () => b.equip(seed,"hand"), { cleanup: "use" });
      check();
      if(!safe(p)||!air(s.read(p)))throw Error("sowing site changed");
      await runControlAction(b,
        () => b.placeBlock(b.blockAt(p.minus(new Vec3(0,1,0)))!,new Vec3(0,1,0)),
        { cleanup: "use" });
      await runControlAction(b, () => delay(240), { cleanup: "use" });
      if(s.read(p)!==sowCrop.block)throw Error("sowing unconfirmed");
      replanted++;
      byCrop[sowCrop.name].replanted++;
      log("sow",sowCrop.name+" "+p);
      cooldowns.delete(key(sowCrop,p));
    }catch(error){
      check();
      skipped++;
      if(selectedCrop)byCrop[selectedCrop.name].skipped++;
      cooldowns.set(key(selectedCrop,p),Date.now()+90000);
      console.log((selectedCrop?.block??"CROP").toUpperCase()+"_SKIP",String(error).slice(0,100));
    }
  }

  const deltas:Record<string,number>={};
  for(const item of trackedItems){
    const delta=s.count(item)-(before.get(item)??0);
    if(delta!==0)deltas[item]=delta;
  }
  for(const crop of tracked)
    byCrop[crop.name].gained=Math.max(0,deltas[crop.produce]??0);
  let gained=0;
  for(const crop of tracked)gained+=Math.max(0,deltas[crop.produce]??0);
  return {harvested,cleared,replanted,skipped,gained,deltas,byCrop};
    },
    { category: "dig", label: "harvest-home-crop" },
  );
}

export async function harvestHomeWheat(job:Farmer){
  const s=job.skills;
  return await withControlLease(
    s.b,
    job.supervisor??s.supervisor??supervisorForBot(s.b),
    async () => {
      const result=await harvestHomeCrop({
        ...job,
        crop:CROPS.wheat,
        reserve:0,
        requireSeedsToHarvest:true,
        countImmatureSkipped:false,
      });
      return {
        harvested:result.harvested,
        cleared:result.cleared,
        replanted:result.replanted,
        skipped:result.skipped,
        gained:result.gained,
      };
    },
    { category: "dig", label: "harvest-home-wheat" },
  );
}
