import test from "node:test";
import assert from "node:assert/strict";
import {
  recipeSupply,
  gearReadyAtHome,
  gear,
  canRestockFromChests,
  needsDiamondRestock,
} from "../src/progression.ts";
import { expeditionPick, selectFood } from "../src/expedition.ts";
test("only withdraw the deficit, finished stock before ore, fuel before a trip", () => {
  const kit = gear[1];
  const bank = { iron_ingot: 10, raw_iron: 30, coal: 2 };
  assert.deepEqual(recipeSupply(kit, { iron_ingot: 6 }, bank, "oak"), {
    item: "iron_ingot",
    quantity: 2,
  });
  bank.iron_ingot = 0;
  assert.deepEqual(
    recipeSupply(kit, { iron_ingot: 6, raw_iron: 1 }, bank, "oak"),
    { item: "raw_iron", quantity: 1 },
  );
  assert.deepEqual(
    recipeSupply(kit, { iron_ingot: 6, raw_iron: 2 }, bank, "oak"),
    { item: "coal", quantity: 1 },
  );
  assert.equal(recipeSupply(kit, { iron_ingot: 8 }, bank, "oak"), undefined);
  assert.equal(
    recipeSupply(
      ["iron_sword", 2, null],
      { iron_ingot: 2, stick: 1 },
      { stick: 5 },
      "oak",
    ),
    undefined,
  );
});
test("emergency rotten flesh is selected below food 18 or while hurt", () => {
  const make = (food: number, health: number) =>
    ({
      food,
      health,
      inventory: { items: () => [{ name: "rotten_flesh", count: 5 }] },
      registry: { foodsByName: {} },
    }) as unknown as Parameters<typeof selectFood>[0];
  assert.equal(selectFood(make(16, 6))?.name, "rotten_flesh");
  assert.equal(selectFood(make(8, 15))?.name, "rotten_flesh");
  assert.equal(selectFood(make(17, 20))?.name, "rotten_flesh");
  assert.equal(selectFood(make(20, 6)), undefined);
  assert.equal(selectFood(make(19, 20)), undefined);
  assert.equal(selectFood(make(16, 20))?.name, "rotten_flesh");
});

test("common foods from the live registry are not ignored", () => {
  const make = (name: string, food: number) =>
    ({
      food,
      health: 20,
      inventory: { items: () => [{ name, count: 3 }] },
      registry: {
        foodsByName: {
          [name]: {
            name,
            foodPoints: name === "cookie" ? 2 : name === "potato" ? 1 : 6,
            saturation: 2,
          },
        },
      },
    }) as unknown as Parameters<typeof selectFood>[0];
  assert.equal(selectFood(make("cookie", 14))?.name, "cookie");
  assert.equal(selectFood(make("potato", 14))?.name, "potato");
  assert.equal(selectFood(make("honey_bottle", 14))?.name, "honey_bottle");
});

test("tier and durability checked before leaving", () => {
  assert.ok(!expeditionPick({ name: "wooden_pickaxe" }, false));
  assert.ok(expeditionPick({ name: "stone_pickaxe" }, false));
  assert.ok(!expeditionPick({ name: "stone_pickaxe" }, true));
  assert.ok(
    !expeditionPick(
      { name: "iron_pickaxe", maxDurability: 250, durabilityUsed: 245 },
      true,
    ),
  );
});

