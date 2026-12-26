import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluatePostReplyProgress,
  foodOutcome,
  parseFoodConsumedLine,
  replyBaseline,
  resumeOutcome,
  strictHomeOutcome,
  windowOutcome,
} from "./natural-survival-evidence.ts";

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
      { action: "collect", result: "Verified completion: 3/3 raw_iron" },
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
  assert.equal(
    windowOutcome({ ...base, connectedMs: 3_600_000, healthFinal: 0 }, 3600).ok,
    false,
  );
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
