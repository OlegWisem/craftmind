import { Vec3 } from "vec3";

// Scan a small neighbourhood of the feet, not entire loaded chunks. Stay
// close enough to collect drops without chasing them across the cave.
const offsets: Vec3[] = [];
for (let x = -2; x <= 2; x++)
  for (let z = -2; z <= 2; z++)
    for (let y = -1; y <= 3; y++) {
      if (x === 0 && z === 0 && y <= 1) continue;
      if (x * x + z * z > 4 || (y === 3 && x * x + z * z > 1)) continue;
      offsets.push(new Vec3(x, y, z));
    }
offsets.sort((a, b) => a.norm() - b.norm());

export type OreGoal = "iron" | "diamond" | "stone";
export type BlockPredicate = (name: string, position: Vec3) => boolean;
export type BlockTarget =
  | OreGoal
  | string
  | BlockPredicate
  | {
      name?: string | readonly string[];
      match?: BlockPredicate;
      predicate?: BlockPredicate;
    };

const stoneBlocks =
  /^(?:stone|cobblestone|deepslate|cobbled_deepslate|andesite|diorite|granite|tuff|calcite|blackstone)$/;

function oreKind(name: string) {
  if (!name.endsWith("_ore")) return undefined;
  return name.replace(/^deepslate_/, "").slice(0, -4);
}

function targetMatcher(goal: BlockTarget): BlockPredicate {
  if (typeof goal === "function") return goal;
  if (typeof goal === "object") {
    const predicate = goal.match ?? goal.predicate;
    const names =
      typeof goal.name === "string"
        ? [goal.name]
        : goal.name
          ? [...goal.name]
          : undefined;
    return (name, position) =>
      (!names || names.includes(name)) &&
      (!predicate || predicate(name, position));
  }
  if (goal === "stone") return (name) => stoneBlocks.test(name);
  if (goal === "iron" || goal === "diamond")
    return (name) => oreKind(name) === goal;
  return (name) => name === goal;
}

export function routeOre(
  feet: Vec3,
  goal: BlockTarget,
  reserves: { coal: boolean; gold: boolean },
  read: (p: Vec3) => string | undefined,
  reachable: (p: Vec3) => boolean,
) {
  const semantic = goal === "iron" || goal === "diamond" || goal === "stone";
  const matches = targetMatcher(goal);
  const primary: Vec3[] = [],
    secondary: Vec3[] = [];
  for (const delta of offsets) {
    const p = feet.plus(delta);
    const name = read(p);
    if (!name) continue;
    if (semantic) {
      const kind = oreKind(name);
      if (!kind) {
        if (matches(name, p)) primary.push(p);
        continue;
      }
      if (kind === "diamond") {
        if (reachable(p)) return p;
      } else if (kind === goal) primary.push(p);
      else if (
        (kind === "coal" && reserves.coal) ||
        (kind === "gold" && reserves.gold)
      )
        secondary.push(p);
      continue;
    }
    if (matches(name, p)) primary.push(p);
  }
  return primary.find(reachable) ?? secondary.find(reachable);
}

// A route is interrupted only for a verified face, never for a path error.
// walkGoal releases movement in finally before we touch the block.
export class RouteOre extends Error {
  collect: () => Promise<void>;
  constructor(collect: () => Promise<void>) {
    super("ore beside route");
    this.collect = collect;
  }
}

// Some 26.1 registries report the negative harvest tag instead of the
// mining category for ores. Keep the tool eligibility, hardness, effects
// and timing calculation in Mineflayer. Never mutate the shared registry.
export function oreForPick<
  T extends {
    name: string;
    material?: string | null;
    canHarvest: (id: number) => boolean;
  },
>(block: T, held?: { name: string; type: number }): T {
  if (
    block.material !== "incorrect_for_wooden_tool" ||
    !/^(deepslate_)?(iron|gold|copper|diamond|redstone|emerald|lapis)_ore$/.test(
      block.name,
    ) ||
    !held?.name.endsWith("_pickaxe") ||
    !block.canHarvest(held.type)
  )
    return block;
  return Object.assign(Object.create(block), { material: "mineable/pickaxe" });
}
