import { houseFixture } from "./house-fixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { compileHouse, loadBlueprint } from "../src/house.ts";
import {
  buildBill,
  buildPlan,
  houseBuildStep,
  initialBuildJournal,
  matchesBuildState,
  supportFrontier,
  verifyHouse,
} from "../src/house-build.ts";

const project = houseFixture();
const blueprint = loadBlueprint(project.blueprint);
const sourceLayout = compileHouse(project, blueprint);
const sourcePlan = buildPlan(sourceLayout);
const variantProject = { ...project, survivalVariants: { enabled: true } };
const layout = compileHouse(variantProject, blueprint);
const plan = buildPlan(layout);
const key = (p: number[]) => p.join(",");

function simulation(stock: Record<string, number>, world = new Map<string, { name: string; state: Record<string, string> }>()) {
  const inventory = { ...stock };
  const calls: string[] = [];
  let placeHook: ((cell: (typeof plan.cells)[number], item: string) => void) | undefined;
  let finishHook: ((cell: (typeof plan.cells)[number], action: string) => void) | undefined;
  const [x1, y1, z1, , , z2] = layout.bounds;
  const terrain = (p: number[]) =>
    p[1] < layout.origin[1] &&
    p[0] >= layout.origin[0] - 1 &&
    p[0] <= layout.origin[0] + layout.size[0] &&
    p[2] >= layout.origin[2] - 1 &&
    p[2] <= layout.origin[2] + layout.size[2]
      ? { name: "stone", state: {} }
      : undefined;
  const readAt = (p: number[]) => world.get(key(p)) ?? terrain(p);
  const io = {
    allowed: (cell: (typeof plan.cells)[number]) => {
      const [x, y, z] = cell.at;
      return (
        x >= layout.bounds[0] && x <= layout.bounds[3] &&
        y >= layout.bounds[1] && y <= layout.bounds[4] &&
        z >= layout.bounds[2] && z <= layout.bounds[5]
      );
    },
    read: (cell: (typeof plan.cells)[number]) =>
      world.get(key(cell.at)) ?? { name: "air", state: {} },
    readAt,
    count: (item: string) => inventory[item] ?? 0,
    async place(cell: (typeof plan.cells)[number], item: string) {
      calls.push("place:" + item);
      const index = plan.cells.indexOf(cell);
      const meta = plan.meta[index];
      assert.ok((inventory[item] ?? 0) > 0);
      assert.equal(io.read(cell).name, "air");
      inventory[item]--;
      if (meta.finish === "strip")
        world.set(key(cell.at), {
          name: item,
          state: cell.state.axis ? { axis: cell.state.axis } : {},
        });
      else if (meta.finish === "plant")
        world.set(key(cell.at), { name: "flower_pot", state: {} });
      else {
        const state = { ...cell.state };
        if (meta.finish === "open") state.open = "false";
        if (meta.finish === "toggle") state.powered = "false";
        world.set(key(cell.at), { name: cell.name, state });
        const second = plan.pairPrimary.get(index);
        if (second != null) {
          const other = plan.cells[second];
          world.set(key(other.at), { name: other.name, state: { ...other.state } });
        }
      }
      if (placeHook) placeHook(cell, item);
    },
    async finish(cell: (typeof plan.cells)[number], action: string, item?: string) {
      calls.push("finish:" + action);
      if (action === "plant") {
        assert.ok(item && (inventory[item] ?? 0) > 0);
        inventory[item]--;
      }
      world.set(key(cell.at), { name: cell.name, state: { ...cell.state } });
      if (finishHook) finishHook(cell, action);
    },
    save(_journal: unknown) {},
  };
  return {
    io,
    world,
    inventory,
    calls,
    setPlaceHook: (fn: typeof placeHook) => (placeHook = fn),
    setFinishHook: (fn: typeof finishHook) => (finishHook = fn),
  };
}

