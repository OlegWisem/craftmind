import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { cabinCellKeys, gear, mineRoute } from "../src/workshop.ts";
test("workshop plans four armor slots and four tools", () => {
  assert.equal(
    gear.reduce((n, [, cost]) => n + cost, 0),
    33,
  );
  assert.deepEqual(gear.flatMap(([, , slot]) => (slot ? [slot] : [])).sort(), [
    "feet",
    "head",
    "legs",
    "torso",
  ]);
  assert.equal(new Set(gear.map(([name]) => name)).size, 8);
});
test("mine descent keeps each step supported and reachable", () => {
  const path = mineRoute(new Vec3(-142, 63, 132));
  const dug = new Set(
    path.flatMap((p) => [0, 1, 2].map((d) => p.offset(0, d, 0).toString())),
  );
  for (const [i, p] of path.entries()) {
    assert.ok(
      Math.abs(p.x + 144) <= 22 && Math.abs(p.z - 134) <= 8 && p.y >= 14,
    );
    assert.ok(!dug.has(p.offset(0, -1, 0).toString()));
    if (i === 0) continue;
    const d = p.minus(path[i - 1]);
    assert.equal(Math.abs(d.x) + Math.abs(d.z), 1);
    assert.ok(d.y === 0 || d.y === -1);
  }
  assert.equal(path.at(-1)?.y, 15);
});

test("cabin cell exclusion keeps workshop timber away from home walls", () => {
  const keys = cabinCellKeys({
    site: { base: [10, 64, 20] },
    timber: true,
    job: {
      plan: {
        action: "build",
        item: "none",
        count: 1,
        wood: "oak",
        width: 5,
        length: 7,
        roof: "stepped",
        site: 0,
        radius: 32,
        reason: "Starter cabin",
        proposal: "",
        message: "",
      },
    },
  });
  // Corner log pillars and floor cells are protected; a nearby wild tree is not.
  assert.ok(keys.has("10,65,20"));
  assert.ok(keys.has("14,66,26"));
  assert.ok(keys.has("10,64,20"));
  assert.equal(keys.has("25,64,20"), false);
});
