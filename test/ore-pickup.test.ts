import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import pf from "mineflayer-pathfinder";
import { offlineWorld } from "./offline-world.ts";
import {
  collectOre,
  matchesLootDrop,
  observeLatePickups,
  orePath,
  pickupStands,
} from "../src/ore-pickup.ts";
import { walkGoal } from "../src/walk.ts";
import type { Skills } from "../src/skills.ts";

test("the nearest drop voxel can be unreachable, so try nearby safe ledges", () => {
  const feet = new Vec3(1, 64, 3),
    drop = new Vec3(3.2, 64.1, 3.5);
  const ledge = new Vec3(2, 64, 3);
  assert.deepEqual(
    pickupStands(feet, drop, (q) => q.equals(ledge)),
    [ledge],
  );
  assert.deepEqual(
    pickupStands(feet, drop, () => false),
    [],
  );
  assert.deepEqual(
    pickupStands(ledge, drop, (q) => q.equals(ledge)),
    [],
  );
  assert.deepEqual(
    pickupStands(feet, drop.offset(0, -6, 0), () => true),
    [],
  );
});

test("pickupStands can use a safe ledge above a drop in a shallow hole", () => {
  const from = new Vec3(0, 64, 0);
  const drop = new Vec3(1.5, 63.1, 0.5);
  const ledge = new Vec3(1, 64, 0);
  assert.deepEqual(
    pickupStands(from, drop, (q) => q.equals(ledge)),
    [ledge],
  );
});

test("loot drop matching tolerates nearby or falling drops and enforces bounds", () => {
  const ore = new Vec3(2, 12, 3);
  const near = new Vec3(2.5, 12, 3.5);
  const entity = (
    name: string,
    position: Vec3,
    valid = true,
  ) =>
    ({
      name: "item",
      isValid: valid,
      position,
      getDroppedItem: () => ({ name }),
    }) as any;
  assert.equal(
    matchesLootDrop(entity("raw_iron", ore.offset(3, 0, 0)), "raw_iron", ore, near),
    true,
  );
  assert.equal(
    matchesLootDrop(entity("raw_iron", ore.offset(0.5, -3, 0.5)), "raw_iron", ore),
    true,
  );
  assert.equal(
    matchesLootDrop(entity("raw_iron", ore.offset(12, 0, 0)), "raw_iron", ore, near),
    false,
  );
  assert.equal(
    matchesLootDrop(entity("coal", near), "raw_iron", ore, near),
    false,
  );
  assert.equal(
    matchesLootDrop(entity("raw_iron", near, false), "raw_iron", ore, near),
    false,
  );
});

test("real pathfinder detours around an unsafe step without altering other walks", async () => {
  const { data, w, set } = offlineWorld();
  for (let x = 1; x < 12; x++)
    for (let z = 1; z < 12; z++) set(new Vec3(x, 63, z), "stone");
  const b = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(3.5, 64, 5.5), onGround: true },
    blockAt: (q: Vec3) => w.getBlock(q),
    registry: data,
    game: { minY: -64 },
    entities: {},
    inventory: { items: () => [] },
    world: w,
    clearControlStates() {},
  }) as unknown as Bot;
  pf.pathfinder(b);
  const moves = b.pathfinder.movements;
  moves.canDig = moves.allowParkour = false;
  const getNeighbors = moves.getNeighbors;
  const goal = new pf.goals.GoalBlock(7, 64, 5);
  const hazard = new Vec3(5, 64, 5);
  const safe = (p: Vec3) => p.y === 64 && !p.equals(hazard);
  const opts = orePath(b, [new Vec3(7, 64, 5)], safe);
  const direct = b.pathfinder.getPathTo(moves, goal, 400);
  assert.equal(direct.status, "success");
  assert.ok(!opts.acceptPath!(direct.path));
  let detour = false;
  await assert.rejects(
    walkGoal(b, goal, () => {}, {
      ...opts,
      acceptPath: (path) => {
        assert.ok(opts.acceptPath!(path));
        detour = path.some((step) => Math.floor(step.z) !== 5);
        return false; // Inspect the result without sending any movement.
      },
    }),
    /path rejected/,
  );
  assert.ok(detour);
  assert.equal(moves.getNeighbors, getNeighbors);
});

test("a delayed ore pickup is attributed once to this bot and the same drop", async () => {
  const ore = new Vec3(2, 12, 3);
  const item = {
    name: "item",
    getDroppedItem: () => ({ name: "raw_iron" }),
    isValid: true,
    position: ore.offset(0.5, 0, 0.5),
  };
  const b = Object.assign(new EventEmitter(), {
    entity: { position: ore.offset(1, 0, 0) },
    nearestEntity: (ok: (e: typeof item) => boolean) =>
      ok(item) ? item : undefined,
  });
  const s = { b, check() {}, count: () => 1 } as unknown as Skills;
  const late: string[] = [];
  const stop = observeLatePickups(s.b, (name) => late.push(name));
  assert.equal(await collectOre(s, ore, "raw_iron", 1, () => false), 0);
  b.emit("playerCollect", b.entity, { ...item });
  assert.deepEqual(late, []);
  b.emit("playerCollect", b.entity, item);
  b.emit("playerCollect", b.entity, item);
  assert.deepEqual(late, ["raw_iron"]);
  stop();
  assert.equal(b.listenerCount("playerCollect"), 0);
});
