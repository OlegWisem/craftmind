// Shared observation primitives for chest transfers. These helpers only
// compare item stacks and observed counts; callers keep their own lease,
// permission, capacity and ledger rules.
export type ChestItem = {
  name?: string;
  type?: number;
  metadata?: number | null;
  count?: number;
  stackSize?: number;
};

export type ChestItemFilter = {
  name?: string;
  type?: number;
  metadata?: number | null;
};

export type ChestTransferDirection = "deliver" | "retrieve";

export function matchesChestItem(item: ChestItem, filter: ChestItemFilter) {
  if (filter.name !== undefined && item.name !== filter.name) return false;
  if (filter.type !== undefined && Number(item.type) !== filter.type)
    return false;
  if (filter.metadata !== undefined) {
    const expected = filter.metadata === null ? 0 : Number(filter.metadata);
    if (Number(item.metadata ?? 0) !== expected) return false;
  }
  return true;
}

export function countChestItems(
  items: readonly ChestItem[],
  filter: ChestItemFilter,
) {
  return items
    .filter((item) => matchesChestItem(item, filter))
    .reduce((sum, item) => sum + Math.max(0, Number(item.count ?? 0)), 0);
}

export function slotRoom(
  items: readonly ChestItem[],
  filter: ChestItemFilter,
  emptySlots: number,
  stackSize = 64,
) {
  const partial = items
    .filter((item) => matchesChestItem(item, filter))
    .reduce(
      (sum, item) =>
        sum +
        Math.max(
          0,
          Number(item.stackSize ?? stackSize) - Number(item.count ?? 0),
        ),
      0,
    );
  return partial + Math.max(0, emptySlots) * stackSize;
}

export function containerRoom(
  items: readonly ChestItem[],
  filter: ChestItemFilter,
  slots: number,
  stackSize = 64,
) {
  const occupied = items.filter((item) => item && item.name).length;
  return slotRoom(items, filter, Math.max(0, slots - occupied), stackSize);
}

export function chestTransferDeltas(
  direction: ChestTransferDirection,
  opening: { chestBefore: number; carriedBefore: number },
  current: { chestNow: number; carriedNow: number },
) {
  const chestDelta =
    direction === "deliver"
      ? current.chestNow - opening.chestBefore
      : opening.chestBefore - current.chestNow;
  const carriedDelta =
    direction === "deliver"
      ? opening.carriedBefore - current.carriedNow
      : current.carriedNow - opening.carriedBefore;
  return {
    chestDelta,
    carriedDelta,
    equal: chestDelta === carriedDelta,
  };
}
