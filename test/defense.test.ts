import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { guard, response, weaponScore, weaponStats } from "../src/defense.ts";
import {
  armorPointsFor,
  bestArmor,
  equipBestArmor,
  equippedArmorPoints,
} from "../src/armor.ts";
import { eatOnce, interruptMeal } from "../src/meal.ts";

function encounter(type: "player" | "mob", name: string, health = 20) {
  const events = new EventEmitter();
  const self = {
    position: new Vec3(0, 0, 0),
    yaw: 0,
    onGround: true,
    velocity: new Vec3(0, 0, 0),
    isInWater: false,
  };
  const target = {
    type,
    name,
    position: new Vec3(2, 0, 0),
    height: 1.8,
    isValid: true,
  };
  const calls = { attacks: 0, alarms: 0, teleports: 0 };
  const bot = Object.assign(events, {
    entity: self,
    entities: { 1: target },
    health,
    food: 20,
    blockAt: () => ({ name: "air" }),
    inventory: { items: () => [{ name: "iron_sword", slot: 36 }] },
    world: { raycast: () => null },
    clearControlStates() {},
    equip() {},
    look(yaw: number) {
      self.yaw = yaw;
      return Promise.resolve();
    },
    lookAt() {},
    setControlState() {},
    entityAtCursor: () => target,
    attack() {
      calls.attacks++;
      target.isValid = false;
    },
  });
  const watch = guard(
    bot as unknown as Bot,
    () => true,
    () => calls.teleports++,
    () => true,
    () => calls.alarms++,
  );
  return { watch, bot, target, calls };
}

test("only retaliate against the player who caused damage and remains in reach", async () => {
  const { bot, watch, calls, target } = encounter("player", "player");
  bot.emit("entityHurt", target, bot.entity);
  watch.tick();
  assert.ok(watch.ok());
  await watch.resolve();
  assert.equal(calls.attacks, 0);
  bot.emit("entityHurt", bot.entity, target);
  await watch.resolve();
  assert.deepEqual(calls, { attacks: 1, alarms: 1, teleports: 0 });
  assert.ok(watch.ok());
  watch.close();
  assert.equal(bot.listenerCount("entityHurt"), 0);
  assert.equal(
    response(
      20,
      20,
      [{ attacker: true, distance: 4, name: "player" }],
      true,
      20,
    ),
    "escape",
  );
});
test("do not hit a bystander crossing the line of fire", async () => {
  const { bot, watch, calls, target } = encounter("player", "player");
  bot.emit("entityHurt", bot.entity, target);
  bot.entityAtCursor = () => {
    target.isValid = false;
    return { ...target, isValid: true };
  };
  watch.tick();
  await watch.resolve();
  assert.equal(calls.attacks, 0);
  watch.close();
});
test("critical combat injury triggers local movement, never spawn, and reports once", async () => {
  const { bot, watch, calls } = encounter("mob", "creeper", 4);
  let moved = false;
  Object.assign(bot, {
    setControlState(name: string, state: boolean) {
      if (name === "forward" && state) {
        moved = true;
        bot.entity.position = bot.entity.position.offset(-5, 0, 0);
      }
    },
    pathfinder: {
      movements: {},
      setGoal() {},
      getPathTo() {
        return {
          status: "success",
          path: [{ x: bot.entity.position.x-5, y: 0, z: 0, toBreak: [], toPlace: [] }],
        };
      },
    },
  });
  bot.look = (yaw: number) => {
    bot.entity.yaw = yaw;
    return Promise.resolve();
  };
  watch.tick();
  assert.equal(watch.ok(), false);
  await watch.resolve();
  assert.ok(moved && watch.ok() && !watch.escaped());
  assert.deepEqual(calls, { attacks: 0, alarms: 1, teleports: 0 });
  watch.close();
});
test("reserve emergency callback for environmental danger", () => {
  const { bot, watch, calls } = encounter("mob", "zombie");
  bot.blockAt = () => ({ name: "lava" });
  watch.tick();
  assert.ok(watch.escaped());
  assert.equal(calls.teleports, 1);
  watch.close();
});
test("empty-handed player can retaliate only after a confirmed hit", async () => {
  const { bot, watch, calls, target } = encounter("player", "player");
  bot.inventory.items = () => [];
  await watch.resolve();
  assert.equal(calls.attacks, 0);
  bot.emit("entityHurt", bot.entity, target);
  await watch.resolve();
  assert.equal(calls.attacks, 1);
  watch.close();
});

