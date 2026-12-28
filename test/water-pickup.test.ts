import test from "node:test";
import assert from "node:assert/strict";
import { Vec3 } from "vec3";
import {
  collectWaterDrops,
  dryPickupStands,
  planWaterPickup,
  withinPickupReach,
  type WaterPickupOptions,
  type WaterPickupSkillsLike,
} from "../src/water-pickup.ts";

type WorldMap = Map<string, string>;
const k = (p: Vec3) => `${p.x},${p.y},${p.z}`;
function makeRead(blocks: WorldMap) {
  return (p: Vec3) => blocks.get(k(p)) ?? "air";
}
function put(blocks: WorldMap, p: Vec3, name: string) {
  blocks.set(k(p), name);
}
function ground(
  blocks: WorldMap,
  x0: number,
  x1: number,
  y: number,
  z0 = -2,
  z1 = 2,
  name = "stone",
) {
  for (let x = x0; x <= x1; x++)
    for (let z = z0; z <= z1; z++) put(blocks, new Vec3(x, y, z), name);
}
function waterColumn(
  blocks: WorldMap,
  x: number,
  z: number,
  y0: number,
  y1: number,
  name = "water",
) {
  for (let y = y0; y <= y1; y++) put(blocks, new Vec3(x, y, z), name);
}

function basicWorld() {
  const blocks: WorldMap = new Map();
  ground(blocks, -3, 7, 63);
  return blocks;
}

function shallowWorld() {
  const blocks: WorldMap = new Map();
  ground(blocks, -3, 2, 63);
  ground(blocks, 3, 4, 63);
  waterColumn(blocks, 3, 0, 64, 64);
  waterColumn(blocks, 4, 0, 64, 64);
  waterColumn(blocks, 3, -2, 64, 64);
  waterColumn(blocks, 3, -1, 64, 64);
  waterColumn(blocks, 3, 1, 64, 64);
  waterColumn(blocks, 3, 2, 64, 64);
  waterColumn(blocks, 4, -2, 64, 64);
  waterColumn(blocks, 4, -1, 64, 64);
  waterColumn(blocks, 4, 1, 64, 64);
  waterColumn(blocks, 4, 2, 64, 64);
  return blocks;
}

function deepWaterWorld() {
  const blocks: WorldMap = new Map();
  // Dry stand shelf at x <= 2, floor y=63. Deep water x >= 3 down to floor 60.
  for (let x = -2; x <= 2; x++)
    for (let z = -2; z <= 2; z++) put(blocks, new Vec3(x, 63, z), "stone");
  for (let x = 3; x <= 7; x++)
    for (let z = -2; z <= 2; z++) {
      put(blocks, new Vec3(x, 60, z), "stone");
      waterColumn(blocks, x, z, 61, 63);
    }
  return blocks;
}

function bridgeWorld() {
  const blocks: WorldMap = new Map();
  for (let x = -2; x <= 2; x++)
    for (let z = -2; z <= 2; z++) put(blocks, new Vec3(x, 63, z), "stone");
  for (let x = 3; x <= 6; x++)
    for (let z = -2; z <= 2; z++) {
      put(blocks, new Vec3(x, 62, z), "stone");
      waterColumn(blocks, x, z, 63, 64);
    }
  return blocks;
}

function fakeEntity(
  position: Vec3,
  item = "raw_iron",
  id = 1,
  count = 1,
): {
  id: number;
  name: string;
  isValid: boolean;
  position: Vec3;
  getDroppedItem: () => { name: string; count: number };
} {
  return {
    id,
    name: "item",
    isValid: true,
    position,
    getDroppedItem: () => ({ name: item, count }),
  };
}

