import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateStrictEvidence,
  starterGeometry,
  type ObservedBlock,
  type RespawnProbe,
  type ScaffoldBaseline,
  type StrictHome,
  type StrictSurvey,
} from "./natural-strict.ts";
import type { Point } from "../src/world.ts";

const base: Point = [0, 64, 0];
const home: StrictHome = {
  dimension: "minecraft:overworld",
  timber: true,
  claimed: true,
  respawn: true,
  bed: [2, 65, 4],
  site: { base, marker: [0, 64, 5], wood: "oak" },
  job: {
    status: "done",
    progress: "143/143 blocks",
    base,
    scaffold: [],
    plan: {
      action: "build",
      item: "none",
      count: 1,
      wood: "oak",
      width: 5,
      length: 7,
      roof: "stepped",
      site: 0,
      radius: 28,
      reason: "Starter cabin",
      proposal: "",
      message: "",
    },
  },
};
const survey: StrictSurvey = {
  chosen: {
    base,
    marker: [0, 64, 5],
    wood: "oak",
    reachable: true,
  },
};
const probe: RespawnProbe = {
  performed: true,
  ok: true,
  dimensionBefore: "minecraft:overworld",
  dimensionAfter: "minecraft:overworld",
  dimensionSame: true,
  bed: [2, 65, 4],
  worldSpawn: [100, 70, 4],
  respawn: [2, 65, 4],
  distanceToBed: 0,
  worldSpawnDistanceToBed: 98,
};

function fixture() {
  const geometry = starterGeometry(home);
  const blocks = new Map<string, ObservedBlock>();
  for (const cell of geometry.cells)
    blocks.set(cell.at.join(","), { name: cell.name, state: {} });
  for (const cell of geometry.scaffoldCells)
    blocks.set(cell.at.join(","), { name: "air", state: {} });
  const door = geometry.door!;
  blocks.set(door.lower.join(","), {
    name: door.name,
    state: { half: "lower", facing: "north", open: "false" },
  });
  blocks.set(door.upper.join(","), {
    name: door.name,
    state: { half: "upper", facing: "north", open: "false" },
  });
  blocks.set("2,65,4", {
    name: "white_bed",
    state: { part: "foot", facing: "south", occupied: "false" },
  });
  blocks.set("2,65,5", {
    name: "white_bed",
    state: { part: "head", facing: "south", occupied: "false" },
  });
  const baseline: ScaffoldBaseline = {};
  for (const cell of geometry.scaffoldCells) baseline[cell.at.join(",")] = "air";
  const read = (p: Point) => blocks.get(p.join(","));
  const evaluate = (overrides: {
    home?: StrictHome;
    survey?: StrictSurvey;
    blocks?: Map<string, ObservedBlock>;
    baseline?: ScaffoldBaseline;
    dimension?: string;
    respawnAck?: string;
    probe?: RespawnProbe | undefined;
  } = {}) =>
    evaluateStrictEvidence({
      home: overrides.home ?? home,
      survey: overrides.survey === undefined ? survey : overrides.survey,
      read: (p) => (overrides.blocks ?? blocks).get(p.join(",")),
      baseline: overrides.baseline ?? baseline,
      dimension: overrides.dimension ?? "minecraft:overworld",
      respawnAck: overrides.respawnAck ?? "Respawn point set",
      probe: overrides.probe === undefined ? probe : overrides.probe,
    });
  return { geometry, blocks, baseline, read, evaluate };
}

test("strict evidence accepts the complete starter cabin, door, bed, cleanup, ack and probe", () => {
  const { evaluate, geometry } = fixture();
  assert.equal(geometry.cells.length, 143);
  assert.equal(geometry.scaffoldCells.length, 10);
  const evidence = evaluate();
  assert.equal(evidence.ok, true, evidence.blockers.join(", "));
  assert.equal(evidence.permanent.matching, 143);
  assert.deepEqual(
    {
      missing: evidence.permanent.missing,
      mismatched: evidence.permanent.mismatched,
      unloaded: evidence.permanent.unloaded,
    },
    { missing: 0, mismatched: 0, unloaded: 0 },
  );
  assert.equal(evidence.door.ok, true);
  assert.equal(evidence.bed.ok, true);
  assert.equal(evidence.scaffold.ok, true);
  assert.equal(evidence.respawn.ok, true);
});

test("permanent cells count missing, mismatched and unloaded separately", () => {
  const { blocks, evaluate, geometry } = fixture();
  const [a, b, c] = geometry.cells;
  blocks.set(a.at.join(","), { name: "air", state: {} });
  blocks.set(b.at.join(","), { name: "stone", state: {} });
  blocks.delete(c.at.join(","));
  const evidence = evaluate();
  assert.equal(evidence.permanent.matching, 140);
  assert.equal(evidence.permanent.missing, 1);
  assert.equal(evidence.permanent.mismatched, 1);
  assert.equal(evidence.permanent.unloaded, 1);
  assert.ok(evidence.blockers.includes("permanent-missing:1"));
  assert.ok(evidence.blockers.includes("permanent-mismatched:1"));
  assert.ok(evidence.blockers.includes("permanent-unloaded:1"));
});