test("a stationary archer outside the yard does not freeze work forever", async () => {
  const { bot, watch, target } = encounter("mob", "skeleton");
  target.position = new Vec3(15.8, 0, 0);
  watch.tick();
  assert.equal(watch.ok(), true);
  assert.equal(
    response(20, 20, [{ name: "skeleton", attacker: false, distance: 15.8 }], true, 20),
    "work",
  );
  // A closer or confirmed attacker still gets attention.
  target.position = new Vec3(12, 0, 0);
  await new Promise((resolve) => setTimeout(resolve, 170));
  watch.tick();
  assert.equal(watch.ok(), false);
  watch.close();
});

test("weapon choice follows damage per second, durability and attack speed", () => {
  assert.ok(weaponScore("iron_sword") > weaponScore("iron_axe"));
  assert.ok(weaponScore("iron_axe") > weaponScore("wooden_sword"));
  assert.ok(weaponScore("diamond_sword") > weaponScore("diamond_axe"));
  assert.equal(weaponStats("iron_sword").cooldown, 650);
  assert.equal(weaponStats("iron_axe").cooldown, 1150);
  assert.equal(weaponStats("").cooldown, 250);
});

test("mobs far above or below the base do not interrupt work forever", () => {
  const { bot, watch, target } = encounter("mob", "creeper");
  target.position = new Vec3(2, 8, 0);
  watch.tick();
  assert.equal(watch.ok(), true);
  const drowned = encounter("mob", "drowned");
  drowned.target.position = new Vec3(9, -8, 8);
  drowned.watch.tick();
  assert.equal(drowned.watch.ok(), true);
  const surface = encounter("mob", "creeper");
  surface.watch.tick();
  assert.equal(surface.watch.ok(), false);
  watch.close();
  drowned.watch.close();
  surface.watch.close();
});

test("ranged non-attacker threshold stays at 14.5 blocks", () => {
  assert.equal(
    response(20, 20, [{ name: "skeleton", attacker: false, distance: 14.4 }], true, 20),
    "escape",
  );
  assert.equal(
    response(20, 20, [{ name: "skeleton", attacker: false, distance: 14.5 }], true, 20),
    "work",
  );
});

test("additional hostile mobs and primed TNT are handled conservatively", () => {
  assert.equal(
    response(20, 20, [{ name: "wither_skeleton", attacker: false, distance: 2.5 }], true, 20),
    "defend",
  );
  for (const name of ["vex", "blaze", "tnt", "shulker"])
    assert.equal(
      response(20, 20, [{ name, attacker: false, distance: 5 }], true, 20),
      "escape",
      name,
    );
});

test("environmental emergency covers fire and standing on magma or campfires", () => {
  for (const [name, below] of [
    ["fire", "air"],
    ["air", "magma_block"],
    ["air", "soul_campfire"],
  ] as const) {
    const { bot, watch, calls } = encounter("mob", "zombie");
    (bot as unknown as { blockAt: (p: Vec3) => { name: string } }).blockAt = (p: Vec3) =>
      p.y < 0 ? { name: below } : { name };
    watch.tick();
    assert.equal(watch.escaped(), true, `${name}/${below}`);
    assert.equal(calls.teleports, 1);
    watch.close();
  }
});

