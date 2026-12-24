import type { Point } from "./world.ts";

export type Death = { at: number; position: Point; tries?: number; retryAt?: number };
export type RecoveryOutcome =
  | "recovered" // Items were collected or the grave was emptied.
  | "skipped" // Nothing to do: expired, outside the zone, or no record.
  | "unsafe" // Too dangerous right now; try again later.
  | "failed"; // An error interrupted the attempt.

export const DEATH_WINDOW_MS = 20 * 60000;
export const DEATH_MAX_TRIES = 6;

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
