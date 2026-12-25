import { air } from "./world.ts";
import { cellHasSupport, type BuildPlan } from "./house-build.ts";
import { eligibleFace,houseRemainder,type HouseReader } from "./house-site.ts";
import type { CompiledCell,HouseLayout } from "./house.ts";

export type Stock=Record<string,number>;
export type Operation = {
  kind:"craft"|"strip"|"smelt";
  item:string;
  output:number;
  ingredients:Stock;
};
export type Batch=Operation & {batches:number; goal:string};
type Recipes=Record<string,Operation>;

/** Only workbench recipes, never the cheaper stonecutter yields. The live
 * recipe must have this exact input multiset and output before clicking. */
export function houseRecipes(wood:string,accent=wood,...extraWoods:string[]):Recipes {
  const recipes:Recipes={};
  function make(item:string,output:number,ingredients:Stock,kind:Operation["kind"]="craft"){
    recipes[item]={kind,item,output,ingredients};
  }
  for(const species of new Set([wood,accent,...extraWoods,"birch","jungle"])) {
    const log=species+"_log",planks=species+"_planks";
    const boards=(n:number)=>({[planks]:n});
    make(planks,4,{[log]:1});
    make(species+"_wood",3,{[log]:4});
    make("stripped_"+log,1,{[log]:1},"strip");
    make("stripped_"+species+"_wood",1,{[species+"_wood"]:1},"strip");
    make(species+"_shelf",6,{["stripped_"+log]:6});
    make(species+"_stairs",4,boards(6));
    make(species+"_slab",6,boards(3));
    make(species+"_trapdoor",2,boards(6));
    make(species+"_fence",3,{...boards(4),stick:2});
    make(species+"_fence_gate",1,{...boards(2),stick:4});
    make(species+"_door",3,boards(6));
    make(species+"_pressure_plate",1,boards(2));
    make(species+"_sign",3,{...boards(6),stick:1});
  }
  const planks=wood+"_planks",slab=wood+"_slab";
  make("stick",4,{[planks]:2});
  make("ladder",3,{stick:7});
  make("chest",1,{[planks]:8});
  make("furnace",1,{cobblestone:8});
  make("crafting_table",1,{[planks]:4});
  make("composter",1,{[slab]:7});
  make("barrel",1,{[planks]:6,[slab]:2});
  make("chiseled_bookshelf",1,{[planks]:6,[slab]:3});
  make("loom",1,{string:2,[planks]:2});
  make("cartography_table",1,{paper:2,[planks]:4});
  make("paper",3,{sugar_cane:3});
  make("grindstone",1,{stick:2,stone_slab:1,[planks]:2});
  make("stone_slab",6,{stone:3});
  make("stone_button",1,{stone:1});
  make("lever",1,{cobblestone:1,stick:1});
  make("polished_diorite",4,{diorite:4});
  make("stone_bricks",4,{stone:4});
  make("bricks",1,{brick:4});
  make("decorated_pot",1,{brick:4});
  make("flower_pot",1,{brick:3});
  make("packed_mud",1,{mud:1,wheat:1});
  make("mud_bricks",4,{packed_mud:4});
  make("polished_deepslate",4,{cobbled_deepslate:4});
  make("deepslate_bricks",4,{polished_deepslate:4});
  make("deepslate_tiles",4,{deepslate_bricks:4});
  make("polished_blackstone",4,{blackstone:4});
  make("polished_blackstone_bricks",4,{polished_blackstone:4});
  for(const base of ["brick","stone_brick","granite","mud_brick","cobbled_deepslate","polished_deepslate","deepslate_brick","deepslate_tile","polished_blackstone_brick","cobblestone"]) {
    const item=base.endsWith("brick")||base.endsWith("tile")?base+"s":base;
    make(base+"_stairs",4,{[item]:6});
    make(base+"_slab",6,{[item]:3});
    make(base+"_wall",6,{[item]:6});
  }
  make("glass_pane",16,{glass:6});
  make("iron_nugget",9,{iron_ingot:1});
  make("iron_block",1,{iron_ingot:9});
  make("lantern",1,{torch:1,iron_nugget:8});
  make("iron_chain",1,{iron_ingot:1,iron_nugget:2});
  make("cauldron",1,{iron_ingot:7});
  make("anvil",1,{iron_block:3,iron_ingot:4});
  make("stonecutter",1,{stone:3,iron_ingot:1});
  make("lightning_rod",1,{copper_ingot:3});
  make("copper_trapdoor",1,{copper_ingot:4});
  make("copper_block",1,{copper_ingot:9});
  make("copper_grate",4,{copper_block:4});
  make("waxed_copper_grate",1,{copper_grate:1,honeycomb:1});
  make("black_dye",1,{ink_sac:1});
  make("white_dye",1,{bone_meal:1});
  make("bone_meal",3,{bone:1});
  make("gray_dye",2,{white_dye:1,black_dye:1});
  make("yellow_dye",1,{dandelion:1});
  for(const color of ["white","gray"]) {
    make(color+"_stained_glass",8,{glass:8,[color+"_dye"]:1});
    make(color+"_stained_glass_pane",16,{[color+"_stained_glass"]:6});
  }
  for(const color of ["gray","yellow","light_gray"]) {
    make(color+"_wool",1,{white_wool:1,[color+"_dye"]:1});
    make(color+"_carpet",3,{[color+"_wool"]:2});
  }
  make("gray_banner",1,{gray_wool:6,stick:1});
  make("white_bed",1,{white_wool:3,[planks]:3});
  make("white_wool",1,{string:4});
  make("torch",4,{coal:1,stick:1});
  for(const [item,raw] of Object.entries({
    stone:"cobblestone",glass:"sand",brick:"clay_ball",iron_ingot:"raw_iron",copper_ingot:"raw_copper",
  }))make(item,1,{[raw]:1},"smelt");
  return recipes;
}

