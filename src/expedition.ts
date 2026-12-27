import type { Bot } from "mineflayer";
import { durable } from "./survival-policy.ts";
export const edible = new Set([
  "bread",
  "apple",
  "cooked_beef",
  "cooked_chicken",
  "baked_potato",
  "carrot",
  "golden_carrot",
  "cooked_porkchop",
  "cooked_mutton",
  "cooked_salmon",
  "cooked_cod",
  "cooked_rabbit",
  "pumpkin_pie",
  "sweet_berries",
  "melon_slice",
  "beetroot",
  "dried_kelp",
  "potato",
  "cookie",
  "glow_berries",
  "honey_bottle",
  "mushroom_stew",
  "rabbit_stew",
  "beetroot_soup",
  "golden_apple",
  "enchanted_golden_apple",
  "chorus_fruit",
  // Deliberately omitted: pufferfish, spider_eye, poisonous_potato and
  // suspicious_stew because their random/negative effects make them unsafe
  // as planned food. Rotten flesh remains the explicit emergency fallback.
]);
type Meal = { name: string; foodPoints: number; saturation: number };
export function rankFood(foods: Meal[], hunger: number, hp: number) {
  const missing = 20 - hunger;
  const score = (m: Meal) => {
    const recovered = Math.min(m.foodPoints, missing);
    const waste = m.foodPoints - recovered;
    return hp < 18
      ? recovered * 5 + m.saturation
      : recovered * 3 + Math.min(8, m.saturation) * 0.5 - waste * 2;
  };
  return foods
    .filter((m) => edible.has(m.name) && m.foodPoints > 0)
    .sort((a, b) => score(b) - score(a))[0];
}
export function selectFood(b: Bot) {
  const items = b.inventory.items();
  const options = items
    .filter((i) => edible.has(i.name))
    .map((i) => b.registry.foodsByName[i.name])
    .filter(Boolean);
  const best = rankFood(options, b.food, b.health);
  const chosen = items.find((i) => i.name === best?.name);
  if (chosen) return chosen;
  // Emergency fallback: rotten flesh is not a planned meal, but with low
  // hunger (below the natural-regeneration threshold of 18) or while badly
  // hurt without proper food it is better than starving or risking a hunt.
  // A full hunger bar cannot consume it, so stop offering it at 20.
  if (b.food < 18 || (b.health < 16 && b.food < 20)) {
    const rotten = items.find((i) => i.name === "rotten_flesh");
    if (rotten) return rotten;
  }
  if (b.food < 16 || (b.health < 16 && b.food < 20))
    return items.find((i) => /^(beef|porkchop|mutton|chicken|rabbit|cod|salmon)$/.test(i.name));
  return undefined;
}
type Pick = { name: string; maxDurability?: number; durabilityUsed?: number };
export function choosePick<T extends Pick>(
  items: T[],
  _block: string,
  canHarvest: (i: T) => boolean,
) {
  const picks = items.filter(
    (i) => i.name.endsWith("_pickaxe") && durable(i) && canHarvest(i),
  );
  // Preserve the last metal tool for ore that a stone pick cannot harvest.
  // The block's harvest check already rules out weaker tools on valuable
  // ores. In particular deepslate and iron need not consume an iron pick.
  const tiers = ["stone", "copper", "iron", "diamond", "netherite", "wooden"];
  const rank = (item: T) => {
    const index = tiers.indexOf(item.name.split("_")[0]);
    return index < 0 ? tiers.length : index;
  };
  return picks.sort(
    (a, b) =>
      rank(a) - rank(b) || (a.durabilityUsed ?? 0) - (b.durabilityUsed ?? 0),
  )[0];
}
export type Provisions = {
  health: number;
  food: number;
  meals: number;
  torches: number;
  minimumTorches?: number;
  slots: number;
  picks: Pick[];
  deep: boolean;
  allowRisk?: boolean;
};
export function expeditionPick(item: Pick, deep: boolean) {
  return (
    durable(item) &&
    (/^(iron|diamond|netherite)_pickaxe$/.test(item.name) ||
      (!deep && /^(stone|copper)_pickaxe$/.test(item.name)))
  );
}
export function shortfall(x: Provisions) {
  if (!x.allowRisk && x.health < 16) return "recover";
  if (!x.allowRisk && (x.food < 14 || x.meals < 2)) return "food";
  if (x.slots < 4) return "storage";
  if (x.torches < (x.minimumTorches ?? (x.deep ? 8 : 4))) return "light";
  if (!x.picks.some((i) => expeditionPick(i, x.deep))) return "tool";
  return null;
}

// Re-evaluate after every toss. The previous stack may have been picked up
// again, or a different item may now occupy the same inventory slot.
const waste = new Set([
  "granite",
  "diorite",
  "andesite",
  "tuff",
  "gravel",
  "cobbled_deepslate",
  "rotten_flesh",
]);
type Stack = {
  name: string;
  count: number;
  customName?: unknown;
  nbt?: unknown;
};
export function expendableStack<T extends Stack>(
  items: T[],
  reserved?: string,
  stoneTarget = 0,
) {
  const ordinary = items.filter(
    (i) => i.name !== reserved && !i.customName && !i.nbt,
  );
  const wasteStack = ordinary.find((i) => waste.has(i.name));
  if (wasteStack) return wasteStack;
  const stone = ordinary.filter((i) => i.name === "cobblestone");
  const spare =
    stone.reduce((sum, i) => sum + i.count, 0) - Math.max(64, stoneTarget);
  return stone.sort((a, b) => a.count - b.count).find((i) => i.count <= spare);
}

// Pick stacks to shed when full chests cannot accept anything and the
// inventory is too full for the life planner to allow work. Waste blocks go
// first (emergency food stays), then surplus cobblestone. Each whole stack
// tossed frees one slot; callers stop once enough room is available.
export function overflowDrops<T extends Stack>(
  items: T[],
  freeSlots: number,
  targetFree = 5,
  reserved?: string,
  stoneTarget = 0,
  limit = 4,
) {
  const candidates = items.filter((i) => i.name !== "rotten_flesh");
  const drops: T[] = [];
  let free = Math.max(0, freeSlots);
  while (drops.length < limit && free < targetFree) {
    const item = expendableStack(candidates, reserved, stoneTarget);
    if (!item) break;
    drops.push(item);
    candidates.splice(candidates.indexOf(item), 1);
    free++;
  }
  return drops;
}

// Compute room for a partial deposit before opening another chest. Named or
// tagged stacks are only counted against empty slots to avoid unsafe merges.
type StorageItem = { type: number; metadata: number; count: number; stackSize: number; nbt?: unknown };
export function storageCapacity(item: StorageItem, contents: StorageItem[], slots: number) {
  const empty = Math.max(0, slots - contents.length) * item.stackSize;
  return empty + contents.filter((i) => i.type === item.type && i.metadata === item.metadata && !i.nbt && !item.nbt)
    .reduce((n, i) => n + Math.max(0, i.stackSize - i.count), 0);
}
