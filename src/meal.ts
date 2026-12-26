import type { Bot } from "mineflayer";
import type { Item } from "prismarine-item";
import {
  runWithControlLease,
  supervisorForBot,
  withControlLease,
} from "./skills.ts";
import type { ControlSupervisor } from "./supervisor.ts";

// All guards, the workshop and manual commands share one Mineflayer client.
// A second consume() cancels the first even if the first guard already closed.
type Meal = { done: Promise<boolean>; interrupt: () => void };
const meals = new WeakMap<Bot, Meal>();

export function eating(bot: Bot) {
  return meals.has(bot);
}

export function interruptMeal(bot: Bot) {
  meals.get(bot)?.interrupt();
}

function validSlot(slot: unknown): slot is number {
  return typeof slot === "number" && Number.isInteger(slot) && slot >= 0 && slot < 9;
}

function restoreSlot(bot: Bot, slot: number | undefined) {
  if (!validSlot(slot) || bot.quickBarSlot === slot) return;
  try {
    if (typeof bot.setQuickBarSlot === "function") bot.setQuickBarSlot(slot);
    else if ("quickBarSlot" in bot) (bot as { quickBarSlot?: number }).quickBarSlot = slot;
  } catch {
    // Slot restoration is best-effort; eating has already finished.
  }
}

function foodCount(bot: Bot, name: string) {
  try {
    let count = 0;
    for (const item of bot.inventory?.items?.() ?? [])
      if (item.name === name) count += Number(item.count ?? 1) || 0;
    return count;
  } catch {
    return 0;
  }
}

function consumed(bot: Bot, food: Item, foodBefore: number, countBefore: number) {
  if (typeof bot.food === "number" && bot.food > foodBefore) return true;
  // Some consumables (golden apples at full hunger, milk, chorus fruit) do
  // not raise the hunger bar. They are still confirmed by the stack shrinking.
  return foodCount(bot, food.name) < countBefore;
}

function startMeal(bot: Bot, food: Item, ready: () => boolean) {
  let cancelled = false;
  let resolved = false;
  let using = false;
  let meal!: Meal;
  let settle!: (value: boolean) => void;
  const done = new Promise<boolean>((resolve) => {
    settle = resolve;
  });
  const previousSlot = validSlot(bot.quickBarSlot) ? bot.quickBarSlot : undefined;
  const foodBefore = typeof bot.food === "number" ? bot.food : 0;
  const countBefore = foodCount(bot, food.name);

  const finish = (value: boolean) => {
    if (resolved) return;
    resolved = true;
    settle(value);
  };

  const release = () => {
    if (meals.get(bot) === meal) meals.delete(bot);
    restoreSlot(bot, previousSlot);
  };

  const interrupt = () => {
    if (cancelled) return;
    cancelled = true;
    // Release the shared lock and let callers restart immediately instead of
    // holding them behind Mineflayer's 2.5-second consume timeout.
    if (meals.get(bot) === meal) meals.delete(bot);
    restoreSlot(bot, previousSlot);
    if (using) {
      try {
        bot.deactivateItem();
      } catch {
        // A closed connection or fake client may reject deactivation.
      }
    }
    finish(false);
  };

  meal = { done, interrupt };
  meals.set(bot, meal);

  // The inner promise is fully caught so a late equip/consume rejection from
  // a cancelled meal can never surface as an unhandled rejection.
  void (async () => {
    let ok = false;
    try {
      if (cancelled || !ready()) return;
      try {
        await bot.equip(food, "hand");
      } catch {
        return;
      }
      if (
        cancelled ||
        bot.food >= 20 ||
        bot.currentWindow ||
        !ready() ||
        (bot.heldItem && bot.heldItem.name !== food.name)
      )
        return;
      using = true;
      try {
        await bot.consume();
      } catch {
        return;
      }
      using = false;
      if (cancelled) return;
      ok = consumed(bot, food, foodBefore, countBefore);
      if (ok && !cancelled) {
        const foodAfter = typeof bot.food === "number" ? bot.food : foodBefore;
        const countAfter = foodCount(bot, food.name);
        console.log(
          "FOOD_CONSUMED",
          JSON.stringify({
            item: food.name,
            foodBefore,
            foodAfter,
            countBefore,
            countAfter,
            confirmedBy: foodAfter > foodBefore ? "food" : "stack",
          }),
        );
      }
    } catch {
      ok = false;
    } finally {
      using = false;
      if (meals.get(bot) === meal) release();
      finish(ok && !cancelled);
    }
  })();

  return done;
}

export function eatOnce(
  bot: Bot,
  food: Item,
  ready: () => boolean = () => true,
  supervisor?: ControlSupervisor,
): Promise<boolean> {
  const other = meals.get(bot);
  if (other) return other.done;
  if (bot.food >= 20 || bot.health <= 0 || bot.currentWindow)
    return Promise.resolve(false);
  return withControlLease(
    bot,
    supervisor ?? supervisorForBot(bot),
    async (lease) => {
      const active = meals.get(bot);
      if (active) return active.done;
      if (bot.food >= 20 || bot.health <= 0 || bot.currentWindow) return false;
      const done = startMeal(bot, food, ready);
      return await runWithControlLease(bot, lease, () => done, {
        cleanup: "eat",
      });
    },
    { category: "use", label: "eat" },
  );
}
