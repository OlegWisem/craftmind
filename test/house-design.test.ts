import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { inflateSync } from "node:zlib";
import { Vec3 } from "vec3";
import { checkBrief, designHouse, houseWoods, sizes, styles, type Brief } from "../src/house-design.ts";
import { designProblems, rawMaterials, reviewDesign, totalScore } from "../src/house-review.ts";
import { png, renderHouse } from "../src/house-preview.ts";
import { groundSurvey } from "../src/house-ground.ts";
import { choosePlot, designLayout, reconcileTemporaryPlacement, type PlannedHouse } from "../src/house-plot.ts";
import { buildPlan, settleJournal } from "../src/house-build.ts";
import { buildingSteps, buildStages, dryRun, late, scheduleProblems } from "../src/house-schedule.ts";
import { designOptions, parseDesignChoice, supplyFrom } from "../src/house-brief.ts";
import { room } from "../src/house-ground.ts";
import type { Box } from "../src/world.ts";

const registry = createRequire(import.meta.url)("prismarine-registry")("26.1");
const brief = (change: Partial<Brief> = {}): Brief => ({
  style: "timber", width: 9, depth: 11, wood: "spruce", accent: "birch",
  stone: true, glass: true, bed: true, ...change,
});

test("only a confirmed temporary placement enters the cleanup ledger", () => {
  const pending = (): PlannedHouse => ({
    version:1,id:"test",brief:brief(),origin:[0,0,0],rotation:0,status:"building",temporary:[],
    temporaryPending:{at:[1,1,1],before:5},
  });
  const success = pending();
  assert.equal(reconcileTemporaryPlacement(success,"cobblestone",4),true);
  assert.deepEqual(success.temporary,[[1,1,1]]);
  assert.equal(success.temporaryPending,undefined);
  // One picked up on the way there does not make a confirmed block foreign.
  const refilled = pending();
  assert.equal(reconcileTemporaryPlacement(refilled,"cobblestone",5,true),true);
  assert.deepEqual(refilled.temporary,[[1,1,1]]);
  assert.throws(()=>reconcileTemporaryPlacement(pending(),"gold_block",4,true),/conflict/);
  const absent = pending();
  assert.equal(reconcileTemporaryPlacement(absent,"air",5),false);
  assert.deepEqual(absent.temporary,[]);
  for (const [actual,count] of [["cobblestone",5],["gold_block",4],[undefined,4]] as const) {
    const house = pending();
    assert.throws(()=>reconcileTemporaryPlacement(house,actual,count),/reconciliation|conflict|not loaded/);
    assert.deepEqual(house.temporary,[]);
    assert.ok(house.temporaryPending);
  }
});

test("every offered style, size and material choice gives a valid house", () => {
  for (const style of styles)
    for (const width of sizes[style].width)
      for (const depth of sizes[style].depth)
        for (const stone of [true, false])
          for (const glass of [true, false])
            for (const bed of [true, false])
              assert.deepEqual(
                designProblems(designHouse(brief({ style, width, depth, stone, glass, bed })), registry),
                [], [style, depth, stone, glass, bed].join(" "),
              );
  for (const wood of houseWoods)
    assert.deepEqual(designProblems(designHouse(brief({ wood, accent: undefined })), registry), [], wood);
});

test("styles differ in shape and not only in material", () => {
  const forms = styles.map((style) => {
    const d = designHouse(brief({ style, width: sizes[style].width[0], depth: 11 }));
    return d.blueprint.cells.map((c) => c.at.join()).sort().join(" ");
  });
  assert.equal(new Set(forms).size, styles.length);
});

test("the bill names only materials the owner can get", () => {
  const { raw } = rawMaterials(designHouse(brief()));
  assert.deepEqual(Object.keys(raw).sort(), ["birch_log", "coal", "cobblestone", "sand", "spruce_log", "string"]);
  const plain = designHouse(brief({ accent: undefined, stone: false, glass: false, bed: false }));
  // Cobblestone is still needed once, for the furnace.
  assert.deepEqual(Object.keys(rawMaterials(plain).raw).sort(), ["coal", "cobblestone", "spruce_log"]);
  assert.equal(rawMaterials(plain).raw.cobblestone, 8);
  assert.ok(designProblems(designHouse(brief()), registry, (n) => n !== "sand").includes("no source of sand"));
});

