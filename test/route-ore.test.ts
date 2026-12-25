import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { routeOre } from "../src/route-ore.ts";

const fuel = { coal: true, gold: false };
const noReserves = { coal: false, gold: false };
const feet = new Vec3(5, 37, 5);
const view =
  (...blocks: [Vec3, string][]) =>
  (p: Vec3) =>
    blocks.find(([q]) => p.equals(q))?.[1];

test("diamonds outrank iron and fuel beside a descent above Y26", () => {
  const coal = feet.offset(1, 0, 0),
    iron = feet.offset(0, 2, 0),
    diamond = feet.offset(1, 1, 1);
  const read = view(
    [coal, "coal_ore"],
    [diamond, "deepslate_diamond_ore"],
    [iron, "deepslate_iron_ore"],
  );
  assert.deepEqual(
    routeOre(feet, "iron", fuel, read, () => true),
    diamond,
  );
  assert.deepEqual(
    routeOre(feet, "diamond", fuel, read, () => true),
    diamond,
  );
  assert.deepEqual(routeOre(feet, "iron", fuel, read, (p) => !p.equals(diamond)), iron);
  assert.deepEqual(
    routeOre(feet, "iron", fuel, read, (p) => p.equals(coal)),
    coal,
  );
  assert.equal(
    routeOre(feet, "iron", noReserves, read, (p) => p.equals(coal)),
    undefined,
  );
});
test("never dig own support or a rejected ore, keep looking for another visible one", () => {
  const below = feet.offset(0, -1, 0),
    hidden = feet.offset(1, 0, 0),
    other = feet.offset(-2, 1, 0);
  const read = view(
    [below, "iron_ore"],
    [hidden, "iron_ore"],
    [other, "iron_ore"],
  );
  assert.deepEqual(
    routeOre(feet, "iron", noReserves, read, (p) => !p.equals(hidden)),
    other,
  );
  assert.equal(
    routeOre(feet, "iron", noReserves, read, (p) => p.equals(below)),
    undefined,
  );
});
test("travelling through plain rock needs only a bounded local scan", () => {
  let reads = 0;
  const ore = routeOre(
    feet,
    "iron",
    fuel,
    () => {
      reads++;
      return "stone";
    },
    () => assert.fail("no candidate"),
  );
  assert.equal(ore, undefined);
  assert.ok(reads > 0 && reads <= 64);
});

import { oreForPick } from "../src/route-ore.ts";
test("older ore material tags are corrected only on a harvestable pick without changing the block", () => {
  const block = {
    name: "iron_ore",
    material: "incorrect_for_wooden_tool",
    canHarvest: (id: number) => id === 3,
  };
  const pick = { name: "iron_pickaxe", type: 3 };
  assert.equal(oreForPick(block, pick).material, "mineable/pickaxe");
  assert.equal(block.material, "incorrect_for_wooden_tool");
  assert.equal(oreForPick(block, { name: "wooden_pickaxe", type: 1 }), block);
  assert.equal(oreForPick(block, { name: "iron_sword", type: 3 }), block);
  const modern = { ...block, material: "mineable/pickaxe" };
  assert.equal(oreForPick(modern, pick), modern);
});

test("nearby coal and harvestable gold are reserve cargo, copper is passed", () => {
  const gold = feet.offset(1, 0, 0);
  const coal = feet.offset(0, 1, 1);
  const copper = feet.offset(0, 0, 1);
  const reserves = { coal: true, gold: true };
  const read = view([gold, "deepslate_gold_ore"], [coal, "coal_ore"], [copper, "copper_ore"]);
  assert.deepEqual(routeOre(feet, "iron", reserves, read, () => true), gold);
  assert.deepEqual(routeOre(feet, "iron", reserves, read, (p) => !p.equals(gold)), coal);
  assert.equal(routeOre(feet, "iron", reserves, read, (p) => p.equals(copper)), undefined);
});

test("stone and custom block targets work without changing ore priority", () => {
  const stone = feet.offset(0, 0, 1);
  const deepslate = feet.offset(1, 0, 0);
  const diamond = feet.offset(1, 1, 1);
  const log = feet.offset(-1, 0, 1);
  const read = view(
    [stone, "stone"],
    [deepslate, "deepslate"],
    [diamond, "deepslate_diamond_ore"],
    [log, "oak_log"],
  );
  assert.deepEqual(
    routeOre(feet, "stone", noReserves, read, (p) => p.equals(stone)),
    stone,
  );
  assert.deepEqual(
    routeOre(feet, "stone", noReserves, read, (p) => p.equals(deepslate)),
    deepslate,
  );
  assert.deepEqual(
    routeOre(feet, "iron", noReserves, read, () => true),
    diamond,
  );
  // A predicate/exact-name target matches only its own blocks, not diamonds.
  assert.deepEqual(
    routeOre(feet, "oak_log", noReserves, read, () => true),
    log,
  );
  assert.deepEqual(
    routeOre(feet, (name) => name.endsWith("_log"), noReserves, read, () => true),
    log,
  );
  assert.equal(
    routeOre(feet, "birch_log", noReserves, read, () => true),
    undefined,
  );
  let seenPosition: Vec3 | undefined;
  assert.deepEqual(
    routeOre(
      feet,
      (name, p) => {
        if (name === "oak_log") seenPosition = p;
        return name === "oak_log";
      },
      noReserves,
      read,
      () => true,
    ),
    log,
  );
  assert.deepEqual(seenPosition, log);
});
