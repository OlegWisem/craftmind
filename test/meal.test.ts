import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import type { Item } from "prismarine-item";
import { eatOnce, eating, interruptMeal } from "../src/meal.ts";

type Stack = { name: string; count: number; slot?: number };

function mealBot(options: {
  equipError?: Error;
  consume?: () => Promise<void>;
  shiftSlot?: number;
} = {}) {
  const stacks: Stack[] = [{ name: "bread", count: 3, slot: 44 }];
  let consumes = 0;
  let equips = 0;
  let deactivates = 0;
  const bot = {
    quickBarSlot: 2,
    food: 17,
    health: 20,
    inventory: {
      items: () => stacks.map((stack) => ({ ...stack })),
      slots: [],
    },
    setQuickBarSlot(slot: number) {
      bot.quickBarSlot = slot;
    },
    async equip(item: Item, destination: string) {
      assert.equal(destination, "hand");
      equips++;
      if (options.equipError) throw options.equipError;
      if (options.shiftSlot !== undefined) bot.quickBarSlot = options.shiftSlot;
      bot.heldItem = item;
    },
    heldItem: null as Item | null,
    consume() {
      consumes++;
      if (options.consume) return options.consume();
      if (stacks[0]) {
        stacks[0].count--;
        if (stacks[0].count <= 0) stacks.splice(0, 1);
      }
      bot.food = Math.min(20, bot.food + 5);
      return Promise.resolve();
    },
    deactivateItem() {
      deactivates++;
    },
    clearControlStates() {},
    stacks,
    counts: () => ({ consumes, equips, deactivates }),
  };
  return { bot, stacks, counts: bot.counts };
}

test("all callers share one consume and receive the same verified result", async () => {
  let release!: () => void;
  const { bot, counts, stacks } = mealBot({
    consume: () =>
      new Promise<void>((resolve) => {
        release = () => {
          stacks[0].count--;
          bot.food = 20;
          resolve();
        };
      }),
  });
  const food = bot.inventory.items()[0] as Item;
  const one = eatOnce(bot as unknown as Bot, food);
  const two = eatOnce(bot as unknown as Bot, food);
  await delay(0);
  assert.equal(counts().equips, 1);
  assert.equal(counts().consumes, 1);
  assert.equal(eating(bot as unknown as Bot), true);
  release();
  assert.equal(await one, true);
  assert.equal(await two, true);
  assert.equal(eating(bot as unknown as Bot), false);
});

