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
