import {copyFileSync,existsSync,readFileSync,renameSync,writeFileSync} from "node:fs";
import {Vec3} from "vec3";
import {air,pos,xyz,type Point} from "./world.ts";
import {directions} from "./land.ts";
import type {CompiledCell,HouseLayout} from "./house.ts";
import {type BuildPlan,type BuildJournal,type HouseBuildIO} from "./house-build.ts";
import type {Site} from "./house-site.ts";

type Role="deck"|"ramps"|"pile"|"bridge"|"access"|"support";
type Entry={at:Point;role:Role};
type Operation={op:"place"|"remove";entry:Entry;before:number};
type Ledger={hash:string;blocks:Entry[];pending?:Operation};
type Reader=HouseBuildIO["readAt"];

export function scaffoldBook(file:string,model:{
  layout:HouseLayout;source:BuildPlan;plan:BuildPlan;journal:BuildJournal;site:Site;read:Reader;
  count:()=>number; previous?:BuildPlan;
}){
  const {layout,source,plan,journal,site,read,count}=model;
  const planned = new Set(plan.cells.map(c=>c.at.join()));
  const fresh=!existsSync(file);
  const book:Ledger=fresh?{hash:plan.hash,blocks:[]}
    :JSON.parse(readFileSync(file,"utf8"));
  const upgrade=book.hash!==plan.hash && book.hash===model.previous?.hash && !book.pending &&
    model.previous.cells.length===planned.size && model.previous.cells.every(c=>planned.has(c.at.join()));
  if((book.hash!==plan.hash && !upgrade) || plan.hash!==journal.hash)throw Error("house scaffolding site changed");
  const save=()=>{
    writeFileSync(file+".tmp",JSON.stringify(book)+"\n",{mode:0o600});
    renameSync(file+".tmp",file);
  };
  const tracked=new Map(book.blocks.map(e=>[e.at.join(),e]));
  if(tracked.size!==book.blocks.length||book.blocks.some(e=>!site.allowed(pos(e.at))))
    throw Error("invalid scaffold inventory");
  const reconcile=()=>{
    const op=book.pending;
    if(!op)return;
    const {at}=op.entry, key=at.join(), actual=read(at)?.name;
    if(!site.allowed(pos(at)) || !actual)throw Error("unloaded or unapproved scaffold");
    if(op.op==="place"){
      if(actual==="cobblestone" && count()===op.before-1)tracked.set(key,op.entry);
      else if(!air(actual))throw Error("scaffold placement needs reconciliation");
    }else if(op.op==="remove"){
      if(air(actual))tracked.delete(key);
      else if(actual!=="cobblestone")throw Error("scaffold removal needs reconciliation");
    }
    book.blocks=[...tracked.values()];
    delete book.pending;
    save();
  };
  reconcile();
  // Retire missing or replaced entries. A new cobble put in a vacated cell
  // by anyone else must not inherit our old authority.
  for(const [key,e] of tracked){
    const block=read(e.at);
    if(!block)throw Error("unloaded recorded scaffold");
    if(block.name!=="cobblestone")tracked.delete(key);
  }
  if(upgrade){
    const backup=file+"."+book.hash+".bak";
    if(!existsSync(backup))copyFileSync(file,backup);
    book.hash=plan.hash;
  }
  if(fresh || upgrade || tracked.size!==book.blocks.length){
    book.blocks=[...tracked.values()];
    save();
  }
  const action=async(op:Operation["op"],entry:Entry,click:()=>Promise<void>)=>{
    const key=entry.at.join(), p=pos(entry.at);
    if(book.pending || !site.allowed(p) || site.protectedAccess(p))throw Error("protected scaffold");
    if(op==="place"){
      if(planned.has(key)||tracked.has(key)||!air(read(entry.at)?.name)||!count())
        throw Error("occupied or planned scaffold");
    } else if(!tracked.has(key)||read(entry.at)?.name!=="cobblestone")
      throw Error("unregistered scaffold");
    book.pending={op,entry,before:count()};
    save();
    try {await click();} finally {reconcile();}
    if(tracked.has(key)!==(op==="place"))throw Error("scaffold operation unconfirmed");
  };
  return {
    entries:()=>[...tracked.values()],
    role:(p:Point)=>tracked.get(p.join())?.role,
    async place(at:Point,role:"access"|"support",click:()=>Promise<void>){
      await action("place",{at,role},click);
    },
    async remove(at:Point,click:()=>Promise<void>){
      const entry=tracked.get(at.join());
      if(!entry)throw Error("unregistered scaffold");
      await action("remove",entry,click);
    },
  };
}

