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

test("a verified building plan completes a matching tower-building goal", () => {
  const goal = "построить каменную башню";
  const built = {
    action: "build",
    result: "Verified completion: 25/25 blocks",
    goal,
    plan: {
      action: "build",
      item: "none",
      count: 1,
      wood: "oak",
      width: 5,
      length: 5,
      roof: "stone",
      site: 0,
      radius: 28,
      reason: "построить каменную башню",
      proposal: "",
      message: "",
    },
  };
  assert.equal(
    completionEvidence({ reason: "Tower complete" }, goal, [built], {}).confirmed,
    true,
  );
});

test("compound item orders stay open until every requested outcome is proven", () => {
  const goal = "Gather 32 oak logs and make a chest";
  const choice = {
    reason: "Logs are ready",
    inventory: { item: "oak_log", count: 32 },
  };
  assert.equal(
    completionEvidence(choice, goal, [], { oak_log: 32, chest: 0 }).confirmed,
    false,
  );
  assert.match(
    completionEvidence(choice, goal, [], { oak_log: 32, chest: 0 }).detail,
    /missing.*chest/i,
  );
  assert.equal(
    completionEvidence(choice, goal, [], { oak_log: 32, chest: 1 }).confirmed,
    true,
  );
  const received = [
    {
      action: "collect",
      result: "Verified completion: 32/32 oak_log",
      goal,
      plan: {
        action: "collect",
        item: "oak_log",
        count: 32,
        wood: "oak",
        width: 5,
        length: 5,
        roof: "flat",
        site: 0,
        radius: 32,
        reason: "Gather logs",
        proposal: "",
        message: "",
      },
      progress: "32/32 oak_log",
      taskStatus: "done" as const,
    },
  ];
  assert.equal(
    completionEvidence({ reason: "Logs done" }, goal, received, { oak_log: 32 }).confirmed,
    false,
    "a collect receipt is not proof that the chest was made",
  );
  const crafted = {
    action: "craft",
    result: "Verified completion: 1/1 chest",
    goal,
    plan: {
      action: "craft",
      item: "chest",
      count: 1,
      wood: "oak",
      width: 5,
      length: 5,
      roof: "flat",
      site: 0,
      radius: 32,
      reason: "Make a chest",
      proposal: "",
      message: "",
    },
    progress: "1/1 chest",
    taskStatus: "done" as const,
  };
  assert.equal(
    completionEvidence({ reason: "Both done" }, goal, [...received, crafted], {
      oak_log: 32,
      chest: 1,
    }).confirmed,
    true,
  );
  const russian = "Собери 32 дубовых бревна и сделай сундук";
  assert.equal(
    completionEvidence(
      { reason: "Собрано", inventory: { item: "oak_log", count: 32 } },
      russian,
      [],
      { oak_log: 32 },
    ).confirmed,
    false,
  );
  assert.equal(
    completionEvidence(
      { reason: "Собрано", inventory: { item: "oak_log", count: 32 } },
      russian,
      [],
      { oak_log: 32, chest: 1 },
    ).confirmed,
    true,
  );
});

test("a survey receipt needs the requested discovery", () => {
  const goal = "Explore a cave";
  const forest = {
    action: "survey",
    result: "Verified completion: Explored nearby forest",
    goal,
  };
  assert.equal(
    completionEvidence({ reason: "Survey done" }, goal, [forest], {}).confirmed,
    false,
  );
  const cave = {
    action: "survey",
    result: "Verified completion: Explored the northern cave",
    goal,
  };
  assert.equal(
    completionEvidence({ reason: "Cave found" }, goal, [cave], {}).confirmed,
    true,
  );
  assert.equal(
    completionEvidence(
      { reason: "Forest located" },
      "Explore a nearby forest",
      [{ ...forest, goal: "Explore a nearby forest" }],
      {},
    ).confirmed,
    true,
  );
  assert.equal(
    completionEvidence(
      { reason: "Cave surveyed" },
      "Explore a cave",
      [
        {
          action: "survey",
          result: "Verified completion: Survey complete",
          goal,
          subject: "cave",
        },
      ],
      {},
    ).confirmed,
    true,
  );
});

test("a finished hut or generic block count cannot close a watchtower order", () => {
  const goal = "Build a stone watchtower";
  const generic = {
    action: "build",
    result: "Verified completion: 143/143 blocks",
    goal,
  };
  assert.equal(
    completionEvidence({ reason: "Built" }, goal, [generic], {}).confirmed,
    false,
  );
  const hut = {
    action: "build",
    result: "Verified completion: House blocks and scaffold removal verified",
    goal,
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
    project: { id: "starter-cabin", name: "Starter cabin", kind: "starter" },
  };
  assert.equal(
    completionEvidence({ reason: "Hut complete" }, goal, [hut], {}).confirmed,
    false,
  );
  const tower = {
    ...hut,
    result: "Verified completion: House verified",
    plan: { ...hut.plan, reason: "Build a stone watchtower", width: 7, length: 7 },
    project: { id: "watchtower", name: "Stone watchtower", kind: "configured" },
  };
  assert.equal(
    completionEvidence({ reason: "Tower complete" }, goal, [tower], {}).confirmed,
    true,
  );
});

test("a durable structured receipt survives trailing provider failure notes", () => {
  const goal = "добудь 3 железной руды";
  const iron = {
    action: "collect",
    result: "Verified completion: 3/3 raw_iron",
    goal,
    plan: {
      action: "collect",
      item: "raw_iron",
      count: 3,
      wood: "oak",
      width: 5,
      length: 5,
      roof: "flat",
      site: 0,
      radius: 32,
      reason: "добудь 3 железной руды",
      proposal: "",
      message: "",
    },
    target: 3,
    progress: "3/3 raw_iron",
    taskStatus: "done" as const,
    operationId: "task:7",
    taskId: 7,
  };
  assert.equal(
    completionEvidence(
      { reason: "Recovered completion review" },
      goal,
      [iron, { action: "failure", result: "provider unavailable", goal }],
      { raw_iron: 3 },
    ).confirmed,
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
