import test from "node:test";
import assert from "node:assert/strict";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { pitExit, pocket } from "../src/climb-out.ts";
import { findNearest, quickFindBlocks } from "../src/find-blocks.ts";
import { builtNear, crowded } from "../src/land.ts";
import { airborne, aroundCorner, BadSteps } from "../src/walk.ts";

/** A bot whose loaded world is the 3 by 3 chunks around the origin. */
function world(blocks: Record<string, number>) {
  let reads = 0;
  const column = (cx: number, cz: number) => ({
    sections: [0, 1].map((index) => ({
      palette: [0, ...Object.values(blocks)],
      get: ({ x, y, z }: { x: number; y: number; z: number }) => {
        reads++;
        return blocks[[cx * 16 + x, -16 + index * 16 + y, cz * 16 + z].join()] ?? 0;
      },
    })),
  });
  const bot = {
    game: { minY: -16, height: 32 },
    registry: { blocksByName: {
      air: { name: "air", minStateId: 0, maxStateId: 0 },
      oak_log: { name: "oak_log", minStateId: 1, maxStateId: 3 },
      stone: { name: "stone", minStateId: 4, maxStateId: 4 },
    } },
    world: { getColumn: (x: number, z: number) => Math.abs(x) <= 1 && Math.abs(z) <= 1 ? column(x, z) : undefined },
  } as unknown as Bot;
  return { bot, reads: () => reads };
}

test("one pass finds the nearest blocks of several kinds, also at negative coordinates", () => {
  const { bot } = world({ "-9,-3,-16": 2, "4,0,0": 1, "0,-2,3": 3, "20,1,1": 1, "1,0,0": 4 });
  const asked: string[] = [];
  const [logs, first, stone, none] = findNearest(bot, new Vec3(0.5, 0, 0.5), [
    { names: /_log$/, maxDistance: 19, count: 9 },
    { names: /_log$/, maxDistance: 30, count: 1, test: (p) => { asked.push(String(p)); return p.x > 0; } },
    { names: /^stone$/, maxDistance: 5, count: 9 },
    { names: /^clay$/, maxDistance: 30, count: 9 },
  ]);
  assert.deepEqual(logs.map((p) => [p.x, p.y, p.z]), [[0, -2, 3], [4, 0, 0], [-9, -3, -16]]);
  assert.deepEqual(first.map((p) => [p.x, p.y, p.z]), [[4, 0, 0]]);
  assert.equal(asked.length, 2);
  assert.deepEqual(stone.map((p) => [p.x, p.y, p.z]), [[1, 0, 0]]);
  assert.equal(none.length, 0);
});

test("sections without a wanted block are not read", () => {
  const { bot, reads } = world({ "1,0,0": 4 });
  assert.equal(findNearest(bot, new Vec3(0, 0, 0), [{ names: /_log$/, maxDistance: 16, count: 5 }])[0].length, 0);
  assert.equal(reads(), 0);
});

test("a tree beside a building is told from one among flowers", () => {
  const root = new Vec3(0, 0, 0);
  const at = (name: string, x: number, y: number) => (p: Vec3) => p.x === x && p.y === y && p.z === 0 ? name : "air";
  for (const name of ["oak_planks", "cobblestone_wall", "oak_fence", "glass_pane", "white_wool", "farmland", "wall_torch"])
    assert.equal(builtNear(at(name, 2, 3), root, 5), true, name);
  for (const name of ["poppy", "leaf_litter", "moss_carpet", "pale_moss_carpet", "wildflowers", "stone", "oak_leaves", "tall_grass"])
    assert.equal(builtNear(at(name, 2, 3), root, 5), false, name);
  assert.equal(builtNear(at("oak_planks", 3, 3), root, 5), false);
  assert.equal(builtNear(at("oak_planks", 2, 3), root, 5, (p) => p.x === 2), false);
});

test("a trunk two blocks from other logs is left alone", () => {
  const logs = (x: number, z: number) => (p: Vec3) => p.x === x && p.z === z && p.y >= 0 && p.y < 3 ? "oak_log" : p.x === 0 && p.z === 0 ? "oak_log" : "air";
  const root = new Vec3(0, 0, 0);
  assert.equal(crowded(logs(2, 0), root, 5), true);
  assert.equal(crowded(logs(-1, -2), root, 5), true);
  assert.equal(crowded(logs(3, 0), root, 5), false);
  assert.equal(crowded(logs(0, 0), root, 5), false);
});

