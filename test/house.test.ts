import { houseFixture } from "./house-fixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Vec3 } from "vec3";
import {
  analyzeSite,
  billItems,
  boxIntersects,
  buildOrder,
  compileHouse,
  loadBlueprint,
  mapBlock,
  materialDeficits,
  paletteSelection,
  rotateState,
  totalItems,
  type CompiledCell,
  type HouseProject,
} from "../src/house.ts";

const blueprint = loadBlueprint("test/fixtures/block-mechanics.json");
const project = houseFixture();

test("blueprint compiles around the candidate plot without rotation", () => {
  const layout = compileHouse(project, blueprint);
  assert.equal(layout.cells.length, blueprint.blockCount);
  assert.deepEqual(layout.size, [14, 21, 16]);
  assert.deepEqual(layout.bounds, [-150, 64, 127, -137, 84, 142]);
  assert.deepEqual(layout.mainDoorLower, [
    [-144, 65, 138],
    [-143, 65, 138],
  ]);
  assert.deepEqual(layout.palette, {
    wood: "spruce",
    wall: "polished_diorite",
    roof: "cobbled_deepslate",
  });
  const names = new Set(layout.cells.map((c) => c.name));
  assert.ok(names.has("polished_diorite"));
  assert.ok(!names.has("white_terracotta"));
  assert.ok(names.has("cobbled_deepslate"));
  assert.ok(names.has("cobbled_deepslate_stairs"));
  assert.ok(names.has("cobbled_deepslate_slab"));
  assert.ok(!names.has("polished_blackstone_bricks"));
  assert.ok(names.has("stone_button"));
});

test("rotation turns the footprint and block states consistently", () => {
  const turned: HouseProject = {
    ...project,
    plot: { ...project.plot, rotation: 90 },
  };
  const layout = compileHouse(turned, blueprint);
  assert.deepEqual(layout.size, [16, 21, 14]);
  assert.deepEqual(layout.mainDoorLower, [
    [-146, 65, 133],
    [-146, 65, 134],
  ]);
  const door = layout.cells.find(
    (c) => c.local.join(",") === "6,1,11",
  )!;
  assert.equal(door.name, "spruce_door");
  assert.equal(door.state.facing, "west");
  assert.equal(door.state.half, "lower");
  const log = layout.cells.find(
    (c) => c.local.join(",") === "5,0,6",
  )!;
  assert.equal(log.state.axis, "z");
  assert.equal(layout.rotation, 90);
  assert.deepEqual(
    rotateState({ facing: "north", east: "true", up: "true", axis: "x" }, 180),
    { facing: "south", west: "true", up: "true", axis: "x" },
  );
});

test("selected dark oak palette preserves every form and item grouping", () => {
  const oak: HouseProject = {
    ...project,
    palette: {
      ...project.palette,
      wood: { ...project.palette.wood, selected: "dark_oak" },
    },
  };
  assert.deepEqual(paletteSelection(oak), {
    wood: "dark_oak",
    wall: "polished_diorite",
    roof: "cobbled_deepslate",
  });
  assert.equal(mapBlock("stripped_spruce_wood", oak).name, "stripped_dark_oak_wood");
  assert.equal(mapBlock("stripped_spruce_log", oak).name, "stripped_dark_oak_log");
  assert.equal(mapBlock("spruce_stairs", oak).name, "dark_oak_stairs");
  assert.equal(mapBlock("spruce_shelf", oak).name, "dark_oak_shelf");
  assert.equal(mapBlock("dark_oak_trapdoor", oak).name, "dark_oak_trapdoor");
  const layout = compileHouse(oak, blueprint);
  const items = billItems(layout.cells);
  assert.equal(items.dark_oak_door, 2);
  assert.ok(items.dark_oak_planks > 0);
  assert.equal(items.dark_oak_stairs, 1);
  assert.equal(items.dark_oak_trapdoor, 1);
  assert.equal(Object.keys(items).some((n) => n.startsWith("spruce_")), false);
});

