import assert from "node:assert/strict";
import test from "node:test";
import {
  DEATH_MAX_TRIES,
  DEATH_WINDOW_MS,
  accountRecovery,
  deathAccounting,
  deathExpired,
  inventorySnapshot,
  recordRecovered,
  settleDeath,
  snapshotInventory,
  type Death,
} from "../src/death-record.ts";

const death = (at = 1000, tries?: number): Death => ({
  at,
  position: [1, 2, 3],
  ...(tries === undefined ? {} : { tries }),
});

test("a successful or unnecessary recovery clears the death record", () => {
  const d = death();
  for (const outcome of ["recovered", "skipped"] as const)
    assert.deepEqual(settleDeath(d, d, outcome, 2000), {
      keep: undefined,
      retry: false,
    });
  assert.deepEqual(settleDeath(undefined, undefined, "skipped", 2000), {
    keep: undefined,
    retry: false,
  });
});

test("an unsafe or failed attempt keeps the record and counts the try", () => {
  const d = death();
  for (const outcome of ["unsafe", "failed"] as const) {
    const first = settleDeath(d, d, outcome, 2000);
    assert.equal(first.retry, true);
    assert.equal(first.keep?.tries, 1);
    assert.deepEqual(first.keep?.position, d.position);
    assert.equal(first.keep?.at, d.at);
    assert.equal(first.keep?.retryAt, 12000);
    assert.equal(settleDeath(first.keep, first.keep, outcome, 12000).keep?.retryAt, 32000);
  }
});

test("retries stop after the limit or when the window has passed", () => {
  const last = death(1000, DEATH_MAX_TRIES - 1);
  assert.deepEqual(settleDeath(last, last, "unsafe", 2000), {
    keep: undefined,
    retry: false,
  });
  const old = death(1000, 0);
  assert.deepEqual(settleDeath(old, old, "failed", 1000 + DEATH_WINDOW_MS), {
    keep: undefined,
    retry: false,
  });
});

test("a death during recovery is never overwritten by the old attempt", () => {
  const earlier = death(1000);
  const newer = death(5000);
  for (const outcome of ["recovered", "skipped", "unsafe", "failed"] as const)
    assert.deepEqual(settleDeath(earlier, newer, outcome, 6000), {
      keep: newer,
      retry: true,
    });
});

test("carried inventory snapshot is compact, sorted and merged", () => {
  const snapshot = inventorySnapshot([
    { name: "iron_ingot", count: 12 },
    { name: "bread", count: 4 },
    { name: "iron_ingot", count: 3 },
    { name: "dirt", count: 0 },
    { name: "", count: 5 },
    { name: "torch", count: 1.9 },
  ]);
  assert.deepEqual(snapshot, [
    { name: "bread", count: 4 },
    { name: "iron_ingot", count: 15 },
    { name: "torch", count: 1 },
  ]);
  assert.deepEqual(snapshotInventory([{ name: "apple", count: 2 }]), [
    { name: "apple", count: 2 },
  ]);
  assert.deepEqual(inventorySnapshot([]), []);
});

test("partial recovery separates recovered and missing quantities exactly", () => {
  const snapshot = inventorySnapshot([
    { name: "iron_ingot", count: 10 },
    { name: "bread", count: 4 },
    { name: "diamond", count: 2 },
  ]);
  // Extras picked up must not hide missing carried items.
  const recovered = inventorySnapshot([
    { name: "iron_ingot", count: 4 },
    { name: "bread", count: 4 },
    { name: "stone", count: 9 },
  ]);
  const accounting = accountRecovery(snapshot, recovered);
  assert.deepEqual(accounting.recovered, [
    { name: "bread", count: 4 },
    { name: "iron_ingot", count: 4 },
  ]);
  assert.deepEqual(accounting.missing, [
    { name: "diamond", count: 2 },
    { name: "iron_ingot", count: 6 },
  ]);
  assert.deepEqual(accounting.expired, []);
  assert.deepEqual(accounting.totals, {
    carried: 16,
    recovered: 8,
    missing: 8,
    expired: 0,
  });
  assert.equal(accounting.complete, false);
  assert.equal(accounting.resolved, false);

  // Over-reporting the same item is capped to the snapshot quantity.
  const capped = accountRecovery(snapshot, [
    { name: "iron_ingot", count: 99 },
    { name: "bread", count: 4 },
    { name: "diamond", count: 2 },
  ]);
  assert.equal(capped.complete, true);
  assert.equal(capped.totals.recovered, 16);
  assert.deepEqual(capped.missing, []);
});