test("a corner is passed on the free side, also when that side is a step lower", () => {
  const bot = (solid: string[]) => ({
    entity: { position: new Vec3(0.6, 5, 0.6) },
    blockAt: (p: Vec3) => ({ boundingBox: solid.includes([p.x, p.y, p.z].join()) ? "block" : "empty" }),
  }) as unknown as Bot;
  const node = { x: 1.5, y: 5, z: 1.5 }, wall = "0,5,1";
  assert.deepEqual(aroundCorner(bot([wall, "1,4,0"]), node), new Vec3(1.5, 5, 0.5));
  assert.deepEqual(aroundCorner(bot([wall, "1,3,0"]), node), new Vec3(1.5, 4, 0.5));
  assert.equal(aroundCorner(bot([wall, "1,2,0"]), node), undefined);
  assert.equal(aroundCorner(bot(["1,4,0", "0,4,1"]), node), undefined);
  // One step up cannot be reached from a step down.
  assert.equal(aroundCorner(bot([wall, "1,3,0"]), { ...node, y: 6 }), undefined);
});

test("bot.findBlocks keeps its contract on the quick search", () => {
  const { bot } = world({ "4,0,0": 1, "0,-2,3": 3, "1,0,0": 4 });
  let original = 0;
  const state = bot as unknown as { registry: { blocksByName: Record<string, { id?: number }> }; entity: object; blockAt: unknown; findBlocks: unknown };
  state.registry.blocksByName.air.id = 0;
  state.registry.blocksByName.oak_log.id = 7;
  state.registry.blocksByName.stone.id = 8;
  state.entity = { position: new Vec3(0.5, 0, 0.5) };
  state.blockAt = (position: Vec3) => ({ position });
  state.findBlocks = () => { original++; return []; };
  quickFindBlocks(bot);
  quickFindBlocks(bot);
  assert.deepEqual(bot.findBlocks({ matching: [7, 8], maxDistance: 10, count: 2 }).map((p) => p.x), [1, 0]);
  assert.deepEqual(bot.findBlocks({ matching: 7, maxDistance: 10, count: 5, useExtraInfo: (block) => block.position.x > 0 }).map((p) => p.x), [4]);
  assert.equal(original, 0);
  bot.findBlocks({ matching: () => true });
  assert.equal(original, 1);
});

test("a route is not planned from the top of a jump", () => {
  const bot = (onGround: boolean, name = "air") => ({ entity: { onGround, position: new Vec3(0.5, 5.2, 0.5) }, blockAt: () => ({ name }) }) as unknown as Bot;
  assert.equal(airborne(bot(false)), true);
  assert.equal(airborne(bot(true)), false);
  assert.equal(airborne(bot(false, "water")), false);
  assert.equal(airborne(bot(false, "ladder")), false);
});

test("a step is avoided after it failed twice, seen from the search and from the walk alike", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const bad = new BadSteps(), from = { x: 98, y: 66, z: -17 }, to = { x: 97, y: 67, z: -16 };
  const walked = { x: 97.5, y: 67, z: -15.5 };
  bad.fail({ x: 98.5, y: 66, z: -16.5 }, walked);
  assert.equal(bad.has(from, to), false);
  assert.equal(bad.any, false);
  bad.fail({ x: 98.5, y: 66, z: -16.5 }, walked);
  assert.equal(bad.has(from, to), true);
  assert.equal(bad.any, true);
  assert.equal(bad.has(to, from), false);
  t.mock.timers.tick(121000);
  assert.equal(bad.has(from, to), false);
});

test("a pit is told from open ground", () => {
  const line = (length: number) => (p: { x: number; y: number; z: number }) =>
    [p.x - 1, p.x + 1].filter((x) => x >= 0 && x < length).map((x) => ({ ...p, x }));
  assert.equal(pocket({ x: 0, y: 5, z: 0 }, line(8))?.length, 8);
  assert.equal(pocket({ x: 0, y: 5, z: 0 }, line(500)), undefined);
});

test("the way out of a pit starts beside its wall", () => {
  for (const depth of [2, 3]) {
    // Three by three cells, with open ground at y 0 around them.
    const solid = (p: Vec3) => p.y < (Math.abs(p.x) <= 1 && Math.abs(p.z) <= 1 ? -depth : 0);
    const cells = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((z) => ({ x, y: -depth, z })));
    cells.unshift({ x: 0, y: -depth, z: 0 });
    const exit = pitExit(cells, solid, (p) => !solid(p))!;
    assert.equal(exit.raise, depth - 1);
    assert.equal(Math.max(Math.abs(exit.at.x), Math.abs(exit.at.z)), 1);
  }
});
