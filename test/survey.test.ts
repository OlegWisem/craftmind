import { test } from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import { surveySite, surveyWithRoutes, type SurveyInput } from "../src/survey.ts";
import { groundSurvey } from "../src/house-ground.ts";
import type { Box } from "../src/world.ts";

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

const natural = (o: Partial<SurveyInput> = {}) => {
  const base = input({ height: 40, ...o });
  const area: Box = [-100, -60, -100, 100, 60, 100];
  const level = groundSurvey(base.read, { protected: [], forest: [], quarry: [], estate: [] }, area, [],
    { apron: 0, limit: 40, rock: false, use: "home", grown: () => true });
  return { ...base, prepare: ({ x, y, z }: Vec3) => {
    const ground = level([x - 2, y, z - 2, x + 4, y + 5, z + 8]);
    return typeof ground === "string" ? undefined : ground;
  } };
};

test("a player on a treetop still finds the ground far below", () => {
  assert.equal(surveySite(input({ center: new Vec3(0, 20, 0) })).candidates.length, 0);
  const s = surveySite(input({ center: new Vec3(0, 20, 0), height: 40 }));
  assert.equal(s.chosen?.base[1], 0);
});

test("a bumpy spot is offered with the work it needs", () => {
  const bumps = (p: Vec3) => p.y === 0 && (p.x + 100) % 5 === 0 && (p.z + 100) % 5 === 0 ? "dirt" : p.y < 0 ? "grass_block" : "air";
  assert.equal(surveySite(input({ read: bumps, height: 40 })).candidates.length, 0);
  const s = surveySite(natural({ read: bumps }));
  assert.ok(s.chosen?.ground?.cut.length && !s.chosen.ground.fill.length);
});

test("small trees may be felled, tall ones and planted leaves may not", () => {
  const box: Box = [0, 0, 0, 6, 5, 10], area: Box = [-100, -60, -100, 100, 60, 100];
  const land = { protected: [], forest: [], quarry: [], estate: [] };
  const forest = (height: number) => (p: Vec3) => p.y < 0 ? "grass_block"
    : p.x === 3 && p.z === 3 && p.y < height ? "oak_log"
    : Math.abs(p.x - 3) <= 1 && Math.abs(p.z - 3) <= 1 && p.y >= height - 2 && p.y <= height ? "oak_leaves" : "air";
  const check = (height: number, grown: boolean) =>
    groundSurvey(forest(height), land, area, [], { apron: 0, use: "home", grown: () => grown })(box);
  const small = check(5, true);
  assert.ok(typeof small !== "string" && small.logs?.length === 5 && small.leaves?.length);
  assert.deepEqual(small.logs![0], [3, 0, 3]);
  assert.equal(check(9, true), "obstructed");
  assert.equal(check(5, false), "obstructed");
});

test("sites with room for the house come first", async () => {
  const s = await surveyWithRoutes(input({ spacious: (base) => base.x >= 0 }), async () => true);
  assert.ok(s.chosen!.base[0] >= 0 && s.chosen!.spacious);
  const none = await surveyWithRoutes(input({ spacious: () => false }), async () => true);
  assert.ok(none.chosen && !none.chosen.spacious);
});
