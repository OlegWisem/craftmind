import type { Bot } from "mineflayer";
import type { Item } from "prismarine-item";
import { durable } from "./survival-policy.ts";
import { eating } from "./meal.ts";
import {
  runControlAction,
  supervisorForBot,
  withControlLease,
} from "./skills.ts";
import { ControlStaleError, type ControlSupervisor } from "./supervisor.ts";

export type ArmorSlot = "head" | "torso" | "legs" | "feet";
export const ARMOR_SLOTS: readonly ArmorSlot[] = ["head", "torso", "legs", "feet"];

// Defence points in vanilla slot order: head, torso, legs, feet.
// The table is kept local (the mineflayer-armor-manager idea adapted without
// adding the plugin dependency). Copper is present in modern Minecraft data.
export const armorTable: Record<string, number[]> = {
  leather: [1, 3, 2, 1],
  golden: [2, 5, 3, 1],
  chainmail: [2, 5, 4, 1],
  copper: [2, 4, 3, 1],
  turtle: [2, 0, 0, 0],
  iron: [2, 6, 5, 2],
  diamond: [3, 8, 6, 3],
  netherite: [3, 8, 6, 3],
};

const armorIndex: Record<string, number> = {
  helmet: 0,
  chestplate: 1,
  leggings: 2,
  boots: 3,
};

const tierRank: Record<string, number> = {
  leather: 0,
  golden: 1,
  chainmail: 2,
  copper: 3,
  turtle: 4,
  iron: 5,
  diamond: 6,
  netherite: 7,
};

const defaultArmorSlots: Record<ArmorSlot, number> = {
  head: 5,
  torso: 6,
  legs: 7,
  feet: 8,
};

export type ArmorItem = {
  name: string;
  slot?: number;
  count?: number;
  maxDurability?: number;
  durabilityUsed?: number;
};

export function armorSlot(name: string): ArmorSlot | undefined {
  const [, ...rest] = name.split("_");
  const part = armorIndex[rest.join("_")];
  return part == null ? undefined : ARMOR_SLOTS[part];
}

export function armorPointsFor(name: string): number {
  const [tier, ...rest] = name.split("_");
  const part = armorIndex[rest.join("_")];
  if (part == null) return 0;
  return armorTable[tier]?.[part] ?? 0;
}

function durabilityRemaining(item: ArmorItem) {
  if (item.maxDurability == null || item.durabilityUsed == null) {
    // An unknown durability is treated as usable, matching survival-policy.
    return item.maxDurability == null ? Number.POSITIVE_INFINITY : item.maxDurability;
  }
  return item.maxDurability - item.durabilityUsed;
}

function compareArmor(a: ArmorItem, b: ArmorItem) {
  const points = armorPointsFor(a.name) - armorPointsFor(b.name);
  if (points) return points;
  const aRemaining = durabilityRemaining(a);
  const bRemaining = durabilityRemaining(b);
  if (aRemaining !== bRemaining) return aRemaining - bRemaining;
  const aMax = a.maxDurability ?? Number.POSITIVE_INFINITY;
  const bMax = b.maxDurability ?? Number.POSITIVE_INFINITY;
  if (aMax !== bMax) return aMax - bMax;
  const aTier = tierRank[a.name.split("_")[0]] ?? -1;
  const bTier = tierRank[b.name.split("_")[0]] ?? -1;
  return aTier - bTier;
}

export type ArmorUpgrade<T extends ArmorItem = ArmorItem> = {
  slot: ArmorSlot;
  item: T;
  points: number;
};

/** Pure selection of the best durable carried upgrade for each armor slot.
 * Worn armor is only replaced when the carried piece is strictly better. */
export function bestArmor<T extends ArmorItem>(
  items: readonly T[],
  current: Partial<Record<ArmorSlot, ArmorItem | null>> = {},
): ArmorUpgrade<T>[] {
  const best = new Map<ArmorSlot, T>();
  for (const item of items) {
    const slot = armorSlot(item.name);
    if (!slot || !durable(item)) continue;
    const points = armorPointsFor(item.name);
    if (points <= 0) continue;
    const previous = best.get(slot);
    if (!previous || compareArmor(item, previous) > 0) best.set(slot, item);
  }
  const upgrades: ArmorUpgrade<T>[] = [];
  for (const slot of ARMOR_SLOTS) {
    const item = best.get(slot);
    if (!item) continue;
    const worn = current[slot] ?? null;
    // A broken or nearly broken worn piece is not worth keeping.
    if (worn && armorPointsFor(worn.name) > 0 && durable(worn) &&
      compareArmor(item, worn) <= 0)
      continue;
    upgrades.push({ slot, item, points: armorPointsFor(item.name) });
  }
  return upgrades;
}

export function equippedArmor(bot: Bot) {
  const result: Partial<Record<ArmorSlot, ArmorItem | null>> = {};
  for (const slot of ARMOR_SLOTS) {
    let dest: number | undefined;
    try {
      dest = bot.getEquipmentDestSlot?.(slot) ?? defaultArmorSlots[slot];
    } catch {
      dest = defaultArmorSlots[slot];
    }
    const item = dest == null ? null : bot.inventory?.slots?.[dest];
    result[slot] = item?.name ? item : null;
  }
  return result;
}

export function equippedArmorPoints(bot: Bot) {
  let points = 0;
  for (const item of Object.values(equippedArmor(bot)))
    if (item?.name) points += armorPointsFor(item.name);
  return points;
}

function inventoryAvailable(bot: Bot) {
  if (typeof bot.health === "number" && bot.health <= 0) return false;
  if (bot.currentWindow || eating(bot)) return false;
  if (bot.inventory?.selectedItem) return false;
  return true;
}

/** Equip carried armor upgrades one piece at a time. Never opens or shares an
 * occupied window, never competes with an active meal, and swallows equip
 * failures so callers in the combat loop keep their normal control flow. */
export async function equipBestArmor(
  bot: Bot,
  allowed: () => boolean = () => true,
  supervisor?: ControlSupervisor,
) {
  return await withControlLease(
    bot,
    supervisor ?? supervisorForBot(bot),
    async (lease) => {
      const equipped: string[] = [];
      const failed = new Set<ArmorSlot>();
      const done = new Set<ArmorSlot>();
      for (let pass = 0; pass < ARMOR_SLOTS.length; pass++) {
        if (!inventoryAvailable(bot) || !allowed()) break;
        let items: ArmorItem[] = [];
        try {
          items = bot.inventory?.items?.() ?? [];
        } catch {
          break;
        }
        const choice = bestArmor(items, equippedArmor(bot))
          .filter((upgrade) => !failed.has(upgrade.slot) && !done.has(upgrade.slot))[0];
        if (!choice) break;
        const live = items.find((item) => item === choice.item) ??
          items.find((item) => item.slot === choice.item.slot && item.name === choice.item.name);
        if (!live) break;
        if (!inventoryAvailable(bot) || !allowed()) break;
        try {
          await runControlAction(
            bot,
            () => bot.equip(live as unknown as Item, choice.slot),
            { cleanup: "use" },
          );
          equipped.push(live.name);
          done.add(choice.slot);
        } catch (error) {
          if (error instanceof ControlStaleError) throw error;
          lease?.check();
          failed.add(choice.slot);
        }
      }
      return equipped;
    },
    { category: "use", label: "equip-armor" },
  );
}
