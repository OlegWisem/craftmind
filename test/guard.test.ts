import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { guard, response } from "../src/defense.ts";

function blocked(name: string) {
  const target = {
    type: name === "player" ? "player" : "mob",
    name,
    isValid: true,
    height: 1.8,
    position: new Vec3(2, 0, 0),
  };
  let swings = 0;
  let active = true;
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(0, 0, 0) },
    entities: [target],
    health: 20,
    food: 20,
    blockAt: () => ({ name: "air" }),
    inventory: { items: () => [{ name: "iron_sword", slot: 36 }] },
    world: { raycast: () => null },
    clearControlStates() {},
    equip() {},
    lookAt() {},
    entityAtCursor: () => target,
    attack() {
      swings++;
    },
  });
  const actions: string[] = [];
  const watch = guard(
    bot as unknown as Bot,
    () => active,
    () => assert.fail("unexpected spawn"),
    undefined,
    (info) => actions.push(info.action),
  );
  const resolve = async (ms: number) => {
    const timer = setTimeout(() => {
      active = false;
    }, ms);
    try {
      await watch.resolve();
    } finally {
      clearTimeout(timer);
      watch.close();
    }
  };
  return { bot, target, actions, resolve, swings: () => swings };
}
test("a failed retreat does not authorize striking a creeper or attacking while wounded", async () => {
  await Promise.all(
    ["creeper", "zombie", "player"].map(async (name) => {
      const x = blocked(name);
      if (name !== "creeper") x.bot.health = 8;
      x.bot.emit("entityHurt", x.bot.entity, x.target);
      await x.resolve(100);
      assert.deepEqual(x.actions, ["escape"]);
      assert.equal(x.swings(), 0);
    }),
  );
});
test("a player damage receipt allows only one strike even after recharge", async () => {
  const x = blocked("player");
  x.bot.emit("entityHurt", x.bot.entity, x.target);
  await x.resolve(900);
  assert.deepEqual(x.actions, ["defend", "escape"]);
  assert.equal(x.swings(), 1);
});
test("a new danger during aim cancels the strike", async () => {
  const x = blocked("zombie");
  x.bot.lookAt = () => {
    x.bot.health = 6;
  };
  await x.resolve(250);
  assert.equal(x.swings(), 0);
  assert.deepEqual(x.actions, ["defend", "escape"]);
});
test("do not chase a distant attacker or wait for a creeper to reach melee range", () => {
  for (const [name, attacker] of [
    ["skeleton", true],
    ["creeper", false],
  ] as const) {
    assert.equal(
      response(20, 20, [{ name, attacker, distance: 6 }], true, 15),
      "escape",
    );
  }
});

test("switching guards preserves the sword cooldown even on a fresh hit", async () => {
  const x = blocked("player");
  x.bot.emit("entityHurt", x.bot.entity, x.target);
  await x.resolve(30);
  assert.equal(x.swings(), 1);
  let active = true;
  const next = guard(x.bot as unknown as Bot, () => active);
  x.bot.emit("entityHurt", x.bot.entity, x.target);
  const timer = setTimeout(() => {
    active = false;
  }, 150);
  try {
    await next.resolve();
    assert.equal(x.swings(), 1);
  } finally {
    clearTimeout(timer);
    next.close();
  }
});

test("a physics tick resolves a threat immediately even while a long action does not yield", async () => {
  const x = blocked("zombie");
  // The campaign loop is busy smelting and does not call resolve itself.
  x.bot.emit("physicsTick");
  await new Promise((done) => setTimeout(done, 180));
  assert.ok(x.actions.includes("defend"), "threat was reported: " + x.actions);
  assert.ok(x.swings() >= 1, "guard defended without waiting for the loop");
  x.bot.health = 5;
  await new Promise((done) => setTimeout(done, 80));
  x.bot.emit("physicsTick");
  await new Promise((done) => setTimeout(done, 60));
  await x.resolve(10);
});