export function productionBill(need:Stock,stock:Stock,recipes:Recipes) {
  const free = {...stock}, raw:Stock={},batches:Stock={};
  let smelts=0;
  const consume=(item:string,n:number) => {
    const used=Math.min(n,free[item]??0);
    free[item]=(free[item]??0)-used;
    if(n===used)return;
    n-=used;
    const r=recipes[item];
    if(!r){raw[item]=(raw[item]??0)+n;return;}
    const runs=Math.ceil(n/r.output);
    if(r.kind==="smelt")smelts+=runs;
    batches[item]=(batches[item]??0)+runs;
    for(const [ingredient,k] of Object.entries(r.ingredients)) consume(ingredient,k*runs);
    free[item]+=runs*r.output-n;
  };
  for(const [item,n] of Object.entries(need))consume(item,n);
  const fuel=Math.max(0,Math.ceil(smelts/8)-(free.coal??0)-(free.charcoal??0));
  if(fuel)raw.coal=(raw.coal??0)+fuel;
  return {raw,batches,smelts,free};
}

function possible(r:Operation,stock:Stock) {
  return Math.min(...Object.entries(r.ingredients).map(([k,n])=>Math.floor((stock[k]??0)/n)));
}

/** A goal is a real missing item. Produce an intermediate only if a full
 * batch of that goal is affordable. A shortage of string for looms must
 * never drain the logs needed for beams. Strip beams in place, but shelves
 * require six already stripped logs in inventory. */
export function nextBatch(goals:Stock,stock:Stock,recipes:Recipes,
  accept:(r:Operation)=>boolean=()=>true) {
  for(const [goal,needed] of Object.entries(goals)){
    const stripped=goal.startsWith("stripped_");
    const amount=stripped ? needed-(stock[goal]??0) : needed;
    if(amount<=0)continue;
    // A stripped-wood goal uses its own strip recipe (raw log/wood as the
    // ingredient). Looking up the raw log recipe skipped every stripped
    // wood cell forever and crafted unbounded raw wood instead.
    const item=goal;
    const root=recipes[item];
    if(!root || (!stripped && amount<=(stock[item]??0)))continue;
    const descend=(r:Operation,n:number):Batch|undefined=>{
      if(!accept(r))return;
      const runs=Math.min(Math.ceil(n/r.output),r.kind==="smelt"?32:r.kind==="strip"?1:8);
      const ready=Math.min(runs,possible(r,stock));
      if(ready>0)return {...r,batches:ready,goal};
      // Test a single root batch against a single shared stock. Ignore fuel
      // here only if the caller has agreed to do the smelting.
      const probe = productionBill(r.ingredients,stock,recipes);
      if(Object.entries(probe.raw).some(([k,n])=>k!=="coal" || n>(probe.smelts?Math.ceil(probe.smelts/8):0)))return;
      for(const [ingredient,k] of Object.entries(r.ingredients)) {
        const part=recipes[ingredient];
        if(!part || (stock[ingredient]??0)>=k)continue;
        const op=descend(part,k*runs-(stock[ingredient]??0));
        if(op)return op;
      }
    };
    const next=descend(root,stripped?amount:amount-(stock[item]??0));
    if(next)return next;
  }
}

