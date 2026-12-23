import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { response } from "../src/defense.ts";
import {
  remaining,
  affordableDiamond,
  decide,
  supplyPlan,
  type Snapshot,
} from "../src/progression.ts";
import {
  cottage,
  bill,
  checkLot,
  estateBox,
  chooseEntry,
} from "../src/estate.ts";
import { mineRoute } from "../src/workshop.ts";
import {
  clearArea,
  permitted,
  trunk,
  denied,
  cavePath,
  type Land,
} from "../src/land.ts";
import { pos } from "../src/world.ts";

const zero = new Vec3(0, 0, 0);
const world = (p: Vec3) => (p.y < 0 ? "grass_block" : "air");
const zones: Land = {
  protected: [],
  forest: [],
  estate: [estateBox(zero)],
  quarry: [],
};
const base: Snapshot = {
  night: false,
  deep: false,
  indoors: false,
  slots: 8,
  coins: 0,
  torch: 4,
  food: 19,
  logs: 0,
  planks: 1,
  sticks: 2,
  coal: 0,
  raw: 0,
  ingots: 0,
  diamonds: 0,
  target: ["iron_chestplate", 8, "torso"],
  bench: true,
  picks: 2,
  stone: 4,
};
test("campaign budgets by tier and never downgrades worn armor", () => {
  const count = (n: string) => Number(n === "iron_pickaxe");
  const t = remaining(count, () => undefined);
  assert.deepEqual(supplyPlan(t, count), {
    next: "iron_chestplate",
    raw_iron: 32,
    smelt: 32,
    diamond: 35,
    stick: 16,
  });
  assert.ok(
    !remaining(count, (slot) =>
      slot === "torso" ? "diamond_chestplate" : undefined,
    ).some(([n]) => n.endsWith("chestplate")),
  );
  assert.equal(
    remaining(
      (n) => Number(n.startsWith("diamond_")),
      () => undefined,
    ).length,
    0,
  );
});
test("diamond upgrades reserve materials for pickaxe, sword and then armor", () => {
  const owned = new Set<string>();
  const targets = () => remaining((name) => Number(owned.has(name)), () => undefined);
  assert.equal(affordableDiamond(targets(), 2), undefined);
  assert.equal(affordableDiamond(targets(), 3)?.[0], "diamond_pickaxe");
  owned.add("diamond_pickaxe");
  assert.equal(affordableDiamond(targets(), 2)?.[0], "diamond_sword");
  owned.add("diamond_sword");
  assert.equal(affordableDiamond(targets(), 7), undefined);
  assert.equal(affordableDiamond(targets(), 8)?.[0], "diamond_chestplate");
  owned.add("diamond_chestplate");
  assert.equal(affordableDiamond(targets(), 7)?.[0], "diamond_leggings");
});
test("campaign prioritizes survival, coins, light, tools and production", () => {
  const act = (x: Partial<Snapshot>) => decide({ ...base, ...x });
  assert.equal(act({ food: 7, coins: 2 }), "hungry");
  assert.equal(act({ coins: 2 }), "store");
  assert.equal(act({ night: true }), "mine");
  assert.equal(act({ night: true, deep: true }), "mine");
  assert.equal(act({ night: true, indoors: true, raw: 3 }), "forge");
  assert.equal(act({ torch: 0 }), "timber");
  assert.equal(act({ torch: 0, coal: 1 }), "lights");
  assert.equal(act({ picks: 0 }), "spare");
  assert.equal(act({ picks: 0, stone: 0 }), "withdraw");
  assert.equal(
    act({ target: ["diamond_pickaxe", 3, null], torch: 4 }),
    "timber",
  );
  assert.equal(act({ target: ["diamond_pickaxe", 3, null], torch: 8 }), "deep");
  assert.equal(act({ target: undefined }), "finish");
});
test("defense ignores bystanders and avoids creepers, groups and low health", () => {
  const player = { name: "player", distance: 2, attacker: false };
  assert.equal(response(20, 18, [player], true), "work");
  assert.equal(
    response(20, 18, [{ ...player, name: "zombie" }], true),
    "defend",
  );
  assert.equal(
    response(20, 18, [{ ...player, attacker: true, distance: 4 }], true),
    "escape",
  );
  assert.equal(
    response(20, 18, [{ ...player, attacker: true }], true),
    "defend",
  );
  for (const name of ["creeper", "witch", "warden"])
    assert.equal(response(20, 18, [{ ...player, name }], true), "escape");
  assert.equal(
    response(20, 18, Array(2).fill({ ...player, name: "zombie" }), true),
    "escape",
  );
  assert.equal(
    response(
      20,
      19,
      [{ name: "skeleton", distance: 5, attacker: false }],
      true,
      6,
    ),
    "engage",
  );
  assert.equal(
    response(
      20,
      19,
      [{ name: "skeleton", distance: 5, attacker: false }],
      true,
      0,
    ),
    "escape",
  );
  assert.equal(
    response(20, 19, [{ ...player, name: "zombie" }], true, 6),
    "defend",
  );
  assert.equal(
    response(
      20,
      19,
      [{ name: "zombie", distance: 4, attacker: false }],
      true,
      6,
    ),
    "engage",
  );
  assert.equal(
    response(
      20,
      19,
      [{ name: "creeper", distance: 2, attacker: false }],
      true,
      15,
    ),
    "escape",
  );
  assert.equal(response(12, 18, [], true), "work");
});
test("protection wins over reviewed areas, unloaded and built surroundings veto digging", () => {
  const marked = { ...zones, protected: [estateBox(zero)] };
  for (const use of ["tunnel", "home", "forest", "estate", "quarry"] as const)
    assert.equal(permitted(marked, zero, use), false);
  assert.ok(!permitted(zones, zero, "forest"));
  for (const name of [
    "stone_bricks",
    "cobblestone",
    "dirt_path",
    "chest",
    "rail",
    undefined,
  ])
    assert.ok(!clearArea((p) => (p.x === 2 ? name : "stone"), zero, zones));
  assert.ok(denied("Здесь нельзя ломать блоки"));
  assert.ok(!denied("Вы вышли за пределы участка"));
});
test("tree must have soil, leaves and no diagonal branches, harvest crown first", () => {
  const tree = (p: Vec3) =>
    p.x === 0 && p.z === 0 && p.y >= 0 && p.y < 6 ? "jungle_log" : world(p);
  const plan = (read: typeof tree, leaves = true) =>
    trunk(
      zero,
      "jungle_log",
      read,
      () => true,
      () => leaves,
    );
  assert.deepEqual(
    plan(tree).map((v) => v.y),
    [5, 4, 3, 2, 1, 0],
  );
  assert.equal(plan(tree, false).length, 0);
  assert.equal(
    plan((p) => (p.equals(new Vec3(1, 4, 1)) ? "jungle_log" : tree(p))).length,
    0,
  );
  assert.equal(
    plan((p) => (p.equals(new Vec3(0, 6, 0)) ? "jungle_log" : tree(p))).length,
    0,
  );
});
test("natural leaf litter does not make an otherwise authorized forest look built-up", () => {
  const land = {forest:[],estate:[],quarry:[],protected:[]};
  const read = (p: Vec3) => p.equals(new Vec3(1,0,0)) ? "leaf_litter" : "air";
  assert.equal(clearArea(read,zero,land,true),true);
  assert.equal(clearArea((p) => p.equals(new Vec3(1,0,0)) ? "orange_terracotta" : "air",zero,land,true),true);
  assert.equal(clearArea(read,zero,land),false);
  assert.equal(clearArea(read,zero,{...land,protected:[[1,0,0,1,0,0]]},true),false);
});
test("cave routes to a dry visible ore face without tunneling", () => {
  const read = (p: Vec3) =>
    p.y < 0
      ? "stone"
      : p.x === 5
        ? "diamond_ore"
        : p.x === 1 && p.z === 0
          ? "lava"
          : "cave_air";
  const route = cavePath(zero, read, () => true, new Set());
  assert.equal(route.at(-1)?.x, 4);
  assert.ok(
    route.every(
      (p) => Math.abs(p.x - 1) + Math.abs(p.z) >= 2 || p.equals(zero),
    ),
  );
  assert.deepEqual(
    cavePath(zero, read, () => false, new Set()),
    [],
  );
});
test("both mining routes stay bounded, preserve step supports and hit target Y", () => {
  for (const tier of ["iron", "diamond"] as const) {
    const path = mineRoute(new Vec3(-142, 63, 132), tier);
    const cells = new Set(path.map((v) => v.toString()));
    for (const v of path) {
      assert.ok(v.y >= 6);
      assert.ok(Math.abs(v.x + 144) <= 22 && Math.abs(v.z - 134) <= 8);
      for (let y = 1; y < 3; y++)
        assert.ok(!cells.has(v.offset(0, y, 0).toString()));
    }
    if (tier === "iron") {
      assert.ok(path.some((v) => v.y === 15));

    } else assert.equal(path.at(-1)!.y, 6);
  }
});
test("cottage has grade level access, supported windows, roof and garden", () => {
  const cells = cottage(zero, "jungle");
  const occupied = new Set<string>();
  for (const c of cells) {
    const p = pos(c.at);
    assert.ok(!occupied.has(p.toString()));
    assert.ok(
      p.y === 0 ||
        [
          [0, -1, 0],
          [1, 0, 0],
          [-1, 0, 0],
          [0, 0, 1],
          [0, 0, -1],
        ].some(([x, y, z]) => occupied.has(p.offset(x, y, z).toString())),
      String(p),
    );
    occupied.add(p.toString());
  }
  assert.equal(cells.find((c) => c.name === "jungle_door")?.at[1], 0);
  assert.equal(bill(cells).glass, 34);
  assert.ok(cells.some((c) => c.phase === "garden"));
  assert.ok(chooseEntry(zero, world, zones, estateBox(zero)).equals(zero));
  checkLot(zero, world, zones, estateBox(zero), cells, 0);
  assert.throws(() =>
    checkLot(
      zero,
      (p) => (p.equals(zero) ? "chest" : world(p)),
      zones,
      estateBox(zero),
      cells,
      0,
    ),
  );
  assert.throws(() =>
    checkLot(
      zero,
      (p) => (p.equals(zero.offset(2, -1, 2)) ? "dirt_path" : world(p)),
      zones,
      estateBox(zero),
      cells,
      0,
    ),
  );
});

