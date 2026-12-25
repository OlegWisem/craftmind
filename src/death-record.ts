import type { Point } from "./world.ts";

export type ItemStack = { name: string; count: number };
export type Death = {
  at: number;
  position: Point;
  tries?: number;
  retryAt?: number;
  /** Durable carried-inventory snapshot captured at death (merged by name). */
  inventory?: ItemStack[];
  /** Cumulative, verified items recovered toward the snapshot. */
  recovered?: ItemStack[];
};
export type RecoveryOutcome =
  | "recovered" // Items were collected or the grave was emptied.
  | "skipped" // Nothing to do: expired, outside the zone, or no record.
  | "unsafe" // Too dangerous right now; try again later.
  | "failed"; // An error interrupted the attempt.

export const DEATH_WINDOW_MS = 20 * 60000;
export const DEATH_MAX_TRIES = 6;

function normalizeStacks(
  items: readonly { name?: unknown; count?: unknown }[] | undefined,
): ItemStack[] {
  const counts = new Map<string, number>();
  for (const item of items ?? []) {
    if (!item || typeof item.name !== "string" || !item.name) continue;
    const raw = Number(item.count ?? 0);
    if (!Number.isFinite(raw) || raw <= 0) continue;
    const count = Math.floor(raw);
    if (count <= 0) continue;
    counts.set(item.name, (counts.get(item.name) ?? 0) + count);
  }
  return [...counts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, count]) => ({ name, count }));
}

/** Convert inventory items into a compact, JSON-durable stack snapshot. */
export function inventorySnapshot(
  items: readonly { name?: unknown; count?: unknown }[],
): ItemStack[] {
  return normalizeStacks(
    items.map((item) => ({
      name: item?.name,
      count: item?.count ?? 1,
    })),
  );
}

export const snapshotInventory = inventorySnapshot;

/** Merge and normalize stack lists (duplicate names are summed). */
export function mergeStacks(
  ...lists: readonly (readonly { name?: unknown; count?: unknown }[] | undefined)[]
): ItemStack[] {
  return normalizeStacks(lists.flatMap((list) => list ?? []));
}

function stackCount(stacks: readonly ItemStack[], name: string) {
  return stacks.find((stack) => stack.name === name)?.count ?? 0;
}

export type RecoveryAccounting = {
  recovered: ItemStack[];
  missing: ItemStack[];
  expired: ItemStack[];
  totals: {
    carried: number;
    recovered: number;
    missing: number;
    expired: number;
  };
  /** True only when every carried item in the snapshot was recovered. */
  complete: boolean;
  /** True once the recovery is either complete or expired. */
  resolved: boolean;
};

/** Exact accounting of a death snapshot against verified recovered stacks.
 * Recovered quantities are bounded by the snapshot; extra items picked up are
 * not allowed to mask unrecovered carried items. */
export function accountRecovery(
  snapshot: readonly ItemStack[] | undefined,
  recovered: readonly ItemStack[] | undefined,
  expired = false,
): RecoveryAccounting {
  const carried = normalizeStacks(snapshot);
  const recoveredMap = new Map(normalizeStacks(recovered).map((s) => [s.name, s.count]));
  const recoveredOut: ItemStack[] = [];
  const missingOut: ItemStack[] = [];
  const expiredOut: ItemStack[] = [];
  let carriedTotal = 0,
    recoveredTotal = 0,
    missingTotal = 0,
    expiredTotal = 0;
  for (const stack of carried) {
    carriedTotal += stack.count;
    const got = Math.min(stack.count, recoveredMap.get(stack.name) ?? 0);
    if (got > 0) {
      recoveredOut.push({ name: stack.name, count: got });
      recoveredTotal += got;
    }
    const remaining = stack.count - got;
    if (remaining > 0) {
      const target = expired ? expiredOut : missingOut;
      target.push({ name: stack.name, count: remaining });
      if (expired) expiredTotal += remaining;
      else missingTotal += remaining;
    }
  }
  const complete = carriedTotal === recoveredTotal;
  return {
    recovered: recoveredOut,
    missing: missingOut,
    expired: expiredOut,
    totals: {
      carried: carriedTotal,
      recovered: recoveredTotal,
      missing: missingTotal,
      expired: expiredTotal,
    },
    complete,
    resolved: complete || expired,
  };
}

/** Add verified recovered stacks to a death record, bounded by its snapshot
 * when one exists. Returns a new record so caller persistence stays explicit. */
export function recordRecovered(
  death: Death,
  recovered: readonly ItemStack[] | undefined,
): Death {
  const snapshot = normalizeStacks(death.inventory);
  const merged = mergeStacks(death.recovered, recovered);
  const bounded = snapshot.length
    ? merged
        .map((stack) => ({
          name: stack.name,
          count: Math.min(stack.count, stackCount(snapshot, stack.name)),
        }))
        .filter((stack) => stack.count > 0)
    : merged;
  return bounded.length
    ? { ...death, recovered: bounded }
    : { ...death, recovered: [] };
}

/** Accounting for a persisted death record. Pass expired=true when the retry
 * window or try budget is exhausted so unrecovered items are reported lost. */
export function deathAccounting(
  death: Death | undefined,
  expired = false,
): RecoveryAccounting {
  return accountRecovery(death?.inventory, death?.recovered, expired);
}

export function deathExpired(death: Death | undefined, now: number) {
  return !!death && (
    now - death.at >= DEATH_WINDOW_MS ||
    (death.tries ?? 0) >= DEATH_MAX_TRIES
  );
}

// Decide what to remember after a recovery attempt. The record is the only
// pointer to lost items, so it is dropped only when the attempt succeeded, was
// unnecessary, or ran out of retries. A death that happened during the
// attempt is always kept: the attempt cannot have covered it.
export function settleDeath(
  attempted: Death | undefined,
  latest: Death | undefined,
  outcome: RecoveryOutcome,
  now: number,
): { keep: Death | undefined; retry: boolean } {
  if (latest && latest !== attempted) return { keep: latest, retry: true };
  if (!latest || outcome === "recovered" || outcome === "skipped")
    return { keep: undefined, retry: false };
  const tries = (latest.tries ?? 0) + 1;
  if (tries >= DEATH_MAX_TRIES || now - latest.at >= DEATH_WINDOW_MS)
    return { keep: undefined, retry: false };
  const retryAt = now + Math.min(120000, 10000 * 2 ** (tries - 1));
  return { keep: { ...latest, tries, retryAt }, retry: true };
}
