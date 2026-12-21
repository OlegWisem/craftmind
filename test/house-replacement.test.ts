import { houseTripGoal } from "../src/house-procurement.ts";
import { deliveredCargo } from "../src/scouting.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { constructionFixture } from "./construction-fixture.ts";
import { HomesteadBot } from "../src/homestead.ts";
import type { Bot } from "mineflayer";
import type { Skills } from "../src/skills.ts";
import type { Decision } from "../src/brain.ts";
import { house, pos, xyz, type Point } from "../src/world.ts";
import { compileHouse } from "../src/house.ts";
import {
  constructionQueue,
  constructionSite,
  houseRetries,
} from "../src/house-site.ts";
import { land } from "../src/land.ts";
import {
  cabinRemains,
  clearSite,
  farmRemains,
  nearHouse,
} from "../src/house-clearance.ts";
import {
  attachmentSupport,
  buildPlan,
  initialBuildJournal,
  loadBuildJournal,
  recoverEmptyCells,
  saveBuildJournal,
} from "../src/house-build.ts";
import {
  previousSurvivalLayout,
  survivalLayout,
  migrateBuildJournal,
} from "../src/house-survival.ts";
import { deckOpenings, scaffoldBook } from "../src/house-scaffold.ts";
import { houseRecipes, productionBill } from "../src/house-production.ts";
import { response } from "../src/defense.ts";

function fixture() {
  const n = constructionFixture(),
    { at } = n;
  const project = n.layout.project;
  project.palette.roof = {
    preferred: "cobblestone",
    selected: "cobblestone",
    alternatives: [],
  };
  project.palette.blockReplacements!.interior!.polished_deepslate_wall =
    "cobblestone_wall";
  const source = compileHouse(project, n.layout.blueprint);
  const layout = survivalLayout(source),
    plan = buildPlan(layout);
  const state = {
    site: {
      marker: at([6, -1, 7]),
      base: at([8, -1, 5]),
      wood: "jungle",
      score: 0,
    },
    job: {
      id: 1,
      goal: "Starter cabin",
      plan: {
        action: "build",
        width: 5,
        length: 7,
        roof: "stepped",
        wood: "jungle",
      } as Decision,
      base: at([8, -1, 5]),
      status: "done",
      failures: 0,
    },
    timber: true,
    claimed: true,
    respawn: true,
    bed: at([10, -1, 3]),
    storage: [at([9, 0, 10])],
    farmExclusion: layout.bounds,
  } as ReturnType<HomesteadBot["load"]>;
  const site = constructionSite(layout, state, land());
  return { ...n, layout, source, plan, site, state };
}

test("old geometry includes doorway and future air but excludes valuables and new beams", () => {
  const { state, layout, site, io, world, at } = fixture();
  const base = state.site.base,
    plan = state.job.plan!;
  const blocks = house(base, plan, true);
  world.clear();
  for (const c of blocks) world.set(c.at.join(), { name: c.name, state: {} });
  for (const y of [0, 1])
    world.set(at([10, y, 5]).join(), { name: "jungle_door", state: {} });
  const gap = blocks.find(
    (b) =>
      b.at[1] > base[1] &&
      !layout.cells.some((c) => c.at.join() === b.at.join()),
  )!;
  const protectedAt = blocks[40].at;
  world.set(protectedAt.join(), { name: "chest", state: {} });
  world.set(at([7, 0, 4]).join(), { name: "jungle_planks", state: {} });
  const left = cabinRemains(layout, site, io, base, plan, true);
  assert.ok(left.some((c) => c.at.join() === gap.at.join()));
  assert.equal(left.filter((c) => c.name === "jungle_door").length, 2);
  assert.ok(
    !left.some(
      (c) =>
        c.at.join() === protectedAt.join() ||
        c.at.join() === at([7, 0, 4]).join(),
    ),
  );
  assert.ok(left.every((c, i) => !i || c.at[1] <= left[i - 1].at[1]));
  assert.throws(
    () =>
      cabinRemains(
        layout,
        site,
        { ...io, readAt: () => undefined },
        base,
        plan,
        true,
      ),
    /unloaded/,
  );
  const door = pos(at([10, 0, 5]));
  assert.ok(site.protectedAccess(door));
  state.cabinCleared = true;
  assert.ok(!site.protectedAccess(door));
  assert.ok(site.protectedAccess(pos(state.storage![0])));
  assert.ok(site.protectedAccess(pos(state.bed!)));
  assert.ok(site.protectedAccess(pos(state.site.marker)));
});

