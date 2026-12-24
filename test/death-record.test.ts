import assert from "node:assert/strict";
import test from "node:test";
import {
  DEATH_MAX_TRIES,
  DEATH_WINDOW_MS,
  settleDeath,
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
