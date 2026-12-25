import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Vec3 } from "vec3";
import { Survival, quarryOreDrops } from "../src/survival.ts";
import { pantryTransfer } from "../src/survival-policy.ts";
import { Store } from "../src/store.ts";
import { pos } from "../src/world.ts";
import type { Skills } from "../src/skills.ts";

test("reserve has a carrying floor, capped stock and no deposit/withdraw cycle", () => {
  assert.equal(pantryTransfer("wheat_seeds", 17, 0, 11), 6);
  assert.equal(pantryTransfer("wheat_seeds", 17, 21, 11), 1);
  assert.equal(pantryTransfer("wheat_seeds", 17, 22, 11), 0);
  assert.equal(pantryTransfer("wheat_seeds", 0, 6, 11), -6);
  assert.equal(pantryTransfer("bread", 1, 5, 11), -3);
  assert.equal(pantryTransfer("bread", 4, 2, 11), 0);
  assert.equal(pantryTransfer("bread", 6, 2, 11), 2);
});

function setup() {
  const profile = JSON.parse(readFileSync("test/fixtures/survival.json", "utf8"));
  const db = new Store(":memory:");
  let seeds = 17,
    carried = 0,
    stored = 0,
    closed = 0,
    walks = 0;
  const stack = (count: number) => [{ name: "wheat_seeds", count }];
  const b = {
    time: { day: 2, timeOfDay: 5000 },
    health: 20,
    food: 19,
    entity: { position: pos(profile.zone.home) },
    inventory: { items: () => [...stack(seeds), { name: "bread", count: 2 }] },
    registry: { itemsByName: { wheat_seeds: { id: 1 } } },
    pathfinder: { movements: {} },
    lookAt: async () => {},
    blockAt: () => ({
      name: "chest",
      getProperties: () => ({ type: "single" }),
    }),
    openContainer: async () => {
      carried = seeds;
      return {
        items: () => stack(carried),
        containerItems: () => stack(stored),
        deposit: async (_: number, _meta: null, n: number) => {
          stored += n;
          carried -= n;
        },
        withdraw: async (_: number, _meta: null, n: number) => {
          stored -= n;
          carried += n;
        },
        close: () => {
          seeds = carried;
          closed++;
        },
      };
    },
  };
  const skills = {
    b,
    z: profile.zone,
    check: () => {},
    read: () => "chest",
    count: (name: string) => (name === "wheat_seeds" ? seeds : 2),
    approach: async () => {},
    reachable: async () => true,
    threat: () => false,
    go: async () => {
      walks++;
    },
  };
  const life = new Survival(skills as unknown as Skills, profile.homestead, db);
  life.timberSurvey = () => [];
  return {
    life,
    b,
    db,
    skills,
    loseSeeds: () => {
      seeds = 0;
    },
    stats: () => ({ seeds, stored, closed, walks }),
  };
}

test("actual window contents confirm reserve and recovery after losing seeds", async () => {
  const { life, loseSeeds, stats, db } = setup();
  assert.ok(await life.pantry(false));
  assert.deepEqual(stats(), { seeds: 11, stored: 6, closed: 1, walks: 0 });
  assert.equal(await life.pantry(false), false);
  loseSeeds();
  assert.ok(await life.pantry(true));
  assert.deepEqual(stats(), { seeds: 6, stored: 0, closed: 2, walks: 0 });
  assert.equal(db.recent().filter((e) => e.kind === "pantry").length, 2);
  db.db.close();
});

test("orchard report once per game day, skips dusk, poor health and wet route", async () => {
  const { life, b, stats, skills, db } = setup();
  assert.ok(await life.inspectOrchard());
  assert.equal(await life.inspectOrchard(), false);
  assert.ok(db.get("orchardReport", null));
  b.time.day++;
  b.time.timeOfDay = 10800;
  assert.equal(await life.inspectOrchard(), false);
  b.time.timeOfDay = 2000;
  b.health = 13;
  assert.equal(await life.inspectOrchard(), false);
  b.health = 20;
  skills.reachable = async () => false;
  await life.inspectOrchard();
  assert.equal(stats().walks, 1);
  assert.equal(db.recent()[0].kind, "orchard_error");
  assert.equal(await life.inspectOrchard(), false);
  db.db.close();
});