test("faults in a blueprint are reported", () => {
  const broken = (change: (d: ReturnType<typeof designHouse>) => void) => {
    const d = designHouse(brief());
    change(d);
    return designProblems(d, registry).join("; ");
  };
  const cells = (d: ReturnType<typeof designHouse>) => d.blueprint.cells;
  assert.match(broken((d) => { cells(d).splice(cells(d).findIndex((c) => c.name === "spruce_stairs" && c.at[1] === 8 && c.at[2] === 7), 1); }), /not enclosed/);
  assert.match(broken((d) => { cells(d).push({ ...cells(d)[0] }); }), /overlapping/);
  assert.match(broken((d) => { cells(d).find((c) => c.name === "spruce_stairs")!.state.facing = "up"; }), /cannot have facing/);
  assert.match(broken((d) => {
    const [x, y, z] = d.blueprint.mainDoorLower[0];
    cells(d).push({ at: [x, y, z + 1], name: "cobblestone", state: {}, phase: "lower" });
  }), /cannot reach/);
});

test("owner choices outside the supported set are refused", () => {
  assert.throws(() => checkBrief(brief({ width: 30 })), /size/);
  assert.throws(() => checkBrief(brief({ wood: "bedrock" })), /wood/);
  assert.throws(() => checkBrief(brief({ style: "castle" as never })), /style/);
});

test("the review rewards contrast and is reproducible", () => {
  const strong = reviewDesign(designHouse(brief()));
  const weak = reviewDesign(designHouse(brief({ accent: undefined, stone: false })));
  assert.ok(strong.palette.score > weak.palette.score);
  assert.ok(totalScore(strong) >= totalScore(weak));
  assert.deepEqual(strong, reviewDesign(designHouse(brief())));
});

test("the preview is a readable picture", () => {
  const image = renderHouse(designHouse(brief()).blueprint, "iso", 8);
  const data = png(image);
  assert.equal(data.subarray(1, 4).toString(), "PNG");
  const length = data.readUInt32BE(33);
  const rows = inflateSync(data.subarray(41, 41 + length));
  assert.equal(rows.length, (image.width * 3 + 1) * image.height);
  assert.ok(new Set(Array.from({ length: image.width * image.height }, (_, i) => image.pixels.readUIntBE(i * 3, 3))).size > 20);
});

const flat = (p: Vec3) => (p.y < 0 ? "grass_block" : "air");
const area: Box = [-30, -1, -30, 30, 20, 30];
const level = { cut: [], fill: [] };
const travel: Box = [-60, -10, -60, 60, 30, 60];
const land = { protected: [] as Box[], forest: [], quarry: [], estate: [area] };
const deep = { ...land, estate: [[area[0], -6, area[2], area[3], area[4], area[5]] as Box] };

test("the plot avoids the home and protected land and faces the home", () => {
  const design = designHouse(brief());
  const base = new Vec3(0, 0, 0), home: Box = [-4, -2, -4, 9, 8, 12];
  const guarded = { ...land, protected: [[-30, -2, 0, 30, 20, 30] as Box] };
  const { origin, rotation } = choosePlot(design, base, flat, guarded, travel, [home]);
  const layout = designLayout(design, origin, rotation);
  assert.deepEqual(groundSurvey(flat, guarded, travel, [home])(layout.bounds), level);
  assert.ok(layout.bounds[5] < 0);
  const [x0, , z0, x1, , z1] = layout.bounds, door = layout.mainDoorLower[0];
  const far = Math.hypot((x0 + x1) / 2, (z0 + z1) / 2);
  assert.ok(Math.hypot(door[0], door[2]) < far);
  assert.throws(() => choosePlot(design, base, flat, { ...land, protected: [travel] }, travel, []), /no level plot/);
});

test("a tree, a slope or unloaded ground rules a plot out", () => {
  const { bounds } = designLayout(designHouse(brief()), [0, 0, 0], 0);
  const with_ = (at: string, name?: string) => (p: Vec3) => [p.x, p.y, p.z].join() === at ? name : flat(p);
  assert.deepEqual(groundSurvey(flat, land, travel, [])(bounds), level);
  assert.equal(groundSurvey(with_("3,0,3", "oak_log"), land, travel, [])(bounds), "obstructed");
  assert.deepEqual(groundSurvey(with_("3,0,3", "short_grass"), land, travel, [])(bounds), level);
  assert.equal(groundSurvey(with_("3,-1,3", "water"), land, travel, [])(bounds), "uneven ground");
  assert.equal(groundSurvey(with_("3,-1,3", undefined), land, travel, [])(bounds), "unloaded");
});

test("building steps never overlap the house", () => {
  for (const style of styles)
    for (const rotation of [0, 90, 180, 270]) {
      const design = designHouse(brief({ style, width: sizes[style].width[0], depth: 11 }));
      const layout = designLayout(design, [5, 0, 5], rotation);
      const own = new Set(layout.cells.map((c) => c.at.join()));
      const steps = buildingSteps(design, layout);
      assert.equal(steps.length, 20);
      for (const p of steps) assert.ok(!own.has(p.join()));
    }
});

