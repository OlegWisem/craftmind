import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { guard, response, safeBed } from "../src/defense.ts";
import { eatOnce, interruptMeal, eating } from "../src/meal.ts";

function player() {
  const bread = { name: "bread", slot: 37 };
  let bites = 0;
  let finish!: () => void;
  let cancel!: (error: Error) => void;
  const bot = Object.assign(new EventEmitter(), {
    entity: { position: new Vec3(0, 0, 0) },
    entities: {}, health: 15, food: 17,
    blockAt: () => ({ name: "air" }),
    registry: { foodsByName: { bread: { ...bread, foodPoints: 5, saturation: 6 } } },
    inventory: { items: () => [bread] },
    equip() {}, deactivateItem() {}, clearControlStates() {},
    consume() {
      bites++;
      return new Promise<void>((ok, fail) => { finish = ok; cancel = fail; });
    },
  }) as unknown as Bot;
  return { bot, bread: bot.inventory.items()[0], bites: () => bites,
    finish: () => { bot.food = 20; finish(); },
    fail: () => cancel(new Error("cancelled")) };
}

test("guard, manual and workshop meals share a single consume, including after cancellation", async () => {
  const p = player();
  const watch = guard(p.bot, () => true);
  const auto = watch.resolve();
  const one = eatOnce(p.bot, p.bread);
  const two = eatOnce(p.bot, p.bread);
  await new Promise((ok) => setImmediate(ok));
  assert.equal(p.bites(), 1);
  interruptMeal(p.bot);
  assert.equal(await one, false);
  assert.equal(await two, false);
  await auto;
  // Interrupting releases the shared lock immediately; a new meal can start
  // while the cancelled Mineflayer consume promise is still settling.
  assert.equal(eating(p.bot), false);
  const next = eatOnce(p.bot, p.bread);
  await new Promise((ok) => setImmediate(ok));
  assert.equal(p.bites(), 2);
  p.finish();
  assert.equal(await next, true);
  assert.equal(eating(p.bot), false);
  watch.close();
});

test("drowned through water and a mob near the bed prevent sleep even when player stands elsewhere", async () => {
  const { bot } = player();
  bot.health = 20;
  const bed = new Vec3(4, 0, 0);
  assert.ok(safeBed(bot, bed));
  const e = { type: "mob", name: "drowned", position: new Vec3(3,-1,0), isValid: true, height: 1.8 };
  Object.assign(bot.entities, { 3: e });
  assert.equal(safeBed(bot, bed), false);
  assert.equal(response(20, 17, [{ name: "drowned", attacker: false, distance: 12 }], true, 15), "escape");
  let active = true;
  let seen = false;
  Object.assign(bot, { world: { raycast: (_o: unknown, _d: unknown, _r: number, hit: (b: unknown) => boolean) => {
    assert.equal(hit({ name: "water", shapes: [[0,0,0,1,1,1]] }), false);
    assert.equal(hit({ name: "stone", shapes: [[0,0,0,1,1,1]] }), true);
    return null;
  } } });
  const watch = guard(bot, () => active, undefined, undefined, () => { seen = true; active = false; });
  watch.tick();
  assert.ok(seen);
  watch.close();
  e.name = "zombie";
  assert.equal(safeBed(bot, bed), false);
  // A distant ranged mob in the yard does not prevent sleeping in a shelter.
  e.position = new Vec3(12, 0, 0);
  assert.ok(safeBed(bot, bed));
  e.position = new Vec3(3, -1, 0);
  assert.equal(safeBed(bot, bed), false);
  e.isValid = false;
  assert.ok(safeBed(bot, bed));
  bot.health = 14;
  assert.equal(safeBed(bot, bed), false);
});
