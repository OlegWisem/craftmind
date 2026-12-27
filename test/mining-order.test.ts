import test from "node:test";
import assert from "node:assert/strict";
import {
  miningOrder,
  observeOrder,
  orderFailure,
  shortIronOreDetour,
} from "../src/mining-order.ts";
import { localPlan } from "../src/brain.ts";
import type { Job } from "../src/store.ts";
import { Life } from "../src/life.ts";

const job = (goal: string): Job => ({
  id: 1,
  goal,
  plan: localPlan(goal),
  status: "queued",
  failures: 0,
});

test("only the oldest unfinished task can own a mining expedition", () => {
  const first = job("домой"),
    second = job("добудь 3 алмаза");
  assert.equal(miningOrder([first, second]), undefined);
  first.status = "done";
  assert.equal(miningOrder([first, second])?.item, "diamond");
});

test("a short iron order stops detouring for coal once it has enough fuel", () => {
  assert.equal(shortIronOreDetour("coal_ore", 3), true);
  assert.equal(shortIronOreDetour("deepslate_coal_ore", 4), false);
  assert.equal(shortIronOreDetour("iron_ore", 18), true);
  assert.equal(shortIronOreDetour("deepslate_iron_ore", 18), true);
  assert.equal(shortIronOreDetour("gold_ore", 0), false);
  assert.equal(shortIronOreDetour("diamond_ore", 0), false);
});

test("a resumed order verifies additional stock and persists its original baseline", () => {
  const order = miningOrder([job("добудь 2 железной руды")])!;
  let saved = "";
  const save = () => {
    saved = JSON.stringify(order.job);
  };
  assert.equal(observeOrder(order, 3, save), false);
  const resumed = miningOrder([JSON.parse(saved)])!;
  assert.equal(
    observeOrder(resumed, 4, () => {}),
    false,
  );
  assert.equal(resumed.job.target, 5);
  assert.equal(
    observeOrder(resumed, 5, () => {}),
    true,
  );
  assert.equal(resumed.job.status, "done");
});

test("order failures are bounded across slices and progress releases the retry budget", () => {
  const order = miningOrder([job("добудь 12 булыжников")])!;
  const save = () => {};
  observeOrder(order, 0, save);
  for (let n = 0; n < 3; n++) assert.equal(orderFailure(order, save), false);
  observeOrder(order, 2, save);
  assert.equal(order.job.failures, 0);
  for (let n = 0; n < 4; n++) orderFailure(order, save);
  assert.equal(order.job.status, "blocked");
  assert.equal(miningOrder([order.job]), undefined);
});

test("renovation batches stone until the missing amount is actually present", () => {
  const life = new Life();
  life.reserveStone(4, 156);
  assert.equal(life.needsStone(5), true);
  assert.equal(life.needsStone(159), true);
  assert.equal(life.needsStone(160), false);
  assert.equal(life.needsStone(0), false);
});