function fakeBot(
  blocks: WorldMap,
  inventoryItems: Array<{ name: string; count: number; stackSize?: number }>,
  drop: ReturnType<typeof fakeEntity>,
  options: {
    start?: Vec3;
    onMove?: (point: Vec3) => void;
    emptySlots?: number;
  } = {},
): WaterPickupSkillsLike & { moved: Vec3[]; bot: any } {
  const moved: Vec3[] = [];
  const items = inventoryItems;
  const bot: any = {
    entity: {
      position: options.start ?? new Vec3(0.5, 64, 0.5),
      onGround: true,
    },
    health: 20,
    food: 20,
    oxygenLevel: 20,
    entities: { [drop.id]: drop },
    inventory: {
      items: () => items,
      emptySlotCount: () => options.emptySlots ?? 10,
    },
    blockAt: (p: Vec3) => ({ name: blocks.get(k(p)) ?? "air" }),
    clearControlStates() {},
    deactivateItem() {},
  };
  return {
    b: bot,
    moved,
    bot,
    read: makeRead(blocks),
    check() {},
  };
}

test("dry shore planning chooses a reachable stand inside pickup reach", () => {
  const blocks = basicWorld();
  const drop = new Vec3(2.4, 64.2, 0.5);
  const plan = planWaterPickup({
    drop,
    position: new Vec3(0.5, 64, 0.5),
    read: makeRead(blocks),
  });
  assert.equal(plan.strategy, "dry-shore");
  assert.equal(plan.waterCells, 0);
  assert.ok(plan.route.length > 0);
  assert.ok(withinPickupReach(plan.route.at(-1)!, drop));
  assert.ok(plan.assessment.hasDryExit);
  const forbidden = planWaterPickup({
    drop,
    position: new Vec3(0.5, 64, 0.5),
    read: makeRead(blocks),
    allowed: (p) => p.x < 2,
  });
  assert.equal(forbidden.strategy, "blocked");
  assert.match(forbidden.reasons.join(","), /outside_authorized_bounds/);
  assert.deepEqual(
    dryPickupStands(drop, makeRead(blocks), () => true, new Vec3(0.5, 64, 0.5))
      .length > 0,
    true,
  );
});

test("shallow wading keeps a dry exit; deep water uses bounded swim with exit", () => {
  const shallow = shallowWorld();
  const shallowPlan = planWaterPickup({
    drop: new Vec3(4.4, 64.3, 0.5),
    position: new Vec3(0.5, 64, 0.5),
    read: makeRead(shallow),
  });
  assert.equal(shallowPlan.strategy, "wade");
  assert.ok(shallowPlan.maxDepth <= 1);
  assert.ok(shallowPlan.waterCells > 0);
  assert.ok(shallowPlan.exitRoute.length >= 2);
  const shallowExit = shallowPlan.exitRoute.at(-1)!;
  assert.equal(makeRead(shallow)(shallowExit.offset(0, -1, 0)), "stone");

  const deep = deepWaterWorld();
  const deepPlan = planWaterPickup({
    drop: new Vec3(4.4, 61.3, 0.5),
    position: new Vec3(0.5, 64, 0.5),
    read: makeRead(deep),
  });
  assert.equal(deepPlan.strategy, "swim");
  assert.ok(deepPlan.maxDepth >= 2);
  assert.ok(deepPlan.assessment.hasDryExit);
  assert.ok(deepPlan.exitRoute.length > 0);
  const exitStand = deepPlan.exitRoute.at(-1)!;
  assert.equal(makeRead(deep)(exitStand.offset(0, -1, 0)), "stone");
  assert.equal(makeRead(deep)(exitStand), "air");
});

test("flowing water is rejected, boats are preferred when available, and breath limits swimming", () => {
  const current = shallowWorld();
  for (let z = -2; z <= 2; z++) {
    waterColumn(current, 3, z, 64, 64, "flowing_water");
    waterColumn(current, 4, z, 64, 64, "flowing_water");
  }
  const blocked = planWaterPickup({
    drop: new Vec3(4.4, 64.3, 0.5),
    position: new Vec3(0.5, 64, 0.5),
    read: makeRead(current),
  });
  assert.notEqual(blocked.strategy, "wade");
  assert.notEqual(blocked.strategy, "dry-shore");

  const deep = deepWaterWorld();
  const boat = planWaterPickup({
    drop: new Vec3(4.4, 61.3, 0.5),
    position: new Vec3(0.5, 64, 0.5),
    read: makeRead(deep),
    inventory: { oak_boat: 1 },
    boatAvailable: true,
  });
  assert.equal(boat.strategy, "boat");
  const noBreath = planWaterPickup({
    drop: new Vec3(4.4, 61.3, 0.5),
    position: new Vec3(0.5, 64, 0.5),
    read: makeRead(deep),
    breath: 2,
    allowBridge: false,
  });
  assert.notEqual(noBreath.strategy, "swim");
  assert.match(noBreath.reasons.join(","), /breath/);
});

