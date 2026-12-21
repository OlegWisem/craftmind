import type { HouseLayout } from "./house.ts";
import { houseSections } from "./house-section.ts";

type Stock = Record<string, number>;
type Stocktake = { carried: Stock; stored: Stock; complete: boolean };
type Action = {
  kind: "withdraw" | "craft" | "deposit";
  item: string;
  count: number;
};
type Quantity = { carried: number; stored: number };
type Intent = Action & { before: Quantity; raw: Quantity };

export type Supplies = {
  layout: string;
  wall: { item: string; need: number; ready: number; rawNeeded: number };
  beam: { item: string; need: number; ready: number; logs: number };
  reserved: Stock;
  next?: Action;
  pending?: Intent;
};

function quantity(stock: Stocktake, item: string): Quantity {
  return { carried: stock.carried[item] ?? 0, stored: stock.stored[item] ?? 0 };
}

// Count each item once. Only items actually in the checked chests are
// reserved. Items in transit become ready after the deposit is observed.
export function planSupplies(layout: HouseLayout, stock: Stocktake): Supplies {
  if (!stock.complete) throw Error("house stocktake incomplete");
  const { wall, beam } = houseSections(layout);
  const panel = layout.palette.wall,
    log = layout.palette.wood + "_log";
  const finished = "stripped_" + log;
  const w = quantity(stock, panel),
    raw = quantity(stock, "diorite");
  const f = quantity(stock, finished),
    timber = quantity(stock, log);
  const wallReady = Math.min(wall.cells.length, w.stored);
  const remaining = Math.max(0, wall.cells.length - wallReady - w.carried);
  const rawNeeded =
    panel === "polished_diorite" ? Math.ceil(remaining / 4) * 4 : 0;
  const shaped = Math.min(beam.cells.length, f.stored);
  const logs = Math.min(beam.cells.length - shaped, timber.stored);
  const plan: Supplies = {
    layout: wall.hash + "/" + beam.hash,
    wall: { item: panel, need: wall.cells.length, ready: wallReady, rawNeeded },
    beam: {
      item: finished,
      need: beam.cells.length,
      ready: shaped + logs,
      logs,
    },
    reserved: { [panel]: wallReady, [finished]: shaped, [log]: logs },
  };
  if (wallReady < wall.cells.length && w.carried) {
    plan.next = { kind: "deposit", item: panel, count: w.carried };
  } else if (rawNeeded && raw.stored + raw.carried >= rawNeeded) {
    plan.next =
      raw.carried >= 4
        ? { kind: "craft", item: panel, count: 4 }
        : { kind: "withdraw", item: "diorite", count: 4 - raw.carried };
  } else if (shaped < beam.cells.length && f.carried) {
    plan.next = { kind: "deposit", item: finished, count: f.carried };
  } else if (shaped + logs < beam.cells.length && timber.carried) {
    plan.next = { kind: "deposit", item: log, count: timber.carried };
  }
  return plan;
}

export function freeStock(stored: Stock, reserved?: Stock) {
  const available = { ...stored };
  for (const [item, amount] of Object.entries(reserved ?? {}))
    available[item] = Math.max(0, (available[item] ?? 0) - amount);
  return available;
}

function result(intent: Intent, now: Stocktake, recovering = false) {
  const { carried, stored } = quantity(now, intent.item);
  const bag = carried - intent.before.carried,
    bank = stored - intent.before.stored;
  const raw = (now.carried.diorite ?? 0) - intent.raw.carried;
  const rawStock = (now.stored.diorite ?? 0) - intent.raw.stored;
  if (intent.kind === "craft") {
    // The login audit may already have put the finished stack away.
    if (recovering && raw + rawStock === -4 && bag + bank === 4) return "done";
    if (raw === -4 && bag === 4 && !bank && !rawStock) return "done";
  } else {
    const moved = intent.kind === "withdraw" ? bag : bank;
    if (bag === -bank && moved > 0 && moved <= intent.count) return "done";
  }
  if (
    recovering &&
    bag + bank === 0 &&
    (intent.kind !== "craft" || raw + rawStock === 0)
  )
    return "unchanged";
  throw Error("house material transfer needs reconciliation");
}

// A checkpoint is a receipt, never permission to build. Reconcile any
// interrupted operation against a *fresh* inventory before doing more work.
export async function supplyStep(
  layout: HouseLayout,
  prior: Supplies | undefined,
  io: {
    stock: () => Stocktake;
    save: (snapshot: Supplies) => void;
    perform: (action: Action) => Promise<void>;
  },
) {
  const stock = io.stock();
  const plan = planSupplies(layout, stock);
  if (prior?.pending) {
    if (prior.layout !== plan.layout)
      throw Error("house plan changed during transfer");
    if (result(prior.pending, stock, true) === "done") {
      io.save(plan);
      return "reconciled";
    }
  }
  if (!plan.next) {
    if (JSON.stringify(prior) !== JSON.stringify(plan)) io.save(plan);
    return;
  }
  const pending = {
    ...plan.next,
    before: quantity(stock, plan.next.item),
    raw: quantity(stock, "diorite"),
  };
  io.save({ ...plan, pending });
  await io.perform(plan.next);
  const after = io.stock();
  if (!after.complete || result(pending, after) !== "done")
    throw Error("house supply operation unconfirmed");
  io.save(planSupplies(layout, after));
  return pending.kind + ":" + pending.item;
}