test("owner jobs precede reserve deposits, cancellation does not become a farm failure", async () => {
  const { life, stats, db, skills } = setup();
  Object.defineProperty(life, "secure", { value: true });
  life.farm = life.light = life.stash = async () => false;
  assert.equal(await life.work(true, new Set()), false);
  assert.equal(stats().closed, 0);
  life.farm = async () => {
    throw Error("GoalChanged");
  };
  skills.check = () => {
    throw Error("cancelled");
  };
  await assert.rejects(life.work(false, new Set()), /cancelled/);
  assert.equal(life.lowStockUntil, 0);
  assert.equal(db.recent().length, 0);
  db.db.close();
});

function quarryRig(ore: string, loot: string, pickaxe: string, pickTier: number) {
  const quarry: [number, number, number] = [10, 65, 10];
  const start = pos(quarry).offset(0, 0, 1);
  const target = pos(quarry).offset(0, 2, 0);
  const blocks = new Map<string, string>([
    [target.toString(), ore],
    [pos(quarry).toString(), "air"],
    [pos(quarry).offset(0, 1, 0).toString(), "air"],
    [start.toString(), "air"],
    [start.minus(new Vec3(0, 1, 0)).toString(), "stone"],
  ]);
  const counts: Record<string, number> = {};
  const entities: any[] = [];
  let dug = 0;
  const equipped: string[] = [];
  const bot = {
    game: { dimension: "overworld" },
    time: { day: 1, timeOfDay: 4000 },
    health: 20,
    food: 20,
    entity: { position: pos(quarry).offset(0, 0, 2) },
    pathfinder: {
      movements: { allowSprinting: false },
      bestHarvestTool: () => null,
    },
    inventory: {
      items: () => [
        {
          name: pickaxe,
          type: pickTier,
          count: 1,
          stackSize: 1,
          maxDurability: 131,
          durabilityUsed: 0,
        },
      ],
    },
    blockAt: (p: Vec3) => {
      const name = blocks.get(p.toString()) ?? "air";
      return {
        name,
        position: p,
        boundingBox: name === "air" ? "empty" : "block",
        canHarvest: (type: number) =>
          type === pickTier && (ore !== "coal_ore" ? type >= 2 : true),
      };
    },
    equip: async (item: { name: string }) => {
      equipped.push(item.name);
      (bot as any).heldItem = item;
    },
    canDigBlock: () => true,
    dig: async (block: { position: Vec3; name: string }) => {
      dug++;
      blocks.set(block.position.toString(), "air");
      entities.push({
        name: "item",
        isValid: true,
        id: dug,
        position: block.position.offset(0.5, 0.15, 0.5),
        getDroppedItem: () => ({ name: loot }),
      });
    },
    nearestEntity: (ok: (e: any) => boolean) =>
      entities.find((e) => e.isValid && ok(e)) ?? null,
  };
  const skills = {
    b: bot,
    z: {
      travel: [0, 55, 0, 20, 80, 20],
      mine: [0, 55, 0, 20, 80, 20],
      build: [0, 55, 0, 20, 80, 20],
      home: [10, 65, 12] as [number, number, number],
      dimension: "overworld",
    },
    check: () => {},
    read: (p: Vec3) => blocks.get(p.toString()) ?? "air",
    count: (name: string) => counts[name] ?? 0,
    go: async (goal: any) => {
      bot.entity.position = new Vec3(goal.x, goal.y, goal.z);
      for (const e of entities) {
        if (
          e.isValid &&
          e.position.distanceTo(bot.entity.position) < 2
        ) {
          const name = e.getDroppedItem().name;
          counts[name] = (counts[name] ?? 0) + 1;
          e.isValid = false;
        }
      }
    },
    approach: async () => {},
    equip: bot.equip,
  };
  const db = new Store(":memory:");
  const life = new Survival(
    skills as unknown as Skills,
    {
      shelter: [10, 65, 12],
      farm: [],
      bench: [10, 65, 12],
      chest: [10, 65, 12],
      furnace: [10, 65, 12],
      quarry,
    },
    db,
  );
  return {
    life,
    db,
    blocks,
    target,
    counts,
    skills,
    equipped,
    dug: () => dug,
  };
}