test("bridge planning requires permitted cells, owned blocks and bounded length", () => {
  const blocks = bridgeWorld();
  const drop = new Vec3(4.4, 63.4, 0.5);
  const base = {
    drop,
    position: new Vec3(0.5, 64, 0.5),
    read: makeRead(blocks),
    allowSwim: false,
    inventory: { cobblestone: 8 },
    canPlace: () => true,
  };
  const plan = planWaterPickup(base);
  assert.equal(plan.strategy, "bridge");
  assert.ok(plan.bridgeCells.length > 0 && plan.bridgeCells.length <= 3);
  const unauthorized = planWaterPickup({
    ...base,
    canPlace: (p) => p.x !== 3,
  });
  assert.equal(unauthorized.strategy, "blocked");
  const missing = planWaterPickup({ ...base, inventory: {} });
  assert.equal(missing.strategy, "blocked");
  const tooLong = planWaterPickup({
    ...base,
    canPlace: () => true,
    maxBridgeBlocks: 0,
  });
  assert.equal(tooLong.strategy, "blocked");
});

test("dry pickup verifies inventory delta and disarms on a full inventory", async () => {
  const blocks = basicWorld();
  const drop = fakeEntity(new Vec3(2.4, 64.2, 0.5));
  const inventory: Array<{ name: string; count: number; stackSize: number }> = [];
  const actor = fakeBot(blocks, inventory, drop);
  const options: WaterPickupOptions = {
    pickupWaitMs: 30,
    pollMs: 5,
    moveTo: async (point) => {
      actor.moved.push(point);
      actor.bot.entity.position = point.offset(0.5, 0, 0.5);
      if (withinPickupReach(point, drop.position)) {
        inventory.push({ name: "raw_iron", count: 1, stackSize: 64 });
        drop.isValid = false;
      }
    },
  };
  const receipt = await collectWaterDrops(actor, new Vec3(2, 64, 0), options);
  assert.equal(receipt.collected, true);
  assert.equal(receipt.collectedCount, 1);
  assert.deepEqual(receipt.gained, { raw_iron: 1 });
  assert.equal(receipt.outcomes[0]?.strategy, "dry-shore");
  assert.equal(actor.moved.length > 0, true);

  const fullBlocks = basicWorld();
  const fullDrop = fakeEntity(new Vec3(2.4, 64.2, 0.5));
  const fullInventory = Array.from({ length: 36 }, (_, i) => ({
    name: `filler_${i}`,
    count: 64,
    stackSize: 64,
  }));
  const fullActor = fakeBot(fullBlocks, fullInventory, fullDrop, {
    emptySlots: 0,
  });
  const fullReceipt = await collectWaterDrops(fullActor, new Vec3(2, 64, 0), {
    pickupWaitMs: 20,
    pollMs: 5,
    moveTo: async () => assert.fail("must not move with a full inventory"),
  });
  assert.equal(fullReceipt.collected, false);
  assert.equal(fullReceipt.reason, "inventory_full");
  assert.equal(fullReceipt.bridgePlaced.length, 0);
});

