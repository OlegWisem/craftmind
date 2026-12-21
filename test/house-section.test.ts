import { houseFixture } from "./house-fixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileHouse, loadBlueprint } from "../src/house.ts";
import {
  houseSections,
  loadSection,
  saveSection,
  section,
  sectionStep,
  type SectionIO,
  type Section,
} from "../src/house-section.ts";

const project = houseFixture();
const blueprint = loadBlueprint(project.blueprint);
const layout = compileHouse(project, blueprint);
const { wall, beam } = houseSections(layout);

function fixture(plan: Section, item: string, quantity = 4) {
  const dir = mkdtempSync(join(tmpdir(), "atlas-section-"));
  const file = join(dir, "journal.json");
  const blocks = new Map<string, NonNullable<ReturnType<SectionIO["read"]>>>();
  const calls: string[] = [];
  let stock = quantity;
  const io: SectionIO = {
    allowed: () => true,
    read: (c) => blocks.get(c.at.join()) ?? { name: "air", state: {} },
    count: (n) => (n === item ? stock : 0),
    place: async (cell, name) => {
      assert.equal(loadSection(plan, file).pending?.before, stock);
      assert.equal(io.read(cell)?.name, "air");
      calls.push("place");
      blocks.set(cell.at.join(), { name, state: { ...cell.state } });
      stock--;
    },
    finish: async (cell, action) => {
      calls.push(action);
      blocks.set(cell.at.join(), { name: cell.name, state: { ...cell.state } });
    },
    save: (journal) => saveSection(file, journal),
  };
  return {
    io,
    calls,
    blocks,
    file,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
    step: () => sectionStep(plan, loadSection(plan, file), io),
  };
}

test("a real 2x2 wall resumes after placement but before acknowledgement without double spending", async (t) => {
  const f = fixture(wall, "polished_diorite");
  t.after(f.cleanup);
  const place = f.io.place;
  await f.step();
  f.io.place = async (...args) => {
    await place(...args);
    throw Error("disconnected");
  };
  await assert.rejects(f.step, /disconnected/);
  assert.deepEqual(loadSection(wall, f.file).verified, [0]);
  assert.equal(f.blocks.size, 2);
  f.io.place = place;
  assert.equal(await f.step(), "progress");
  assert.equal(await f.step(), "complete");
  assert.equal(await f.step(), "complete");
  assert.equal(f.io.count("polished_diorite"), 0);
  assert.equal(f.calls.length, 4);
  const rotated = houseSections(
    compileHouse(
      { ...project, plot: { ...project.plot, rotation: 90 } },
      blueprint,
    ),
  );
  assert.throws(() => loadSection(rotated.wall, f.file), /section changed/);
});

test("a beam can resume before stripping its own log, with no second withdrawal", async (t) => {
  const f = fixture(beam, "spruce_log");
  t.after(f.cleanup);
  for (let i = 0; i < 4; i++) {
    await f.step();
    assert.equal(loadSection(beam, f.file).pending?.index, i);
    assert.equal(await f.step(), i === 3 ? "complete" : "progress");
  }
  assert.equal(await f.step(), "complete");
  assert.equal(f.io.count("spruce_log"), 0);
  assert.deepEqual(f.calls, Array(4).fill(["place", "strip"]).flat());
  assert.ok(
    [...f.blocks.values()].every(
      (b) => b.name === "stripped_spruce_log" && b.state.axis === "x",
    ),
  );
});

test("an unknown log, changed alignment, unloaded or denied site blocks the whole fragment", async (t) => {
  const f = fixture(beam, "spruce_log");
  t.after(f.cleanup);
  const key = beam.cells[3].at.join();
  f.blocks.set(key, { name: "spruce_log", state: { axis: "x" } });
  await assert.rejects(f.step, /conflict/);
  f.blocks.set(key, { name: "stripped_spruce_log", state: { axis: "y" } });
  await assert.rejects(f.step, /conflict/);
  f.blocks.clear();
  f.io.read = () => undefined;
  await assert.rejects(f.step, /unloaded/);
  f.io.allowed = () => false;
  await assert.rejects(f.step, /outside authorized/);
  assert.deepEqual(f.calls, []);
});

test("unexpected inventory and loss of a previously verified block require reconciliation", async (t) => {
  const f = fixture(wall, "polished_diorite");
  t.after(f.cleanup);
  await f.step();
  f.blocks.clear();
  await assert.rejects(f.step, /conflict/);
  const interrupted = fixture(wall, "polished_diorite");
  t.after(interrupted.cleanup);
  interrupted.io.place = async (c) => {
    interrupted.blocks.set(c.at.join(), { name: c.name, state: {} });
  };
  await assert.rejects(interrupted.step, /inventory/);
  await assert.rejects(interrupted.step, /inventory/);
  assert.equal(interrupted.blocks.size, 1);
});

test("only the trapdoor just placed by this order may be opened", async (t) => {
  const trapdoor = layout.cells.find(
    (c) => c.name === "spruce_trapdoor" && c.state.open === "true",
  )!;
  const plan = section("detail", [trapdoor]);
  const f = fixture(plan, trapdoor.name, 1);
  t.after(f.cleanup);
  const key = trapdoor.at.join();
  f.blocks.set(key, {
    name: trapdoor.name,
    state: { ...trapdoor.state, open: false },
  });
  await assert.rejects(f.step, /conflict/);
  f.blocks.clear();
  const place = f.io.place;
  f.io.place = async (...args) => {
    await place(...args);
    f.blocks.get(key)!.state.open = false;
  };
  await f.step();
  assert.equal(await f.step(), "complete");
  assert.deepEqual(f.calls, ["place", "open"]);
});
