import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { guard, response } from "../src/defense.ts";

function enemy(name: string, x: number) {
  return {
    type: name === "player" ? "player" : "mob",
    name,
    position: new Vec3(x, 0, 0),
    height: 1.8,
    isValid: true,
  };
}

function fight(
  ...args: [
    ...enemies: ReturnType<typeof enemy>[],
  ]
) {
  return fightWith(undefined, ...args);
}
function fightWith(
  shelter: ((target: { isValid: boolean }) => boolean) | undefined,
  ...enemies: ReturnType<typeof enemy>[]
) {
  const landings: Vec3[] = [];
  let swings = 0;
  const self = Object.assign(enemy("player", 0), {
    yaw: 0,
    onGround: true,
    velocity: new Vec3(0, 0, 0),
    isInWater: false,
  });
  let pending: Vec3 | undefined;
  let goalX = 0,
    goalY = 0,
    goalZ = 0;
  const bot = Object.assign(new EventEmitter(), {
    entity: self,
    entities: enemies,
    health: 20,
    food: 20,
    inventory: {
      items: () => [
        { name: "iron_axe", slot: 36 },
        { name: "bread", slot: 37 },
      ],
    },
    registry: {
      foodsByName: { bread: { name: "bread", foodPoints: 5, saturation: 6 } },
    },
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
    entityAtCursor: () => enemies[0],
    attack() {
      swings++;
    },
    pathfinder: {
      movements: {},
      getPathTo(_: unknown, goal: Vec3) {
        goalX = goal.x;
        goalY = goal.y;
        goalZ = goal.z;
        pending = new Vec3(goalX, goalY, goalZ);
        return {
          status: "success",
          path: [{ x: goalX, y: goalY, z: goalZ, toBreak: [], toPlace: [] }],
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
    shelter
      ? {
          shelter: (target) => {
            const hidden = shelter(target);
            if (hidden) target.isValid = false;
            return hidden;
          },
        }
      : undefined,
  );
  return { watch, bot, landings, swings: () => swings };
}

test("break line of sight to a distant archer, ignoring nearby spectators", async () => {
  const { watch, landings, swings } = fight(
    enemy("skeleton", 12),
    enemy("player", 1),
  );
  watch.tick();
  assert.ok(!watch.ok());
  await watch.resolve();
  assert.deepEqual(landings, [new Vec3(0, 0, -5)]);
  assert.equal(swings(), 0);
  assert.ok(watch.ok());
  watch.close();
  for (const [name, attacker, expected] of [
    ["zombie", false, "work"],
    ["skeleton", false, "escape"],
    ["player", false, "work"],
    ["player", true, "escape"],
  ] as const)
    assert.equal(
      response(20, 20, [{ name, attacker, distance: 11 }], true, 20),
      expected,
    );
});

test("night shelter can hide from a visible threat without running away", async () => {
  let sheltered = 0;
  const { watch, landings, swings } = fightWith(
    () => {
      sheltered++;
      return true;
    },
    enemy("skeleton", 12),
  );
  watch.tick();
  await watch.resolve();
  assert.equal(sheltered, 1);
  assert.deepEqual(landings, []);
  assert.equal(swings(), 0);
  assert.ok(watch.ok());
  watch.close();
});

test("several actual attackers prompt retreat, even with a weapon", async () => {
  const { watch, bot, landings, swings } = fight(
    enemy("player", 2),
    enemy("player", 2),
  );
  for (const source of bot.entities) bot.emit("entityHurt", bot.entity, source);
  await watch.resolve();
  assert.equal(landings.length, 1);
  assert.equal(swings(), 0);
  watch.close();
});

test("reevaluate danger during axe recharge", async () => {
  const target = enemy("player", 2);
  const { watch, bot, landings, swings } = fight(target);
  bot.emit("entityHurt", bot.entity, target);
  const strike = bot.attack;
  bot.attack = () => {
    strike();
    bot.health = 8;
  };
  const start = Date.now();
  await watch.resolve();
  assert.equal(swings(), 1);
  assert.equal(landings.length, 1);
  assert.ok(Date.now() - start < 1100);
  watch.close();
});

test(
  "stop eating and move when threatened without waiting for consume timeout",
  { timeout: 2000 },
  async () => {
    const { watch, bot, landings } = fight();
    bot.health = 14;
    bot.food = 15;
    let cancelled = 0;
    Object.assign(bot, {
      consume() {
        bot.entities.push(enemy("skeleton", 12));
        bot.emit("physicsTick");
        return new Promise<void>(() => {});
      },
      deactivateItem() {
        cancelled++;
      },
    });
    await watch.resolve();
    assert.equal(cancelled, 1);
    assert.equal(landings.length, 1);
    watch.close();
  },
);

test("escape route search tries alternatives within the widened budget", async () => {
  const { watch, bot, landings } = fight(enemy("skeleton", 12));
  let calls = 0;
  const finder = bot.pathfinder;
  const original = finder.getPathTo;
  finder.getPathTo = (_movements: unknown, goal: { x: number; y: number; z: number }) => {
    calls++;
    if (calls <= 3) {
      const until = performance.now() + 55;
      while (performance.now() < until) {}
      return { status: "fail" as const, path: [] };
    }
    return original(_movements as never, goal as never);
  };
  watch.tick();
  await watch.resolve();
  assert.ok(calls >= 4, `expected alternative route search, got ${calls} call(s)`);
  assert.equal(landings.length, 1);
  assert.ok(watch.ok());
  watch.close();
});

test("escape path validation rejects hazardous blocks such as soul campfires", async () => {
  const { watch, bot, landings } = fight(enemy("skeleton", 12));
  let calls = 0;
  const finder = bot.pathfinder;
  const original = finder.getPathTo;
  finder.getPathTo = (_movements: unknown, goal: { x: number; y: number; z: number }) => {
    calls++;
    return original(_movements as never, goal as never);
  };
  (bot as unknown as { blockAt: (p: Vec3) => { name: string } }).blockAt = (p: Vec3) =>
    p.x === -5 && p.z === 0 ? { name: "soul_campfire" } : { name: "air" };
  watch.tick();
  await watch.resolve();
  assert.ok(calls >= 2, `hazard path should force an alternative, got ${calls}`);
  assert.deepEqual(landings, [new Vec3(0, 0, -5)]);
  assert.ok(watch.ok());
  watch.close();
});
