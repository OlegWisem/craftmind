import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import type { Skills } from "../src/skills.ts";
import { HomesteadBot } from "../src/homestead.ts";
import { Life, choices, type Options } from "../src/life.ts";
import { freshMinePath, savedFreshStartValid } from "../src/mining.ts";
import { shortfall, storageCapacity } from "../src/expedition.ts";
import { tendWheat } from "../src/survival.ts";

const v = (x: number, y: number, z: number) => new Vec3(x, y, z);

test("farm extends old plots to a large field and prioritizes reachable water", () => {
  const home = new HomesteadBot({} as Bot, () => true);
  const existing = v(-6, 63, 0), stored = v(-5, 63, 1);
  home.read = (p) => p.equals(existing) ? "wheat" : p.equals(stored) ? "chest" :
    p.y === 62 ? (p.x === -8 ? "water" : "grass_block") : "air";
  const state = {
    site: { marker: [0, 63, 0], base: [3, 63, -2], wood: "oak", score: 0 },
    claimed: true, respawn: true, job: { id: 1, goal: "home", status: "done", failures: 0 },
    farm: [[-6, 63, 0]], storage: [[-5, 63, 1]],
  } as ReturnType<HomesteadBot["load"]>;
  const skills = { z: { build: [-8, 59, -8, 8, 75, 8] }, canChange: (p: Vec3) => p.z !== -7 } as Skills;
  const plots = home.field(state, skills);
  assert.equal(plots.length, 64);
  assert.ok(plots[0].equals(existing));
  assert.ok(plots.slice(0, 20).every((p) => p.x <= -4));
  assert.ok(plots.every((p) => p.z !== -7 && !p.equals(stored) && !p.equals(v(0, 63, 0))));
  assert.equal(new Set(plots.map(String)).size, plots.length);
});

test("harvest replants immediately and three wheat becomes bread", async () => {
  const crop = v(0, 63, 0), ground = crop.offset(0, -1, 0);
  const blocks = new Map([[crop.toString(), "wheat"], [ground.toString(), "farmland"]]);
  let age = 7, held = "";
  const counts: Record<string, number> = { wheat: 2, wheat_seeds: 0, bread: 0 };
  const read = (p: Vec3) => blocks.get(p.toString()) ?? "air";
  const bot = {
    entity: { position: v(0, 63, 2) },
    inventory: { items: () => Object.entries(counts).filter(([, n]) => n > 0).map(([name, count]) => ({ name, count })) },
    blockAt: (position: Vec3) => ({ name: read(position), position, getProperties: () => ({ age }) }),
    canDigBlock: () => true,
    dig: async (block: { position: Vec3 }) => {
      blocks.set(block.position.toString(), "air");
      counts.wheat++;
      counts.wheat_seeds += 2;
    },
    nearestEntity: () => undefined,
    equip: async (item: { name: string }) => { held = item.name; },
    activateBlock: async (block: { position: Vec3 }) => {
      assert.equal(held, "wheat_seeds");
      assert.ok(block.position.equals(ground));
      counts.wheat_seeds--;
      blocks.set(crop.toString(), "wheat");
      age = 0;
    },
  };
  const skills = {
    b: bot, read, count: (n: string) => counts[n] ?? 0, check: () => {},
    z: { build: [-8, 59, -8, 8, 75, 8], travel: [-20, 0, -20, 20, 100, 20] },
    approach: async () => {},
    craft: async (item: string) => {
      assert.equal(item, "bread");
      counts.wheat -= 3;
      counts.bread++;
    },
  } as unknown as Skills;
  const events: string[] = [];
  const work = () => tendWheat(skills, [crop], counts.bread, async () => {}, (kind) => events.push(kind));
  assert.ok(await work());
  assert.equal(read(crop), "wheat");
  assert.equal(age, 0);
  assert.equal(counts.wheat_seeds, 1);
  assert.ok(await work());
  assert.equal(counts.bread, 1);
  assert.deepEqual(events, ["harvest", "sow", "bread"]);
  assert.equal(await work(), false);
});