test("full plan accounts for paired blocks, raw logs, and potted plants", () => {
  assert.equal(sourcePlan.cells.length, blueprint.blockCount);
  assert.equal(sourcePlan.pairPrimary.size,4);
  assert.equal(sourcePlan.pairSecondary.size,4);
  const bill=buildBill(sourceLayout);
  assert.equal(bill.stripped_spruce_log,undefined);
  assert.equal(bill.spruce_log,4);
  assert.equal(bill.spruce_wood,1);
  assert.equal(bill.spruce_door,2);
  assert.equal(bill.gray_bed,2);
  assert.equal(bill.flower_pot,1);
  assert.equal(bill.poppy,1);
  assert.equal(bill.rose_bush,1);
  assert.equal(bill.sweet_berries,1);
  const variantBill=buildBill(layout);
  assert.equal(variantBill.rose_bush,undefined);
  assert.equal(variantBill.sweet_berries,undefined);
  assert.equal(variantBill.daylight_detector,undefined);
});
test("survival decoration variants preserve positions and resolve floating decorations", () => {
  const terrain = {readAt:(p:number[])=>p[1]<layout.origin[1]?{name:"stone",state:{}}:undefined};
  assert.equal(supportFrontier(sourceLayout,terrain).remaining.length,0);
  assert.equal(layout.cells.length,blueprint.blockCount);
  const changed=layout.cells.filter(c=>sourceLayout.cells.find(x=>x.local.join()===c.local.join())?.name!==c.name);
  assert.equal(changed.length,3);
  assert.equal(supportFrontier(layout,terrain,plan).remaining.length,0);
});
test("full plan executes once, reconciles interruptions and reruns without double spending", async () => {
  const sim = simulation(buildBill(layout));
  const journal = initialBuildJournal(plan);
  let dropped = 0;
  const store = { saved: "" };
  const originalSave = sim.io.save;
  sim.io.save = (j) => {
    originalSave(j);
    store.saved = JSON.stringify(j);
  };
  let armed = true;
  sim.setPlaceHook((cell) => {
    if (armed && cell.name.startsWith("stripped_")) {
      armed = false;
      dropped++;
      throw Error("simulated disconnect after place");
    }
  });
  let finished = false;
  for (let i = 0; i < 5000; i++) {
    try {
      const result = await houseBuildStep(layout, journal, sim.io, plan);
      if (result.status === "complete") {
        finished = true;
        break;
      }
    } catch (error) {
      if (/simulated disconnect/.test(String(error))) {
        // Reload the last persisted journal snapshot before resuming.
        Object.assign(journal, JSON.parse(store.saved));
        assert.ok(journal.pending);
        continue;
      }
      throw error;
    }
  }
  assert.equal(finished, true);
  const result = verifyHouse(layout, sim.io, plan);
  assert.equal(result.complete, true, result.firstIssue);
  assert.equal(result.matching, blueprint.blockCount);
  assert.equal(Object.values(sim.inventory).reduce((a, b) => a + b, 0), 0);
  assert.equal(journal.pending, undefined);
  assert.ok(dropped >= 1);
  const before = sim.calls.length;
  assert.equal((await houseBuildStep(layout, journal, sim.io, plan)).status, "complete");
  assert.equal(sim.calls.length, before);
});

test("foreign blocks, lost verified cells and unloaded cells stop the whole plan", async () => {
  const sim = simulation(buildBill(layout));
  const journal = initialBuildJournal(plan);
  const foreign = plan.cells.find((c) => c.name === "polished_diorite")!;
  sim.world.set(key(foreign.at), { name: "gold_block", state: {} });
  await assert.rejects(
    houseBuildStep(layout, journal, sim.io, plan),
    /conflict/,
  );
  assert.equal(sim.calls.length, 0);
  sim.world.delete(key(foreign.at));
  // Build one cell, then remove it: the checkpoint must refuse to proceed.
  let built = false;
  for (let i = 0; i < 10 && !built; i++) {
    const r = await houseBuildStep(layout, journal, sim.io, plan);
    if (r.status === "progress") built = true;
  }
  assert.ok(journal.verified.length >= 1);
  sim.world.delete(key(plan.cells[journal.verified[0]].at));
  await assert.rejects(
    houseBuildStep(layout, journal, sim.io, plan),
    /verified block changed/,
  );
  // Strict final verification distinguishes missing, foreign and wrong state.
  const fresh = simulation(buildBill(layout));
  const empty = verifyHouse(layout, fresh.io, plan);
  assert.equal(empty.complete, false);
  assert.equal(empty.missing, blueprint.blockCount);
  const oriented = plan.cells.find(cell=>cell.state.facing)!;
  fresh.world.set(key(oriented.at), { name: oriented.name, state: {...oriented.state, facing:"wrong"} });
  const wrong = verifyHouse(layout, fresh.io, plan);
  assert.equal(wrong.complete, false);
  assert.equal(wrong.missing, blueprint.blockCount - 1);
  assert.equal(wrong.mismatched + wrong.conflicts, 1);
});

