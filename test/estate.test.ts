import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { checkLot, chooseEntry, cottage, estateBox } from "../src/estate.ts";
import type { Land } from "../src/land.ts";
import { inside, type Box } from "../src/world.ts";

const gate = new Vec3(0, 0, 0);
const travel: Box = [-6, -2, -9, 12, 9, 12];
const zones: Land = {
  protected: [],
  quarry: [],
  forest: [],
  estate: [[-6, -1, -6, 12, 9, 12]],
};
const narrow = { ...zones, estate: [estateBox(gate)] };
const flat = (p: Vec3) => (p.y < 0 ? "grass_block" : "air");
const trail = (p: Vec3) =>
  p.x === 5 && p.z < -6 && p.y === -1 ? "dirt_path" : flat(p);
test("porch aligns with an existing approach without building on the path", () => {
  const entry = chooseEntry(gate, trail, zones, travel);
  assert.deepEqual(entry, new Vec3(5, 0, 0));
  assert.equal(estateBox(entry)[2], -6);
  assert.deepEqual(chooseEntry(gate, flat, zones, travel), gate);
});
test("protected overhang and protected access cannot win on path score", () => {
  for (const reserved of [
    [10, 9, 12, 10, 9, 12],
    [5, -1, -8, 5, -1, -8],
  ] as Box[]) {
    const read = (p: Vec3) => {
      assert.ok(!inside(reserved, p));
      return trail(p);
    };
    assert.deepEqual(
      chooseEntry(gate, read, { ...zones, protected: [reserved] }, travel),
      gate,
    );
  }
});
test("a one-block rise needs jump clearance and a safe landing", () => {
  const hill = (p: Vec3) => (p.z <= -8 ? flat(p.offset(0, -1, 0)) : flat(p));
  assert.deepEqual(chooseEntry(gate, hill, narrow, travel), gate);
  for (const barrier of ["leaves", "water", undefined]) {
    const blocked = (p: Vec3) => (p.z === -7 && p.y === 2 ? barrier : hill(p));
    assert.throws(() => chooseEntry(gate, blocked, narrow, travel), /no clear/);
    assert.throws(
      () => checkLot(gate, blocked, narrow, travel, cottage(gate, "oak"), 0),
      /inaccessible porch/,
    );
  }
});
test("the finished plan must leave a full-height route through the front door", () => {
  const plan = cottage(gate, "oak");
  plan.push({ at: [0, 1, -1], name: "oak_log", phase: "porch" });
  assert.throws(() => checkLot(gate, flat, narrow, travel, plan, 0), /doorway/);
  const door = plan.filter((c) => c.phase === "entry");
  assert.throws(
    () =>
      checkLot(
        gate,
        (p) => (p.equals(gate) ? "oak_door" : flat(p)),
        narrow,
        travel,
        door,
        1,
      ),
    /above door/,
  );
  checkLot(
    gate,
    (p) =>
      p.x === 0 && p.z === 0 && [0, 1].includes(p.y) ? "oak_door" : flat(p),
    narrow,
    travel,
    door,
    1,
  );
});
