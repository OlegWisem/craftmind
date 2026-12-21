import { houseFixture } from "./house-fixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { loadBlueprint, compileHouse } from "../src/house.ts";
import {
  freeStock,
  planSupplies,
  supplyStep,
  type Supplies,
} from "../src/house-supplies.ts";

const p = houseFixture();
const blueprint = loadBlueprint(p.blueprint);
const layout = compileHouse(p, blueprint);

test("allocate only the first two fragments, giving finished material priority", () => {
  const stored = {
    stripped_spruce_log: 2,
    spruce_log: 67,
    dark_oak_log: 12,
    polished_diorite: 4,
    diorite: 384,
  };
  const stock = { carried: {}, stored, complete: true };
  const plan = planSupplies(layout, stock);
  assert.deepEqual(plan.reserved, {
    stripped_spruce_log: 2,
    spruce_log: 2,
    polished_diorite: 4,
  });
  assert.equal(plan.wall.ready, 4);
  assert.equal(plan.beam.ready, 4);
  assert.equal(plan.next, undefined);
  assert.equal(freeStock(stored, plan.reserved).spruce_log, 65);
  assert.equal(stored.spruce_log, 67);
  assert.throws(
    () => planSupplies(layout, { ...stock, complete: false }),
    /incomplete/,
  );
  const white = compileHouse(
    { ...p, palette: { ...p.palette, wall: "white_concrete" } },
    blueprint,
  );
  const changed = planSupplies(white, stock);
  assert.equal(changed.wall.ready, 0);
  assert.equal(changed.wall.rawNeeded, 0);
  assert.equal(changed.next, undefined);
});

test("stocktake, split withdrawals, craft, interruption, audit and restart never make a second batch", async () => {
  const stock = {
    carried: { diorite: 0, polished_diorite: 0 },
    stored: { diorite: 384, polished_diorite: 0, spruce_log: 67 },
    complete: true,
  };
  let saved: Supplies | undefined;
  let crafts = 0;
  const advance = () =>
    supplyStep(layout, saved, {
      stock: () => stock,
      save: (snapshot) => {
        saved = structuredClone(snapshot);
      },
      perform: async (action) => {
        assert.equal(saved?.pending?.kind, action.kind);
        if (action.kind === "withdraw") {
          const take = Math.min(2, action.count);
          stock.stored.diorite -= take;
          stock.carried.diorite += take;
        } else {
          assert.equal(action.kind, "craft");
          stock.carried.diorite -= 4;
          stock.carried.polished_diorite += 4;
          crafts++;
          throw Error("interrupted");
        }
      },
    });
  assert.equal(await advance(), "withdraw:diorite");
  assert.equal(await advance(), "withdraw:diorite");
  await assert.rejects(advance, /interrupted/);
  assert.equal(saved?.pending?.kind, "craft");
  stock.complete = false;
  await assert.rejects(advance, /incomplete/);
  stock.complete = true;
  stock.stored.polished_diorite = 4;
  stock.carried.polished_diorite = 0;
  assert.equal(await advance(), "reconciled");
  assert.equal(await advance(), undefined);
  assert.equal(crafts, 1);
  assert.equal(stock.stored.diorite, 380);
  assert.equal(saved?.wall.ready, 4);
  assert.equal(saved?.beam.logs, 4);
  assert.equal(saved?.pending, undefined);
});

test("a missing or inconsistent deposit cannot be claimed as a delivery", async () => {
  const stock = {
    stored: { polished_diorite: 0 },
    carried: { polished_diorite: 4 },
    complete: true,
  };
  let prior: Supplies | undefined;
  const advance = () =>
    supplyStep(layout, prior, {
      stock: () => stock,
      save: (snapshot) => {
        prior = structuredClone(snapshot);
      },
      perform: async () => {
        stock.carried.polished_diorite = 0;
      },
    });
  await assert.rejects(advance, /reconciliation/);
  assert.equal(prior?.wall.ready, 0);
  await assert.rejects(advance, /reconciliation/);
  stock.stored.polished_diorite = 4;
  assert.equal(await advance(), "reconciled");
  assert.equal(prior?.wall.ready, 4);
});