test("low breath aborts a swim and returns to the dry exit without a receipt", async () => {
  const blocks = deepWaterWorld();
  const drop = fakeEntity(new Vec3(5.4, 61.3, 0.5));
  const inventory: Array<{ name: string; count: number; stackSize: number }> = [];
  const actor = fakeBot(blocks, inventory, drop);
  let breath = 20;
  const moves: Vec3[] = [];
  const receipt = await collectWaterDrops(actor, new Vec3(4, 62, 0), {
    pickupWaitMs: 30,
    pollMs: 5,
    getBreath: () => breath,
    moveTo: async (point) => {
      moves.push(point);
      actor.bot.entity.position = point.offset(0.5, 0, 0.5);
      const feet = blocks.get(k(point)) ?? "air";
      if (feet === "water") breath = 2;
    },
  });
  assert.equal(receipt.collected, false);
  assert.equal(receipt.outcomes[0]?.reason, "breath_too_low");
  const last = moves.at(-1)!;
  assert.equal(blocks.get(k(last.offset(0, -1, 0))), "stone");
  assert.equal(blocks.get(k(last)) ?? "air", "air");
  assert.equal(inventory.length, 0);
});

test("threatening mobs block pickup before any movement", async () => {
  const blocks = basicWorld();
  const drop = fakeEntity(new Vec3(2.4, 64.2, 0.5));
  const actor = fakeBot(blocks, [], drop);
  let moves = 0;
  const receipt = await collectWaterDrops(actor, new Vec3(2, 64, 0), {
    pickupWaitMs: 20,
    pollMs: 5,
    threat: () => true,
    moveTo: async () => {
      moves++;
    },
  });
  assert.equal(receipt.collected, false);
  assert.equal(receipt.outcomes[0]?.reason, "threat");
  assert.equal(moves, 0);
});

test("bridge execution places owned cells, collects, returns and removes only its blocks", async () => {
  const blocks = bridgeWorld();
  const drop = fakeEntity(new Vec3(4.4, 63.4, 0.5));
  const inventory = [{ name: "cobblestone", count: 8, stackSize: 64 }];
  const actor = fakeBot(blocks, inventory, drop);
  const placed: Vec3[] = [];
  const removed: Vec3[] = [];
  const receipt = await collectWaterDrops(actor, new Vec3(4, 63, 0), {
    pickupWaitMs: 30,
    pollMs: 5,
    allowSwim: false,
    inventory: () => ({
      cobblestone: inventory.find((i) => i.name === "cobblestone")?.count ?? 0,
      ...(inventory.some((i) => i.name === "raw_iron") ? { raw_iron: 1 } : {}),
    }),
    moveTo: async (point) => {
      actor.bot.entity.position = point.offset(0.5, 0, 0.5);
      if (!drop.isValid) return;
      if (withinPickupReach(point, drop.position)) {
        const cob = inventory.find((i) => i.name === "cobblestone")!;
        cob.count -= placed.length;
        inventory.push({ name: "raw_iron", count: 1, stackSize: 64 });
        drop.isValid = false;
      }
    },
    placeBlock: async (point, name) => {
      assert.equal(blocks.get(k(point)), "water");
      put(blocks, point, name);
      placed.push(point.clone());
      return true;
    },
    removeBlock: async (point) => {
      if (!placed.some((p) => p.equals(point))) return false;
      put(blocks, point, "water");
      removed.push(point.clone());
      return true;
    },
  });
  assert.equal(receipt.collected, true);
  assert.equal(receipt.outcomes[0]?.strategy, "bridge");
  assert.ok(placed.length >= 1);
  assert.deepEqual(
    receipt.bridgePlaced.map((p) => p.join(",")),
    placed.map((p) => [p.x, p.y, p.z].join(",")),
  );
  assert.deepEqual(
    receipt.bridgeRemoved.map((p) => p.join(",")),
    removed.map((p) => [p.x, p.y, p.z].join(",")),
  );
  assert.equal(receipt.bridgeLeftover.length, 0);
  for (const p of placed) assert.equal(blocks.get(k(p)), "water");
});