const HOUSE_WOODS=["oak","spruce","birch","jungle","acacia","dark_oak"];
function houseLayoutWoods(layout:HouseLayout) {
  const primary=layout.palette.wood;
  const accent=layout.project?.palette?.wood?.alternative;
  const found=new Set<string>();
  if(typeof accent==="string" && HOUSE_WOODS.includes(accent) && accent!==primary) found.add(accent);
  for(const cell of layout.cells) {
    const match=/^(?:stripped_)?([a-z_]+?)_(?:planks|log|wood|stairs|slab|trapdoor|door|fence|fence_gate|shelf|sign|pressure_plate)$/.exec(cell.name);
    if(match && HOUSE_WOODS.includes(match[1]) && match[1]!==primary) found.add(match[1]);
  }
  return [...found];
}

/** Prioritise reachable work, then frames and roofs. Disconnected late
 * decorations may be prefabricated once there is nothing else to place. */
export function productionPlan(layout:HouseLayout,plan:BuildPlan,reader:HouseReader,
  stock:Stock,reserved:(cell:CompiledCell)=>boolean, accept?:(r:Operation)=>boolean) {
  const remaining=houseRemainder(plan,reader);
  if(remaining.unknown)throw Error("house stock needs a loaded survey");
  const accents=houseLayoutWoods(layout);
  const recipes=houseRecipes(layout.palette.wood,accents[0]??layout.palette.wood,...accents.slice(1));
  const ready:Stock={};
  for(const [i,c] of plan.cells.entries()){
    if(plan.meta[i].secondary || reserved(c) || !air(reader.read(c)?.name) ||
      !cellHasSupport(c,reader.readAt) || !eligibleFace(c,reader.readAt))continue;
    const item=plan.meta[i].finish==="strip"?c.name:plan.meta[i].item;
    ready[item]=(ready[item]??0)+1;
  }
  const priority=(item:string)=>{
    const goal= /(_log|_wood|_stairs|_slab|_planks|_trapdoor|_fence|_shelf|^crafting_table|^stone_bricks|^cobbled_deepslate)/.test(item);
    return (ready[item]?0:10000)+(goal?0:1000)-Math.min(999,ready[item]??remaining.items[item]??0);
  };
  const goals=Object.fromEntries(Object.entries(remaining.items).sort(([a],[b])=>priority(a)-priority(b)));
  const bill=productionBill(goals,stock,recipes);
  return {goals,ready,...bill,next:nextBatch(goals,stock,recipes,accept)};
}

type GridIngredient={id:number};
type GridRecipe={inShape?:GridIngredient[][] | null;ingredients?:GridIngredient[] | null;result:{count:number}};
export function sameRecipe(
  recipe:GridRecipe,expected:Operation,nameOf:(id:number)=>string|undefined
) {
  const actual:Stock={};
  if(recipe.result.count!==expected.output)return false;
  for(const item of recipe.inShape?.flat()??recipe.ingredients??[]) {
    if(!item||item.id<0)continue;
    const name=nameOf(item.id);
    if(!name)return false;
    actual[name]=(actual[name]??0)+1;
  }
  return Object.keys(expected.ingredients).length===Object.keys(actual).length &&
    Object.entries(expected.ingredients).every(([k,n])=>actual[k]===n);
}

export function productionStock(stock:Stock,ironReserve:number) {
  const free = {...stock};
  // Keep the remaining farm output for bread and never burn the emergency
  // lighting supply. Armour and basic tools come before iron ornaments.
  free.wheat=Math.max(0,(stock.wheat??0)-24);
  free.torch=Math.max(0,(stock.torch??0)-16);
  free.iron_ingot=Math.max(0,(stock.iron_ingot??0)-ironReserve);
  free.raw_iron=Math.max(0,(stock.raw_iron??0)-Math.max(0,ironReserve-(stock.iron_ingot??0)));
  return free;
}
