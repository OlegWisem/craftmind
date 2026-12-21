import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cottageStyle,
  cottage,
  estateBox,
  estate,
  bill,
} from "../src/estate.ts";
import { pos, xyz } from "../src/world.ts";
import type { Skills } from "../src/skills.ts";

const gate = new Vec3(4, 64, -2);
const box = estateBox(gate);
const zones = { protected: [], forest: [], quarry: [], estate: [box] };
const stock = (items: Record<string, number>) => (n: string) => items[n] ?? 0;

test("new estates adapt to available glass, sand and mirrored flower pairs", () => {
  for (const [glass, quarry, expected] of [
    [0, false, 0],
    [7, false, 0],
    [8, false, 8],
    [0, true, 8],
    [34, true, 34],
  ] as const) {
    const style = cottageStyle(
      stock({
        glass: Math.floor(glass / 2),
        sand: Math.ceil(glass / 2),
        poppy: 3,
        dandelion: 4,
      }),
      quarry,
    );
    const plan = cottage(gate, "oak", style);
    const counts = bill(plan);
    assert.equal(counts.glass ?? 0, expected);
    assert.equal(counts.poppy, 2);
    assert.equal(counts.dandelion, 4);
    const blocks = new Map<string, string>();
    for (const cell of plan) {
      const p = pos(cell.at);
      assert.ok(!blocks.has(p.toString()));
      assert.ok(
        p.y === gate.y ||
          [
            [0, 1, 0],
            [0, -1, 0],
            [1, 0, 0],
            [-1, 0, 0],
            [0, 0, 1],
            [0, 0, -1],
          ].some(([x, y, z]) => blocks.has(p.offset(x, y, z).toString())),
        String(p),
      );
      if (cell.phase === "light") assert.ok(!blocks.has(gate.toString()));
      if (cell.phase === "walls" && p.y > gate.y + 1)
        assert.ok(blocks.has(gate.offset(-1, 3, 11).toString()));
      blocks.set(p.toString(), cell.name);
    }
    for (const dy of [4, 5, 6])
      assert.ok(!blocks.has(gate.offset(-1, dy, 11).toString()));
    for (const c of plan.filter((c) =>
      ["poppy", "dandelion"].includes(c.name),
    )) {
      const p = pos(c.at);
      assert.equal(
        blocks.get(new Vec3(2 * gate.x - p.x, p.y, p.z).toString()),
        c.name,
      );
    }
  }
});

test("saved style survives inventory changes, historical estates retain their block order", async () => {
  const cwd = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "estate-test-"));
  try {
    process.chdir(dir);
    mkdirSync("state/default", { recursive: true });
    const world = new Map<string, string>();
    const sk = {
      count: stock({ cobblestone: 4 }),
      read: (p: Vec3) =>
        world.get(p.toString()) ?? (p.y < gate.y ? "dirt" : "air"),
      place: async (p: Vec3, n: string) => {
        world.set(p.toString(), n);
      },
      z: { build: box, travel: box },
    };
    const open = (entry?: Vec3) =>
      estate(sk as unknown as Skills, zones, "oak", entry);
    const project = open(gate);
    await project.step();
    sk.count = stock({ glass: 40, poppy: 5 });
    assert.deepEqual(open().report(), project.report());
    assert.equal(open().report().style?.windows, "timber");
    const legacy = cottage(gate, "oak");
    world.clear();
    world.set(pos(legacy[0].at).toString(), legacy[0].name);
    writeFileSync(
      "state/default/estate.json",
      JSON.stringify({ entry: xyz(gate), wood: "oak", placed: 1 }),
    );
    assert.deepEqual(open().report().next, legacy[1]);
    assert.equal(open().report().materials.glass, 34);
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }
});
