import test from "node:test";
import assert from "node:assert/strict";
import {
  chestTransferDeltas,
  containerRoom,
  countChestItems,
  matchesChestItem,
  slotRoom,
} from "../src/chest-transfer.ts";

test("item identity respects item name, numeric type and variant metadata", () => {
  const stack = { name: "cobblestone", type: 4, metadata: 0, count: 2, stackSize: 64 };
  assert.equal(matchesChestItem(stack, { name: "cobblestone" }), true);
  assert.equal(matchesChestItem(stack, { name: "cobblestone", type: 4, metadata: null }), true);
  assert.equal(matchesChestItem(stack, { name: "cobblestone", type: 4, metadata: 1 }), false);
  assert.equal(matchesChestItem({ ...stack, name: "diorite" }, { name: "cobblestone" }), false);
  assert.equal(
    countChestItems(
      [
        { name: "cobblestone", type: 4, metadata: 0, count: 2 },
        { name: "cobblestone", type: 4, metadata: 0, count: 1 },
        { name: "cobblestone", type: 4, metadata: 1, count: 9 },
      ],
      { name: "cobblestone", type: 4, metadata: 0 },
    ),
    3,
  );
});

test("full inventory and full chest capacity reject retrieval room without merging variants", () => {
  const full = [{ name: "cobblestone", type: 4, metadata: 0, count: 64, stackSize: 64 }];
  assert.equal(
    slotRoom(full, { name: "cobblestone", type: 4, metadata: 0 }, 0),
    0,
  );
  assert.equal(
    slotRoom(full, { name: "cobblestone", type: 4, metadata: 0 }, 1),
    64,
  );
  assert.equal(
    slotRoom(
      [{ name: "cobblestone", type: 4, metadata: 0, count: 60, stackSize: 64 }],
      { name: "cobblestone", type: 4, metadata: 0 },
      0,
    ),
    4,
  );
  const fullChest = Array.from({ length: 27 }, () => ({
    name: "stone",
    type: 1,
    metadata: 0,
    count: 64,
    stackSize: 64,
  }));
  assert.equal(
    containerRoom(fullChest, { name: "cobblestone", type: 4, metadata: 0 }, 27),
    0,
  );
  assert.equal(
    containerRoom(fullChest.slice(0, 26), { name: "cobblestone", type: 4, metadata: 0 }, 27),
    64,
  );
  assert.equal(
    containerRoom(
      [
        { name: "cobblestone", type: 4, metadata: 0, count: 61, stackSize: 64 },
        ...fullChest.slice(0, 26),
      ],
      { name: "cobblestone", type: 4, metadata: 0 },
      27,
    ),
    3,
  );
});

test("transfer deltas are equal for matching delivery and retrieval movement only", () => {
  assert.deepEqual(
    chestTransferDeltas(
      "deliver",
      { chestBefore: 0, carriedBefore: 3 },
      { chestNow: 1, carriedNow: 2 },
    ),
    { chestDelta: 1, carriedDelta: 1, equal: true },
  );
  assert.deepEqual(
    chestTransferDeltas(
      "retrieve",
      { chestBefore: 3, carriedBefore: 0 },
      { chestNow: 1, carriedNow: 2 },
    ),
    { chestDelta: 2, carriedDelta: 2, equal: true },
  );
  assert.deepEqual(
    chestTransferDeltas(
      "retrieve",
      { chestBefore: 3, carriedBefore: 0 },
      { chestNow: 1, carriedNow: 1 },
    ),
    { chestDelta: 2, carriedDelta: 1, equal: false },
  );
});
