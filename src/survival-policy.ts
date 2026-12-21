export const hostile =
  /^(zombie|zombie_villager|skeleton|stray|bogged|creeper|spider|cave_spider|drowned|witch|husk|phantom|pillager|vindicator|warden|silverfish|slime|ravager|endermite|breeze)$/;

export function isNight(time: number | null) {
  return time !== null && (time >= 12000 || time < 1000);
}
export function durable(item: {
  durabilityUsed?: number;
  maxDurability?: number;
}) {
  return (
    item.maxDurability == null ||
    item.maxDurability - (item.durabilityUsed ?? 0) > 8
  );
}

// A positive count goes into the chest. Keep a full replanting and a few
// meals on hand. Withdraw only at the low watermark to avoid oscillation.
export function pantryTransfer(
  item: "bread" | "wheat_seeds",
  carried: number,
  stored: number,
  plots: number,
) {
  const seeds = item === "wheat_seeds";
  const keep = seeds ? plots : 4;
  if (carried <= (seeds ? 0 : 1)) return -Math.min(stored, keep - carried) || 0;
  if (carried < keep + (seeds ? 4 : 2)) return 0;
  return Math.max(0, Math.min(carried - keep, keep * 2 - stored));
}
