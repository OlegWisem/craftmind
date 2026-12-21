import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { surveySite, type SurveyInput } from "../src/survey.ts";

// A flat grass plain at y=0 (first free cell), with optional overrides.
function world(changes: Record<string, string | undefined> = {}) {
  return (p: Vec3) => {
    const key = `${p.x},${p.y},${p.z}`;
    if (key in changes) return changes[key];
    return p.y < 0 ? "grass_block" : "air";
  };
}
const trees = (wood: string, x: number, z: number) => ({
  wood,
  positions: [0, 1, 2, 3].map((y) => new Vec3(x, y, z)),
});
const input = (change: Partial<SurveyInput> = {}): SurveyInput => ({
  center: new Vec3(0, 0, 0),
  radius: 16,
  read: world(),
  rules: {
    width: 5,
    length: 7,
    ground: /^(grass_block|dirt|stone|sand)$/,
    plants: new Set(["short_grass"]),
  },
  allowed: () => true,
  trees: [trees("oak", 14, 14)],
  finds: { stone: [], sand: [], clay: [], water: [], structures: [] },
  cap: 256,
  now: 5,
  ...change,
});

test("chooses a site and reports resources and palette from observation", () => {
  const s = surveySite(input());
  assert.ok(s.chosen);
  assert.ok(s.candidates.length > 1 && s.candidates.length <= 8);
  assert.equal(s.palette.wood, "oak");
  // No exposed stone was seen, so stone is not promised.
  assert.equal(s.palette.stone, undefined);
  assert.ok(s.palette.missing.includes("stone"));
  assert.equal(s.resources.oak_log.count, 4);
  assert.equal(s.at, 5);
});

test("a protected area is never chosen and is reported", () => {
  const protectedCell = (p: Vec3) => !(p.x >= -6);
  const s = surveySite(input({ allowed: protectedCell, trees: [trees("oak", -12, 0)] }));
  assert.ok((s.rejected.protected?.count ?? 0) > 0);
  for (const c of s.candidates) assert.ok(c.marker[0] < -6 && c.base[0] + 4 < -6);
});

test("sites next to someone's blocks are rejected", () => {
  const s = surveySite(
    input({ finds: { structures: [new Vec3(0, 0, 0)] } }),
  );
  assert.ok((s.rejected["near-structure"]?.count ?? 0) > 0);
  for (const c of s.candidates)
    assert.ok(
      !(0 >= c.base[0] - 3 && 0 < c.base[0] + 8 && 0 >= c.base[2] - 3 && 0 <= c.base[2] + 11),
    );
});

test("unloaded terrain is unknown, not empty", () => {
  const read = (p: Vec3) => (p.x > 0 ? undefined : world()(p));
  const s = surveySite(input({ read, trees: [trees("oak", -12, 0)] }));
  assert.ok(s.coverage.unknown > 0);
  assert.ok((s.rejected.unloaded?.count ?? 0) > 0);
  for (const c of s.candidates) assert.ok(c.base[0] + 4 <= 0);
});

test("an unavailable preferred species is reported, not promised", () => {
  const s = surveySite(input({ preferredWood: "birch" }));
  assert.equal(s.palette.wood, "oak");
  assert.equal(s.palette.preferredUnavailable, "birch");
});

test("a preferred species wins over a closer one when reachable", () => {
  const s = surveySite(
    input({ preferredWood: "spruce", trees: [trees("oak", 2, 14), trees("spruce", -16, -16)] }),
  );
  assert.equal(s.palette.wood, "spruce");
  assert.equal(s.palette.preferredUnavailable, undefined);
});

test("without trees there is no site and the reason is kept", () => {
  const s = surveySite(input({ trees: [] }));
  assert.equal(s.chosen, undefined);
  assert.equal(s.palette.wood, undefined);
  assert.ok((s.rejected["no-wood-nearby"]?.count ?? 0) > 0);
});