test("a new shaft descends independently and never crosses its verified limits", () => {
  const allowed = (p: Vec3) => p.x >= -40 && p.x <= 40 && p.y >= 1 && p.z >= -40 && p.z <= 40;
  const start = v(0, 34, 0);
  const path = freshMinePath(start, v(0, 0, 1), 15, allowed);
  assert.ok(path.length > 20);
  assert.equal(path.at(-1)?.y, 15);
  for (let i = 1; i < path.length; i++) {
    assert.equal(path[i].z - path[i - 1].z, 1);
    assert.ok([0, -1].includes(path[i].y - path[i - 1].y));
  }
  const blocked = freshMinePath(start, v(0, 0, 1), 15, (p) => allowed(p) && p.z < 5);
  assert.equal(blocked.at(-1)?.z, 4);
  const alternate = freshMinePath(start, v(-1, 0, 0), 15, allowed, 28, 0);
  assert.equal(alternate[1].y, 33);
  assert.ok(alternate.at(-1)!.x < -20);
});

test("a fresh staircase stays valid after its first step is dug", () => {
  const path = [v(0, 64, 0), v(0, 63, 1), v(0, 62, 2)];
  const blocks = new Map([
    [path[1].toString(), "grass_block"],
    [path[1].offset(0, 1, 0).toString(), "air"],
  ]);
  const read = (p: Vec3) => blocks.get(p.toString()) ?? "air";
  const options = {
    surface: true,
    protectedFloor: new Set<string>(),
    natural: /^(stone|dirt|deepslate)$/,
    pass: (p: Vec3) => ["air", "short_grass"].includes(read(p)),
    clear: () => true,
    directions: [v(1, 0, 0), v(-1, 0, 0), v(0, 0, 1), v(0, 0, -1)],
  };
  assert.equal(savedFreshStartValid(path, read, options), true);
  // The first slice cuts the grass step to air; the saved route must survive.
  blocks.set(path[1].toString(), "air");
  assert.equal(savedFreshStartValid(path, read, options), true);
  // A foreign block or protected floor still invalidates the route.
  blocks.set(path[1].toString(), "oak_planks");
  assert.equal(savedFreshStartValid(path, read, options), false);
  blocks.set(path[1].toString(), "air");
  assert.equal(
    savedFreshStartValid(path, read, {
      ...options,
      protectedFloor: new Set([path[1].offset(0, 1, 0).toString()]),
    }),
    false,
  );
  // Adjacent water makes the entrance unsafe to keep.
  blocks.set(path[1].offset(1, 0, 0).toString(), "water");
  assert.equal(savedFreshStartValid(path, read, options), false);
});

test("empty pantry does not forbid useful night mining under the owner's risk policy", () => {
  const x: Options = {
    required: "mine", target: "iron_ingot", picks: 1, armor: [], building: false, rebuilt: false,
    situation: {
      night: true, deep: false, home: true, carry: { torch: 24 }, bank: {}, wood: "oak",
      slots: 12, lit: true, flowers: false, field: false, land: false, estate: false, forest: false,
      health: 5.6, food: 16, meals: 0, inventoryKnown: true, pantryEmpty: true,
      allowRisk: true, canRelocate: true,
    },
  };
  const life = new Life();
  assert.equal(life.choose(x, "start"), "mine");
  life.failed("mine", "blocked wet route");
  assert.equal(life.choose(x, "blocked"), "new-mine");
  assert.ok(choices(x).includes("new-mine"));
  const kit = { health: 5.6, food: 16, meals: 0, torches: 24, slots: 12,
    picks: [{ name: "stone_pickaxe" }], deep: false };
  assert.equal(shortfall(kit), "recover");
  assert.equal(shortfall({ ...kit, allowRisk: true }), null);
  assert.equal(shortfall({ ...kit, allowRisk: true, picks: [] }), "tool");
});

test("full chest accepts only matching stack space before allocating another chest", () => {
  const cobble = { type: 1, metadata: 0, count: 64, stackSize: 64 };
  const contents = Array.from({ length: 27 }, () => ({ ...cobble }));
  assert.equal(storageCapacity(cobble, contents, 27), 0);
  contents[0].count = 60;
  assert.equal(storageCapacity(cobble, contents, 27), 4);
  assert.equal(storageCapacity(cobble, contents.slice(0, 26), 27), 68);
  assert.equal(storageCapacity({ ...cobble, nbt: {} }, contents, 27), 0);
});
