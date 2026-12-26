import test from "node:test";
import assert from "node:assert/strict";
import { completionEvidence } from "../src/completion.ts";

const verified = (action: string, result: string) => ({
  action,
  result: `Verified completion: ${result}`,
});

test("inventory completion requires actual observed stock", () => {
  const choice = {
    reason: "Three iron verified",
    inventory: { item: "raw_iron", count: 3 },
  };
  assert.equal(completionEvidence(choice, "Mine iron", [], { raw_iron: 3 }).confirmed, true);
  assert.equal(completionEvidence(choice, "Mine iron", [], { raw_iron: 2 }).confirmed, false);
});

test("a current goal-relevant verified receipt can complete a goal", () => {
  const history = [
    verified(
      "farm",
      "Harvested 20, replanted 20, baked 8, skipped 0, stored 6",
    ),
  ];
  const decision = completionEvidence(
    { reason: "Harvest and pantry cycle verified" },
    "Harvest the wheat, replant, bake and store excess bread",
    history,
    {},
  );
  assert.equal(decision.confirmed, true);
});

test("a previous farm or skill receipt cannot complete an unrelated owner goal", () => {
  const farm = verified(
    "farm",
    "Harvested 20, replanted 20, baked 8, skipped 0, stored 6",
  );
  assert.equal(
    completionEvidence(
      { reason: "Tower complete" },
      "Build a stone watchtower",
      [farm],
      {},
    ).confirmed,
    false,
  );
  const skill = verified("skill:cut_stone", "cut 2 stone bricks from stone");
  assert.equal(
    completionEvidence(
      { reason: "Ready" },
      "Collect three raw iron",
      [skill],
      {},
    ).confirmed,
    false,
  );
});

test("a stale non-verified latest record or missing receipt does not complete", () => {
  const receipt = verified("collect", "3/3 raw_iron");
  assert.equal(
    completionEvidence({ reason: "Done" }, "Collect three raw iron", [], {}).confirmed,
    false,
  );
  assert.equal(
    completionEvidence(
      { reason: "Done" },
      "Collect three raw iron",
      [receipt, { action: "defer", result: "provider unavailable" }],
      {},
    ).confirmed,
    false,
  );
});

test("bread stock cannot complete a Russian tower-building goal", () => {
  const goal = "построить каменную башню";
  for (const choice of [
    { reason: "Bread is ready", inventory: { item: "bread", count: 3 } },
    { reason: "Stock is ready", inventory: { item: "stone", count: 3 } },
  ]) {
    assert.equal(
      completionEvidence(choice, goal, [], { bread: 3, stone: 3 }).confirmed,
      false,
      "build goal requires a verified building result, not inventory",
    );
  }
});

test("a stone-cutting report cannot complete a Russian tower-building goal", () => {
  const goal = "построить каменную башню";
  const cut = {
    action: "skill:cut_stone",
    result: "Verified completion: cut 2 stone bricks from stone",
    goal,
  };
  assert.equal(
    completionEvidence({ reason: "Stone was cut" }, goal, [cut], {}).confirmed,
    false,
  );
  assert.equal(
    completionEvidence(
      { reason: "Tower verified" },
      "Build a stone watchtower",
      [{ ...cut, goal: "Build a stone watchtower" }],
      {},
    ).confirmed,
    false,
  );
});

test("a verified building result completes a tower-building goal", () => {
  const goal = "построить каменную башню";
  const built = {
    action: "build",
    result: "Verified completion: 25/25 blocks",
    goal,
  };
  assert.equal(
    completionEvidence({ reason: "Tower complete" }, goal, [built], {}).confirmed,
    true,
  );
});

test("Russian mining command completes from structured local plan and task evidence", async () => {
  const { localPlan } = await import("../src/brain.ts");
  const goal = "добудь 3 железной руды";
  const plan = localPlan(goal)!;
  assert.equal(plan.action, "collect");
  assert.equal(plan.item, "raw_iron");
  assert.equal(plan.count, 3);
  const history = [
    {
      action: "collect",
      result: "Verified completion: 3/3 raw_iron",
      goal,
      plan,
      target: 3,
      progress: "3/3 raw_iron",
      taskStatus: "done" as const,
    },
  ];
  assert.equal(
    completionEvidence({ reason: "Iron collected" }, goal, history, { raw_iron: 3 }, {
      plan,
      task: {
        goal,
        status: "done",
        plan,
        target: 3,
        progress: "3/3 raw_iron",
      },
    }).confirmed,
    true,
  );
  assert.equal(
    completionEvidence({ reason: "Iron collected" }, goal, history, { raw_iron: 3 }).confirmed,
    true,
    "the local plan alone is sufficient to interpret the command",
  );
});

test("a verified confirmation from a previous goal cannot complete the current goal", async () => {
  const { localPlan } = await import("../src/brain.ts");
  const goal = "добудь 3 железной руды";
  const plan = localPlan(goal)!;
  assert.equal(
    completionEvidence(
      { reason: "Iron collected" },
      goal,
      [
        {
          action: "collect",
          result: "Verified completion: 3/3 raw_iron",
          goal: "добудь 2 железной руды",
          plan: { ...plan, count: 2 },
          target: 3,
          progress: "3/3 raw_iron",
          taskStatus: "done",
        },
      ],
      { raw_iron: 3 },
      { plan },
    ).confirmed,
    false,
  );
  const tower = "построить каменную башню";
  assert.equal(
    completionEvidence(
      { reason: "Tower complete" },
      tower,
      [
        {
          action: "build",
          result: "Verified completion: 25/25 blocks",
          goal: "построить деревянную хижину",
        },
      ],
      {},
    ).confirmed,
    false,
  );
});
