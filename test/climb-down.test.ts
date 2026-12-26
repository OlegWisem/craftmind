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

test("ground-level leaf pocket plans a natural head-cell exit only", async () => {
  const { clearLeafPocket, leafPocketPlan } = await import("../src/climb-down.ts");
  const blocks = new Map<string, { name: string; boundingBox: string; persistent?: string }>();
  const key = (p: Vec3) => p.floored().toArray().join(",");
  const put = (x: number, y: number, z: number, name: string, persistent = "false") => {
    blocks.set([x, y, z].join(","), {
      name,
      boundingBox: name === "air" || name === "short_grass" ? "empty" : "block",
      ...(name.endsWith("_leaves") ? { persistent } : {}),
    });
  };
  for (let x = -2; x <= 2; x++)
    for (let z = -2; z <= 2; z++) {
      put(x, 96, z, "grass_block");
      put(x, 97, z, "air");
      put(x, 98, z, "air");
    }
  // North has one natural head leaf; east and south have two; west is dirt.
  put(0, 98, -1, "oak_leaves");
  put(1, 97, 0, "oak_leaves");
  put(1, 98, 0, "oak_leaves");
  put(-1, 97, 0, "dirt");
  put(0, 97, 1, "oak_leaves");
  put(0, 98, 1, "oak_leaves");
  const feet = new Vec3(0, 97, 0);
  const bot = {
    entity: { position: feet },
    health: 20,
    blockAt: (p: Vec3) => {
      const value = blocks.get(key(p));
      return value ? { ...value, position: p.floored(), getProperties: () => ({ persistent: value.persistent ?? "false" }) } : null;
    },
    dig: async (block: { position: Vec3; name: string }) => {
      assert.equal(block.name, "oak_leaves");
      const at = key(block.position);
      const entry = blocks.get(at);
      assert.notEqual(entry?.persistent, "true");
      blocks.set(at, { name: "air", boundingBox: "empty" });
    },
  } as unknown as Bot;
  assert.deepEqual(
    leafPocketPlan(bot, feet, () => true)?.cuts.map((p) => p.toArray()),
    [[0, 98, -1]],
  );
  assert.equal(await clearLeafPocket(bot, () => true, () => true), 1);
  assert.equal(blocks.get("0,98,-1")?.name, "air");
  assert.deepEqual(leafPocketPlan(bot, feet, () => true)?.cuts, []);
  // A player-placed leaf is never treated as natural foliage to cut.
  put(0, 98, -1, "oak_leaves", "true");
  const placed = leafPocketPlan(bot, feet, () => true);
  assert.ok(placed);
  assert.equal(placed.cuts.some((p) => p.equals(new Vec3(0, 98, -1))), false);
  assert.ok(placed.cuts.length > 0);
});