test("interrupted strip, plant and open placements resume from their checkpoint", async () => {
  const stripIndex = plan.cells.findIndex((_, i) => plan.meta[i].finish === "strip");
  const plantIndex = plan.cells.findIndex((_, i) => plan.meta[i].finish === "plant");
  const openIndex = plan.cells.findIndex((_, i) => plan.meta[i].finish === "open");
  assert.ok(stripIndex >= 0 && plantIndex >= 0 && openIndex >= 0);
  for (const target of [stripIndex, openIndex, plantIndex]) {
    const sim = simulation(buildBill(layout));
    const journal = initialBuildJournal(plan);
    sim.setPlaceHook((cell) => {
      if (plan.cells.indexOf(cell) === target)
        throw Error("simulated disconnect after place");
    });
    let crashed = false;
    for (let guard = 0; guard < 5000; guard++) {
      try {
        const r = await houseBuildStep(layout, journal, sim.io, plan);
        if (r.status === "complete") break;
      } catch (error) {
        if (/simulated disconnect/.test(String(error))) {
          crashed = true;
          break;
        }
        throw error;
      }
    }
    assert.equal(crashed, true);
    const cell = plan.cells[target];
    const meta = plan.meta[target];
    assert.equal(journal.pending?.index, target);
    if (meta.finish === "strip") {
      assert.equal(sim.io.read(cell).name, meta.item);
      await houseBuildStep(layout, journal, sim.io, plan);
      assert.equal(sim.io.read(cell).name, cell.name);
    } else if (meta.finish === "plant") {
      assert.equal(sim.io.read(cell).name, "flower_pot");
      await houseBuildStep(layout, journal, sim.io, plan);
      assert.equal(sim.io.read(cell).name, cell.name);
    } else {
      assert.equal(sim.io.read(cell).name, cell.name);
      await houseBuildStep(layout, journal, sim.io, plan);
      assert.equal(sim.io.read(cell).state.open, "true");
    }
    assert.equal(journal.pending, undefined);
  }
});

test("available-item filtering and failed placements skip only the affected cell", async () => {
  const targetIndex = plan.cells.findIndex(
    (c, i) =>
      c.at[1] === layout.origin[1] &&
      plan.meta[i].item === c.name &&
      !plan.meta[i].finish &&
      !plan.meta[i].secondary &&
      !plan.pairPrimary.has(i),
  );
  assert.ok(targetIndex >= 0);
  const target = plan.cells[targetIndex];
  const item = plan.meta[targetIndex].item;
  const sim = simulation({ [item]: 1 });
  const io = sim.io as any;
  io.available = () => false;
  const waiting = await houseBuildStep(
    layout,
    initialBuildJournal(plan),
    sim.io,
    plan,
  );
  assert.equal(waiting.status, "waiting");
  assert.equal(sim.calls.length, 0);
  io.available = (_it: string, cell: typeof target) => cell === target;
  let failures = 1;
  const realPlace = sim.io.place.bind(sim.io);
  sim.io.place = async () => {
    if (failures-- > 0) throw Error("no legal placement for " + target.name);
    return realPlace(target, item);
  };
  io.skipFailed = (_cell: typeof target, error: unknown) =>
    /no legal placement/.test(String(error));
  const journal = initialBuildJournal(plan);
  const skipped = await houseBuildStep(layout, journal, sim.io, plan);
  assert.equal(skipped.status, "skipped");
  assert.equal(skipped.cell, target);
  assert.equal(journal.pending, undefined);
  assert.equal(sim.inventory[item], 1);
  assert.equal(worldHas(sim.world, target), false);
  sim.io.place = realPlace;
  const built = await houseBuildStep(layout, journal, sim.io, plan);
  assert.equal(built.status, "progress");
  assert.equal(built.cell, target);
  assert.equal(sim.inventory[item], 0);
  assert.ok(journal.verified.includes(targetIndex));
  assert.ok(worldHas(sim.world, target));
});

