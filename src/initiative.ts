import type { Stock } from "./smithy.ts";
export const activities = [
  "shelter",
  "store",
  "lighting",
  "garden",
  "plan-house",
  "timber",
  "mine",
  "deep",
  "farm",
  "lights",
  "audit",
  "new-mine",
  "explore",
] as const;
export type Activity = (typeof activities)[number];
export type Situation = {
  night: boolean;
  deep: boolean;
  home: boolean;
  carry: Stock;
  bank: Stock;
  wood: string;
  slots: number;
  lit: boolean;
  flowers: boolean;
  field: boolean;
  land: boolean;
  estate: boolean;
  forest: boolean;
  health: number;
  food: number;
  meals: number;
  inventoryKnown: boolean;
  pantryEmpty?: boolean;
  allowRisk?: boolean;
  canExplore?: boolean;
  canRelocate?: boolean;
  crops?: { planned: number; planted: number; ripe: number };
};
const woods = ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak"];
export function priorities(x: Situation): Activity[] {
  const n = (item: string) => x.carry[item] ?? 0;
  const total = (item: string) => n(item) + (x.bank[item] ?? 0);
  const sumSuffix = (suffix: string, source: Stock) =>
    Object.entries(source)
      .filter(([name]) => woods.some((w) => name === w + "_" + suffix))
      .reduce((sum, [, count]) => sum + count, 0);
  const logs = sumSuffix("log", x.carry) + sumSuffix("log", x.bank);
  const planks =
    sumSuffix("planks", x.carry) + sumSuffix("planks", x.bank);
  const next: Activity[] = [];
  // A stack of ore or logs is not a reason to leave the mine; only real
  // slot pressure (or carried coins that belong in the chest) requires it.
  if (x.slots < 5 || (n("gold_nugget") && !x.deep)) return ["store"];
  if (!x.deep) {
    if (!x.inventoryKnown) next.push("store");
    if (!x.lit && n("torch") > 1) next.push("lighting");
    if (
      n("torch") < 8 &&
      (n("coal") || n("charcoal") || logs > 0) &&
      (n("stick") || planks >= 2 || logs > 0)
    )
      next.push("lights");
    if (x.field && x.meals < 8) next.push("farm");
    if (x.flowers) next.push("garden");
    if (x.land && !x.estate) next.push("plan-house");
    if (x.forest && total("raw_iron") + total("iron_ingot") < 48) {
      // Prefer wood only when it is actually useful for sticks, fuel or a
      // building project; a few stored logs are not a reason to keep chopping.
      if (logs + planks < 24) next.push("timber");
    } else if (x.forest && logs + planks < 64) next.push("timber");
  }
  if (x.canExplore && !x.night && !x.deep) next.push("explore");
  if ((x.meals >= 2 || x.allowRisk) && n("torch") >= (x.deep ? 2 : 4)) {
    if (x.canRelocate) next.push("new-mine");
    if (
      total("raw_iron") + total("iron_ingot") < 48 ||
      total("cobblestone") < 192
    )
      next.push("mine");
    if (n("torch") >= (x.deep ? 2 : 8)) next.push("deep");
    if (!next.includes("mine")) next.push("mine");
  }
  if (!x.deep && x.forest && !next.includes("timber") && logs + planks < 24)
    next.push("timber");
  if (x.home) next.push("audit");
  if (!next.length) next.push("audit");
  return [...new Set(next)];
}
export class Initiative {
  private cooldown = new Map<Activity, number>();
  private clock: () => number;
  constructor(clock = Date.now) {
    this.clock = clock;
  }
  choose(s: Situation) {
    return (
      priorities(s).find((t) => (this.cooldown.get(t) ?? 0) <= this.clock()) ??
      "shelter"
    );
  }
  defer(t: Activity, ms = 120000) {
    this.cooldown.set(t, this.clock() + ms);
  }
}