test("house options follow the survey and the owner's wishes", () => {
  const survey = { resources: { oak_log: { count: 20 }, birch_log: { count: 0 }, stone: { count: 3 }, sand: { count: 0 } } };
  const supply = supplyFrom(survey, {}, false);
  assert.deepEqual(supply, { woods: ["oak"], stone: true, sand: false, bedding: false });
  const options = designOptions(supply, {}, registry);
  assert.deepEqual(new Set(options.slice(0, 3).map((o) => o.design.brief.style)), new Set(styles));
  for (const { design, raw } of options) {
    assert.equal(design.brief.glass, false);
    assert.ok(!("sand" in raw) && !("string" in raw) && !("birch_log" in raw));
  }
  const wished = designOptions(supply, { style: "hall", depth: 13 }, registry);
  assert.ok(wished.length && wished.every((o) => o.design.brief.style === "hall" && o.design.brief.depth === 13));
  assert.deepEqual(designOptions(supply, { wood: "acacia" }, registry), []);
  assert.deepEqual(designOptions(supplyFrom(undefined, {}, true), {}, registry), []);
});

test("absent preferred timber uses an available substitute or a precise blocked reason", () => {
  const survey = {
    resources: { oak_log: { count: 20 }, birch_log: { count: 0 }, stone: { count: 3 } },
    palette: { wood: "oak", preferredUnavailable: "birch", missing: ["birch_log"] },
  };
  const supply = supplyFrom(survey, {}, false);
  assert.ok(!supply.woods.includes("birch"));
  const substituted = designOptions(
    supply,
    { style: "cottage", depth: 9, wood: "oak" },
    registry,
  );
  assert.ok(substituted.length > 0);
  assert.ok(substituted.every((option) => option.design.brief.wood === "oak"));
  assert.deepEqual(
    designOptions(supply, { style: "cottage", depth: 9, wood: "birch" }, registry),
    [],
    "an absent binding owner wish is refused instead of silently changing species",
  );
});

test("full inventory pressure requires storage or a partial matching stack", () => {
  const bot = (empty: number, items: Array<{ name: string; count: number; stackSize: number }>) =>
    ({ inventory: { emptySlotCount: () => empty, items: () => items } }) as never;
  assert.equal(room(bot(1, []), "cobblestone"), true);
  assert.equal(room(bot(0, []), "cobblestone"), false);
  assert.equal(
    room(bot(0, [{ name: "cobblestone", count: 63, stackSize: 64 }]), "cobblestone"),
    true,
  );
  assert.equal(
    room(bot(0, [{ name: "oak_planks", count: 40, stackSize: 64 }]), "cobblestone"),
    false,
  );
});

test("a model can only pick a listed option", () => {
  assert.deepEqual(parseDesignChoice('{"number":1,"reason":"loft"}', 3), { number: 1, reason: "loft" });
  for (const bad of ['{"number":3}', '{"number":-1}', '{"number":"1"}', '{"cells":[]}', "build it"])
    assert.throws(() => parseDesignChoice(bad, 3));
});

test("the dry run finds blocks the builder could not reach", () => {
  const design = designHouse({ style: "cottage", width: 7, depth: 9, wood: "oak", stone: false, glass: false, bed: false });
  const layout = designLayout(design, [0, 64, 0], 90);
  assert.deepEqual(scheduleProblems(design, layout), []);
  // Without the platform inside, the upper wall rows are out of view.
  const bare = scheduleProblems({ ...design, inner: [0, 0, -1, -1] }, layout);
  assert.ok(bare.some((p) => p.startsWith("walls: no place to stand")));
});

test("temporary blocks are all taken away again", () => {
  for (const style of styles) {
    const design = designHouse({ style, width: sizes[style].width[0], depth: sizes[style].depth[0], wood: "oak", stone: true, glass: true, bed: true });
    const layout = designLayout(design, [0, 64, 0], 0);
    const stages = buildStages(design, layout), planned = new Set(layout.cells.filter((c) => !late(c.name)).map((c) => c.at.join()));
    const up = stages.flatMap((s) => s.up).map(String);
    assert.deepEqual([...up].sort(), stages.flatMap((s) => s.down).map(String).sort());
    assert.ok(up.length > 20 && up.every((p) => !planned.has(p)));
  }
});

