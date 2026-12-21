import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import pf from "mineflayer-pathfinder";
import { offlineWorld } from "./offline-world.ts";
import type { Skills } from "../src/skills.ts";
import { basinInReach, fetchWater, waterAccess } from "../src/irrigation.ts";

function pond() {
  const { data, w, set } = offlineWorld();
  const p = new Vec3(5, 64, 5),
    bank = p.offset(-1, 1, 0);
  for (let x = -2; x <= 2; x++)
    for (let z = -2; z <= 2; z++) {
      set(p.offset(x, -1, z), "dirt");
      set(p.offset(x, 0, z), "grass_block");
    }
  for (const q of [p, p.offset(0, 0, 1), p.offset(1, 0, 0)]) set(q, "water");
  let clicks = 0;
  const b = {
    world: w,
    registry: data,
    entity: { position: bank.offset(0.5, 0, 0.5), onGround: true },
    blockAt: (q: Vec3) => w.getBlock(q),
    findBlocks: () => [p.offset(0, 0, 1), p],
    inventory: { items: () => [{ name: "bucket" }] },
    heldItem: { name: "bucket" },
    equip: async () => {},
    lookAt: async (target: Vec3) => assert.ok(target.floored().equals(p)),
    activateItem: () => clicks++,
    deactivateItem: () => {},
  };
  const s = {
    b,
    z: { build: [0, 60, 0, 10, 70, 10] },
    read: (q: Vec3) => w.getBlock(q)?.name,
    check: () => {},
    threat: () => false,
    count: (n: string) => (n === "bucket" ? 1 - clicks : clicks),
    go: async (goal: pf.goals.Goal) => {
      assert.ok(goal.isEnd(bank as unknown as pf.Move));
      assert.ok(!goal.isEnd(p as unknown as pf.Move));
    },
  } as unknown as Skills;
  return { p, bank, set, w, s, b, clicks: () => clicks };
}

test("water is invisible to the collision ray but reachable from a dry bank", async () => {
  const { p, bank, s, w, clicks } = pond();
  assert.deepEqual(w.getBlock(p).shapes, []);
  assert.ok(
    !new pf.goals.GoalLookAtBlock(p, w, { reach: 3.5 }).isEnd(
      bank as unknown as pf.Move,
    ),
  );
  const options = waterAccess(s, [p]);
  assert.ok(options.some((v) => v.stand.equals(bank)));
  assert.equal(await fetchWater(s, p), true);
  assert.equal(clicks(), 1);
});

test("an isolated source, a protected bank, and a change during approach prevent filling", async () => {
  const { p, set, s, clicks } = pond();
  s.canChange = () => false;
  assert.deepEqual(waterAccess(s, [p]), []);
  s.canChange = () => true;
  s.go = async () => set(p.offset(0, 0, 1), "air");
  assert.equal(await fetchWater(s, p), false);
  assert.deepEqual(waterAccess(s, [p]), []);
  assert.equal(clicks(), 0);
});

test("the bucket must hit the top face of the empty basin floor", () => {
  const { b, p, set, s } = pond();
  assert.ok(basinInReach(s.b, p));
  set(p, "stone");
  assert.ok(!basinInReach(s.b, p));
  set(p, "air");
  b.entity.position = b.entity.position.offset(-2, 0, 0);
  assert.ok(!basinInReach(s.b, p));
});