export type ScaffoldBook=ReturnType<typeof scaffoldBook>;

const aboveSensitive=/^(sand|red_sand|gravel|.*concrete_powder|.*anvil|torch|redstone_wire|flower_pot|potted_.*|.*_door|.*_bed|.*_carpet|.*_pressure_plate|.*_sign|.*_banner|.*_sapling|.*_rail|rail|wheat|scaffolding|.*candle|.*lantern|.*_skull|.*_head|chest|furnace|barrel)$/;
const sideSensitive=/^(.*wall_torch|.*wall_sign|.*wall_banner|.*_button|ladder|tripwire_hook|lever|vine|.*wall_head|.*wall_skull)$/;
const up=new Vec3(0,1,0);

export function removableSupport(p:Vec3,read:Reader,actors:Vec3[]){
  if(actors.some(a=>Math.abs(a.x-p.x-0.5)<1 && Math.abs(a.z-p.z-0.5)<1 &&
    a.y>=p.y-0.5 && a.y<=p.y+2.5))return false;
  for(const d of [...directions,up,up.scaled(-1)]){
    const block=read(xyz(p.plus(d)));
    if(!block || /^(water|lava|bubble_column)$/.test(block.name) || String(block.state.waterlogged)==="true")
      return false;
    if(d.y===1 && (aboveSensitive.test(block.name) || block.name==="lever" || block.name.endsWith("_button")))return false;
    if(!d.y && sideSensitive.test(block.name)){
      const outward=d.x>0?"east":d.x<0?"west":d.z>0?"south":"north";
      if(block.name!=="lever" || block.state.face!=="wall" ||
        !block.state.facing || block.state.facing===outward)return false;
    }
    if(d.y===-1 && (/hanging_sign$|_button$|^lever$/.test(block.name) ||
      (/lantern$/.test(block.name) && String(block.state.hanging)!=="false")))return false;
  }
  return true;
}

/** Never occupy a planned block to reach the next floor. Connect the
 * existing eastern stairs to two narrow walkways above the lower eaves. */
export function accessRoute(layout:HouseLayout,site:Site) {
  const path:Point[]=[];
  const occupied=new Set(layout.cells.map(c=>c.at.join()));
  const add=(x:number,y:number,z:number)=>{
    const p=pos(layout.origin).offset(x,y,z);
    if(!site.allowed(p) || site.protectedAccess(p) || occupied.has(xyz(p).join()))return;
    if(!path.some(q=>pos(q).equals(p)))path.push(xyz(p));
  };
  if(layout.rotation!==0)return path;
  for(let i=1;i<=9;i++){
    add(14,4+i,9-i);
    add(14,5+i,9-i);
  }
  for(let x=13;x>=11;x--)add(x,14,0);
  for(let z=1;z<=15;z++)add(11,14,z);
  for(let i=1;i<=3;i++){
    add(11,13+i,i);
    add(11,14+i,i);
  }
  for(let z=4;z<=15;z++)add(11,17,z);
  return path;
}

export function temporaryCell(layout:HouseLayout,at:Point,name="cobblestone"):CompiledCell {
  return {at,local:xyz(pos(at).minus(pos(layout.origin))),name,state:{},phase:"temporary"};
}

/** Work from an exposed edge toward a buried conflict. Traverse only
 * recorded deck blocks outside the blueprint. Leave the ramp and route
 * between floors in service until the roof has been reached. */
export function deckOpenings(layout: HouseLayout, entries:Entry[], read:Reader) {
  const planned=new Set(layout.cells.map(c=>c.at.join()));
  const free=new Map(entries.filter(e=>e.role==="deck"&&!planned.has(e.at.join()))
    .map(e=>[e.at.join(),e.at]));
  const queue=entries.filter(e=>e.role==="deck"&&planned.has(e.at.join())).map(e=>e.at);
  const seen=new Set(queue.map(at=>at.join()));
  const result:Point[]=[];
  for(const at of queue){
    for(const dir of directions){
      const p=pos(at).plus(dir),key=xyz(p).join();
      if(seen.has(key)||!free.has(key)||read(xyz(p))?.name!=="cobblestone")continue;
      seen.add(key);
      if(!removableSupport(p,read,[]))continue;
      queue.push(xyz(p));
      if([...directions,up,up.scaled(-1)].some(d=>air(read(xyz(p.plus(d)))?.name)))
        result.push(xyz(p));
    }
  }
  return result;
}
