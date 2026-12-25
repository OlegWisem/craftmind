import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { guard, response, weaponScore, weaponStats } from "../src/defense.ts";

function encounter(type: "player" | "mob", name: string, health = 20) {
  const events = new EventEmitter();
  const self = {
    position: new Vec3(0, 0, 0),
    yaw: 0,
    onGround: true,
    velocity: new Vec3(0, 0, 0),
    isInWater: false,
  };
  const target = {
    type,
    name,
    position: new Vec3(2, 0, 0),
    height: 1.8,
    isValid: true,
  };
  const calls = { attacks: 0, alarms: 0, teleports: 0 };
  const bot = Object.assign(events, {
    entity: self,
    entities: { 1: target },
    health,
    food: 20,
    blockAt: () => ({ name: "air" }),
    inventory: { items: () => [{ name: "iron_sword", slot: 36 }] },
    world: { raycast: () => null },
    clearControlStates() {},
    equip() {},
    look(yaw: number) {
      self.yaw = yaw;
      return Promise.resolve();
    },
    lookAt() {},
    setControlState() {},
    entityAtCursor: () => target,
    attack() {
      calls.attacks++;
      target.isValid = false;
    },
  });
  const watch = guard(
    bot as unknown as Bot,
    () => true,
    () => calls.teleports++,
    () => true,
    () => calls.alarms++,
  );
  return { watch, bot, target, calls };
}

test("only retaliate against the player who caused damage and remains in reach", async () => {
  const { bot, watch, calls, target } = encounter("player", "player");
  bot.emit("entityHurt", target, bot.entity);
  watch.tick();
  assert.ok(watch.ok());
  await watch.resolve();
  assert.equal(calls.attacks, 0);
  bot.emit("entityHurt", bot.entity, target);
  await watch.resolve();
  assert.deepEqual(calls, { attacks: 1, alarms: 1, teleports: 0 });
  assert.ok(watch.ok());
  watch.close();
  assert.equal(bot.listenerCount("entityHurt"), 0);
  assert.equal(
    response(
      20,
      20,
      [{ attacker: true, distance: 4, name: "player" }],
      true,
      20,
    ),
    "escape",
  );
});
test("do not hit a bystander crossing the line of fire", async () => {
  const { bot, watch, calls, target } = encounter("player", "player");
  bot.emit("entityHurt", bot.entity, target);
  bot.entityAtCursor = () => {
    target.isValid = false;
    return { ...target, isValid: true };
  };
  watch.tick();
  await watch.resolve();
  assert.equal(calls.attacks, 0);
  watch.close();
});
test("critical combat injury triggers local movement, never spawn, and reports once", async () => {
  const { bot, watch, calls } = encounter("mob", "creeper", 4);
  let moved = false;
  Object.assign(bot, {
    setControlState(name: string, state: boolean) {
      if (name === "forward" && state) {
        moved = true;
        bot.entity.position = bot.entity.position.offset(-5, 0, 0);
      }
    },
    pathfinder: {
      movements: {},
      setGoal() {},
      getPathTo() {
        return {
          status: "success",
          path: [{ x: bot.entity.position.x-5, y: 0, z: 0, toBreak: [], toPlace: [] }],
        };
      },
    },
  });
  bot.look = (yaw: number) => {
    bot.entity.yaw = yaw;
    return Promise.resolve();
  };
  watch.tick();
  assert.equal(watch.ok(), false);
  await watch.resolve();
  assert.ok(moved && watch.ok() && !watch.escaped());
  assert.deepEqual(calls, { attacks: 0, alarms: 1, teleports: 0 });
  watch.close();
});
test("reserve emergency callback for environmental danger", () => {
  const { bot, watch, calls } = encounter("mob", "zombie");
  bot.blockAt = () => ({ name: "lava" });
  watch.tick();
  assert.ok(watch.escaped());
  assert.equal(calls.teleports, 1);
  watch.close();
});
test("empty-handed player can retaliate only after a confirmed hit", async () => {
  const { bot, watch, calls, target } = encounter("player", "player");
  bot.inventory.items = () => [];
  await watch.resolve();
  assert.equal(calls.attacks, 0);
  bot.emit("entityHurt", bot.entity, target);
  await watch.resolve();
  assert.equal(calls.attacks, 1);
  watch.close();
});

test("a stationary archer outside the yard does not freeze work forever", async () => {
  const { bot, watch, target } = encounter("mob", "skeleton");
  target.position = new Vec3(15.8, 0, 0);
  watch.tick();
  assert.equal(watch.ok(), true);
  assert.equal(
    response(20, 20, [{ name: "skeleton", attacker: false, distance: 15.8 }], true, 20),
    "work",
  );
  // A closer or confirmed attacker still gets attention.
  target.position = new Vec3(12, 0, 0);
  await new Promise((resolve) => setTimeout(resolve, 170));
  watch.tick();
  assert.equal(watch.ok(), false);
  watch.close();
});

test("weapon choice follows damage per second, durability and attack speed", () => {
  assert.ok(weaponScore("iron_sword") > weaponScore("iron_axe"));
  assert.ok(weaponScore("iron_axe") > weaponScore("wooden_sword"));
  assert.ok(weaponScore("diamond_sword") > weaponScore("diamond_axe"));
  assert.equal(weaponStats("iron_sword").cooldown, 650);
  assert.equal(weaponStats("iron_axe").cooldown, 1150);
  assert.equal(weaponStats("").cooldown, 250);
});

test("mobs far above or below the base do not interrupt work forever", () => {
  const { bot, watch, target } = encounter("mob", "creeper");
  target.position = new Vec3(2, 8, 0);
  watch.tick();
  assert.equal(watch.ok(), true);
  const drowned = encounter("mob", "drowned");
  drowned.target.position = new Vec3(9, -8, 8);
  drowned.watch.tick();
  assert.equal(drowned.watch.ok(), true);
  const surface = encounter("mob", "creeper");
  surface.watch.tick();
  assert.equal(surface.watch.ok(), false);
  watch.close();
  drowned.watch.close();
  surface.watch.close();
});