test("blueprint item bill counts doors and beds once per pair", () => {
  const items = billItems(compileHouse(project, blueprint).cells);
  assert.equal(items.spruce_door,2);
  assert.equal(items.gray_bed,2);
  assert.equal(items.flower_pot,1);
  assert.equal(items.sweet_berries,1);
  assert.equal(items.polished_diorite,blueprint.blockCounts.white_terracotta);
});
test("build order is bottom-up and keeps the blueprint phases contiguous", () => {
  const layout = compileHouse(project, blueprint);
  const order = buildOrder(layout.cells);
  assert.equal(order.length, layout.cells.length);
  for (let i = 1; i < order.length; i++)
    assert.ok(order[i - 1].at[1] <= order[i].at[1]);
  const phases = order.map((c) => c.phase);
  const firstUpper = phases.indexOf("upper");
  const firstRoof = phases.indexOf("roof");
  assert.ok(firstUpper > 0 && firstRoof > firstUpper);
  assert.equal(phases.lastIndexOf("lower") + 1, firstUpper);
  assert.equal(firstRoof, firstUpper + blueprint.phaseCounts.upper);
  // Doors and torches are later in their layer than solid structure.
  const doorLayer = order.filter((c) => c.at[1] === 65);
  assert.ok(doorLayer.findIndex((c) => c.name === "spruce_door") > 0);
});

test("site analysis separates old cabin, terrain conflicts and protected areas", () => {
  const layout = compileHouse(project, blueprint);
  const world = new Map<string, string>();
  for (let x = -154; x <= -133; x++)
    for (let z = 124; z <= 146; z++) {
      world.set(new Vec3(x, 62, z).toString(), "dirt");
      world.set(new Vec3(x, 63, z).toString(), "grass_block");
    }
  const old = new Map<string, string>();
  for (const cell of layout.cells.filter(
    (c) =>
      c.at[0] >= -142 &&
      c.at[0] <= -138 &&
      c.at[1] >= 63 &&
      c.at[1] <= 66 &&
      c.at[2] >= 132 &&
      c.at[2] <= 138,
  )) {
    world.set(new Vec3(...cell.at).toString(), "oak_planks");
    old.set(new Vec3(...cell.at).toString(), "oak_planks");
  }
  // A natural obstacle inside the bounding box must be reported.
  world.set(new Vec3(-150, 64, 127).toString(), "oak_log");
  const read = (p: Vec3) => world.get(p.toString()) ?? (p.y > 63 ? "air" : "stone");
  const land = { protected: [], forest: [], estate: [], quarry: [] };
  const report = analyzeSite(layout, read, land, old);
  assert.equal(report.matching, 0);
  assert.equal(report.loaded, true);
  assert.ok(report.oldCabin > 0);
  assert.ok((report.obstacles.oak_log ?? 0) >= 1);
  assert.equal(report.outsideClaimHorizontal, false);
  assert.equal(report.protectedConflict, false);
  // Only the planned floor cells have old blocks above the candidate floor.
  assert.ok(report.byPhase.lower.empty > 100);

  const blocked = analyzeSite(
    layout,
    read,
    {
      protected: [[-151, 60, 126, -146, 90, 128]],
      forest: [],
      estate: [],
      quarry: [],
    },
    old,
  );
  assert.equal(blocked.protectedConflict, true);
  assert.equal(
    boxIntersects([0, 0, 0, 2, 2, 2], [2, 1, 2, 4, 4, 4]),
    true,
  );
  assert.equal(
    boxIntersects([0, 0, 0, 2, 2, 2], [3, 0, 0, 4, 2, 2]),
    false,
  );
});

test("material deficits subtract carried and stored stock", () => {
  const layout = compileHouse(project, blueprint);
  const items = billItems(layout.cells);
  const deficits = materialDeficits(items, {
    polished_diorite: 256,
    cobblestone: 64,
    spruce_door: 1,
  });
  assert.equal(deficits.polished_diorite, undefined);
  assert.equal(deficits.spruce_door, 1);
  assert.equal(deficits.stone_bricks, items.stone_bricks);
  assert.equal(deficits.cobbled_deepslate, items.cobbled_deepslate);
});