test("the house may overhang its claim while beds and chests must be inside", () => {
  const { state, layout } = fixture();
  const plot = layout.project.plot;
  const original = [...plot.knownHorizontalBounds] as typeof plot.knownHorizontalBounds;
  plot.buildBounds = original;
  plot.knownHorizontalBounds = [-149, original[1], original[2], original[3]];
  const site = constructionSite(layout, state, land());
  const overhang = layout.cells.find(c => c.at[0] === -150)!;
  assert.ok(site.allowed(pos(overhang.at)));
  assert.ok(!site.claimed(pos(overhang.at)));
  plot.knownHorizontalBounds = [-148, original[1], -143, original[3]];
  assert.throws(() => constructionSite(layout, state, land()), /bed or chest outside confirmed claim/);
});

test("old crops below the foundation are excluded, harvested once and soil is restored", async () => {
  const { state, layout, site, io, world, at } = fixture();
  world.clear();
  const crop = at([6, -1, 4]),
    soil = at([6, -2, 4]);
  state.farm = [crop];
  state.siteFill = soil;
  world.set(crop.join(), { name: "wheat", state: { age: "7" } });
  world.set(soil.join(), { name: "farmland", state: {} });
  world.set(state.bed!.join(), { name: "red_bed", state: {} });
  assert.ok(nearHouse(pos(crop), layout.bounds));
  assert.ok(nearHouse(pos(at([-3, -1, 2])), layout.bounds));
  assert.ok(!nearHouse(pos(at([-4, -1, 2])), layout.bounds));
  const readAt = (p: Point) =>
    world.get(p.join()) ?? { name: p[1] < soil[1] ? "dirt" : "air", state: {} };
  const calls: string[] = [];
  const blockAt = (p: ReturnType<typeof pos>) => ({
    ...readAt(xyz(p)),
    position: p,
    boundingBox: "block",
  });
  const b = {
    blockAt,
    entity: { position: pos(crop).offset(2.5, 0, 0.5) },
    entities: {},
    health: 20,
    food: 20,
    world: { raycast: () => ({ position: pos(soil) }) },
    inventory: { items: () => [] },
    canDigBlock: () => true,
    async dig(block: ReturnType<typeof blockAt>) {
      calls.push(block.name);
      world.delete(xyz(block.position).join());
    },
  } as unknown as Bot;
  const home = new HomesteadBot(b, () => true);
  home.save = () => {};
  const s = {
    b,
    z: { build: [-152, 59, 126, -136, 75, 142] },
    count: () => 1,
    check() {},
    threat: () => false,
    async place(p: ReturnType<typeof pos>, name: string) {
      calls.push(name);
      world.set(xyz(p).join(), { name, state: {} });
    },
  } as unknown as Skills;
  assert.deepEqual(home.field(state, s), []);
  assert.deepEqual(
    farmRemains(state.farm, layout.bounds, site, { ...io, readAt }),
    [crop],
  );
  const run = () =>
    clearSite({
      state,
      home,
      site,
      reader: { ...io, readAt },
      layout,
      s,
      halted: () => false,
      deadline: Date.now() + 5000,
      cooldowns: new Map(),
      dirt: async () => true,
    });
  assert.equal((await run()).dug, 1);
  assert.equal((await run()).dug, 0);
  assert.deepEqual(calls, ["wheat", "farmland", "dirt"]);
  assert.deepEqual(state.farm, []);
  assert.equal(state.siteFill, undefined);
});