test("quarry refuses ore without a harvestable pick and collects real ore drops", async () => {
  assert.deepEqual(quarryOreDrops, {
    coal_ore: "coal",
    deepslate_coal_ore: "coal",
    copper_ore: "raw_copper",
    deepslate_copper_ore: "raw_copper",
    iron_ore: "raw_iron",
    deepslate_iron_ore: "raw_iron",
  });
  const weak = quarryRig("iron_ore", "raw_iron", "wooden_pickaxe", 1);
  try {
    await assert.rejects(weak.life.quarry(), /better pickaxe required/);
    assert.equal(weak.dug(), 0);
    assert.equal(weak.blocks.get(weak.target.toString()), "iron_ore");
    assert.deepEqual(weak.equipped, []);
  } finally {
    weak.db.db.close();
  }
  for (const [ore, loot, pickaxe, tier] of [
    ["iron_ore", "raw_iron", "stone_pickaxe", 2],
    ["copper_ore", "raw_copper", "stone_pickaxe", 2],
    ["coal_ore", "coal", "wooden_pickaxe", 1],
  ] as const) {
    const rig = quarryRig(ore, loot, pickaxe, tier);
    try {
      assert.equal(await rig.life.quarry(), true);
      assert.equal(rig.dug(), 1);
      assert.equal(rig.blocks.get(rig.target.toString()), "air");
      assert.equal(rig.counts[loot], 1);
      assert.deepEqual(rig.equipped, [pickaxe]);
    } finally {
      rig.db.db.close();
    }
  }
});

test("iron progression waits for provisions, works in daylight and equips a crafted chestplate", async () => {
  const { life, b, skills, db } = setup();
  let stack = [
    { name: "stone_pickaxe", count: 1 },
    { name: "bread", count: 2 },
  ];
  let equipped = "";
  Object.assign(b.inventory, {
    items: () => stack,
    emptySlotCount: () => 9,
    slots: [],
  });
  Object.assign(b, {
    getEquipmentDestSlot: () => 0,
    equip: async (i: { name: string }, slot: string) => {
      equipped = slot;
      Object.assign(b.inventory, { slots: [i] });
    },
  });
  const steps: string[] = [];
  Object.assign(skills, {
    count: (name: string) => stack.find((i) => i.name === name)?.count ?? 0,
    read: () => "furnace",
    collect: async (item: string, only: boolean) => {
      assert.ok(only);
      if (stack.some((i) => i.name === item))
        throw Error("no accessible exposed");
      steps.push(item);
      stack.push({ name: item, count: 1 });
    },
    smelt: async (item: string) => {
      steps.push(item);
      stack = stack.filter((i) => i.name !== "raw_iron");
      stack.push({ name: item, count: 1 });
    },
    craft: async (item: string) => {
      steps.push(item);
      stack.push({ name: item, count: 1 });
    },
  });
  b.time.timeOfDay = 12000;
  assert.ok(!(await life.ironWork()));
  b.time.timeOfDay = 4000;
  b.food = 14;
  assert.ok(!(await life.ironWork()));
  b.food = 20;
  assert.ok(await life.ironWork());
  assert.ok(await life.ironWork());
  assert.deepEqual(steps, ["raw_iron", "iron_ingot"]);
  stack = stack.filter((i) => i.name !== "iron_ingot");
  stack.push(
    { name: "iron_pickaxe", count: 1 },
    { name: "iron_ingot", count: 8 },
  );
  assert.ok(await life.ironWork());
  assert.equal(steps.at(-1), "iron_chestplate");
  assert.ok(await life.ironWork());
  assert.equal(equipped, "torso");
  db.db.close();
});