test("rejected palette values never silently build the wrong house", () => {
  const bad = JSON.parse(JSON.stringify(project)) as HouseProject;
  bad.palette.wood.selected = "oak";
  assert.throws(() => compileHouse(bad, blueprint), /unsupported dark wood/);
  const analog = JSON.parse(JSON.stringify(bad)) as HouseProject;
  analog.palette.wood.analogApproved = true;
  assert.equal(compileHouse(analog, blueprint).palette.wood, "oak");
  assert.equal(mapBlock("stripped_spruce_log", analog).name, "stripped_oak_log");
  assert.equal(mapBlock("dark_oak_door", analog).name, "oak_door");
  const badRoof = JSON.parse(JSON.stringify(project)) as HouseProject;
  badRoof.palette.roof.selected = "stone_bricks";
  assert.throws(() => compileHouse(badRoof, blueprint), /unsupported roof/);
  const badRotation = JSON.parse(JSON.stringify(project)) as HouseProject;
  badRotation.plot.rotation = 45;
  assert.throws(() => compileHouse(badRotation, blueprint), /rotation/);
  const cell = compileHouse(project, blueprint).cells[0] as CompiledCell;
  assert.ok(cell.state);
});

test("every rotation of the rectangular house stays inside its bounds, including wall joins", () => {
  for (const rotation of [0, 90, 180, 270]) {
    const layout = compileHouse({ ...project, plot: { ...project.plot, rotation } }, blueprint);
    const [x, y, z, endX, endY, endZ] = layout.bounds;
    assert.equal(new Set(layout.cells.map((c) => c.at.join())).size, blueprint.blockCount);
    for (const { at: [a, b, c] } of layout.cells)
      assert.ok(x <= a && a <= endX && y <= b && b <= endY && z <= c && c <= endZ);
    assert.equal(billItems(layout.cells).gray_bed, 2);
    assert.equal(billItems(layout.cells.filter((c) => c.state.part === "foot")).gray_bed, 2);
  }
  assert.deepEqual(rotateState({ north: "low", east: "none", south: "tall" }, 270),
    { west: "low", north: "none", east: "tall" });
  const wall = compileHouse({
    ...project, palette: { ...project.palette, wall: "white_concrete" },
  }, blueprint);
  assert.equal(billItems(wall.cells).white_concrete, blueprint.blockCounts.white_terracotta);
  assert.ok(!wall.cells.some((c) => c.name === "polished_diorite"));
});

test("site counts actual conflicts once and checks orientation and open state", () => {
  const layout = compileHouse(project, blueprint);
  const cells = new Map(layout.cells.map((c) => [new Vec3(...c.at).toString(), structuredClone(c)]));
  const read = (p: Vec3) => cells.get(String(p))?.name ?? (p.y < layout.origin[1] ? "stone" : "air");
  const check = () => analyzeSite(layout, read,
    { protected: [], forest: [], estate: [], quarry: [] }, new Map(),
    (p) => cells.get(String(p))?.state);
  const complete = check();
  assert.equal(complete.matching, blueprint.blockCount);
  assert.equal(complete.conflict, 0);
  assert.deepEqual(complete.obstacles, {});
  const trapdoor = [...cells.values()].find((c) => c.name === "spruce_trapdoor" && c.state.open === "true")!;
  trapdoor.state.open = "false";
  assert.equal(check().conflict, 1);
  assert.deepEqual(check().obstacles, { spruce_trapdoor: 1 });
  trapdoor.name = "gold_block";
  assert.deepEqual(check().obstacles, { gold_block: 1 });
  trapdoor.name = "water";
  assert.deepEqual(check().hazards, { water: 1 });
  assert.equal(check().matching, blueprint.blockCount - 1);
});
