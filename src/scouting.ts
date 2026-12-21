import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import { isNight } from "./survival-policy.ts";

export type Resource =
  | "food"
  | "spruce_log"
  | "dark_oak_log"
  | "oak_log"
  | "birch_log"
  | "jungle_log"
  | "acacia_log"
  | "white_wool"
  | "clay"
  | "timber";
export const radius = 1000;
export const horizontal = (a: Vec3, b: Vec3) =>
  Math.hypot(a.x - b.x, a.z - b.z);
export const dusk = (time: number) => isNight(time) || time >= 11000;

export function purpose(
  stock: Record<string, number>,
  goals: Record<string, number>,
  round: number,
  wood?: string,
): Resource | undefined {
  const count = (n: string) => stock[n] ?? 0;
  const needs: Resource[] = [];
  const woodSpecies =
    wood && !["spruce", "dark_oak"].includes(wood) &&
    ["oak", "birch", "jungle", "acacia", "mangrove", "cherry"].includes(wood)
      ? wood
      : undefined;
  if (woodSpecies) {
    if (count(woodSpecies + "_log") < goals.dark_wood_logs)
      needs.push((woodSpecies + "_log") as Resource);
  } else if (count("spruce_log") + count("dark_oak_log") < goals.dark_wood_logs)
    needs.push("spruce_log", "dark_oak_log");
  if (count("clay") * 4 + count("clay_ball") < goals.clay_blocks * 4)
    needs.push("clay");
  if (
    ["oak", "birch", "acacia", "jungle"].reduce(
      (n, k) => n + count(k + "_log"),
      0,
    ) < goals.other_wood_logs
  )
    needs.push("timber");
  return needs[round % needs.length];
}

export function destination(
  base: Vec3,
  round: number,
  range: number,
  known: Vec3[],
  minDistance = 32,
) {
  const saved = known.find(
    (p) => horizontal(base, p) > minDistance && horizontal(base, p) <= range,
  );
  if (saved) return saved;
  const angle = round * 2.399963229728653;
  return base.offset(
    Math.trunc(range * Math.cos(angle)),
    0,
    Math.trunc(range * Math.sin(angle)),
  );
}

// Try short routes in loaded chunks. A sideways detour can go around a pond.
export function waypoints(from: Vec3, to: Vec3, base: Vec3) {
  const angle = Math.atan2(to.z - from.z, to.x - from.x);
  const d = Math.min(24, horizontal(from, to));
  return [0, 0.65, -0.65, 1.3, -1.3]
    .map((offset) =>
      from
        .offset(
          Math.round(d * Math.cos(angle + offset)),
          0,
          Math.round(d * Math.sin(angle + offset)),
        )
        .floored(),
    )
    .filter((p) => horizontal(p, base) <= radius - 2);
}

const interests = [
  "spruce_log",
  "dark_oak_log",
  "oak_log",
  "birch_log",
  "jungle_log",
  "acacia_log",
  "clay",
  "sand",
  "diorite",
  "coal_ore",
  "iron_ore",
  "deepslate",
  "cobbled_deepslate",
  "blackstone",
  "pumpkin",
  "melon",
  "sweet_berry_bush",
];
export function observe(b: Bot, note: (p: Vec3, name: string) => void) {
  const found = new Map<string, Vec3>();
  for (const name of interests) {
    const id = b.registry.blocksByName[name]?.id;
    if (id == null) continue;
    const points = b.findBlocks({ matching: id, maxDistance: 26, count: 4 });
    for (const p of points) {
      note(p, name);
      if (!found.has(name)) found.set(name, p);
    }
  }
  return found;
}

export type Trip = {
  goal: Resource;
  dest: Vec3;
  start: number;
  failures: number;
  returning: boolean;
  best: number;
  stalled: number;
  prepared: boolean;
};
type Session = {
  trip?: Trip;
  roof?: import("./house-procurement.ts").RoofTrip;
  delays: Map<string, number>;
  next: number;
  nextFood: number;
  round: number;
  hunt: number;
  mineFailures: number;
};
const sessions = new WeakMap<object, Session>();
export function session(owner: object, round: number) {
  let current = sessions.get(owner);
  if (!current) {
    current = { delays: new Map(), next: 0, nextFood: 0, round, hunt: 0, mineFailures: 0 };
    sessions.set(owner, current);
  }
  return current;
}

// Short food foraging must remain available when there are no rations.
// Long material expeditions require a verified pack even when AI requested one.
export function materialReadiness(goal: Exclude<Resource, "food">, x: {
  known: boolean; health: number; food: number; meals: number;
  slots: number; torches: number; pick: boolean; axe: boolean;
}) {
  if (!x.known) return "audit";
  if (x.health < 14 || x.food < 14 || x.meals < 2) return "food";
  if (x.slots < 4) return "storage";
  if (!x.pick) return "pick";
  if (goal !== "clay" && goal !== "white_wool" && !x.axe) return "axe";
  if (x.torches < 4) return "lights";
  return undefined;
}

type Stock = Record<string, number>;
type CargoSnapshot = { carried: Stock; stored: Stock; complete: boolean };

export function cargoItems(goal: Exclude<Resource, "food">) {
  if (goal === "white_wool") return ["white_wool"];
  if (goal === "clay") return ["clay_ball"];
  if (goal === "timber") return ["oak_log", "birch_log", "acacia_log", "jungle_log"];
  if (goal.endsWith("_log") && !["spruce_log", "dark_oak_log"].includes(goal))
    return [goal];
  return ["spruce_log", "dark_oak_log"];
}

// Only record a receipt when the same material left the pack and arrived
// in fully audited storage. Do not credit supplies already carried at departure.
export function deliveredCargo(
  goal: Exclude<Resource, "food">,
  gained: number,
  before: CargoSnapshot,
  after: CargoSnapshot,
) {
  if (!before.complete || !after.complete || gained <= 0) return 0;
  let received = 0;
  for (const item of cargoItems(goal)) {
    const removed = (before.carried[item] ?? 0) - (after.carried[item] ?? 0);
    const added = (after.stored[item] ?? 0) - (before.stored[item] ?? 0);
    if (removed !== added || added < 0) return 0;
    received += added;
  }
  return Math.min(received, gained);
}
