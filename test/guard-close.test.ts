import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { guard } from "../src/defense.ts";

// A target that never dies keeps the resolve loop busy for its full window
// unless the guard is closed.
function stubbornEncounter() {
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
  const bot = Object.assign(new EventEmitter(), {
    entity: self,
    entities: { 1: target },
    health: 20,
    food: 20,
    blockAt: () => ({ name: "air" }),
    inventory: { items: () => [{ name: "iron_sword", slot: 36 }] },
    world: { raycast: () => null },
    clearControlStates() {},
    equip() {},
    look() {
      return Promise.resolve();
    },
    lookAt() {},
    setControlState() {},
    entityAtCursor: () => target,
    attack() {},
  });
  const watch = guard(bot as unknown as Bot, () => true);
  return { bot, watch, target };
}

test("closing the guard ends a resolve loop that is still running", async () => {
  const { bot, watch, target } = stubbornEncounter();
  bot.emit("entityHurt", bot.entity, target);
  watch.tick();
  const done = watch.resolve();
  await delay(250);
  watch.close();
  const closedAt = Date.now();
  await done;
  assert.ok(
    Date.now() - closedAt < 1500,
    "resolve kept controlling the bot after close",
  );
});
