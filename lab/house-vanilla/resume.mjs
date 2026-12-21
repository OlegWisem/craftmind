import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
import {Vec3} from "vec3";
import {air,pos,xyz} from "../../src/world.ts";
import {buildPlan,houseBuildStep,isSupportName,matchesBuildState,verifyHouse,buildBill} from "../../src/house-build.ts";
import {constructionQueue,houseRemainder,eligibleFace} from "../../src/house-site.ts";
import {previousSurvivalLayout,survivalLayout} from "../../src/house-survival.ts";
import {placementCandidates,canOpenFrom} from "../../src/house-pose.ts";
import {constructionFixture} from "../../test/construction-fixture.ts";

/** Server-side item mechanics in the actual partial structure. Supplied
 * materials, prepared foundation, evacuated cabin and player stands are
 * fixtures. Walking, mining and container transfers are tested separately. */
export async function resumeHouse({request,set,use,findFeet,encode,parse,source}) {
  const night=constructionFixture(),layout=survivalLayout(source??night.layout),plan=buildPlan(layout);
  const map=new Map(), scaffold=new Map(), inventory=buildBill(layout);
  const point=at=>pos(at).minus(pos(layout.origin)).offset(0,110,0);
  const readAt=at=>map.get(at.join())??{name:"air",state:{}};
  const planned=new Set(plan.cells.map(c=>c.at.join()));
  const setup=async(at,name,state={})=>{
    const actual=parse(await set(point(at),encode(name,state)+" 18"));
    map.set(at.join(),actual);
  };
  const remove=async(at)=>{
    assert.equal(readAt(at).name,"cobblestone");
    await set(point(at),"air");
    map.delete(at.join());
    scaffold.delete(at.join());
  };
  // Preserve actual, not intended, fence connections and stair shapes.
  const verified=[];
  if(source){
    // Reconstruct from the journal, not a live world read. Neighbour states
    // are idealised until the server updates them during placement.
    const load=name=>JSON.parse(readFileSync("state/default/"+name+".json","utf8"));
    const old=load("house-build"), book=load("house-scaffolds");
    const previous=buildPlan(previousSurvivalLayout(source));
    const recorded=old.hash===plan.hash?plan:previous;
    assert.equal(recorded.hash,old.hash);
    assert.equal(book.hash,old.hash);
    assert.ok(!old.pending&&!book.pending);
    for(const c of plan.cells)if(!c.local[1])await setup(xyz(pos(c.at).offset(0,-1,0)),"stone");
    for(const i of old.verified){
      const c=recorded.cells[i],index=plan.cells.findIndex(v=>v.at.join()===c.at.join());
      assert.ok(matchesBuildState(plan.cells[index],c.name,c.state));
      await setup(c.at,c.name,c.state);
      verified.push(index);
    }
    for(const {at} of book.blocks){
      assert.ok(!verified.some(i=>plan.cells[i].at.join()===at.join()));
      scaffold.set(at.join(),at);
      await setup(at,"cobblestone");
    }
  }else{
  for(const [i,c] of plan.cells.entries()){
    if(!c.local[1])await setup(xyz(pos(c.at).offset(0,-1,0)),"stone");
    const a=night.io.read(c);
    if(matchesBuildState(c,a.name,a.state)){
      await setup(c.at,a.name,a.state);
      verified.push(i);
    }
    else if(a.name==="cobblestone"){
      await setup(c.at,a.name);
      scaffold.set(c.at.join(),c.at);
    }
  }
  // Prepare a small synthetic partial floor and one recorded temporary support.
  for(const [i,c] of plan.cells.entries()) {
    if(c.local[1] !== 0 || plan.meta[i].finish || verified.length>=18) continue;
    await setup(c.at,c.name,c.state); verified.push(i);
  }
  const temporary=night.at([0,2,1]);
  if (!planned.has(temporary.join())) { await setup(temporary,"cobblestone"); scaffold.set(temporary.join(),temporary); }

  }
  const from=verified.length;
  const journal={hash:plan.hash,verified};
  let saved=structuredClone(journal),clicks=0,interrupted=0,added=0,finishes=0;
  const paused=new Set();
  const pause=(action)=>{
    if(paused.has(action))return;
    paused.add(action);
    throw Error("simulated disconnect");
  };
  const io={
    allowed:()=>true,read:c=>readAt(c.at),readAt,
    count:name=>inventory[name]??0,
    save:journal=>{saved=structuredClone(journal);},
    priority:(cell)=>eligibleFace(cell,readAt)?plan.cells.indexOf(cell):Infinity,
    scaffold:{owned:c=>scaffold.has(c.at.join()),tracked:at=>scaffold.has(at.join()),
      async detach(c){
        assert.equal(c.name,"lever");
        await set(point(c.at),"air");
        map.delete(c.at.join());
      },async remove(c){await remove(c.at);return true;}},
    async place(c,item) {
      const i=plan.cells.indexOf(c),other=plan.pairPrimary.get(i);
      const target=point(c.at);
      const poses=placementCandidates(c).filter(pose=>isSupportName(readAt(xyz(pos(c.at).minus(pose.dir))).name));
      assert.ok(poses.length,"no legal anchor for "+c.local);
      for(const pose of poses){
        const anchor=target.minus(pose.dir), feet=findFeet(anchor,pose,target);
        if(!feet)continue;
        const result=await use(anchor,pose,item,feet);
        if(!result.success || result.left!==0){
          if(result.placed.name==="air")continue;
          throw Error("unexpected placement "+JSON.stringify({name:c.name,at:c.local,result}));
        }
        assert.ok(inventory[item]>0);
        inventory[item]--;
        clicks++;
        map.set(c.at.join(),result.placed);
        if(other!=null){
          const second=plan.cells[other];
          map.set(second.at.join(),parse(await request("get "+point(second.at).toArray().join(" "))));
        }
        pause("place");
        return;
      }
      throw Error("no pose succeeded for "+c.local+" "+c.name+" "+JSON.stringify(poses));
    },
    async finish(c,action,item) {
      const target=point(c.at);
      const tool=action==="plant"?item:action==="strip"?"iron_axe":"empty";
      const feet=[[2,0],[-2,0],[0,-2],[0,2]].map(([x,z])=>target.offset(x+0.5,0,z+0.5))
        .find(p=>canOpenFrom(c,p.minus(target).plus(pos(c.at))));
      const r=await use(target,{dir:new Vec3(0,1,0)},tool,feet,false);
      if(action==="plant"){assert.equal(r.left,0);inventory[tool]--;}
      map.set(c.at.join(),r.clicked);
      finishes++;
      pause(action);
    },
  };
  if(source){
    // Use production ordering after clearing the site. No simulated
    // movement costs beyond the distance from a fixed working position.
    const queue=constructionQueue({protectedAccess:()=>false,ramp:()=>false},io,{
      relocated:()=>true,pending:()=>cursor.pending && plan.cells[cursor.pending.index],
      here:()=>pos(layout.origin).offset(6,0,6),count:io.count,cooling:()=>false,
      scaffold:io.scaffold.owned,
      coversDeck:c=>{
        const key=xyz(pos(c.at).offset(0,-1,0)).join();
        return planned.has(key)&&scaffold.has(key);
      },
    });
    io.priority=queue.priority;
    io.deferred=queue.deferred;
  }
  const current=verifyHouse(layout,io,plan);
  if(!source)assert.equal(current.matching,from);
  let cursor=journal;
  for(let n=0;n<2400;n++){
    let result;
    try{result=await houseBuildStep(layout,cursor,io,plan);}
    catch(error){
      if(error.message==="simulated disconnect"){
        assert.ok(saved.pending);
        cursor=structuredClone(saved);interrupted++;
        continue;
      }
      if(cursor.pending){
        const cell=plan.cells[cursor.pending.index];
        console.error("PENDING",cursor.pending,cell,io.read(cell));
      }
      throw error;
    }
    if(cursor.verified.length===plan.cells.length)break;
    if(result.status!=="waiting")continue;
    const before=added;
    const waiting=plan.cells.filter((c,i)=>!cursor.verified.includes(i)&&!plan.meta[i].secondary);
    for(const c of waiting){
      const anchor=placementCandidates(c).map(p=>xyz(pos(c.at).minus(p.dir)))
        .find(at=>!planned.has(at.join())&&air(readAt(at).name));
      if(!anchor)continue;
      console.log("VANILLA_SUPPORT",c.local,c.name,pos(anchor).minus(pos(layout.origin)).toArray());
      scaffold.set(anchor.join(),anchor);
      await setup(anchor,"cobblestone");
      added++; break;
    }
    if(added===before)throw Error("stalled "+JSON.stringify(waiting.slice(0,4)));
  }
  assert.equal(cursor.verified.length,plan.cells.length);
  for(const at of scaffold.values())await remove(at);
  const reread=async()=>{
    const data=await request("dump 0 110 0 13 130 15");
    map.clear();
    for(const row of data.trim().split(" ")){
      const [point,block]=row.split(":");
      const [x,y,z]=point.split(",").map(Number);
      map.set(night.at([x,y-110,z]).join(),parse(block));
    }
  };
  await reread();
  const strict=verifyHouse(layout,io,plan);
  console.log("VANILLA_RESUME",{from,clicks,finishes,added,interrupted,...strict});
  if(!strict.complete){
    for(const c of plan.cells){
      const a=io.read(c);
      if(!matchesBuildState(c,a.name,a.state)||Object.entries(c.state).some(([k,v])=>v!==String(a.state[k])))
        console.log("DIFF",c.local,c.name,JSON.stringify(c.state),JSON.stringify(a));
    }
  }
  assert.ok(strict.complete);
  assert.deepEqual(houseRemainder(plan,io).items,{});
  assert.equal((await houseBuildStep(layout,saved,io,plan)).status,"complete");
}
