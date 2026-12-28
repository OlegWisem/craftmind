import test from "node:test";
import assert from "node:assert/strict";
import {
  backAtHome,
  evaluatePostReplyProgress,
  foodOutcome,
  initialSiteOutcome,
  ironOrderCompleted,
  ironStockChange,
  parseFoodConsumedLine,
  replyBaseline,
  resumeOutcome,
  strictHomeOutcome,
  windowOutcome,
} from "./natural-survival-evidence.ts";
import { localPlan } from "../src/brain.ts";

test("wheat-to-bread conversion is not a confirmed meal", () => {
  assert.equal(
    parseFoodConsumedLine('FOOD_CONSUMED {"item":"bread","foodBefore":20,"foodAfter":20,"countBefore":2,"countAfter":1,"confirmedBy":"stack"}'),
    undefined,
    "stack shrinkage without hunger gain is not meal evidence",
  );
  assert.equal(
    parseFoodConsumedLine("BAKED bread wheat 3->1"),
    undefined,
  );
  assert.deepEqual(
    parseFoodConsumedLine(
      'FOOD_CONSUMED {"item":"bread","foodBefore":14,"foodAfter":19,"countBefore":2,"countAfter":1}',
    ),
    {
      item: "bread",
      count: 1,
      foodBefore: 14,
      foodAfter: 19,
      countBefore: 2,
      countAfter: 1,
    },
  );
  const converted = foodOutcome({
    harvestObserved: true,
    replantObserved: true,
    bakeObserved: true,
    // Simulate an old inventory-total drop from 3 wheat -> 1 bread. It is not
    // backed by a confirmed FOOD_CONSUMED diagnostic and must be rejected.
    consumedItems: { total: 2 },
    consumedEvents: [],
    surplus: { breadCarried: 1 },
    reserveThroughTrip: { minDuringTrip: 1 },
  });
  assert.equal(converted.ok, false);
  assert.ok(converted.blockers.includes("consumed"));
  const eaten = foodOutcome({
    harvestObserved: true,
    replantObserved: true,
    bakeObserved: true,
    consumedItems: { total: 1, bread: 1 },
    consumedEvents: [
      {
        item: "bread",
        foodBefore: 14,
        foodAfter: 19,
        countBefore: 2,
        countAfter: 1,
      },
    ],
    surplus: { breadStored: 6 },
    reserveThroughTrip: { minDuringTrip: 8 },
  });
  assert.equal(eaten.ok, true);
  assert.equal(eaten.consumedMeals, 1);
});

test("unrelated inventory changes after chat are not task progress", () => {
  const initial = {
    goal: "homestead",
    task: {
      id: 9,
      target: 3,
      progress: "1/3 raw_iron",
      plan: { action: "collect" },
    },
    work: {
      action: "farm",
      startedAt: 10,
      lastProgressAt: 100,
    },
    history: [],
    inventory: { raw_iron: 1 },
    stored: {},
  };
  const baseline = replyBaseline(initial, "");
  const inventoryOnly = evaluatePostReplyProgress(baseline, {
    ...initial,
    inventory: { raw_iron: 2, bread: 5 },
    stored: { bread: 4 },
  });
  assert.equal(inventoryOnly.sameIdentity, true);
  assert.equal(inventoryOnly.newResult, false);
  assert.equal(
    resumeOutcome({
      chatMessageSent: true,
      replies: 1,
      sameTaskOrWorkAfterChat: true,
      progressAfterChat: false,
      newResultAfterReply: false,
    }).ok,
    false,
  );
  const advanced = evaluatePostReplyProgress(baseline, {
    ...initial,
    task: { ...initial.task, progress: "2/3 raw_iron" },
  });
  assert.equal(advanced.newResult, true);
  assert.match(advanced.detail, /1\/3 raw_iron -> 2\/3 raw_iron/);
  const completed = evaluatePostReplyProgress(baseline, {
    goal: "homestead",
    history: [
      {
        action: "collect",
        result: "Verified completion: 3/3 raw_iron",
        operationId: "task:9",
        taskId: 9,
      },
    ],
  });
  assert.equal(completed.sameIdentity, true);
  assert.equal(completed.newResult, true);
  const farmProgress = evaluatePostReplyProgress(
    replyBaseline(initial, ""),
    {
      ...initial,
      work: { ...initial.work, lastProgressAt: 200 },
    },
  );
  assert.equal(farmProgress.newResult, true);
  const emptyFarmResult = evaluatePostReplyProgress(baseline, {
    ...initial,
    history: [
      { action: "farm", result: "Verified completion: Harvested 0, replanted 0, baked 0" },
    ],
  });
  assert.equal(emptyFarmResult.newResult, false);
  assert.equal(
    resumeOutcome({
      chatMessageSent: true,
      replies: 1,
      sameTaskOrWorkAfterChat: true,
      progressAfterChat: true,
      newResultAfterReply: true,
    }).ok,
    true,
  );
  assert.equal(
    resumeOutcome({
      chatMessageSent: true,
      replies: 2,
      sameTaskOrWorkAfterChat: true,
      progressAfterChat: true,
      newResultAfterReply: true,
    }).ok,
    false,
  );
});