test("armor helper selects durable upgrades without downgrading worn armor", () => {
  assert.equal(armorPointsFor("copper_chestplate"), 4);
  assert.equal(armorPointsFor("iron_chestplate"), 6);
  assert.equal(armorPointsFor("diamond_chestplate"), 8);
  assert.equal(armorPointsFor("netherite_chestplate"), 8);
  const items = [
    { name: "copper_helmet", slot: 39, maxDurability: 110, durabilityUsed: 0 },
    { name: "iron_helmet", slot: 38, maxDurability: 165, durabilityUsed: 0 },
    { name: "iron_chestplate", slot: 37, maxDurability: 240, durabilityUsed: 0 },
    { name: "diamond_chestplate", slot: 36, maxDurability: 528, durabilityUsed: 0 },
    { name: "netherite_boots", slot: 35, maxDurability: 481, durabilityUsed: 480 },
    { name: "iron_boots", slot: 34, maxDurability: 195, durabilityUsed: 0 },
    { name: "leather_leggings", slot: 33, maxDurability: 75, durabilityUsed: 0 },
    { name: "diamond_leggings", slot: 32, maxDurability: 495, durabilityUsed: 0 },
  ];
  const upgrades = bestArmor(items, {
    head: { name: "diamond_helmet", maxDurability: 363, durabilityUsed: 0 },
    torso: { name: "iron_chestplate", maxDurability: 240, durabilityUsed: 0 },
  });
  assert.deepEqual(
    upgrades.map((upgrade) => [upgrade.slot, upgrade.item.name]),
    [
      ["torso", "diamond_chestplate"],
      ["legs", "diamond_leggings"],
      ["feet", "iron_boots"],
    ],
  );
  // A nearly broken worn piece is replaced by a durable lower-tier piece.
  assert.deepEqual(
    bestArmor(
      [{ name: "iron_helmet", maxDurability: 165, durabilityUsed: 0 }],
      { head: { name: "diamond_helmet", maxDurability: 363, durabilityUsed: 360 } },
    ).map((upgrade) => upgrade.item.name),
    ["iron_helmet"],
  );
});

test("armor equip respects open windows and meal locks and swallows failures", async () => {
  const slots: (Record<string, unknown> | undefined)[] = [];
  const carried = [
    { name: "iron_helmet", slot: 40, maxDurability: 165, durabilityUsed: 0 },
    { name: "bread", slot: 41, count: 2 },
  ];
  const equips: [string, string][] = [];
  const bot = {
    health: 20,
    food: 17,
    currentWindow: null as unknown,
    quickBarSlot: 0,
    heldItem: null as unknown,
    getEquipmentDestSlot(slot: string) {
      return ({ head: 5, torso: 6, legs: 7, feet: 8 } as Record<string, number>)[slot];
    },
    setQuickBarSlot(slot: number) {
      bot.quickBarSlot = slot;
    },
    inventory: {
      slots,
      selectedItem: null,
      items: () => carried.map((item) => ({ ...item })),
    },
    equip: async (item: { name: string }, destination: string) => {
      equips.push([item.name, destination]);
      if (destination === "head") {
        slots[5] = item;
        carried.splice(carried.findIndex((x) => x.name === item.name), 1);
      } else {
        bot.heldItem = item;
      }
    },
    deactivateItem() {},
    consume: () => new Promise<void>(() => {}),
  };
  bot.currentWindow = {};
  assert.deepEqual(await equipBestArmor(bot as unknown as Bot), []);
  bot.currentWindow = null;
  const meal = eatOnce(bot as unknown as Bot, carried.find((x) => x.name === "bread") as never);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await equipBestArmor(bot as unknown as Bot), []);
  interruptMeal(bot as unknown as Bot);
  assert.equal(await meal, false);
  bot.equip = async () => {
    throw new Error("equip failed");
  };
  assert.deepEqual(await equipBestArmor(bot as unknown as Bot), []);
  assert.equal(equippedArmorPoints(bot as unknown as Bot), 0);

  const working = {
    ...bot,
    equip: async (item: { name: string }, destination: string) => {
      equips.push([item.name, destination]);
      slots[5] = item;
    },
  };
  assert.deepEqual(await equipBestArmor(working as unknown as Bot), ["iron_helmet"]);
  assert.equal(equippedArmorPoints(working as unknown as Bot), 2);
  assert.deepEqual(equips.at(-1), ["iron_helmet", "head"]);
});

