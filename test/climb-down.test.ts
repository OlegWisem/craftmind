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



test("leaf pocket escape clears the drop clearance at the source head level", async () => {
  const { leafPocketPlan } = await import("../src/climb-down.ts");
  const blocks = new Map<string, { name: string; boundingBox: string; persistent?: string }>();
  const put = (x: number, y: number, z: number, name: string, persistent = "false") =>
    blocks.set([x, y, z].join(","), { name, boundingBox: name === "air" ? "empty" : "block", ...(name.endsWith("_leaves") ? { persistent } : {}) });
  for (let x = -8; x <= 4; x++)
    for (let z = -8; z <= 4; z++) {
      put(x, 97, z, "grass_block");
      for (let y = 98; y <= 103; y++) put(x, y, z, "air");
    }
  // A lower clearing west of the feet: ground at y=96, standing level y=97.
  for (let x = -5; x <= -1; x++)
    for (let z = -5; z <= 5; z++) {
      put(x, 96, z, "grass_block");
      put(x, 97, z, "air");
      for (let y = 98; y <= 103; y++) put(x, y, z, "air");
    }
  // Feet are enclosed on three sides by two-high stone; the only way out is
  // the one-block drop west, whose destination column still contains a
  // natural leaf at the source head level (y=99).
  for (const [x, z] of [[1, 0], [0, -1], [0, 1]] as const) {
    put(x, 98, z, "stone");
    put(x, 99, z, "stone");
  }
  put(-1, 97, 0, "air");
  put(-1, 98, 0, "air");
  put(-1, 99, 0, "jungle_leaves");
  const key = (p: Vec3) => p.floored().toArray().join(",");
  const bot = {
    blockAt: (p: Vec3) => {
      const value = blocks.get(key(p));
      return value ? { ...value, position: p.floored(), getProperties: () => ({ persistent: value.persistent ?? "false" }) } : null;
    },
  } as unknown as Bot;
  const plan = leafPocketPlan(bot, new Vec3(0, 98, 0), () => true);
  assert.ok(plan);
  assert.deepEqual(plan.cuts.map((p) => p.toArray()), [[-1, 99, 0]]);
  assert.equal(plan.exit.equals(new Vec3(-1, 97, 0)), true);
});

test("leaf pocket execution clears a rooted trunk while leaving placed logs alone", async () => {
  const { clearLeafPocket, leafPocketPlan } = await import("../src/climb-down.ts");
  const blocks = new Map<string, { name: string; persistent: boolean }>();
  const key = (p: Vec3) => p.floored().toArray().join(",");
  const put = (x: number, y: number, z: number, name: string, persistent = false) =>
    blocks.set([x, y, z].join(","), { name, persistent });
  for (let x = -2; x <= 2; x++)
    for (let z = -2; z <= 2; z++) put(x, 70, z, "grass_block");
  for (const [x, z] of [[-1, 0], [1, 0], [0, 1]]) {
    for (let y = 71; y <= 73; y++) put(x, y, z, "stone");
  }
  for (let y = 71; y <= 77; y++) put(0, y, -1, "dark_oak_log");
  put(0, 78, -1, "dark_oak_leaves", true);
  const dug: string[] = [];
  const feet = new Vec3(0, 71, 0);
  const bot = {
    entity: { position: feet },
    health: 20,
    blockAt: (p: Vec3) => {
      const value = blocks.get(key(p)) ?? { name: "air", persistent: false };
      return { ...value, position: p.floored(),
        boundingBox: value.name === "air" ? "empty" : "block",
        getProperties: () => ({ persistent: value.persistent }) };
    },
    dig: async (block: { position: Vec3 }) => {
      const at = key(block.position);
      dug.push(at);
      blocks.delete(at);
    },
  } as unknown as Bot;

  assert.equal(leafPocketPlan(bot, feet, () => true), undefined);
  put(0, 78, -1, "dark_oak_leaves");
  put(1, 71, -2, "oak_planks");
  assert.equal(leafPocketPlan(bot, feet, () => true), undefined);
  blocks.delete("1,71,-2");
  assert.equal(leafPocketPlan(bot, feet, (p) => p.y !== 72), undefined);
  assert.deepEqual(leafPocketPlan(bot, feet, () => true)?.cuts.map(key), ["0,72,-1", "0,71,-1"]);
  assert.equal(await clearLeafPocket(bot, () => true, () => true), 2);
  assert.deepEqual(dug, ["0,72,-1", "0,71,-1"]);
  assert.equal(blocks.get("0,73,-1")?.name, "dark_oak_log");
});


test("canopy descent handles a deep air drop and natural branch log one block at a time", async () => {
  const { climbDown } = await import("../src/climb-down.ts");
  const blocks = new Map<string, { name: string; boundingBox: string; persistent?: string }>();
  const key = (p: Vec3) => p.floored().toArray().join(",");
  for (const [x, y, z, name] of [
    [0, 106, 0, "oak_leaves"],
    [0, 105, 0, "oak_leaves"],
    [0, 104, 0, "oak_leaves"],
    [0, 97, 0, "grass_block"],
  ] as const) blocks.set([x, y, z].join(","), { name, boundingBox: "block" });
  const dug: string[] = [];
  const bot = {
    entity: { position: new Vec3(0, 107, 0), onGround: true },
    health: 20,
    registry: { blocksByName: {} },
    findBlocks: () => [],
    blockAt: (p: Vec3) => {
      const value = blocks.get(key(p)) ?? { name: "air", boundingBox: "empty" };
      return { ...value, position: p.floored(), getProperties: () => ({ persistent: value.persistent ?? "false" }) };
    },
    canDigBlock: () => true,
    dig: async (block: { position: Vec3; name: string }) => {
      dug.push(block.position.toString());
      blocks.delete(key(block.position));
      const column = [...blocks.entries()]
        .filter(([k]) => k.startsWith(block.position.x + ",") && k.endsWith("," + block.position.z))
        .map(([k, v]) => ({ y: Number(k.split(",")[1]), y0: Number(k.split(",")[1]) + 1, ...v }))
        .filter((v) => v.y < block.position.y)
        .sort((a, c) => c.y - a.y);
      const stand = column[0];
      bot.entity.position = new Vec3(0, stand ? stand.y + 1 : 98, 0);
      bot.entity.onGround = true;
    },
  } as unknown as Bot;
  assert.equal(await climbDown(bot, () => true, () => true), true);
  assert.deepEqual(dug, ["(0, 106, 0)", "(0, 105, 0)", "(0, 104, 0)"]);
  assert.equal(bot.entity.position.y, 98);
});
