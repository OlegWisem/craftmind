import test from "node:test";
import assert from "node:assert/strict";
import { newCabin, renovationNeeds } from "../src/rebuild.ts";

test("before demolition the full bill credits no salvage and counts door items", () => {
  const cabin = newCabin([0, 64, 0], "jungle");
  assert.deepEqual(
    renovationNeeds(cabin, "jungle", () => 0),
    {
      jungle_log: 35,
      jungle_door: 1,
      glass: 8,
      cobblestone: 160,
    },
  );
  const stock: Record<string, number> = {
    jungle_log: 34,
    jungle_planks: 2,
    jungle_door: 1,
    glass: 13,
    cobblestone: 160,
  };
  assert.deepEqual(
    renovationNeeds(cabin, "jungle", (name) => stock[name] ?? 0),
    {},
  );
});
test("posts cannot also supply planks; round incomplete recipes and doors up", () => {
  const missing = [
    "oak_log",
    "oak_planks",
    "oak_planks",
    "oak_planks",
    "oak_planks",
    "oak_planks",
    "oak_door",
  ].map((name) => ({ name }));
  assert.deepEqual(
    renovationNeeds(missing, "oak", (name) => (name === "oak_log" ? 1 : 0)),
    { oak_log: 2, oak_door: 1 },
  );
  assert.deepEqual(
    renovationNeeds(missing, "oak", () => 1),
    { oak_log: 1 },
  );
  assert.deepEqual(
    renovationNeeds([{ name: "oak_planks" }], "oak", () => 0),
    { oak_log: 1 },
  );
  assert.deepEqual(
    renovationNeeds([], "oak", () => 0),
    {},
  );
});
