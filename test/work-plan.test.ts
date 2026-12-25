import { test } from "node:test";
import assert from "node:assert/strict";
import {
  observeTrip,
  tripStock,
  updateWork,
  type MineTrip,
  type WorkshopWork,
} from "../src/work-plan.ts";
import { missionWorkshopActions, parseMissionChoice } from "../src/mission.ts";

test("the planner only offers imported-build commands for a configured project", () => {
  for (const project of [undefined, { kind: "designed" }]) {
    const actions = missionWorkshopActions(project);
    assert.ok(actions.includes("house"));
    assert.ok(!actions.includes("house-build"));
    assert.ok(!actions.includes("house-report"));
  }
  assert.ok(missionWorkshopActions({ kind: "configured" }).includes("house-build"));
});

test("elapsed slices do not finish work and renewed progress cancels a stall", () => {
  const work: WorkshopWork = {
    action: "auto",
    reason: "Gather for the house",
    startedAt: 0,
    lastProgressAt: 0,
    stalledSlices: 0,
  };
  assert.equal(
    updateWork(work, { status: "running", detail: "No yield" }, 60000),
    false,
  );
  assert.equal(
    updateWork(work, { status: "running", detail: "No yield" }, 120000),
    false,
  );
  assert.equal(
    updateWork(work, { status: "progress", detail: "3 iron" }, 180000),
    false,
  );
  assert.equal(work.stalledSlices, 0);
  assert.equal(work.lastProgressAt, 180000);
  for (const now of [240000, 300000])
    assert.equal(
      updateWork(work, { status: "running", detail: "No yield" }, now),
      false,
    );
  assert.equal(
    updateWork(work, { status: "running", detail: "No yield" }, 360000),
    true,
  );
});

test("waiting for a known prerequisite schedules a retry without counting a failed slice", () => {
  const work: WorkshopWork = {
    action: "farm",
    reason: "Harvest",
    startedAt: 0,
    lastProgressAt: 0,
    stalledSlices: 0,
  };
  assert.equal(
    updateWork(work, { status: "waiting", detail: "Danger" }, 200000),
    false,
  );
  assert.equal(work.retryAt, 210000);
  assert.equal(work.stalledSlices, 0);
  assert.equal(
    updateWork(
      work,
      { status: "complete", detail: "Harvest verified" },
      212000,
    ),
    true,
  );
  assert.equal(work.retryAt, undefined);
});

test("field smelting preserves the ore quota and cannot reset the no-yield clock", () => {
  const trip: MineTrip = {
    goal: "Gear",
    item: "raw_iron",
    best: 0,
    target: 16,
    startedAt: 0,
    lastYieldAt: 0,
  };
  assert.equal(
    observeTrip(trip, tripStock(trip, { raw_iron: 8 }), 10000),
    false,
  );
  assert.equal(observeTrip(trip, tripStock(trip, {}, 8), 20000), false);
  assert.equal(
    observeTrip(trip, tripStock(trip, { iron_ingot: 8 }), 30000),
    false,
  );
  assert.equal(trip.lastYieldAt, 10000);
  assert.equal(
    observeTrip(trip, tripStock(trip, { raw_iron: 8, iron_ingot: 8 }), 40000),
    true,
  );
});

test("inventory completion evidence needs a valid item name and positive integral count", () => {
  const evidence = {
    kind: "complete",
    reason: "Collected bread",
    inventory: { item: "bread", count: 8 },
  };
  assert.deepEqual(
    parseMissionChoice(JSON.stringify(evidence), true),
    evidence,
  );
  assert.throws(
    () =>
      parseMissionChoice(
        JSON.stringify({
          ...evidence,
          inventory: { item: "bread", count: 0 },
        }),
        true,
      ),
    /completion evidence/,
  );
});
