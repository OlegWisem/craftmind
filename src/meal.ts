import type { Bot } from "mineflayer";
import type { Item } from "prismarine-item";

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

export function eatOnce(bot: Bot, food: Item, ready: () => boolean = () => true) {
  const other = meals.get(bot);
  if (other) return other.done;
  if (bot.food >= 20 || bot.health <= 0 || bot.currentWindow)
    return Promise.resolve(false);
  let cancelled = false, using = false;
  let release!: () => void;
  const stopped = new Promise<false>((resolve) => { release = () => resolve(false); });
  const interrupt = () => {
    if (cancelled) return;
    cancelled = true;
    release();
    if (using) bot.deactivateItem();
  };
  // Install the lock before equip. Keep it until Mineflayer's own task settles,
  // even when combat needs to resume immediately after releasing the item.
  const run = Promise.resolve().then(async () => {
    if (cancelled || !ready()) return false;
    await bot.equip(food, "hand");
    if (cancelled || bot.food >= 20 || bot.currentWindow || !ready()) return false;
    if (bot.heldItem && bot.heldItem.name !== food.name) return false;
    using = true;
    await bot.consume();
    return !cancelled;
  }).finally(() => { meals.delete(bot); });
  const done = Promise.race([run, stopped]);
  meals.set(bot, { done, interrupt });
  return done;
}
