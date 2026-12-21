import {existsSync, readFileSync, renameSync, unlinkSync,writeFileSync} from "node:fs";
import type { Point } from "./world.ts";

export type Kiln = {at:Point;input:string;item:string;amount:number;readyAt:number};
type Stack={name:string;count:number}|null|undefined;
export type KilnContents={input:Stack;result:Stack;fuel:Stack;burning:boolean};

export function readKiln(file:string,at:Point){
  if(!existsSync(file))return;
  const receipt:Kiln=JSON.parse(readFileSync(file,"utf8"));
  const valid:Record<string,string>={stone:"cobblestone",glass:"sand",brick:"clay_ball",copper_ingot:"raw_copper",iron_ingot:"raw_iron"};
  if(receipt.at.join()!==at.join()||valid[receipt.item]!==receipt.input ||
    !Number.isSafeInteger(receipt.amount)||receipt.amount<=0||receipt.amount>32||
    !Number.isFinite(receipt.readyAt))throw Error("invalid house furnace receipt");
  return receipt;
}
export function saveKiln(file:string,value?:Kiln){
  if(!value) {
    if(existsSync(file))unlinkSync(file);
    return;
  }
  writeFileSync(file+".tmp",JSON.stringify(value)+"\n",{mode:0o600});
  renameSync(file+".tmp",file);
}
export function inspectKiln(receipt:Kiln,contents:KilnContents) {
  const {input,result,fuel,burning}=contents;
  if((input&&input.name!==receipt.input)||(result&&result.name!==receipt.item)||
    (fuel&&!["coal","charcoal"].includes(fuel.name)))
    throw Error("house furnace contents changed");
  if(!input && !result)return "empty";
  if((input?.count??0)+(result?.count??0)!==receipt.amount)
    throw Error("house furnace count changed");
  if(!input)return "collect";
  return !burning && !fuel ? "refuel":"working";
}
