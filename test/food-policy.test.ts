import test from "node:test";
import assert from "node:assert/strict";
import { optionalFoodTripDue } from "../src/food-policy.ts";

test("optional food scouting yields while the player is well fed and a bakery stock exists", () => {
  assert.equal(optionalFoodTripDue(19, 0, false), false);
  assert.equal(optionalFoodTripDue(16, 0, false), false);
  assert.equal(optionalFoodTripDue(15, 0, false), true);
  assert.equal(optionalFoodTripDue(8, 1, false), false);
  assert.equal(optionalFoodTripDue(8, 0, true), false);
});
