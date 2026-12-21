import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import {
  deliveredCargo,
  materialReadiness,
  horizontal,
  waypoints,
  session,
  destination,
  observe,
  purpose,
  dusk,
} from "../src/scouting.ts";
import { response } from "../src/defense.ts";

test("cross the old travel boundary over successive slices and reuse a distant find", () => {
  const base = new Vec3(20, 65, -37),
    known = base.offset(780, 4, 270);
  const owner = {};
  const dest = destination(base, 1, 980, [
    base,
    base.offset(1001, 0, 0),
    known,
  ]);
  assert.deepEqual(dest, known);
  session(owner, 0).trip = {
    goal: "spruce_log",
    dest,
    failures: 0,
    start: 0,
    best: Infinity,
    stalled: 0,
    prepared: true,
    returning: false,
  };
  let p = base;
  for (let i = 0; i < 50 && horizontal(p, dest) > 3; i++) {
    const choices = waypoints(p, session(owner, 1).trip!.dest, base);
    assert.ok(choices.every((q) => horizontal(q, base) < 1000));
    p = choices[0];
  }
  assert.ok(horizontal(p, base) > 800 && horizontal(p, known) < 3);
  assert.equal(session({}, 0).trip, undefined);
  assert.ok(
    horizontal(destination(base, 2, 980, []), destination(base, 1, 980, [])) >
      500,
  );
});
test("record incidental resources and rotate only through missing supplies", () => {
  const seen: string[] = [];
  const b = {
    registry: { blocksByName: { clay: { id: 5 }, iron_ore: { id: 6 } } },
    findBlocks: ({ matching }: { matching: number }) => [
      new Vec3(matching, 64, 2),
    ],
  };
  observe(b as unknown as Bot, (_, name) => seen.push(name));
  assert.deepEqual(seen, ["clay", "iron_ore"]);
  const targets = {
    dark_wood_logs: 600,
    clay_blocks: 25,
    other_wood_logs: 100,
  };
  assert.equal(
    purpose({ oak_log: 100, clay_ball: 100 }, targets, 0),
    "spruce_log",
  );
  assert.equal(
    purpose({ spruce_log: 600, oak_log: 100, clay_ball: 99 }, targets, 0),
    "clay",
  );
  assert.equal(
    purpose({ spruce_log: 600, oak_log: 100, clay_ball: 100 }, targets, 0),
    undefined,
  );
  assert.equal(
    purpose({ spruce_log: 600, oak_log: 32, clay_ball: 100 }, targets, 0, "oak"),
    "oak_log",
  );
  assert.equal(
    purpose({ oak_log: 600, other: 0, clay_ball: 100 }, { ...targets, other_wood_logs: 0 }, 0, "oak"),
    undefined,
  );
});
test("head home before night, avoid pursuing a spider towards a creeper", () => {
  assert.ok(dusk(11000) && dusk(23000) && !dusk(5000));
  const spider = { name: "spider", attacker: false, distance: 4.2 };
  assert.equal(response(20, 20, [spider], true, 11), "defend");
  assert.equal(
    response(
      20,
      20,
      [spider, { name: "creeper", distance: 7.8, attacker: false }],
      true,
      11,
    ),
    "escape",
  );
  assert.equal(
    response(
      20,
      20,
      [{ name: "skeleton", distance: 14, attacker: false }],
      true,
      11,
    ),
    "escape",
  );
});

test("long material trips require useful food, lights, tools and verified stock", () => {
  const x = {
    known: true, health: 20, food: 20, slots: 4, meals: 2,
    torches: 4, pick: true, axe: true,
  };
  assert.equal(materialReadiness("spruce_log", x), undefined);
  assert.equal(materialReadiness("clay", { ...x, axe: false }), undefined);
  for (const [missing, expected] of [
    [{ known: false }, "audit"], [{ food: 13 }, "food"],
    [{ health: 12 }, "food"], [{ meals: 1 }, "food"], [{ slots: 3 }, "storage"],
    [{ torches: 3 }, "lights"], [{ pick: false }, "pick"], [{ axe: false }, "axe"],
  ] as const)
    assert.equal(materialReadiness("timber", { ...x, ...missing }), expected);
});

test("credit a return only for the same cargo added to an audited warehouse", () => {
  const before = {
    complete: true, carried: { spruce_log: 64, oak_log: 16 },
    stored: { spruce_log: 6 },
  };
  const after = { complete: true, carried: { spruce_log: 4 }, stored: { spruce_log: 66 } };
  assert.equal(deliveredCargo("spruce_log", 64, before, after), 60);
  assert.equal(deliveredCargo("dark_oak_log", 20, before, after), 20);
  assert.equal(deliveredCargo("spruce_log", 64, before, { ...after, complete: false }), 0);
  assert.equal(deliveredCargo("spruce_log", 64, { ...before, complete: false }, after), 0);
  assert.equal(deliveredCargo("spruce_log", 64, before, { ...after, stored: { dark_oak_log: 60 } }), 0);
  assert.equal(deliveredCargo("timber", 20, before, after), 0);
  assert.equal(deliveredCargo("clay", 8,
    { complete: true, carried: { clay_ball: 8 }, stored: {} },
    { complete: true, carried: {}, stored: { clay_ball: 8 } }), 8);
});