test("failed bridge route rolls back owned temporary blocks", async () => {
  const blocks = bridgeWorld();
  const drop = fakeEntity(new Vec3(5.4, 63.4, 0.5));
  const inventory = [{ name: "cobblestone", count: 8, stackSize: 64 }];
  const actor = fakeBot(blocks, inventory, drop);
  const placed: Vec3[] = [];
  const removed: Vec3[] = [];
  let moveCalls = 0;
  const receipt = await collectWaterDrops(actor, new Vec3(5, 63, 0), {
    pickupWaitMs: 20,
    pollMs: 5,
    allowSwim: false,
    inventory: () => ({ cobblestone: 8 }),
    moveTo: async () => {
      moveCalls++;
      throw new Error("path blocked");
    },
    placeBlock: async (point, name) => {
      put(blocks, point, name);
      placed.push(point.clone());
      return true;
    },
    removeBlock: async (point) => {
      if (!placed.some((p) => p.equals(point))) return false;
      put(blocks, point, "water");
      removed.push(point.clone());
      return true;
    },
  });
  assert.equal(receipt.collected, false);
  assert.equal(receipt.outcomes[0]?.reason, "bridge_route_failed");
  assert.ok(moveCalls > 0);
  assert.equal(receipt.bridgeLeftover.length, 0);
  assert.equal(removed.length, placed.length);
  for (const p of placed) assert.equal(blocks.get(k(p)), "water");
});

test("unauthorized bridge placement never edits protected water", async () => {
  const blocks = bridgeWorld();
  const drop = fakeEntity(new Vec3(4.4, 63.4, 0.5));
  const actor = fakeBot(blocks, [{ name: "cobblestone", count: 8 }], drop);
  let edits = 0;
  const receipt = await collectWaterDrops(actor, new Vec3(4, 63, 0), {
    pickupWaitMs: 20,
    pollMs: 5,
    allowSwim: false,
    inventory: () => ({ cobblestone: 8 }),
    canPlace: () => false,
    placeBlock: async () => {
      edits++;
      return true;
    },
    moveTo: async () => {
      edits++;
    },
  });
  assert.equal(receipt.collected, false);
  assert.equal(edits, 0);
  assert.equal(receipt.bridgePlaced.length, 0);
  assert.equal(blocks.get(k(new Vec3(3, 64, 0))), "water");
});

test("water pickup accounts recovered, missing and expired quantities", async () => {
  const blocks = basicWorld();
  const drop = fakeEntity(new Vec3(2.4, 64.2, 0.5), "diamond", 1, 10);
  const inventory = [{ name: "diamond", count: 60, stackSize: 64 }];
  const actor = fakeBot(blocks, inventory, drop, { emptySlots: 0 });
  assert.equal(withinPickupReach(new Vec3(1, 64, 0), drop.position), true);
  const partial = await collectWaterDrops(actor, new Vec3(2, 64, 0), {
    pickupWaitMs: 30,
    pollMs: 5,
    moveTo: async (point) => {
      actor.bot.entity.position = point.offset(0.5, 0, 0.5);
      if (withinPickupReach(point, drop.position)) {
        inventory[0].count += 4;
      }
    },
  });
  assert.equal(partial.collected, true);
  assert.equal(partial.outcomes[0]?.partial, true);
  assert.equal(partial.accounting.initial.diamond, 10);
  assert.equal(partial.accounting.recovered.diamond, 4);
  assert.equal(partial.accounting.missing.diamond, 6);
  assert.equal(partial.accounting.expired.diamond ?? 0, 0);

  const expiring = fakeEntity(new Vec3(2.4, 64.2, 0.5), "iron_ingot", 2, 5);
  const expiredActor = fakeBot(blocks, [], expiring);
  const expired = await collectWaterDrops(expiredActor, new Vec3(2, 64, 0), {
    pickupWaitMs: 30,
    pollMs: 5,
    moveTo: async (point) => {
      expiredActor.bot.entity.position = point.offset(0.5, 0, 0.5);
      expiring.isValid = false;
    },
  });
  assert.equal(expired.collected, false);
  assert.match(
    expired.outcomes[0]?.reason ?? "",
    /^(?:drop_gone|entity_gone_without_inventory_delta)$/,
  );
  assert.equal(expired.accounting.initial.iron_ingot, 5);
  assert.equal(expired.accounting.recovered.iron_ingot ?? 0, 0);
  assert.equal(expired.accounting.missing.iron_ingot ?? 0, 0);
  assert.equal(expired.accounting.expired.iron_ingot, 5);
});