import { choosePick, expendableStack, overflowDrops } from "../src/expedition.ts";
test("full storage sheds expendable surplus instead of looping store/audit", () => {
  const items = [
    { name: "andesite", count: 2 },
    { name: "rotten_flesh", count: 12 },
    { name: "cobblestone", count: 64 },
    { name: "cobblestone", count: 64 },
    { name: "cobblestone", count: 64 },
    { name: "wheat_seeds", count: 143 },
    { name: "iron_ingot", count: 1 },
  ];
  // One free slot is enough to leave the life planner's low-slot store loop.
  assert.deepEqual(
    overflowDrops(items, 4, 5).map((i) => i.name),
    ["andesite"],
  );
  // Never shed emergency food or the item the active order is collecting.
  assert.deepEqual(
    overflowDrops(items, 2, 5, "cobblestone").map((i) => i.name),
    ["andesite"],
  );
  // Spare cobblestone beyond the reserve is the last-resort release valve.
  assert.deepEqual(
    overflowDrops(
      items.filter((i) => i.name !== "andesite"),
      3,
      5,
    ).map((i) => i.name),
    ["cobblestone", "cobblestone"],
  );
  assert.deepEqual(overflowDrops(items, 5, 5), []);
});
test("keep metal tools for blocks that require them", () => {
  const iron = { name: "iron_pickaxe" },
    stone = { name: "stone_pickaxe" };
  for (const block of ["deepslate", "iron_ore", "deepslate_iron_ore"])
    assert.equal(
      choosePick([iron, stone], block, () => true),
      stone,
    );
  assert.equal(
    choosePick([stone, iron], "diamond_ore", (i) => i === iron),
    iron,
  );
});

test("mining cleanup never discards tools, valuables, orders or the last building reserve", () => {
  const stacks = [
    "iron_pickaxe",
    "stone_pickaxe",
    "diamond_pickaxe",
    "emerald",
    "oak_log",
    "raw_gold",
    "oak_sapling",
    "cobblestone",
    "cobblestone",
  ].map((name) => ({ name, count: 64 }));
  assert.equal(expendableStack(stacks, "cobblestone"), undefined);
  assert.equal(expendableStack(stacks, undefined, 100), undefined);
  const stack = expendableStack(stacks)!;
  assert.equal(stack.name, "cobblestone");
  stacks.splice(stacks.indexOf(stack), 1);
  assert.equal(expendableStack(stacks), undefined);
  assert.equal(
    expendableStack([{ name: "tuff", count: 2, customName: "keep" }]),
    undefined,
  );
  assert.equal(
    expendableStack([...stacks, { name: "tuff", count: 2 }])?.name,
    "tuff",
  );
});

test("low health at home can restock diamonds without looping back underground", () => {
  const base = {
    inventoryKnown: true,
    deep: false,
    hasTarget: true,
    action: "deep",
    health: 11.8,
    food: 14,
    slots: 15,
    distance: 4,
    threat: false,
  };
  assert.equal(canRestockFromChests(base), true);
  assert.equal(canRestockFromChests({ ...base, threat: true }), false);
  assert.equal(canRestockFromChests({ ...base, health: 7.9 }), false);
  assert.equal(canRestockFromChests({ ...base, deep: true }), false);
  assert.equal(
    needsDiamondRestock(true, "diamond_chestplate", "diamond_chestplate", 6, 8, 2),
    true,
  );
  assert.equal(
    needsDiamondRestock(true, "diamond_chestplate", "diamond_chestplate", 6, 8, 0),
    false,
  );
});

test("forge the available kit at home before a food search on full hunger", () => {
  const kit = { iron_ingot: 11, stick: 2 };
  assert.equal(gearReadyAtHome(gear[0], kit, 20, 20), true);
  assert.equal(gearReadyAtHome(gear[1], { iron_ingot: 8 }, 20, 20), true);
  assert.equal(gearReadyAtHome(gear[0], kit, 12, 20), false);
  assert.equal(gearReadyAtHome(gear[0], kit, 20, 12), false);
  assert.equal(gearReadyAtHome(gear[0], { iron_ingot: 3 }, 20, 20), false);
  assert.equal(gearReadyAtHome(gear[0], { iron_pickaxe: 1 }, 20, 20), true);
  const target = ["iron_ingot", 17, null] as const;
  assert.equal(gearReadyAtHome(target, { iron_ingot: 17 }, 20, 20), false);
  assert.equal(recipeSupply(target, { iron_ingot: 17 }, { stick: 4 }, "oak"), undefined);
});
