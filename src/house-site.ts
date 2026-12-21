import { existsSync,readFileSync,renameSync,writeFileSync } from "node:fs";
import type { Vec3 } from "vec3";
import { permitted, type Land } from "./land.ts";
import { air, inside, pos, xyz, type Point } from "./world.ts";
import { matchesHouseState, type CompiledCell, type HouseLayout, type HouseProject } from "./house.ts";
import {
  isSupportName, matchesBuildState, type BuildPlan,type HouseBuildIO,
} from "./house-build.ts";
import { placementCandidates } from "./house-pose.ts";

export function inConstruction(project?: HouseProject) {
  return !!project?.id && project.phase==="construction" &&
    !!project.plot.confirmedOrigin && project.execution?.importedExecutorReady===true;
}

export type SiteHome = {
  site:{base:Point;marker:Point}; bed?:Point; claimed:boolean; respawn:boolean;
  retiredBed?:Point; storage?:Point[]; cabinCleared?:boolean; workbenchAt?:Point; kilnAt?:Point;
};

export function insideClaim(project: HouseProject, p: Vec3) {
  const [x0, z0, x1, z1] = project.plot.knownHorizontalBounds;
  return p.x >= x0 && p.x <= x1 && p.z >= z0 && p.z <= z1;
}

export function requiresClaim(name: string) {
  return /(?:^|_)chest$|_bed$/.test(name);
}

/** A land permission by itself only excludes protected strips. Keep the
 * builder, its supports and the eastern stairs on the confirmed plot. */
export function constructionSite(layout:HouseLayout,home:SiteHome,land:Land) {
  const {project,bounds}=layout;
  if (!inConstruction(project) || !home.claimed || !home.respawn ||
    project.plot.marker.join()!==home.site.marker.join() ||
    project.plot.confirmedOrigin!.join()!==layout.origin.join())
    throw Error("unconfirmed house site");
  // The protected claim keeps chests and the bed; parts of the house may
  // extend beyond it (overhangs/wings) or a second claim block can double
  // the claimed area. buildBounds is an optional wider construction envelope
  // inside the confirmed world plot; it defaults to the claim bounds.
  const [x0,z0,x1,z1] = project.plot.knownHorizontalBounds;
  const [bx0,bz0,bx1,bz1] = project.plot.buildBounds ?? [x0,z0,x1,z1];
  const claimed = (p: Vec3) => insideClaim(project, p) && permitted(land, p, "home");
  const allowed = (p:Vec3) => {
    const [x,y,z] = xyz(p);
    return x>=bx0 && x<=bx1 && z>=bz0 && z<=bz1 && y>=bounds[1]-2 &&
      y<=bounds[4]+2 && permitted(land,p,"home");
  };
  // Braces, tower steps and roof eaves make a 2-block walking apron around
  // the build box necessary. Standing there never authorizes placing/digging
  // house blocks (allowed stays strict); it only lets pathfinder reach the
  // existing scaffold stairs again.
  const stand = (p:Vec3) => {
    const [x,y,z] = xyz(p);
    return x>=bx0-2 && x<=bx1+2 && z>=bz0-2 && z<=bz1+2 &&
      y>=bounds[1]-2 && y<=bounds[4]+2 && permitted(land,p,"home");
  };
  if (layout.cells.some(c=>!inside(bounds,pos(c.at)) || !allowed(pos(c.at))))
    throw Error("house outside confirmed plot");
  if (layout.cells.some(c => requiresClaim(c.name) && !claimed(pos(c.at))))
    throw Error("bed or chest outside confirmed claim");
  const base=pos(home.site.base),marker=pos(home.site.marker);
  const oldBed=home.bed && pos(home.bed);
  // Do not fill the two standing blocks at /home, the old doorway, or
  // the headroom above the old bed and the registered storage.
  const protectedAccess = (p:Vec3) => {
    const d=p.minus(base);
    if(!home.cabinCleared && d.x>=0 && d.x<=4 && d.z>=0 && d.z<=6 && d.y>=0 && d.y<=5) return true;
    if((!home.cabinCleared || oldBed?.y===base.y || home.retiredBed) && d.x===2 && d.z>=-2 && d.z<0 && d.y>=0 && d.y<=3) return true;
    const m=p.minus(marker);
    if (!home.cabinCleared && m.y>=0 && m.y<=2 && m.x>=0 && m.x<=1 && m.z>=-2 && m.z<=0) return true;
    if(p.equals(marker) || [home.workbenchAt,home.kilnAt].some(at=>at && p.equals(pos(at))))return true;
    if(oldBed && oldBed.y<=base.y+1 && p.y>=oldBed.y && p.y<=oldBed.y+2 &&
        Math.abs(p.x-oldBed.x)<=1 && Math.abs(p.z-oldBed.z)<=1) return true;
    return (home.storage??[]).some(([x,y,z])=>p.x===x && p.z===z && p.y>=y && p.y<=y+1);
  };
  // These two slabs block the only passage up to the second deck while
  // the east wedge is still there. Do not encode this as a permanent ban.
  const ramp = (c:CompiledCell,read:HouseBuildIO["readAt"]) => {
    const [x,y,z]=c.local;
    if (layout.rotation!==0 || x!==13 || y!==11 || ![2,3].includes(z)) return false;
    return [1,2,3].some(dy=>read([c.at[0],c.at[1]-dy,c.at[2]])?.name==="cobblestone");
  };
  return { allowed,stand,claimed,protectedAccess,ramp };
}

