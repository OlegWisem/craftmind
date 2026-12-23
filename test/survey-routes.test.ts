import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vec3 } from "vec3";
import {
  refreshResources,
  surveySite,
  surveyWithRoutes,
  type Prove,
  type SurveyInput,
} from "../src/survey.ts";
import {
  depletedMarks,
  noteDepleted,
  readSurvey,
  surveyDue,
  SURVEY_MAX_AGE,
} from "../src/survey-store.ts";

const flat = (p: Vec3) => (p.y < 0 ? "grass_block" : "air");
const tree = (wood: string, x: number, z: number) => ({ wood, positions: [new Vec3(x, 0, z)] });
const input = (change: Partial<SurveyInput> = {}): SurveyInput => ({
  center: new Vec3(0, 0, 0),
  radius: 16,
  read: flat,
  rules: { width: 5, length: 7, ground: /^grass_block$/, plants: new Set() },
  allowed: () => true,
  trees: [tree("oak", 4, 14), tree("birch", -14, -14)],
  finds: { stone: [], sand: [new Vec3(9, -1, 9)], clay: [], water: [], structures: [] },
  cap: 256,
  now: 5,
  ...change,
});

test("an unreachable tree and resource are not promised", async () => {
  const prove: Prove = async (at, kind) =>
    kind === "site" ? true : !(at.equals(new Vec3(4, 0, 14)) || at.y < 0);
  const s = await surveyWithRoutes(input({ preferredWood: "oak" }), prove);
  assert.equal(s.resources.oak_log.reachable, false);
  assert.equal(s.resources.birch_log.reachable, true);
  assert.equal(s.palette.wood, "birch");
  assert.equal(s.palette.preferredUnavailable, "oak");
  assert.equal(s.palette.sand, false);
  assert.deepEqual(s.palette.unreachable, ["oak_log", "sand"]);
});

test("the best proven site wins and refused sites are dropped", async () => {
  const ranked = surveySite(input()).candidates;
  const verdict = (at: Vec3) =>
    String(at) === String(new Vec3(...ranked[0].base))
      ? false
      : String(at) === String(new Vec3(...ranked[2].base))
        ? true
        : ("unknown" as const);
  const s = await surveyWithRoutes(input(), async (at, kind) => (kind === "site" ? verdict(at) : true));
  assert.deepEqual(s.chosen?.base, ranked[2].base);
  assert.equal(s.chosen?.reachable, true);
  assert.equal(s.rejected.unreachable?.count, 1);
  assert.ok(!s.candidates.some((c) => String(c.base) === String(ranked[0].base)));
});

test("unfinished searches keep the best site and exclude nothing", async () => {
  const s = await surveyWithRoutes(input(), async () => "unknown");
  assert.deepEqual(s.chosen?.base, surveySite(input()).chosen?.base);
  assert.equal(s.chosen?.reachable, "unknown");
  assert.equal(s.resources.sand.reachable, "unknown");
  assert.equal(s.palette.sand, true);
  assert.equal(s.palette.unreachable, undefined);
});

test("route checks stop at the time budget", async () => {
  let now = 0;
  const s = await surveyWithRoutes(
    input(),
    async (_at, _kind, timeoutMs) => {
      now += timeoutMs;
      return "unknown";
    },
    { budgetMs: 4000, siteMs: 2000, probeMs: 1500, clock: () => now },
  );
  assert.equal(now, 4000);
  assert.ok(s.chosen);
});

test("terrain evaluation leaves a fresh budget for checking candidate routes", async () => {
  let now=0;
  let siteProbes=0;
  const s = await surveyWithRoutes(input({spacious:()=>{now+=20000;return true;}}),
    async (_at,kind)=>{
      if (kind==="site") siteProbes++;
      return true;
    }, {clock:()=>now});
  assert.ok(siteProbes>0);
  assert.equal(s.chosen?.reachable,true);
});

test("one refused spot does not rule out a resource seen at many", async () => {
  const sand = [0, 1, 2, 3, 4, 5].map((x) => new Vec3(x, -1, -9));
  const s = await surveyWithRoutes(
    input({ finds: { sand } }),
    async (at, kind) => kind === "site" || at.y >= 0,
  );
  assert.equal(s.resources.sand.reachable, "unknown");
});

test("a refresh notices what is gone but not what is unloaded", () => {
  const saved = surveySite(input());
  const gone = input({ now: 9, trees: [tree("oak", 4, 14), { wood: "birch", positions: [] }], finds: { sand: [] } });
  const next = refreshResources(saved, gone);
  assert.equal(next.resources.sand.count, 0);
  assert.equal(next.resources.sand.checkedAt, 9);
  assert.equal(next.resources.birch_log.count, 0);
  assert.equal(next.palette.sand, false);
  assert.equal(next.palette.wood, saved.palette.wood);
  assert.deepEqual(next.chosen, saved.chosen);
  assert.deepEqual(next.candidates, saved.candidates);
  const blind = refreshResources(saved, { ...gone, read: () => undefined });
  assert.equal(blind.resources.sand.count, 1);
  assert.equal(blind.resources.sand.checkedAt, 5);
});

test("marks persist, expire and make the survey due; bad files are ignored", () => {
  const dir = mkdtempSync(join(tmpdir(), "marks-"));
  try {
    const file = join(dir, "depleted.json");
    assert.deepEqual(depletedMarks(0, file), {});
    writeFileSync(file, "{broken");
    assert.deepEqual(depletedMarks(0, file), {});
    assert.equal(readSurvey(file), undefined);
    writeFileSync(file, "null");
    assert.equal(readSurvey(file), undefined);
    noteDepleted("patch:1,2", 1000, 100, file);
    noteDepleted("dry-trip:clay", 5000, 100, file);
    assert.deepEqual(Object.keys(depletedMarks(500, file)), ["patch:1,2", "dry-trip:clay"]);
    assert.deepEqual(Object.keys(depletedMarks(2000, file)), ["dry-trip:clay"]);
    const saved = { ...surveySite(input()), at: 50 };
    assert.equal(surveyDue(saved, {}, 60), false);
    assert.equal(surveyDue(saved, depletedMarks(500, file), 500), true);
    assert.equal(surveyDue({ ...saved, refreshedAt: 200 }, depletedMarks(500, file), 500), false);
    assert.equal(surveyDue(saved, {}, 50 + SURVEY_MAX_AGE), true);
    assert.equal(surveyDue(undefined, {}, 0), true);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