test("incidental pickup after placement does not break pending reconciliation", async () => {
  const targetIndex = plan.cells.findIndex(
    (c, i) =>
      c.at[1] === layout.origin[1] &&
      plan.meta[i].item === c.name &&
      !plan.meta[i].finish &&
      !plan.meta[i].secondary &&
      !plan.pairPrimary.has(i),
  );
  assert.ok(targetIndex >= 0);
  const target = plan.cells[targetIndex];
  const item = plan.meta[targetIndex].item;
  const sim = simulation({ [item]: 1 });
  const io = sim.io as any;
  io.available = (_it: string, cell: typeof target) => cell === target;
  sim.setPlaceHook((cell) => {
    if (cell === target) sim.inventory[item] = (sim.inventory[item] ?? 0) + 1;
  });
  const journal = initialBuildJournal(plan);
  const result = await houseBuildStep(layout, journal, sim.io, plan);
  assert.equal(result.status, "progress");
  assert.equal(result.cell, target);
  assert.equal(journal.pending, undefined);
  assert.ok(journal.verified.includes(targetIndex));
  assert.equal(sim.inventory[item], 1);
  assert.ok(worldHas(sim.world, target));
  const after = verifyHouse(layout, sim.io, plan);
  assert.equal(after.matching, 1);
});

test("interrupted placement reconciles an externally consumed material before retry", async () => {
  const targetIndex = plan.cells.findIndex(
    (c, i) =>
      c.at[1] === layout.origin[1] &&
      plan.meta[i].item === c.name &&
      !plan.meta[i].finish &&
      !plan.meta[i].secondary &&
      !plan.pairPrimary.has(i),
  );
  assert.ok(targetIndex >= 0);
  const target = plan.cells[targetIndex];
  const item = plan.meta[targetIndex].item;
  const sim = simulation({ [item]: 2 });
  const io = sim.io as any;
  io.available = (_it: string, cell: typeof target) => cell === target;
  let interrupted = false;
  const realPlace = sim.io.place.bind(sim.io);
  sim.io.place = async (cell, placedItem) => {
    if (cell === target && !interrupted) {
      interrupted = true;
      // A safety reflex consumed one material without placing this cell.
      sim.inventory[item] = (sim.inventory[item] ?? 0) - 1;
      throw Error("house target or held item changed");
    }
    return realPlace(cell, placedItem);
  };
  const journal = initialBuildJournal(plan);
  await assert.rejects(
    houseBuildStep(layout, journal, sim.io, plan),
    /house target or held item changed/,
  );
  assert.equal(journal.pending?.before, 2);
  const retried = await houseBuildStep(layout, journal, sim.io, plan);
  assert.equal(retried.status, "progress");
  assert.equal(retried.cell, target);
  assert.equal(journal.pending, undefined);
  assert.equal(sim.inventory[item], 0);
  assert.ok(worldHas(sim.world, target));
});

function worldHas(
  world: Map<string, { name: string; state: Record<string, string> }>,
  cell: (typeof plan.cells)[number],
) {
  const name = world.get(key(cell.at))?.name;
  return !!name && name !== "air";
}

test("intermediate build matching ignores neighbour-updated states but final verification is strict", () => {
  const fence = layout.cells.find((c) => c.name === "spruce_fence")!;
  assert.equal(
    matchesBuildState(fence, fence.name, { ...fence.state, north: "false", shape: "inner_left" }),
    true,
  );
  assert.equal(matchesBuildState(fence, "oak_fence", fence.state), false);
  const door = layout.cells.find((c) => c.name === "spruce_door")!;
  assert.equal(
    matchesBuildState(door, door.name, { ...door.state, facing: "north" }),
    false,
  );
});