test("natural ground is levelled within limits and nothing else is dug", () => {
  const { bounds } = designLayout(designHouse(brief()), [0, 0, 0], 0);
  const world = (changes: Record<string, string>) => (p: Vec3) => changes[[p.x, p.y, p.z].join()] ?? flat(p);
  const survey = (changes: Record<string, string>) => groundSurvey(world(changes), deep, travel, [])(bounds);
  assert.deepEqual(survey({ "3,0,3": "grass_block", "3,1,3": "dirt", "3,2,3": "short_grass" }), { cut: [[3, 1, 3], [3, 0, 3]], fill: [] });
  assert.deepEqual(survey({ "3,-1,3": "air", "3,-2,3": "short_grass", "3,-3,3": "dirt" }), { cut: [], fill: [[3, -2, 3], [3, -1, 3]] });
  assert.equal(survey({ "3,-1,3": "air", "3,-2,3": "air", "3,-3,3": "air" }), "uneven ground");
  assert.equal(survey({ "3,0,3": "dirt", "3,1,3": "dirt", "3,2,3": "dirt" }), "obstructed");
  assert.equal(survey({ "3,0,3": "dirt", "3,0,4": "water" }), "water");
  assert.equal(survey({ "3,-1,3": "air", "3,-2,3": "dirt", "4,-1,3": "dirt", "2,-1,3": "water" }), "uneven ground");
  for (const made of ["oak_planks", "chest", "cobblestone", "iron_ore"]) assert.equal(survey({ "3,0,3": made }), "obstructed");
  // The outermost apron column is dug while sand stands right behind it.
  assert.equal(survey({ "-2,0,3": "dirt", "-3,0,3": "sand" }), "loose ground");
});

test("the plot search prefers level ground and needs earth for holes", () => {
  const design = designHouse(brief({ stone: false }));
  const pits = (p: Vec3) => p.y === -1 ? (p.x + p.z) % 3 ? "grass_block" : "air" : p.y === -2 ? "dirt" : flat(p);
  assert.throws(() => choosePlot(design, new Vec3(0, 0, 0), pits, deep, travel, []), /too little earth/);
  const plot = choosePlot(design, new Vec3(0, 0, 0), pits, deep, travel, [], 200);
  assert.ok(plot.ground.fill.length > 20 && !plot.ground.cut.length);
  assert.deepEqual(choosePlot(design, new Vec3(0, 0, 0), flat, land, travel, []).ground, level);
});

test("the schedule lists materials and stands, also layer by layer", () => {
  const design = designHouse(brief()), layout = designLayout(design, [0, 0, 0], 0);
  const plan = buildPlan(layout), due = plan.meta.filter((m) => !m.secondary).length;
  for (const order of ["sections", "layers"] as const) {
    const { problems, stages } = dryRun(design, layout, { order });
    assert.deepEqual(problems, []);
    assert.equal(stages.reduce((n, s) => n + s.blocks, 0), due);
    assert.equal(stages.reduce((n, s) => n + Object.values(s.items).reduce((a, b) => a + b, 0), 0), due);
    assert.ok(stages.every((s) => !s.blocks || s.stands.length));
  }
  assert.ok(dryRun(design, layout, { plain: true }).problems.length > 10);
});

test("a broken-off build is settled against the world", () => {
  const design = designHouse(brief()), layout = designLayout(design, [0, 0, 0], 0), plan = buildPlan(layout);
  const world = new Map(plan.cells.map((c) => [c.at.join(), { name: c.name, state: { ...c.state } as Record<string, string> }]));
  const settle = (verified: number[], pending?: object, count = 5) => {
    const journal = { hash: plan.hash, verified: [...verified], ...(pending ? { pending } : {}) } as Parameters<typeof settleJournal>[1];
    return { journal, ...settleJournal(plan, journal, { allowed: () => true, count: () => count, read: (c) => world.get(c.at.join()) ?? { name: "air", state: {} } }) };
  };
  const all = plan.cells.map((_, i) => i);
  assert.equal(settle(all).changed, false);
  const wall = plan.cells.findIndex((c, i) => !plan.meta[i].finish && !plan.pairPrimary.has(i) && !plan.meta[i].secondary && c.phase !== "roof");
  const [door, top] = [...plan.pairPrimary].find(([i]) => plan.cells[i].name.endsWith("_door"))!;
  const at = (i: number) => plan.cells[i].at.join();
  world.delete(at(wall));
  let r = settle(all);
  assert.deepEqual([r.lost, r.redo, r.conflicts, r.journal.verified.includes(wall)], [[wall], [], [], false]);
  // Placed or not, an unanswered packet leaves an empty cell to lay again.
  r = settle(all.filter((i) => i !== wall), { index: wall, step: "place", item: plan.meta[wall].item, before: 9 });
  assert.equal(r.journal.pending, undefined);
  world.set(at(wall), { name: "gold_block", state: {} });
  r = settle(all);
  assert.deepEqual([r.redo, r.conflicts, r.journal.verified.includes(wall)], [[], [wall], false]);
  world.set(at(wall), { name: plan.cells[wall].name, state: { ...plan.cells[wall].state } });
  world.delete(at(top));
  r = settle(all);
  assert.deepEqual([r.redo, r.conflicts, r.journal.verified.includes(door)], [[door], [], false]);
});
