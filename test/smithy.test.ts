import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import {
  bluePrint,
  classic,
  simple,
  smithy,
  precinct,
  trestles,
  palette,
  requirements,
  support,
} from "../src/smithy.ts";
import { bill } from "../src/estate.ts";
import { inside, pos, xyz } from "../src/world.ts";
import { rankFood, choosePick, shortfall } from "../src/expedition.ts";
const entry = new Vec3(-85, 63, 102);
test("smithy has no collision, unsupported blocks or obstructions in the entrance", () => {
  const cells = smithy(entry);
  const used = new Set<string>();
  for (const c of cells) {
    assert.ok(inside(precinct(entry), pos(c.at)));
    assert.ok(!used.has(String(c.at)));
    assert.ok(
      c.at[1] === entry.y || support(c.at).some((q) => used.has(String(q))),
    );
    used.add(String(c.at));
  }
  for (const at of trestles(entry)) {
    assert.ok(inside(precinct(entry), pos(at)));
    assert.ok(!used.has(String(at)));
    assert.ok(
      at[1] === entry.y || support(at).some((q) => used.has(String(q))),
    );
    used.add(String(at));
  }
  for (const y of [0, 1, 2])
    assert.ok(!cells.some((c) => pos(c.at).equals(entry.offset(0, y, 0))));
  assert.equal(bill(cells).furnace, 2);
  assert.equal(bill(cells).chest, 2);
  assert.ok(bill(cells).glass >= 40);
});
test("affordable palettes retain all functional blocks and dimensions", () => {
  const base = smithy(entry);
  const cheap = smithy(entry, simple);
  const selected = palette(bill(cheap));
  const plan = smithy(entry, selected);
  assert.deepEqual(requirements(plan, bill(cheap)), {});
  assert.deepEqual(
    base.map((c) => c.at),
    plan.map((c) => c.at),
  );
  for (const n of ["glass", "furnace", "crafting_table", "chest", "torch"])
    assert.equal(bill(base)[n], bill(plan)[n]);
  assert.notEqual(
    bluePrint(xyz(entry), simple).hash,
    bluePrint(xyz(entry), classic).hash,
  );
  assert.throws(() => smithy(entry, { ...simple, stone: "lava" }));
});
test("survival protects limited pick durability and checks food and supplies", () => {
  const stone = {
    name: "stone_pickaxe",
    maxDurability: 131,
    durabilityUsed: 4,
  };
  const iron = { name: "iron_pickaxe", maxDurability: 250, durabilityUsed: 1 };
  assert.equal(
    choosePick([iron, stone], "stone", () => true),
    stone,
  );
  assert.equal(
    choosePick([iron, stone], "diamond_ore", (i) => i === iron),
    iron,
  );
  const x = {
    food: 19,
    health: 20,
    torches: 8,
    picks: [stone],
    meals: 4,
    deep: true,
    slots: 5,
  };
  assert.equal(shortfall(x), "tool");
  assert.equal(shortfall({ ...x, picks: [iron] }), null);
  assert.equal(
    shortfall({ ...x, picks: [{ ...iron, durabilityUsed: 246 }] }),
    "tool",
  );
  assert.equal(shortfall({ ...x, meals: 1 }), "food");
  const shortOrder = { ...x, deep: false, torches: 0 };
  assert.equal(shortfall(shortOrder), "light");
  assert.equal(shortfall({ ...shortOrder, minimumTorches: 0 }), null);
  assert.equal(
    shortfall({ ...shortOrder, minimumTorches: 0, picks: [] }),
    "tool",
  );
  const available = [
    { name: "rotten_flesh", foodPoints: 20, saturation: 20 },
    { name: "bread", foodPoints: 5, saturation: 6 },
    { name: "cooked_beef", foodPoints: 8, saturation: 12.8 },
  ];
  assert.equal(rankFood(available, 15, 20)?.name, "bread");
  assert.equal(rankFood(available, 12, 10)?.name, "cooked_beef");
});