test("requeue only loaded air on restart, never half a door, foreign blocks or unloaded cells", () => {
  const { plan, io, world } = fixture();
  const j = initialBuildJournal(plan);
  world.clear();
  const i = plan.cells.findIndex((c) => c.name === "oak_stairs"),
    [a, b] = [...plan.pairPrimary][0];
  j.verified = [a, b, i];
  j.pending = { step: "place", index: i, item: "oak_stairs", before: 32 };
  world.set(plan.cells[b].at.join(), {
    name: plan.cells[b].name,
    state: plan.cells[b].state,
  });
  assert.equal(
    recoverEmptyCells(plan, j, { ...io, read: () => undefined }).retry,
    false,
  );
  world.set(plan.cells[i].at.join(), { name: "chest", state: {} });
  assert.deepEqual(recoverEmptyCells(plan, j, io), { lost: [], retry: false });
  world.delete(plan.cells[i].at.join());
  assert.deepEqual(recoverEmptyCells(plan, j, io), { lost: [i], retry: true });
  assert.deepEqual(j.verified, [a, b]);
  assert.equal(j.pending, undefined);
});

test("migration carries the scaffold ledger by coordinate and recovers after an interrupted upgrade", (t) => {
  const { source, layout, plan, site, io, world, at } = fixture();
  const previous = buildPlan(previousSurvivalLayout(source));
  const dir = mkdtempSync(join(tmpdir(), "upgrade-ledger-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "build"),
    ledger = join(dir, "ledger");
  const index = previous.cells.findIndex((c) => c.name === "oak_stairs");
  const beam = previous.cells[index],
    deck = at([2, 9, 2]);
  world.set(beam.at.join(), { name: beam.name, state: beam.state });
  world.set(deck.join(), { name: "cobblestone", state: {} });
  saveBuildJournal(file, { hash: previous.hash, verified: [index] });
  writeFileSync(
    ledger,
    JSON.stringify({
      hash: previous.hash,
      blocks: [{ at: deck, role: "deck" }],
    }),
  );
  assert.equal(migrateBuildJournal(previous, plan, file, io), 1);
  const journal = loadBuildJournal(plan, file);
  assert.deepEqual(plan.cells[journal.verified[0]].at, beam.at);
  const open = () =>
    scaffoldBook(ledger, {
      layout,
      source: buildPlan(source),
      previous,
      plan,
      journal,
      site,
      read: io.readAt,
      count: () => 2,
    });
  assert.equal(open().role(deck), "deck");
  assert.equal(open().role(deck), "deck");
  const lever = plan.cells.find((c) => c.local.join() === "1,9,2")!;
  assert.deepEqual(attachmentSupport(lever), deck);
  const retries = houseRetries(join(dir, "skips"));
  retries.skip(lever, Error("scaffold inaccessible"));
  retries.reopen(deck);
  assert.ok(!retries.active(lever));
});

test("deck path opens only registered unplanned blocks and leaves the ramp and strangers alone", () => {
  const { layout, world, io, at } = fixture();
  world.clear();
  const blocked = at([2, 9, 2]),
    edge = at([2, 9, 3]),
    ramp = at([1, 9, 3]);
  const slim = {
    ...layout,
    cells: layout.cells.filter((c) => c.at.join() === blocked.join()),
  };
  for (const p of [blocked, edge, ramp, at([3, 9, 2])])
    world.set(p.join(), { name: "cobblestone", state: {} });
  const find = () =>
    deckOpenings(
      slim,
      [
        { at: blocked, role: "deck" },
        { at: edge, role: "deck" },
        { at: ramp, role: "ramps" },
      ],
      io.readAt,
    );
  assert.deepEqual(find(), [edge]);
  world.set(at([2, 10, 3]).join(), { name: "chest", state: {} });
  assert.deepEqual(find(), []);
});

test("local palette retains all positions without clay, mud, honeycomb or ink trips", () => {
  const { layout, plan } = fixture();
  const need: Record<string, number> = {};
  for (const m of plan.meta)
    if (!m.secondary) need[m.item] = (need[m.item] ?? 0) + 1;
  const { raw } = productionBill(need, {}, houseRecipes("oak"));
  assert.equal(layout.cells.length, layout.blueprint.blockCount);
  assert.equal(new Set(layout.cells.map((c) => c.at.join())).size, layout.blueprint.blockCount);
  for (const name of [
    "clay_ball",
    "mud",
    "honeycomb",
    "ink_sac",
    "shroomlight",
  ])
    assert.ok(!raw[name], name);
  assert.equal(need.white_bed, 2);
  assert.ok(need.lantern >= 1);
});

test("avoid visible creepers sooner and disengage while wounded with little armor", () => {
  assert.equal(
    response(
      20,
      20,
      [{ name: "creeper", distance: 10, attacker: false }],
      true,
      15,
    ),
    "escape",
  );
  assert.equal(
    response(
      14,
      20,
      [{ name: "zombie", distance: 4, attacker: true }],
      true,
      3,
    ),
    "escape",
  );
});

test("fields extend only over confirmed land beyond the house buffer", () => {
  const { state, layout } = fixture();
  const home = new HomesteadBot({} as Bot, () => true);
  home.read = (p) => (p.y === state.site.marker[1] - 1 ? "grass_block" : "air");
  const s = {
    z: { build: [-152, 59, 126, -136, 75, 142] },
    canChange: (p: ReturnType<typeof pos>) => p.z !== 135,
  } as unknown as Skills;
  assert.deepEqual(home.field(state, s), []);
  s.z.build[0] = -169;
  const plots = home.field(state, s);
  assert.equal(plots.length, 64);
  assert.ok(
    plots.every(
      (p) =>
        !nearHouse(p, layout.bounds) &&
        p.x >= -169 &&
        p.x < -152 &&
        p.z !== 135,
    ),
  );
});

test("construction leaves a deck exposed until the replacement clears its ledger entry", () => {
  const { state, world, site, io, plan, at } = fixture();
  state.cabinCleared = true;
  const top = plan.cells.find(
    (c) => c.local[1] === 10 && !site.protectedAccess(pos(c.at)),
  )!;
  world.clear();
  let recorded = true;
  const queue = constructionQueue(site, io, {
    pending: () => undefined,
    cooling: () => false,
    relocated: () => false,
    count: () => 1,
    here: () => pos(at([0, 0, 0])),
    coversDeck: (c) => c === top && recorded,
  });
  assert.ok(queue.deferred(top));
  recorded = false;
  assert.ok(!queue.deferred(top));
});

test("bed shortages send a shearing trip and only delivered wool counts", () => {
  const { raw } = productionBill(
    { white_bed: 2 },
    { oak_planks: 6, white_wool: 3 },
    houseRecipes("oak"),
  );
  assert.equal(raw.string, 12);
  assert.equal(houseTripGoal(raw, "oak", 0), "white_wool");
  const carried = { carried: { white_wool: 3 }, stored: {}, complete: true };
  assert.equal(
    deliveredCargo("white_wool", 3, carried, {
      carried: {},
      stored: {},
      complete: true,
    }),
    0,
  );
  assert.equal(
    deliveredCargo("white_wool", 3, carried, {
      carried: {},
      stored: { white_wool: 3 },
      complete: true,
    }),
    3,
  );
  assert.equal(
    houseTripGoal(
      productionBill(
        { white_bed: 2 },
        { oak_planks: 6, white_wool: 6 },
        houseRecipes("oak"),
      ).raw,
      "oak",
      0,
    ),
    undefined,
  );
});
