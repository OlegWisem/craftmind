import test from "node:test";
import assert from "node:assert/strict";
import recipe from "prismarine-recipe";
import mcData from "minecraft-data";
import {houseRecipes,nextBatch,productionBill,productionStock,sameRecipe} from "../src/house-production.ts";
import {inspectKiln, type Kiln} from "../src/house-furnace.ts";

const recipes=houseRecipes("oak");
test("workbench recipes are valid for the installed game including tagged planks",()=>{
  const registry=mcData("26.1");
  const {Recipe}=(recipe as unknown as (v:string)=>{Recipe:typeof import("prismarine-recipe").Recipe})("26.1");
  const tested=[];
  for(const r of Object.values(recipes)){
    if(r.kind!=="craft" || ["gray_wool","yellow_wool","light_gray_wool"].includes(r.item))continue;
    const matches=Recipe.find(registry.itemsByName[r.item].id,null);
    assert.ok(matches.some(x=>sameRecipe(x,r,id=>registry.items[id].name)),r.item);
    tested.push(r.item);
  }
  assert.ok(tested.length>80);
});
test("accent wood and deepslate tile recipes are included without changing other yields",()=>{
  const accent=houseRecipes("spruce","dark_oak");
  assert.deepEqual(productionBill({dark_oak_planks:1,deepslate_tile_stairs:4}, {}, accent).raw,{
    dark_oak_log:1,
    cobbled_deepslate:8,
  });
  assert.ok(accent.deepslate_tiles);
  assert.ok(accent.deepslate_tile_slab);
  assert.ok(accent.deepslate_tile_wall);
});
test("roof quantities use actual shaped yields including partial batches",()=>{
  const goal={cobbled_deepslate:124,cobbled_deepslate_stairs:86,cobbled_deepslate_slab:4};
  assert.deepEqual(productionBill(goal,{},recipes).raw,{cobbled_deepslate:259});
  assert.deepEqual(productionBill(goal,{cobbled_deepslate_stairs:4,cobbled_deepslate:200},recipes).raw,{cobbled_deepslate:53});
  assert.deepEqual(productionBill(goal,{cobbled_deepslate:259},recipes).raw,{});
});
test("shared inventory and cutting waste are counted once across beams, planks and stripped shelves",()=>{
  const need={stripped_oak_wood:7,oak_trapdoor:3,oak_shelf:5,crafting_table:2};
  assert.equal(productionBill(need,{},recipes).raw.oak_log,12+5+6);
  assert.deepEqual(productionBill(need,{stripped_oak_wood:1,oak_wood:3,oak_log:8,oak_planks:4,stripped_oak_log:4},recipes).raw,{oak_log:2});
  assert.equal(nextBatch({stripped_oak_log:2},{oak_log:2},recipes)?.item,"stripped_oak_log");
  assert.equal(nextBatch({stripped_oak_wood:6},{oak_log:4},recipes)?.item,"oak_wood");
  assert.equal(nextBatch({oak_shelf:6},{oak_log:6},recipes)?.kind,"strip");
  assert.equal(nextBatch({oak_shelf:6},{stripped_oak_log:6},recipes)?.batches,1);
  assert.equal(nextBatch({loom:6,oak_trapdoor:1},{oak_log:3},recipes)?.goal,"oak_trapdoor");
});
test("smelt and craft deficits survive partial batches, bread and armour reserves stay intact",()=>{
  const need={stone_bricks:22};
  const start={stone_bricks:13,stone:2,cobblestone:90};
  assert.deepEqual(productionBill(need,start,recipes).raw,{coal:2});
  assert.equal(nextBatch(need,start,recipes)?.batches,10);
  assert.equal(nextBatch(need,{...start,stone:12},recipes)?.batches,3);
  assert.equal(nextBatch({polished_diorite:213},{polished_diorite:213,diorite:99},recipes),undefined);
  const free=productionStock({wheat:24,iron_ingot:17,raw_iron:3,torch:16},19);
  assert.deepEqual(free,{wheat:0,iron_ingot:0,raw_iron:1,torch:0});
  assert.equal(nextBatch({anvil:1},free,recipes),undefined);
});
test("only previously recorded furnace loads are collected, interrupted fuel is recoverable",()=>{
  const row:Kiln={at:[0,0,0],input:"cobblestone",item:"stone",amount:10,readyAt:0};
  const read=(n:number,burning=false,output="stone")=>inspectKiln(row,{input:n?{name:"cobblestone",count:n}:null,
    result:{name:output,count:10-n},fuel:null,burning});
  assert.equal(read(4,true),"working");
  assert.equal(read(4),"refuel");
  assert.equal(read(0),"collect");
  assert.throws(()=>read(0,false,"iron_ingot"),/contents changed/);
  assert.throws(()=>inspectKiln(row,{input:null,result:{name:"stone",count:9},fuel:null,burning:false}),/count/);
});

import {houseTripGoal,observeRoofTrip,roofDrop,safeMaterialTrip,startRoofTrip} from "../src/house-procurement.ts";
test("no roof credit for ores or mined blocks before collection, no indefinite excavation",()=>{
  assert.equal(roofDrop("deepslate_diamond_ore"),undefined);
  assert.equal(roofDrop("deepslate_iron_ore"),undefined);
  assert.equal(roofDrop("deepslate"),"cobbled_deepslate");
  assert.equal(roofDrop("blackstone"),"blackstone");
  assert.equal(startRoofTrip({cobbled_deepslate:0},{}),undefined);
  const trip=startRoofTrip({cobbled_deepslate:259},{cobbled_deepslate:3},0)!;
  const step={count:3,cuts:24,exhausted:false,lower:true,moved:true};
  assert.equal(observeRoofTrip(trip,step,1000),"continue");
  assert.equal(trip.best,0);
  assert.equal(observeRoofTrip(trip,step,2000),"try-other-source");
  assert.equal(observeRoofTrip(trip,{...step,count:9},3000),"continue");
  assert.equal(trip.dryCuts,0);
  assert.equal(observeRoofTrip(trip,{...step,count:99},4000),"delivered");
  assert.equal(houseTripGoal({oak_log:509,birch_log:5,clay_ball:10},"oak",0),"oak_log");
  assert.equal(houseTripGoal({birch_log:5},"oak",0),"birch_log");
  assert.equal(houseTripGoal({dark_oak_log:5},"oak",0),"dark_oak_log");
  assert.equal(houseTripGoal({},"oak",0),undefined);
});
test("last night's equipment is insufficient for a long material trip",()=>{
  const ready={health:20,food:19,missingArmor:0,meals:5,slots:5,weapon:true,torches:22};
  assert.equal(safeMaterialTrip(ready),true);
  assert.equal(safeMaterialTrip({...ready,health:17.46,food:17,meals:2,missingArmor:19}),false);
  for(const field of ["health","food","slots","meals","torches","weapon"])
    assert.equal(safeMaterialTrip({...ready,[field]:0}),false);
});
