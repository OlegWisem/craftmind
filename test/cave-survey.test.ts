import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { caveFrontiers, dryFooting } from "../src/cave-survey.ts";

const start = new Vec3(0, 0, 0);
const near = new Vec3(2, 0, 0);
const far = new Vec3(8, 0, 0);
const chamber = (v: Vec3) => (v.y < 0 ? "stone" : "air");

test("ore-free natural openings are visited nearest first, once per survey area", () => {
  const visited = new Set<string>();
  const find = () =>
    caveFrontiers([far, near, start], start, chamber, visited, () => true, 16);
  assert.deepEqual(find(), [near, far]);
  visited.add(near.toString());
  assert.deepEqual(find(), [far]);
  assert.deepEqual(
    caveFrontiers([far], start, chamber, visited, () => false, 16),
    [],
  );
  assert.deepEqual(
    caveFrontiers([far], start, chamber, visited, () => true, 6),
    [],
  );
});

test("distinguish low natural passages from ordinary strip tunnels", () => {
  for (const material of ["air", "cave_air"]) {
    const read = (v: Vec3) => (v.z || v.y < 0 || v.y > 1 ? "stone" : material);
    assert.deepEqual(
      caveFrontiers([near], start, read, new Set(), () => true, 16),
      material === "air" ? [] : [near],
    );
  }
});

test("no survey beside fluids, under low ceilings or above a hole", () => {
  for (const [p, n] of [
    [near.offset(1, 1, 0), "lava"],
    [near.offset(1, 0, 0), "water"],
    [near.offset(0, 1, 0), "stone"],
    [near.offset(0, -1, 0), "air"],
    [near.offset(1, 0, 0), undefined],
  ] as const) {
    assert.equal(
      dryFooting(near, (v) => (v.equals(p) ? n : chamber(v))),
      false,
    );
  }
});

test("wall-mounted torches leave the ore approach walkable", () => {
  const torch = near.offset(0, 1, 0);
  assert.ok(dryFooting(near, (p) => p.equals(torch) ? "wall_torch" : chamber(p)));
});

import { safeApproach } from "../src/cave-survey.ts";
test("approach permits mining in place and rejects dangerous or incomplete detours", () => {
  const step = new Vec3(1, 0, 0);
  assert.ok(safeApproach(start, start, [], () => true));
  assert.ok(!safeApproach(start, start, [], () => false));
  assert.ok(!safeApproach(start, near, [step], () => true));
  assert.ok(!safeApproach(start, near, [step, near], (v) => !v.equals(step)));
  assert.ok(!safeApproach(start, near, [near], () => true));
  assert.ok(safeApproach(start, near, [step, near], () => true));
});