test("door requires both halves, matching type, facing and relative position", () => {
  const { blocks, evaluate, geometry } = fixture();
  const door = geometry.door!;
  blocks.set(door.upper.join(","), { name: "air", state: {} });
  assert.ok(evaluate().blockers.includes("door-mismatched"));
  blocks.set(door.upper.join(","), {
    name: door.name,
    state: { half: "upper", facing: "east" },
  });
  assert.ok(evaluate().blockers.includes("door-state-mismatch"));
  blocks.delete(door.lower.join(","));
  assert.ok(evaluate().blockers.includes("door-unloaded"));
});

test("bed requires the recorded block and matching adjacent half with facing", () => {
  const { blocks, evaluate } = fixture();
  blocks.set("2,65,5", {
    name: "white_bed",
    state: { part: "head", facing: "north" },
  });
  assert.ok(evaluate().blockers.includes("bed-mismatched"));
  blocks.set("2,65,5", {
    name: "white_bed",
    state: { part: "foot", facing: "south" },
  });
  assert.ok(evaluate().blockers.includes("bed-mismatched"));
  blocks.delete("2,65,5");
  assert.ok(evaluate().blockers.includes("bed-unloaded"));
  const noBed = { ...home, bed: undefined };
  assert.ok(
    evaluate({ home: noBed }).blockers.includes("bed-record-missing"),
  );
});

test("scaffold requires an empty ledger, complete baseline and no remaining or foreign blocks", () => {
  const { blocks, evaluate, baseline, geometry } = fixture();
  const cell = geometry.scaffoldCells[0];
  blocks.set(cell.at.join(","), { name: cell.name, state: {} });
  let evidence = evaluate();
  assert.equal(evidence.scaffold.remaining, 1);
  assert.ok(evidence.blockers.includes("scaffold-remaining:1"));

  blocks.set(cell.at.join(","), { name: "glass", state: {} });
  evidence = evaluate();
  assert.equal(evidence.scaffold.foreign, 1);
  assert.ok(evidence.blockers.includes("scaffold-foreign:1"));

  blocks.set(cell.at.join(","), { name: "short_grass", state: {} });
  baseline[cell.at.join(",")] = "short_grass";
  evidence = evaluate({ baseline });
  assert.equal(evidence.scaffold.restored, 1);
  assert.equal(evidence.scaffold.ok, true);

  evidence = evaluate({
    home: { ...home, job: { ...home.job, scaffold: [[0, 64, 7]] } },
  });
  assert.ok(evidence.blockers.includes("scaffold-ledger:1"));

  const incomplete = { ...baseline };
  delete incomplete[cell.at.join(",")];
  evidence = evaluate({ baseline: incomplete });
  assert.ok(evidence.blockers.includes("scaffold-baseline-missing:1"));
});

test("survey, route evidence, claim and active dimension are required", () => {
  const { evaluate } = fixture();
  assert.ok(
    evaluate({ survey: { chosen: undefined } }).blockers.includes(
      "survey-chosen-missing",
    ),
  );
  assert.ok(
    evaluate({
      survey: { chosen: { ...survey.chosen!, reachable: "unknown" } },
    }).blockers.includes("survey-route-unproven"),
  );
  assert.ok(
    evaluate({
      survey: { chosen: { ...survey.chosen!, base: [1, 64, 0] } },
    }).blockers.includes("survey-site-mismatch"),
  );
  assert.ok(
    evaluate({
      home: { ...home, claimed: false },
    }).blockers.includes("home-unclaimed"),
  );
  assert.ok(
    evaluate({ dimension: "minecraft:the_nether" }).blockers.includes(
      "home-dimension-mismatch",
    ),
  );
});

test("respawn needs the saved flag, genuine ack, verified bed and separated controlled probe", () => {
  const { evaluate } = fixture();
  assert.ok(
    evaluate({ home: { ...home, respawn: false } }).blockers.includes(
      "respawn-flag-missing",
    ),
  );
  assert.ok(
    evaluate({ respawnAck: "" }).blockers.includes("respawn-ack-missing"),
  );
  assert.ok(
    evaluate({ respawnAck: "ok" }).blockers.includes(
      "respawn-ack-unrecognized",
    ),
  );
  assert.ok(
    evaluate({ probe: { performed: false, ok: false } }).blockers.includes(
      "respawn-probe-pending",
    ),
  );
  assert.ok(
    evaluate({
      probe: { ...probe, worldSpawn: [10, 70, 4] },
    }).blockers.includes("respawn-spawn-margin"),
  );
  assert.ok(
    evaluate({ probe: { ...probe, respawn: [20, 65, 20] } }).blockers.includes(
      "respawn-not-near-bed",
    ),
  );
  assert.ok(
    evaluate({ probe: { ...probe, dimensionSame: false } }).blockers.includes(
      "respawn-dimension-changed",
    ),
  );
});

test("derived geometry needs a saved job base and plan", () => {
  const missing = starterGeometry({
    ...home,
    job: { ...home.job, base: undefined },
  });
  assert.equal(missing.ok, false);
  assert.ok(missing.blockers.includes("job-base-missing"));
  const noPlan = starterGeometry({ ...home, job: { ...home.job, plan: undefined } });
  assert.ok(noPlan.blockers.includes("home-plan-missing"));
});