test("a new farm pass with the same action name is not continuation of the old pass", () => {
  const captured = replyBaseline(
    {
      goal: "homestead",
      work: { action: "farm", startedAt: 1, lastProgressAt: 1 },
      history: [],
    },
    "",
  );
  const unnamed = evaluatePostReplyProgress(captured, {
    goal: "homestead",
    work: { action: "farm", startedAt: 2, lastProgressAt: 2 },
    history: [
      {
        action: "farm",
        result: "Verified completion: Harvested 1, replanted 1, baked 0",
      },
    ],
  });
  assert.equal(unnamed.sameIdentity, false);
  assert.equal(unnamed.newResult, false);
  const otherPassReceipt = evaluatePostReplyProgress(captured, {
    goal: "homestead",
    work: { action: "farm", startedAt: 2, lastProgressAt: 2 },
    history: [
      {
        action: "farm",
        result: "Verified completion: Harvested 1, replanted 1, baked 0",
        operationId: "work:farm:2",
      },
    ],
  });
  assert.equal(otherPassReceipt.sameIdentity, false);
  assert.equal(otherPassReceipt.newResult, false);
  const durableReceipt = evaluatePostReplyProgress(captured, {
    goal: "homestead",
    work: { action: "farm", startedAt: 2, lastProgressAt: 2 },
    history: [
      {
        action: "farm",
        result: "Verified completion: Harvested 1, replanted 1, baked 0",
        operationId: "work:farm:1",
      },
    ],
  });
  assert.equal(durableReceipt.sameIdentity, true);
  assert.equal(durableReceipt.newResult, true);
});

test("the survival window needs 3600 actual connected seconds in one process/connection", () => {
  const base = {
    connectedMs: 3_600_000,
    sameRunnerProcess: true,
    sameConnection: true,
    healthFinal: 20,
  };
  assert.equal(windowOutcome(base, 3600).ok, true);
  assert.deepEqual(windowOutcome({ ...base, connectedMs: 3_599_000 }, 3600).blockers, [
    "connected-window",
  ]);
  assert.equal(
    windowOutcome({ ...base, connectedMs: 3_600_000, sameRunnerProcess: false }, 3600).ok,
    false,
  );
  assert.equal(
    windowOutcome({ ...base, connectedMs: 3_600_000, sameConnection: false }, 3600).ok,
    false,
  );
  assert.equal(windowOutcome({ ...base, sameConnection: undefined }, 3600).ok, false);
  assert.equal(windowOutcome({ ...base, connectedMs: Infinity }, 3600).ok, false);
  assert.equal(windowOutcome({ ...base, warpReasons: ["HOME_TELEPORT"] }, 3600).ok, false);
  assert.equal(
    windowOutcome({ ...base, connectedMs: 3_600_000, healthFinal: 0 }, 3600).ok,
    false,
  );
});

