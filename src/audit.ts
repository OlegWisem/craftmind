import type { Store } from "./store.ts";
export function audit(
  db: Store,
  start: number,
  hours: number,
  now = Date.now(),
) {
  const end = Math.min(now, start + hours * 3600000);
  const rows = db.db
    .prepare("select * from log where t>=? and t<=? order by t")
    .all(start, end);
  const count = (k: string) => rows.filter((r) => r.kind === k).length;
  const samples = rows.filter((r) => r.kind === "snapshot");
  const measures = samples.map((r) => JSON.parse(String(r.detail)));
  const times = [start, ...samples.map((r) => Number(r.t)), end];
  const gap = Math.max(0, ...times.slice(1).map((t, i) => t - times[i]));
  const min = (k: string) =>
    samples.length ? Math.min(...measures.map((r) => r[k])) : null;
  return {
    hours,
    finished: end >= start + hours * 3600000,
    samples: samples.length,
    largestGapSeconds: Math.round(gap / 1000),
    started: new Date(start).toISOString(),
    last: new Date(end).toISOString(),
    minHealth: min("hp"),
    minFood: min("food"),
    deaths: count("death"),
    disconnects: count("disconnect"),
    skillErrors: count("skill_error"),
    stockErrors: count("stock_error"),
    stocked: count("stock"),
    survivalErrors: count("survival_error"),
    watchdogs: count("watchdog"),
    aiErrors: count("ai_error"),
    calls: count("codex"),
    completed: count("done"),
    blocked: count("blocked"),
    cropsSown: count("sow"),
    cropsHarvested: count("harvest"),
    breadsCrafted: count("bread"),
    treesReplanted: count("replant"),
    quarryBlocks: count("quarry"),
    shelterEntries: count("shelter_enter"),
    shelterExits: count("shelter_exit"),
    safetyLogouts: count("safety_logout"),
    activeSamples: measures.filter(
      (r) =>
        ![
          "idle",
          "paused",
          "backoff",
          "waiting for AI",
          "waiting for zone",
          "waiting for harvest",
          "sheltering",
          "recovering",
        ].includes(r.activity),
    ).length,
  };
}
