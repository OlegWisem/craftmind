export const gear = [
  ["iron_pickaxe", 3, null],
  ["iron_chestplate", 8, "torso"],
  ["iron_leggings", 7, "legs"],
  ["iron_boots", 4, "feet"],
  ["iron_helmet", 5, "head"],
  ["iron_axe", 3, null],
  ["iron_shovel", 1, null],
  ["iron_hoe", 2, null],
] as const;
export type Slot = "torso" | "legs" | "feet" | "head";
export type Target = readonly [string, number, Slot | null];
export const upgrades: Target[] = [
  ...gear,
  ["iron_sword", 2, null],
  ...[gear[0], ["iron_sword", 2, null] as const, ...gear.slice(1)].map(
    ([n, c, s]) => [n.replace("iron_", "diamond_"), c, s] as const,
  ),
];
export function remaining(
  count: (name: string) => number,
  worn: (slot: Slot) => string | undefined,
) {
  return upgrades.filter(([name, , slot]) => {
    const [tier, kind] = name.split("_");
    return !(
      tier === "iron"
        ? ["iron", "diamond", "netherite"]
        : ["diamond", "netherite"]
    ).some((t) => {
      const item = t + "_" + kind;
      return count(item) > 0 || (slot && worn(slot) === item);
    });
  });
}
// Save diamonds for the first missing upgrade, even if a later recipe is cheaper.
export function affordableDiamond(targets: Target[], diamonds: number) {
  const next = targets.find(([name]) => name.startsWith("diamond_"));
  return next && diamonds >= next[1] ? next : undefined;
}
export function supplyPlan(targets: Target[], count: (name: string) => number) {
  const need = (tier: string) =>
    targets.reduce(
      (sum, [name, n]) => sum + (name.startsWith(tier + "_") ? n : 0),
      0,
    );
  const iron = Math.max(0, need("iron") - count("iron_ingot"));
  const sticks = targets.reduce(
    (n, [name, , slot]) => n + (slot ? 0 : name.endsWith("_sword") ? 1 : 2),
    0,
  );
  return {
    next: (affordableDiamond(targets, count("diamond")) ?? targets[0])?.[0] ?? "complete",
    raw_iron: Math.max(0, iron - count("raw_iron")),
    smelt: iron,
    diamond: Math.max(0, need("diamond") - count("diamond")),
    stick: Math.max(0, sticks - count("stick")),
  };
}
export type Snapshot = {
  night: boolean;
  deep: boolean;
  indoors: boolean;
  slots: number;
  coins: number;
  torch: number;
  food: number;
  logs: number;
  planks: number;
  sticks: number;
  coal: number;
  raw: number;
  ingots: number;
  diamonds: number;
  target?: Target;
  bench: boolean;
  picks: number;
  stone: number;
};
export function decide(x: Snapshot) {
  const target = x.target;
  if (x.food < 10) return "hungry";
  if (!target) return "finish";
  if (x.slots < 4 || (x.coins > 0 && !x.deep)) return "store";
  const iron = target[0].startsWith("iron_");
  const ready = (iron ? x.ingots : x.diamonds) >= target[1];
  const smelt =
    iron && !ready && x.raw > 0 && (x.raw + x.ingots >= target[1] || !x.deep);
  const needTool = !ready && !smelt && !x.picks;
  const needLight = !ready && !smelt && x.torch < (x.deep ? 2 : iron ? 4 : 8);
  const needSticks =
    (ready &&
      target[0] !== "iron_ingot" &&
      !target[2] &&
      x.sticks < (target[0].endsWith("_sword") ? 1 : 2)) ||
    (needTool && x.sticks < 2) ||
    (needLight && !x.sticks);
  const needFuel = (smelt || needLight) && !x.coal;
  if (!x.bench && !x.deep && x.planks + x.logs * 4 >= 4)
    return "bench";
  if (
    (needSticks && x.planks < 2) ||
    (needFuel && x.planks < (needSticks ? 3 : 1))
  ) {
    if (x.logs > (needLight && !x.coal ? 1 : 0)) return "planks";
    return "timber";
  }
  if (needLight && !x.coal && !x.logs) return "timber";
  if (ready || smelt) return "forge";
  if (needTool) return x.stone >= 3 ? "spare" : "withdraw";
  if (needLight) return "lights";
  return iron ? "mine" : "deep";
}