test("recovery record updates persist through retry and restart", () => {
  const started: Death = {
    ...death(1000),
    inventory: inventorySnapshot([
      { name: "iron_ingot", count: 10 },
      { name: "bread", count: 4 },
      { name: "diamond", count: 2 },
    ]),
  };
  const partial = recordRecovered(started, [
    { name: "iron_ingot", count: 4 },
    { name: "bread", count: 4 },
    { name: "stone", count: 9 },
  ]);
  assert.deepEqual(partial.recovered, [
    { name: "bread", count: 4 },
    { name: "iron_ingot", count: 4 },
  ]);
  assert.deepEqual(deathAccounting(partial), {
    recovered: [
      { name: "bread", count: 4 },
      { name: "iron_ingot", count: 4 },
    ],
    missing: [
      { name: "diamond", count: 2 },
      { name: "iron_ingot", count: 6 },
    ],
    expired: [],
    totals: { carried: 16, recovered: 8, missing: 8, expired: 0 },
    complete: false,
    resolved: false,
  });

  // A failed attempt keeps the snapshot and verified partial recovery.
  const settled = settleDeath(partial, partial, "failed", 2000);
  assert.equal(settled.retry, true);
  assert.deepEqual(settled.keep?.inventory, started.inventory);
  assert.deepEqual(settled.keep?.recovered, partial.recovered);
  assert.equal(settled.keep?.tries, 1);
  assert.equal(settled.keep?.retryAt, 12000);

  // Simulate a process restart by persisting through JSON.
  const restored = JSON.parse(JSON.stringify(settled.keep)) as Death;
  assert.deepEqual(restored, settled.keep);
  assert.equal(deathExpired(restored, 12000), false);

  const retry = recordRecovered(restored, [
    { name: "iron_ingot", count: 6 },
    { name: "diamond", count: 2 },
  ]);
  const complete = deathAccounting(retry);
  assert.equal(complete.complete, true);
  assert.equal(complete.resolved, true);
  assert.deepEqual(complete.missing, []);
  assert.deepEqual(complete.recovered, [
    { name: "bread", count: 4 },
    { name: "diamond", count: 2 },
    { name: "iron_ingot", count: 10 },
  ]);
});

test("expiration reports unrecovered carried items as expired across retries", () => {
  const started: Death = {
    ...death(1000),
    inventory: inventorySnapshot([
      { name: "iron_ingot", count: 10 },
      { name: "bread", count: 4 },
    ]),
  };
  const partial = recordRecovered(started, [{ name: "bread", count: 4 }]);
  const old = { ...partial, at: 1000 };
  assert.equal(deathExpired(old, 1000 + DEATH_WINDOW_MS), true);

  const last = { ...partial, tries: DEATH_MAX_TRIES - 1 };
  assert.equal(deathExpired(last, 2000), false);
  assert.deepEqual(settleDeath(last, last, "unsafe", 2000), {
    keep: undefined,
    retry: false,
  });
  const expired = deathAccounting(old, true);
  assert.deepEqual(expired.expired, [{ name: "iron_ingot", count: 10 }]);
  assert.deepEqual(expired.missing, []);
  assert.deepEqual(expired.totals, {
    carried: 14,
    recovered: 4,
    missing: 0,
    expired: 10,
  });
  assert.equal(expired.complete, false);
  assert.equal(expired.resolved, true);
  assert.deepEqual(accountRecovery([], []), {
    recovered: [],
    missing: [],
    expired: [],
    totals: { carried: 0, recovered: 0, missing: 0, expired: 0 },
    complete: true,
    resolved: true,
  });
});