test("guard equips carried armor upgrades before defending", async () => {
  const { bot, watch, calls } = encounter("mob", "zombie", 15);
  const carried = [
    { name: "iron_chestplate", slot: 40, maxDurability: 240, durabilityUsed: 0 },
    { name: "iron_sword", slot: 36 },
  ];
  const slots: (Record<string, unknown> | undefined)[] = [];
  const equips: [string, string][] = [];
  const fake = bot as unknown as {
    inventory: unknown;
    getEquipmentDestSlot: (slot: string) => number;
    equip: (item: { name: string }, destination: string) => Promise<void>;
    heldItem?: unknown;
  };
  fake.inventory = {
    slots,
    selectedItem: null,
    items: () => carried.map((item) => ({ ...item })),
  };
  fake.getEquipmentDestSlot = (slot: string) =>
    ({ head: 5, torso: 6, legs: 7, feet: 8 } as Record<string, number>)[slot];
  fake.equip = async (item: { name: string }, destination: string) => {
    equips.push([item.name, destination]);
    if (destination === "hand") {
      fake.heldItem = item;
    } else {
      slots[fake.getEquipmentDestSlot(destination)] = item;
      carried.splice(carried.findIndex((x) => x.name === item.name), 1);
    }
  };
  await watch.resolve();
  assert.ok(
    equips.some(([name, destination]) =>
      name === "iron_chestplate" && destination === "torso"),
  );
  assert.equal(calls.attacks, 1);
  watch.close();
});

test("guard continues defending when armor equip fails", async () => {
  const { bot, watch, calls } = encounter("mob", "zombie");
  const carried = [
    { name: "iron_chestplate", slot: 40, maxDurability: 240, durabilityUsed: 0 },
    { name: "iron_sword", slot: 36 },
  ];
  const fake = bot as unknown as {
    inventory: unknown;
    getEquipmentDestSlot: (slot: string) => number;
    equip: (item: { name: string }, destination: string) => Promise<void>;
    heldItem?: unknown;
  };
  fake.inventory = {
    slots: [],
    selectedItem: null,
    items: () => carried.map((item) => ({ ...item })),
  };
  fake.getEquipmentDestSlot = (slot: string) =>
    ({ head: 5, torso: 6, legs: 7, feet: 8 } as Record<string, number>)[slot];
  fake.equip = async (item: { name: string }, destination: string) => {
    if (destination === "torso") throw new Error("window busy");
    fake.heldItem = item;
  };
  await watch.resolve();
  assert.equal(calls.attacks, 1);
  watch.close();
});

test("an unarmed bot retreats from a close hostile instead of waiting", () => {
  assert.equal(
    response(
      20,
      20,
      [{ name: "zombie", attacker: true, distance: 2 }],
      false,
      0,
    ),
    "escape",
  );
  assert.equal(
    response(
      20,
      20,
      [{ name: "zombie", attacker: false, distance: 3 }],
      false,
      0,
    ),
    "escape",
  );
});


test("guard movement completes a multi-slice path instead of treating partial as failure", async () => {
  const { bot, watch, calls } = encounter("mob", "creeper");
  let slices = 0;
  let moved = false;
  let next = new Vec3(0, 0, 0);
  Object.assign(bot, {
    setControlState(name: string, state: boolean) {
      if (name === "forward" && state) {
        moved = true;
        bot.entity.position = next.clone();
      }
    },
    look(yaw: number) {
      bot.entity.yaw = yaw;
      return Promise.resolve();
    },
    pathfinder: {
      movements: {},
      setGoal() {},
      *getPathFromTo(_movements: unknown, _origin: unknown, goal: { x?: number; y?: number; z?: number }) {
        slices++;
        yield { result: { status: "partial", path: [] } };
        next = new Vec3(goal.x ?? 0, goal.y ?? 0, goal.z ?? 0);
        yield {
          result: {
            status: "success",
            path: [{ x: next.x, y: next.y, z: next.z, toBreak: [], toPlace: [], parkour: false }],
          },
        };
      },
    },
  });
  watch.tick();
  assert.equal(watch.ok(), false);
  await watch.resolve();
  assert.ok(moved && watch.ok(), "guard should follow a path completed over several slices");
  assert.ok(slices >= 2);
  assert.equal(calls.attacks, 0);
  watch.close();
});