// Take only the missing part of the current recipe. The caller must verify
// the actual chest again, since another player may have used its contents.
const woods = ["oak", "spruce", "birch", "jungle", "acacia", "dark_oak"];
export function recipeSupply(
  target: Target | undefined,
  carry: Record<string, number>,
  bank: Record<string, number>,
  wood: string,
) {
  if (!target) return;
  const [name, cost, slot] = target;
  const iron = name.startsWith("iron_");
  const metal = iron ? "iron_ingot" : "diamond";
  const missing = cost - (carry[metal] ?? 0);
  const take = (item: string, n: number) => {
    const quantity = Math.min(bank[item] ?? 0, n);
    if (quantity > 0) return { item, quantity };
  };
  const species = (w: string) => [...new Set([w, ...woods])];
  const takeAny = (suffix: "planks" | "log", n: number) => {
    for (const w of species(wood)) {
      const item = w + "_" + suffix;
      const found = take(item, n);
      if (found) return found;
    }
  };
  const carryAny = (suffix: "planks" | "log", n = 1) =>
    species(wood).some((w) => (carry[w + "_" + suffix] ?? 0) >= n);
  if (missing > 0) {
    const ready = take(metal, missing);
    if (ready || !iron) return ready;
    const raw = carry.raw_iron ?? 0;
    const ore = take("raw_iron", missing - raw);
    if (ore || !raw) return ore;
    if (
      !carry.coal &&
      !carry.charcoal &&
      !carryAny("planks")
    )
      return (
        take("coal", 1) ??
        take("charcoal", 1) ??
        takeAny("planks", 2) ??
        (!carryAny("log") ? takeAny("log", 1) : undefined)
      );
    return;
  }
  if (name === "iron_ingot") return;
  const sticks = name.endsWith("_sword") ? 1 : 2;
  if (
    !slot &&
    (carry.stick ?? 0) < sticks &&
    !carryAny("planks", 2) &&
    !carryAny("log")
  )
    return (
      take("stick", sticks - (carry.stick ?? 0)) ??
      takeAny("planks", 2) ??
      takeAny("log", 1)
    );
}

// A low-health player at home may still safely take a missing recipe item
// from their own chest; forcing a trip back underground without allowing the
// withdraw loops forever (deep -> store -> deep).
export function canRestockFromChests(x: {
  inventoryKnown: boolean;
  deep: boolean;
  hasTarget: boolean;
  action: string;
  health: number;
  food: number;
  slots: number;
  distance: number;
  threat: boolean;
}) {
  return (
    x.inventoryKnown &&
    !x.deep &&
    x.hasTarget &&
    x.action !== "store" &&
    x.action !== "hungry" &&
    x.health >= 8 &&
    x.food >= 12 &&
    x.slots >= 4 &&
    x.distance <= 12 &&
    !x.threat
  );
}

// Return for stored diamonds only when the bank can actually supply some.
export function needsDiamondRestock(
  deep: boolean,
  upgrade: string | undefined,
  target: string | undefined,
  carried: number,
  cost: number,
  stored: number,
) {
  return (
    deep &&
    !!upgrade &&
    target === upgrade &&
    carried < cost &&
    stored > 0
  );
}

// A full player with the recipe already available can make essential gear
// before setting out for more food. A stock target alone is not a recipe.
export function gearReadyAtHome(
  target: Target | undefined,
  stock: Record<string, number>,
  health: number,
  food: number,
) {
  if (!target || target[0] === "iron_ingot" || health < 14 || food < 16) return false;
  const [name, cost, slot] = target;
  if ((stock[name] ?? 0) > 0) return true;
  const metal = name.startsWith("diamond_") ? "diamond" : "iron_ingot";
  return (stock[metal] ?? 0) >= cost &&
    (!!slot || (stock.stick ?? 0) >= (name.endsWith("_sword") ? 1 : 2));
}
