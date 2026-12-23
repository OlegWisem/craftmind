import { test } from "node:test";
import assert from "node:assert/strict";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { dryStand, standPosition } from "../src/house-approach.ts";
import { removableSupport } from "../src/house-scaffold.ts";
import type { ObservedState } from "../src/house.ts";

test("placement poses use actual slab and bed height", () => {
  for (const height of [0.5, 0.5625, 1]) {
    const b = {
      blockAt: () => ({ shapes: [[0, 0, 0, 1, height, 1]] }),
    } as unknown as Bot;
    assert.deepEqual(standPosition(b, new Vec3(1, 5, 2)).toArray(), [1.5, 4 + height, 2.5]);
  }
});

test("a ladder column is a valid route but not a stable placement stand", () => {
  const b = {
    blockAt: (p: Vec3) => ({
      name: p.y >= 1 ? "ladder" : "air",
      boundingBox: p.y >= 1 ? "block" : "empty",
      getProperties: () => ({}),
    }),
  } as unknown as Bot;
  const p = new Vec3(0, 2, 0);
  assert.equal(dryStand(b, p), false);
  assert.equal(dryStand(b, p, () => true, true), true);
  assert.equal(dryStand(b, p, () => false, true), false);
});

test("scaffold above a standing lantern can be removed, a hanging lantern needs it", () => {
  for (const hanging of [true, false, undefined]) {
    const state: ObservedState = hanging === undefined ? {} : { hanging };
    const removable = removableSupport(new Vec3(0, 0, 0), ([x, y, z]) =>
      x === 0 && y === -1 && z === 0
        ? { name: "lantern", state }
        : { name: "air", state: {} }, []);
    assert.equal(removable, hanging === false);
  }
});
