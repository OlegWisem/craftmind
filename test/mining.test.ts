import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import {
  branchSpacing,
  mineCells,
  mineFloorReader,
  mineFaceHazard,
  minePlan,
  miningLevel,
  mineRoute,
  torchNeeded,
  torchPlacements,
} from "../src/mining.ts";

test("an iron route targets iron depth and respects shallow worlds", () => {
  assert.equal(miningLevel("iron", 72, -64), 16);
  assert.equal(miningLevel("iron", 21, -64), 9);
  assert.equal(miningLevel("diamond", 72, -64), -58);
  assert.ok(miningLevel("iron", 24, 0) > 0);
});

import { clearArea } from "../src/land.ts";
import { dryFooting } from "../src/cave-survey.ts";
import type { Point } from "../src/world.ts";

test("torches are only placed in darkness and not next to another torch", () => {
  const base = {
    blockLight: 0,
    skyLight: 0,
    night: false,
    nearestTorch: null as number | null,
    floorSolid: true,
    alreadyTorch: false,
  };
  assert.equal(torchNeeded(base), true);
  assert.equal(torchNeeded({ ...base, blockLight: 8 }), false);
  assert.equal(torchNeeded({ ...base, nearestTorch: 5 }), false);
  assert.equal(torchNeeded({ ...base, nearestTorch: 7 }), true);
  assert.equal(torchNeeded({ ...base, floorSolid: false }), false);
  assert.equal(torchNeeded({ ...base, alreadyTorch: true }), false);
  assert.equal(torchNeeded({ ...base, skyLight: 15 }), false);
  assert.equal(torchNeeded({ ...base, skyLight: 15, night: true }), true);
});

test("stair torches prefer side walls and never sit on a reserved next step", () => {
  const feet = new Vec3(75, 93, -437);
  const nextStep = feet.offset(0, -1, 0);
  const open = new Set([
    feet.toString(),
    feet.offset(0, 1, 0).toString(),
  ]);
  const supports = new Set([
    feet.offset(0, 0, 1).toString(),
    feet.offset(0, 1, 0).offset(0, 0, 1).toString(),
  ]);
  const options = {
    isOpen: (p: Vec3) => open.has(p.toString()),
    isFloorSolid: (p: Vec3) => p.equals(nextStep),
    isSupport: (p: Vec3) => supports.has(p.toString()),
    reserved: (p: Vec3) => p.equals(nextStep),
  };
  const placements = torchPlacements(feet, options);
  assert.equal(placements.length, 2);
  assert.ok(placements.every((p) => p.wall));
  assert.ok(placements.every((p) => !p.support.equals(nextStep)));
  assert.ok(placements[0].cell.equals(feet.offset(0, 1, 0)));
  assert.ok(placements[0].support.equals(placements[0].cell.offset(0, 0, 1)));
  assert.ok(placements[0].face.equals(new Vec3(0, 0, -1)));
  // A floor torch is only a fallback, and is withheld when its support block
  // is scheduled to be mined by the route.
  const floorOnly = {
    ...options,
    isSupport: () => false,
    reserved: () => false,
  };
  const fallback = torchPlacements(feet, floorOnly);
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].wall, false);
  assert.ok(fallback[0].support.equals(nextStep));
  assert.equal(
    torchPlacements(feet, { ...floorOnly, reserved: options.reserved }).length,
    0,
  );
  // A wall face reserved by the route is skipped as well.
  assert.equal(
    torchPlacements(feet, {
      ...options,
      reserved: (p) => p.equals(feet.offset(0, 1, 0).offset(0, 0, 1)),
    }).filter((p) => p.wall).length,
    1,
  );
});

test("iron mine uses a local two-high branch grid", () => {
  const base = new Vec3(100, 63, 200);
  const plan = minePlan(base, "iron");
  assert.ok(plan.gallery.every(p => p.y === 15));
  assert.equal(branchSpacing, 3);
  assert.ok(plan.branches.length >= 3);
  for (const [i, branch] of plan.branches.entries()) {
    assert.ok(branch.cells.every(p => p.y === 15 && Math.abs(p.x-base.x) <= 22 && Math.abs(p.z-base.z) <= 12));
    assert.equal(branch.cells[0].distanceTo(branch.entrance), 1);
    if (i) assert.equal(Math.abs(branch.entrance.z-plan.branches[i-1].entrance.z), branchSpacing);
  }
  assert.deepEqual(mineCells(new Vec3(0,15,0)).map(p=>p.y),[15,16]);
});
test("iron galleries stay local and preserve their relative geometry at distant homes", () => {
  const anchor = new Vec3(-142, 63, 132);
  const expected = mineRoute(anchor, "iron");
  for (const base of [new Vec3(0, -25, 0), new Vec3(500000, 90, -300000)]) {
    const route = mineRoute(base, "iron");
    assert.equal(route.length, expected.length);
    assert.ok(
      route.every((v, i) => v.minus(base).equals(expected[i].minus(anchor))),
    );
  }
});

test("the same confirmed bridge is safe during approach and final face check after a restart", () => {
  const feet = new Vec3(2, 15, 2), floor = feet.offset(0, -1, 0);
  const land = { protected: [], forest: [], estate: [], quarry: [] };
  let name = "cobblestone";
  const world = (p: Vec3) => p.equals(floor) ? name : p.y < feet.y ? "stone" : "air";
  const bridges: Point[] = [];
  const read = mineFloorReader(world, bridges);
  assert.equal(clearArea(read, feet, land), false);
  assert.equal(dryFooting(feet, read), false);
  bridges.push([2, 14, 2]);
  const resumed = mineFloorReader(world, structuredClone(bridges));
  for (const view of [read, resumed]) {
    assert.ok(clearArea(view, feet, land));
    assert.ok(clearArea(view, feet.offset(0, 1, 0), land));
    assert.ok(dryFooting(feet, view));
  }
  assert.equal(world(floor), "cobblestone");
  name = "chest";
  assert.ok(!clearArea(resumed, feet, land));
  name = "cobblestone";
  assert.ok(!clearArea(resumed, feet, { ...land, protected: [[2, 14, 2, 2, 14, 2]] }));
});

test("an ore face is rechecked for fluid below, falling gravel and unloaded neighbors", () => {
  const face = new Vec3(4, 12, 4);
  const blocks = new Map<string, string>();
  const read = (v: Vec3) => blocks.get(String(v)) ?? "stone";
  assert.equal(mineFaceHazard(read, face), undefined);
  const below = String(face.offset(0, -1, 0));
  const above = String(face.offset(0, 1, 0));
  blocks.set(below, "lava");
  assert.equal(mineFaceHazard(read, face), "lava");
  blocks.set(below, "gravel");
  assert.equal(mineFaceHazard(read, face), undefined);
  blocks.set(above, "gravel");
  assert.equal(mineFaceHazard(read, face), "gravel");
  assert.equal(mineFaceHazard(() => undefined, face), "unloaded");
});