test("second-seed survey needs a matching route, claim and observed arrival", () => {
  const site = { base: [2, 70, 5], marker: [3, 70, 6], wood: "spruce" };
  const home = { claimed: true, dimension: "overworld", site };
  const survey = { chosen: { ...site, reachable: true } };
  assert.equal(initialSiteOutcome(home, survey, [4, 70, 7]).ok, true);
  assert.deepEqual(initialSiteOutcome(home, survey, [4, 30, 7]).blockers, ["arrived"]);
  assert.deepEqual(initialSiteOutcome({ ...home, claimed: false }, survey, [4, 70, 7]).blockers, ["claim"]);
  assert.deepEqual(initialSiteOutcome(home, { chosen: { ...survey.chosen, reachable: false } }, [4, 70, 7]).blockers, ["survey-route"]);
  assert.deepEqual(initialSiteOutcome(home, { chosen: { ...survey.chosen, marker: [5, 70, 6] } }, [4, 70, 7]).blockers, ["survey-site"]);
});

test("iron acceptance requires the quantified goal receipt and avoids double-counting moved iron", () => {
  const goal = "Mine three raw iron";
  const plan = localPlan("добудь 3 железной руды");
  assert.equal(plan?.item, "raw_iron");
  const entry = {
    action: "collect",
    result: "Verified completion: 4/4 raw_iron",
    goal,
    plan,
    taskStatus: "done" as const,
    progress: "4/4 raw_iron",
    target: 4,
  };
  assert.equal(ironOrderCompleted(entry, goal, 4), true);
  assert.equal(ironOrderCompleted(entry, "Other goal", 4), false);
  assert.equal(ironOrderCompleted(entry, goal, 3), false);
  assert.equal(ironOrderCompleted({ ...entry, progress: "2/4 raw_iron" }, goal, 4), false);
  assert.equal(ironOrderCompleted({ ...entry, progress: "4/4 diamond" }, goal, 4), false);

  const baseline = { raw: 1, ingot: 0, storedRaw: 2, storedIngot: 0 };
  const storedOrConverted = { raw: 0, ingot: 1, storedRaw: 0, storedIngot: 2 };
  assert.equal(ironStockChange(baseline, storedOrConverted).totalEquivalent, 0);
  const earned = { ...storedOrConverted, storedIngot: 5 };
  assert.equal(ironStockChange(baseline, earned).totalEquivalent, 3);
  assert.equal(backAtHome([0, 24, 0], [0, 70, 0]), false);
  assert.equal(backAtHome([0, 63, 0], [0, 70, 0]), false);
  assert.equal(backAtHome([0, 70, 25], [0, 70, 0]), false);
  assert.equal(backAtHome([2, 71, 3], [0, 70, 0]), true);
});

test("strict home evidence requires verified static home and binding without a survival respawn probe", () => {
  const strict = {
    survey: { ok: true },
    claim: { ok: true },
    permanent: { ok: true },
    door: { ok: true },
    bed: { ok: true },
    scaffold: { ok: true },
    respawn: {
      flag: true,
      ack: true,
      bedVerified: true,
      blockers: ["respawn-probe-pending"],
    },
    blockers: ["respawn-probe-pending"],
  };
  const home = {
    worldVerified: true,
    jobDone: true,
    surveyMatchesSite: true,
    respawn: true,
    respawnAck: true,
    bedRecorded: true,
    strict,
    gameplayConsoleCommands: [],
  };
  assert.equal(strictHomeOutcome(home).ok, true);
  assert.equal(strictHomeOutcome({ ...home, respawnAck: false }).ok, false);
  assert.equal(
    strictHomeOutcome({
      ...home,
      strict: { ...strict, respawn: { ...strict.respawn, ack: false } },
    }).ok,
    false,
  );
  assert.equal(
    strictHomeOutcome({ ...home, strict: { ...strict, bed: { ok: false } } }).ok,
    false,
  );
  assert.equal(
    strictHomeOutcome({ ...home, gameplayConsoleCommands: ["tp LabSurvival 0 80 0"] }).ok,
    false,
  );
});