test("equip, consume and ready failures resolve false and release the lock", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (error: unknown) => unhandled.push(error);
  process.on("unhandledRejection", onUnhandled);
  try {
    const { bot } = mealBot({ equipError: new Error("equip rejected") });
    const food = bot.inventory.items()[0] as Item;
    assert.equal(await eatOnce(bot as unknown as Bot, food), false);
    assert.equal(eating(bot as unknown as Bot), false);

    let rejects = 0;
    const failing = mealBot({
      consume: () => {
        rejects++;
        return Promise.reject(new Error("consume rejected"));
      },
    });
    assert.equal(
      await eatOnce(
        failing.bot as unknown as Bot,
        failing.bot.inventory.items()[0] as Item,
      ),
      false,
    );
    assert.equal(rejects, 1);
    assert.equal(eating(failing.bot as unknown as Bot), false);

    let readyChecks = 0;
    const readyFail = mealBot();
    assert.equal(
      await eatOnce(
        readyFail.bot as unknown as Bot,
        readyFail.bot.inventory.items()[0] as Item,
        () => {
          readyChecks++;
          throw new Error("task stopped");
        },
      ),
      false,
    );
    assert.equal(readyChecks, 1);
    assert.equal(eating(readyFail.bot as unknown as Bot), false);
    await delay(20);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("interrupt cancels promptly, releases the lock and allows an immediate restart", async () => {
  const pending: {
    resolve: () => void;
    reject: (error: Error) => void;
  }[] = [];
  const { bot, counts, stacks } = mealBot({
    consume: () =>
      new Promise<void>((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
  });
  const food = bot.inventory.items()[0] as Item;
  const first = eatOnce(bot as unknown as Bot, food);
  await delay(0);
  assert.equal(counts().consumes, 1);
  interruptMeal(bot as unknown as Bot);
  const marker = Symbol("timeout");
  assert.equal(
    await Promise.race([first, delay(100).then(() => marker)]),
    false,
  );
  assert.equal(eating(bot as unknown as Bot), false);
  assert.equal(counts().deactivates, 1);

  const second = eatOnce(bot as unknown as Bot, food);
  await delay(0);
  assert.equal(counts().consumes, 2);
  assert.equal(eating(bot as unknown as Bot), true);

  // The old pending consume is still active in the fake client; its late
  // rejection must not release the new lock or surface unhandled.
  pending[0].reject(new Error("cancelled consume timeout"));
  await delay(10);
  assert.equal(eating(bot as unknown as Bot), true);

  stacks[0].count--;
  bot.food = 20;
  pending[1].resolve();
  assert.equal(await second, true);
  assert.equal(eating(bot as unknown as Bot), false);
  await delay(10);
});

test("previous hotbar slot is restored after eating when possible", async () => {
  const { bot } = mealBot({ shiftSlot: 6 });
  assert.equal(bot.quickBarSlot, 2);
  const result = await eatOnce(
    bot as unknown as Bot,
    bot.inventory.items()[0] as Item,
  );
  assert.equal(result, true);
  assert.equal(bot.quickBarSlot, 2);
  assert.equal(bot.food, 20);
});

test("hunger before the inventory packet still produces an observed meal receipt", async (context) => {
  const { bot, stacks, counts } = mealBot({
    consume: async () => { bot.food = 20; },
  });
  const log = context.mock.method(console, "log", () => {});
  const client = bot as unknown as Bot;
  const meal = eatOnce(client, bot.inventory.items()[0] as Item);
  await delay(0);
  assert.equal(counts().consumes, 1);
  assert.equal(eating(client), true);
  assert.equal(log.mock.callCount(), 0);
  stacks[0].count--;
  assert.equal(await meal, true);
  assert.equal(eating(client), false);
  const [event, data] = log.mock.calls[0].arguments;
  assert.equal(event, "FOOD_CONSUMED");
  assert.deepEqual(JSON.parse(data as string), {
    item: "bread",
    foodBefore: 17,
    foodAfter: 20,
    countBefore: 3,
    countAfter: 2,
    confirmedBy: "food",
  });
});

test("a resolved consume without food increase or stack consumption is rejected", async () => {
  const noChange = mealBot({ consume: () => Promise.resolve() });
  assert.equal(
    await eatOnce(
      noChange.bot as unknown as Bot,
      noChange.bot.inventory.items()[0] as Item,
    ),
    false,
  );
  assert.equal(noChange.bot.food, 17);

  const consumesStack = mealBot({
    consume: () => {
      consumesStack.stacks[0].count--;
      return Promise.resolve();
    },
  });
  assert.equal(
    await eatOnce(
      consumesStack.bot as unknown as Bot,
      consumesStack.bot.inventory.items()[0] as Item,
    ),
    true,
  );
  assert.equal(consumesStack.bot.food, 17);
});

test("a late settle from a cancelled meal does not restore over a newer meal", async () => {
  const pending: {
    resolve: () => void;
    reject: (error: Error) => void;
  }[] = [];
  const { bot } = mealBot({
    shiftSlot: 5,
    consume: () =>
      new Promise<void>((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
  });
  const food = bot.inventory.items()[0] as Item;
  const first = eatOnce(bot as unknown as Bot, food);
  await delay(0);
  interruptMeal(bot as unknown as Bot);
  assert.equal(await first, false);
  assert.equal(bot.quickBarSlot, 2);

  bot.quickBarSlot = 7;
  const second = eatOnce(bot as unknown as Bot, food);
  await delay(0);
  // Simulate the newer meal changing the held slot while the old consume
  // promise settles late.
  bot.quickBarSlot = 4;
  pending[0].reject(new Error("late timeout"));
  await delay(10);
  assert.equal(eating(bot as unknown as Bot), true);
  assert.equal(bot.quickBarSlot, 4);
  interruptMeal(bot as unknown as Bot);
  assert.equal(await second, false);
});
