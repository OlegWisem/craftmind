import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { guard } from "../src/defense.ts";
import {
  ControlSupervisor,
  createControlSupervisor,
} from "../src/supervisor.ts";
import { isHazardousBlock } from "../src/walk.ts";

function defender(supervisor?: ControlSupervisor) {
  const events = new EventEmitter();
  const self = {
    position: new Vec3(0, 0, 0),
    yaw: 0,
    onGround: true,
    velocity: new Vec3(0, 0, 0),
    isInWater: false,
  };
  const target = {
    type: "mob",
    name: "zombie",
    position: new Vec3(2, 0, 0),
    height: 1.8,
    isValid: true,
  };
  const state = { active: true, swings: 0 };
  const bot = Object.assign(events, {
    entity: self,
    entities: { 1: target },
    health: 20,
    food: 20,
    blockAt: () => ({ name: "air" }),
    inventory: { items: () => [{ name: "iron_sword", slot: 36 }] },
    world: { raycast: () => null },
    clearControlStates() {},
    equip() {
      return Promise.resolve();
    },
    look() {
      return Promise.resolve();
    },
    lookAt() {
      return Promise.resolve();
    },
    setControlState() {},
    entityAtCursor: () => target,
    attack() {
      state.swings++;
    },
  });
  const watch = guard(
    bot as unknown as Bot,
    () => state.active,
    undefined,
    () => true,
    undefined,
    undefined,
    supervisor ? { supervisor } : undefined,
  );
  return { bot, target, state, watch };
}

test("guard resolve acquires a preempting attack lease and releases it on close", async () => {
  const supervisor = createControlSupervisor();
  const move = supervisor.acquire({ owner: "runner", category: "move" });
  const epoch = supervisor.epoch;
  let watch: ReturnType<typeof defender>["watch"] | undefined;
  try {
    const fixture = defender(supervisor);
    watch = fixture.watch;
    const resolving = watch.resolve();
    assert.equal(move.ended, true);
    assert.equal(move.endReason, "preempted");
    assert.equal(supervisor.epoch, epoch + 1);
    const lease = supervisor.holder("bot");
    assert.equal(lease?.owner, "guard");
    assert.equal(lease?.category, "attack");
    assert.equal(lease?.exclusive, true);
    assert.equal(supervisor.snapshot().owner, "guard");
    assert.equal(supervisor.snapshot().leases.length, 1);

    fixture.state.active = false;
    watch.close();
    await resolving;
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);
    assert.equal(move.release(), false);
    assert.equal(fixture.bot.listenerCount("entityHurt"), 0);
    assert.equal(fixture.bot.listenerCount("physicsTick"), 0);
  } finally {
    watch?.close();
    supervisor.close();
  }
});

test("guard reserve without conflicts keeps the epoch and releases on body failure", async () => {
  const supervisor = createControlSupervisor();
  const epoch = supervisor.epoch;
  const fixture = defender(supervisor);
  fixture.bot.lookAt = () => {
    assert.equal(supervisor.holder("bot")?.owner, "guard");
    assert.equal(supervisor.epoch, epoch);
    throw Error("aim failed");
  };
  try {
    await assert.rejects(fixture.watch.resolve(), /aim failed/);
    assert.equal(supervisor.epoch, epoch);
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);
  } finally {
    fixture.watch.close();
    supervisor.close();
  }
});

test("guard options without a supervisor keep working", async () => {
  const fixture = defender();
  fixture.state.active = false;
  const resolving = fixture.watch.resolve();
  fixture.watch.close();
  await resolving;
  assert.equal(fixture.bot.listenerCount("entityHurt"), 0);
  assert.equal(fixture.bot.listenerCount("physicsTick"), 0);
});

function escapeFixture() {
  const self = {
    type: "mob",
    name: "player",
    position: new Vec3(0, 0, 0),
    height: 1.8,
    isValid: true,
    yaw: 0,
    onGround: true,
    velocity: new Vec3(0, 0, 0),
    isInWater: false,
  };
  const target = {
    type: "mob",
    name: "skeleton",
    position: new Vec3(12, 0, 0),
    height: 1.8,
    isValid: true,
  };
  const landings: Vec3[] = [];
  let pending: Vec3 | undefined;
  const bot = Object.assign(new EventEmitter(), {
    entity: self,
    entities: [target],
    health: 20,
    food: 20,
    inventory: { items: () => [{ name: "iron_axe", slot: 36 }] },
    world: { raycast: (from: Vec3) => (from.z < -2 ? {} : null) },
    blockAt: () => ({ name: "air" }),
    clearControlStates() {},
    equip() {},
    look(yaw: number) {
      self.yaw = yaw;
      return Promise.resolve();
    },
    lookAt(point: Vec3) {
      const delta = point.minus(self.position.offset(0, 1.62, 0));
      self.yaw = Math.atan2(-delta.x, -delta.z);
      return Promise.resolve();
    },
    setControlState(name: string, state: boolean) {
      if (name === "forward" && state && pending) {
        self.position = pending.clone();
        landings.push(self.position.clone());
        if (landings.length > 3) assert.fail("stuck in retreat");
        pending = undefined;
      }
    },
    entityAtCursor: () => target,
    attack() {},
    pathfinder: {
      movements: {},
      getPathTo(_: unknown, goal: Vec3) {
        pending = new Vec3(goal.x, goal.y, goal.z);
        return {
          status: "success",
          path: [
            {
              x: goal.x,
              y: goal.y,
              z: goal.z,
              toBreak: [],
              toPlace: [],
            },
          ],
        };
      },
      setGoal(goal: Vec3 | null) {
        if (!goal) {
          pending = undefined;
          return;
        }
        self.position = new Vec3(goal.x, goal.y, goal.z);
        landings.push(self.position.clone());
        if (landings.length > 3) assert.fail("stuck in retreat");
      },
    },
  });
  const watch = guard(
    bot as unknown as Bot,
    () => true,
    () => assert.fail("teleported"),
    undefined,
    undefined,
    undefined,
    undefined,
  );
  return { bot, watch, landings };
}

test("defense safePath uses shared hazards while preserving defense-specific blocks", async () => {
  const sharedHazards = [
    "bubble_column",
    "soul_campfire",
    "soul_fire",
    "sweet_berry_bush",
    "cactus",
    "powder_snow",
    "magma_block",
    "fire",
    "campfire",
    "water",
    "lava",
  ];
  const defenseExtras = ["wither_rose", "lava_cauldron", "pointed_dripstone"];
  for (const name of sharedHazards) assert.equal(isHazardousBlock(name), true, name);
  for (const name of [...sharedHazards, ...defenseExtras]) {
    const { bot, watch } = escapeFixture();
    let calls = 0;
    const finder = bot.pathfinder;
    const original = finder.getPathTo;
    finder.getPathTo = (
      movements: unknown,
      goal: { x: number; y: number; z: number },
    ) => {
      calls++;
      return original(movements as never, goal as never);
    };
    (bot as unknown as { blockAt: (p: Vec3) => { name: string } }).blockAt = (
      p: Vec3,
    ) => (p.x === -5 && p.z === 0 ? { name } : { name: "air" });
    try {
      watch.tick();
      await watch.resolve();
      assert.ok(calls >= 2, `${name} should reject the direct route`);
      assert.ok(watch.ok(), name);
    } finally {
      watch.close();
    }
  }
});
