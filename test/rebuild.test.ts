import test from "node:test";
import assert from "node:assert/strict";
import { newCabin, rebuildPlan, buildOrder, bill } from "../src/rebuild.ts";
import { pos } from "../src/world.ts";
const plan = {
  action: "build",
  item: "none",
  count: 1,
  wood: "jungle",
  width: 5,
  length: 7,
  roof: "stepped",
  site: 0,
  radius: 32,
  reason: "Starter cabin",
  proposal: "",
  message: "",
};
test("new cabin fits the reviewed plot and keeps floor, door and furniture", () => {
  const base: [number, number, number] = [-142, 63, 132];
  const cells = newCabin(base, "jungle");
  const keys = new Set(cells.map((c) => pos(c.at).toString()));
  for (const p of [
    [-141, 64, 135],
    [-139, 64, 135],
    [-141, 64, 137],
    [-139, 64, 137],
    [-141, 64, 134],
    [-139, 64, 136],
    [-144, 63, 134],
    [-145, 63, 132],
    [-144, 64, 136],
  ])
    assert.equal(keys.has(pos(p as [number, number, number]).toString()), false);
  for (const c of cells) {
    const [x, y, z] = c.at;
    assert.ok(x >= -144 && x <= -136);
    assert.ok(y >= 63 && y <= 70);
    assert.ok(z >= 130 && z <= 139);
  }
  assert.equal(keys.size, cells.length);
  assert.deepEqual(bill(cells), {
    jungle_planks: 90,
    jungle_log: 12,
    cobblestone: 160,
    glass: 8,
    jungle_door: 2,
  });
});
test("rebuild removes only old cells that differ and never the old floor", () => {
  const base: [number, number, number] = [-142, 63, 132];
  const { plan: next, remove } = rebuildPlan(base, plan, "jungle");
  assert.ok(next.length > 143);
  assert.equal(bill(remove).jungle_planks, 85);
  assert.equal(bill(remove).jungle_log, 12);
  for (const c of remove) assert.ok(!(c.at[1] === 63));
  for (const c of next) {
    const [x, y, z] = c.at;
    assert.ok(x >= -144 && x <= -136 && z >= 130 && z <= 139);
  }
});
test("build order starts with the supported roof perimeter and porch roof", () => {
  const cells = newCabin([-142, 63, 132], "jungle");
  const order = buildOrder(cells);
  const roof = order.filter((c) => c.phase === "roof");
  assert.equal(roof[0].at[1], 67);
  const firstLayer = roof.filter((c) => c.at[1] === 67);
  assert.ok(
    firstLayer.slice(0, 4).every((c) => c.at[0] === -143 || c.at[0] === -137 || c.at[2] === 132 || c.at[2] === 138),
  );
  const porch = order.filter((c) => c.phase === "porch-roof");
  assert.equal(porch[0].at[2], 131);
});