import { Initiative, priorities, type Situation } from "../src/initiative.ts";
test("initiative rotates after work, honors safety and reviewed areas", () => {
  const ai = new Initiative(() => 1);
  const x: Situation = {
    night: false,
    deep: false,
    home: true,
    carry: { torch: 10 },
    bank: {},
    wood: "oak",
    slots: 10,
    lit: false,
    flowers: false,
    field: false,
    land: false,
    estate: false,
    forest: false,
    health: 20,
    food: 20,
    meals: 8,
    inventoryKnown: true,
  };
  assert.equal(ai.choose(x), "lighting");
  x.lit = true;
  assert.equal(ai.choose(x), "mine");
  ai.defer("mine");
  assert.equal(ai.choose(x), "deep");
  assert.equal(ai.choose({ ...x, land: true }), "plan-house");
  assert.equal(ai.choose({ ...x, night: true, home: false }), "deep");
  assert.equal(ai.choose({ ...x, health: 7 }), "deep");
});

test("underground at night a ready recipe ends the iron trip", () => {
  assert.equal(decide({...base, night:true, deep:true, target:["iron_leggings",7,"legs"], raw:5, ingots:2, coal:1}), "forge");
});

test("carried bulk stone does not force a trip home before slots run out", () => {
  const x: Situation = {
    night: false,
    deep: true,
    home: false,
    carry: { cobblestone: 149, torch: 35 },
    bank: {},
    wood: "jungle",
    slots: 9,
    lit: true,
    flowers: false,
    field: false,
    land: false,
    estate: false,
    forest: false,
    health: 20,
    food: 20,
    meals: 4,
    inventoryKnown: true,
  };
  assert.ok(!priorities(x).includes("store"));
  assert.ok(priorities({ ...x, slots: 4 }).includes("store"));
});
