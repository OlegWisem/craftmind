import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRecovery } from "../src/brain.ts";
import { failureCategory, failureDetail } from "../src/recovery.ts";

test("failure categories separate placement, path, storage and station blocks", () => {
  assert.equal(
    failureCategory("house-build", "Error: no legal placement for 5,14,2 (no reachable support face)"),
    "placement_blocked",
  );
  assert.equal(failureCategory("site-clear", "Error: site clearance blocked"), "site_blocked");
  assert.equal(failureCategory("house-build", "Error: scaffold inaccessible"), "scaffold_inaccessible");
  assert.equal(failureCategory("chestAccess", "Error: chest stand unreachable"), "storage_unreachable");
  assert.equal(failureCategory("store", "Error: chest transfer unconfirmed"), "storage_transfer");
  assert.equal(failureCategory("house-production", "Error: no clear station outside house"), "crafting_station");
  assert.equal(failureCategory("bake", "Error: path noPath"), "path_blocked");
  assert.equal(failureCategory("store", "Error: no progress store"), "no_progress");
  assert.equal(failureCategory("store", "Error: Unable to withdraw, Bot inventory is full."), "storage_transfer");
  assert.equal(failureCategory("mine", "Error: no mining frontier reached"), "path_blocked");
  assert.equal(failureCategory("x", "Error: unknown thing"), "failed");
});

test("failure detail stays small and removes numeric coordinates", () => {
  const detail = failureDetail("Error: no legal placement for 10,18,4 granite at -140,82,131");
  assert.ok(detail.length <= 140);
  assert.ok(!/-?\d/.test(detail));
  assert.match(detail, /no legal placement/);
});

test("recovery advice validates its strict action schema", () => {
  const value = parseRecovery(
    '```json\n{"action":"produce","reason":"нет досок","message":"взять доски со склада","proposal":"","waitSeconds":0}\n```',
  );
  assert.equal(value.action, "produce");
  assert.equal(value.waitSeconds, 0);
  assert.throws(
    () =>
      parseRecovery(
        '{"action":"teleport-cheat","reason":"x","message":"x","proposal":"","waitSeconds":0}',
      ),
    /invalid recovery/,
  );
  assert.throws(
    () =>
      parseRecovery(
        '{"action":"wait","reason":"x","message":"x","proposal":"","waitSeconds":999}',
      ),
    /invalid recovery/,
  );
  assert.throws(
    () =>
      parseRecovery(
        '{"action":"produce","reason":"x","message":"x","proposal":"","waitSeconds":10,"extra":1}',
      ),
    /invalid recovery/,
  );
});