export type Site = ReturnType<typeof constructionSite>;
export type HouseReader=Pick<HouseBuildIO,"read"|"readAt"|"allowed">;

export function houseRetries(file:string, now=Date.now()) {
  const expiry = new Map<string,number>();
  const horizon = 5*60000;
  if (existsSync(file)) {
    const data = JSON.parse(readFileSync(file,"utf8")) as Record<string,number>;
    // Superseded pose failures were recorded until 2100. Access and
    // ownership are checked separately and can never expire with this list.
    for(const [key,t] of Object.entries(data))
      if(Number.isFinite(t) && t>now && t<=now+horizon) expiry.set(key,t);
  }
  const save = (time:number) => {
    for(const [k,v] of expiry) if(v<=time)expiry.delete(k);
    writeFileSync(file+".tmp",JSON.stringify(Object.fromEntries(expiry))+"\n",{mode:0o600});
    renameSync(file+".tmp",file);
  };
  return {
    active:(c:CompiledCell,t=Date.now()) => (expiry.get(c.at.join(","))??0)>t,
    skip(c:CompiledCell,error:unknown,t=Date.now()) {
      if(!/no legal placement|Server refused|house rollback stock mismatch|scaffold inaccessible/i.test(String(error)))return false;
      // A neighbouring operation can open the same stand within this shift.
      const blocked = /scaffold inaccessible/i.test(String(error));
      expiry.set(c.at.join(","),t+(blocked?horizon:/rollback/i.test(String(error))?horizon:180000));
      save(t);
      return true;
    },
    reopen(at:Point) {
      for (const key of expiry.keys()) {
        const [x,y,z]=key.split(",").map(Number);
        if(Math.max(Math.abs(at[0]-x),Math.abs(at[1]-y),Math.abs(at[2]-z))<=2)expiry.delete(key);
      }
    },
    save,
  };
}

export function eligibleFace(c:CompiledCell,read:HouseBuildIO["readAt"]) {
  const p=pos(c.at);
  return placementCandidates(c).some(({dir})=>isSupportName(read(xyz(p.minus(dir)))?.name));
}

export function constructionQueue(
  site:Site,reader:HouseReader,
  options:{
    cooling:(c:CompiledCell)=>boolean; here:()=>Vec3; count:(name:string)=>number;
    scaffold?:(c:CompiledCell)=>boolean;
    coversDeck?:(c:CompiledCell)=>boolean;
    relocated:()=>boolean; pending:()=>CompiledCell|undefined;
  },
) {
  const reserved = (c:CompiledCell) => (!options.relocated() && site.protectedAccess(pos(c.at))) ||
    site.ramp(c,reader.readAt);
  return {
    reserved,
    deferred(c:CompiledCell) {
      if(reserved(c)) return true;
      if(options.pending()===c) return false;
      if(options.cooling(c)) return true;
      // Preserve the last way into a buried deck until its replacement.
      if(options.coversDeck?.(c) && air(reader.read(c)?.name))return true;
      const actual=reader.read(c);
      if(actual?.name==="cobblestone" && options.scaffold?.(c))return false;
      // A raw beam or an empty pot belongs to us only if our journal
      // identifies an interrupted operation there.
      return !actual || (!air(actual.name) && !matchesBuildState(c,actual.name,actual.state));
    },
    priority(c:CompiledCell,item:string) {
      if(!eligibleFace(c,reader.readAt))return Infinity;
      const p=pos(c.at), here=options.here();
      const distance = Math.hypot(p.x+0.5-here.x,p.z+0.5-here.z);
      const vertical = Math.abs(p.y+0.5-here.y-1.27);
      const finishing = /^(potted_|flower_pot|.*carpet|.*banner|.*_sign|.*_bed|lever|.*_button|.*_pressure_plate)$/.test(c.name);
      return (options.count(item)>0?0:100) + (options.scaffold?.(c)?-15:0) + vertical*2.5 + distance +
        (finishing?18:0) + (c.phase==="lower"?0:2);
    },
  };
}

/** Bill for the missing operations only. A bed/door is one placement,
 * a potted flower two items, and changed fence connections need no item. */
export function houseRemainder(plan:BuildPlan,io:Pick<HouseReader,"read"|"allowed">) {
  const items:Record<string,number>={};
  const byPhase:Record<string,{matching:number;placed:number;total:number}>={};
  const add=(name:string)=>items[name]=(items[name]??0)+1;
  let unknown=0,placed=0;
  for(const [i,c] of plan.cells.entries()){
    const s=byPhase[c.phase]??={matching:0,placed:0,total:0};
    s.total++;
    const a=io.read(c);
    if(!a || !io.allowed(c)){unknown++;continue;}
    if(matchesBuildState(c,a.name,a.state)){
      s.placed++; placed++;
      if(matchesHouseState(c,a.state))s.matching++;
      continue;
    }
    const meta=plan.meta[i];
    if(meta.secondary)continue;
    // Prefer a finished stripped beam: it can be placed directly even where
    // the roof geometry makes the in-place strip interaction unreachable.
    add(meta.finish==="strip"?c.name:meta.item);
    if(meta.plantItem)add(meta.plantItem);
  }
  return {items,unknown,placed,byPhase};
}
