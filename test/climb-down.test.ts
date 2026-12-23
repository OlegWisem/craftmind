import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import { leafDescent } from "../src/climb-down.ts";

test("canopy descent requires a loaded, permitted landing for every drop", () => {
  const column = new Map<number, string>([[11,"oak_leaves"],[9,"jungle_leaves"],[4,"oak_leaves"],[2,"grass_block"]]);
  const b = {
    blockAt: (position: Vec3) => {
      const name=column.get(position.y)??"air";
      if (name==="unloaded") return null;
      return { position, name, boundingBox: name==="air"?"empty":"block",
        getProperties:()=>({persistent:false}) };
    },
  } as unknown as Bot;
  const start = new Vec3(0,11,0);
  assert.equal(leafDescent(b,start,()=>true,3),undefined);
  assert.deepEqual(leafDescent(b,start,()=>true,5)?.map(p=>p.y),[11,9,4]);
  assert.equal(leafDescent(b,start,p=>p.y!==9,5),undefined);
  column.set(7,"water");
  assert.equal(leafDescent(b,start,()=>true,5),undefined);
  column.set(7,"unloaded");
  assert.equal(leafDescent(b,start,()=>true,5),undefined);
});
