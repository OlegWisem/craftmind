import type { Resource } from "./scouting.ts";
import type { Stock } from "./house-production.ts";

/** Stock has already been deducted in productionBill. Several hundred
 * planks in the walls should not trigger another 600-log order. */
export function houseTripGoal(raw:Stock,wood:string,round:number):Resource|undefined{
  const log=(wood+"_log") as Resource;
  const needs:Resource[]=[];
  if(raw[log]>0)needs.push(log,log,log);
  for(const name of ["birch_log","jungle_log","oak_log","spruce_log","dark_oak_log","acacia_log"] as const)
    if(name!==log && raw[name]>0)needs.push(name);
  if(raw.clay_ball>0)needs.push("clay");
  // Only beds still require string, through the white wool recipe.
  if(raw.string>0)needs.push("white_wool");
  return needs[round%needs.length];
}

export type RoofStone="deepslate"|"blackstone";
export function roofDrop(name:string) {
  if(name==="deepslate")return "cobbled_deepslate";
  if(name==="blackstone")return "blackstone";
}

export type RoofTrip={
  stone:RoofStone; start:number; need:number; best:number;
  dryCuts:number; stalled:number; started:number;
};
export function startRoofTrip(raw:Stock,carried:Stock,now=Date.now()):RoofTrip|undefined {
  const stone=raw.cobbled_deepslate>0?"deepslate":raw.blackstone>0?"blackstone":undefined;
  if(!stone)return;
  const item=roofDrop(stone)!;
  return {stone,start:carried[item]??0,need:Math.min(96,raw[item]),
    best:0,dryCuts:0,stalled:0,started:now};
}
export function observeRoofTrip(t:RoofTrip,x:{count:number;cuts:number;lower:boolean;exhausted:boolean;moved:boolean},now=Date.now()){
  const gained=x.count-t.start;
  if(gained>=t.need)return "delivered";
  if(gained>t.best) {
    t.best=gained;
    t.stalled=0;
    t.dryCuts=0;
  } else {
    if(x.lower)t.dryCuts+=x.cuts;
    t.stalled=x.exhausted || (!x.cuts&&!x.moved)?t.stalled+1:0;
  }
  // A fruitless deepslate sweep must not monopolise the whole life loop:
  // three minutes without a delivery is enough to fall back to other work.
  if(t.dryCuts>=48 || t.stalled>=3 || now-t.started>3*60000)return "try-other-source";
  return "continue";
}

export type TripKit={health:number;food:number;meals:number;missingArmor:number;torches:number;slots:number;weapon:boolean};
export function safeMaterialTrip(kit:TripKit){
  return !!(kit.health>=18 && kit.food>=16 && kit.meals>=4 && !kit.missingArmor &&
    kit.torches>=8 && kit.slots>=4 && kit.weapon);
}
