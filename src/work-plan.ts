import type { WorkshopAction } from "./mission.ts";
import type { Point } from "./world.ts";

export type WorkshopWork = {
  action: WorkshopAction;
  reason: string;
  startedAt: number;
  lastProgressAt: number;
  lastResult?: string;
  stalledSlices: number;
  retryAt?: number;
};

export type WorkResult = {
  status: "progress" | "running" | "complete" | "waiting" | "blocked";
  detail: string;
};

export function updateWork(
  work: WorkshopWork,
  result: WorkResult,
  now = Date.now(),
) {
  work.lastResult = result.detail;
  work.retryAt = result.status === "waiting" ? now + 10000 : undefined;
  if (result.status === "progress" || result.status === "complete") {
    work.lastProgressAt = now;
    work.stalledSlices = 0;
  } else if (result.status !== "waiting") {
    work.stalledSlices++;
  }
  return (
    result.status === "complete" ||
    result.status === "blocked" ||
    (work.stalledSlices >= 3 && now - work.lastProgressAt >= 180000)
  );
}

export type FarmPass = {
  phase: "field" | "collect" | "bake" | "store";
  pending: Point[];
  crop?: { at: Point; wheatBefore: number };
  unsown?: Point[];
  harvested: number;
  wheatBefore?: number;
  replanted: number;
  baked: number;
  skipped: number;
};

export type MineTrip = {
  goal: string;
  item: "raw_iron" | "diamond" | "cobblestone";
  target: number;
  best: number;
  startedAt: number;
  lastYieldAt: number;
  routeStartedAt?: number;
};

export function tripStock(
  trip: Pick<MineTrip, "item">,
  stock: Record<string, number>,
  smelting = 0,
) {
  return (
    (stock[trip.item] ?? 0) +
    (trip.item === "raw_iron" ? (stock.iron_ingot ?? 0) + smelting : 0)
  );
}

export function observeTrip(trip: MineTrip, carried: number, now = Date.now()) {
  if (carried > trip.best) {
    trip.best = carried;
    trip.lastYieldAt = now;
  }
  return carried >= trip.target;
}

export const fieldMeals = 8;
export const pantryMeals = 24;
