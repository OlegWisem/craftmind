import type { Job } from "./store.ts";

// Only the head of the queue may take the controls. Other recipes still go
// through the general task executor.
export function miningOrder(tasks?: Job[]) {
  const job = tasks?.find(
    (t) => t.status === "queued" || t.status === "running",
  );
  const plan = job?.plan;
  if (
    !job ||
    !plan ||
    plan.action !== "collect" ||
    !["raw_iron", "diamond", "cobblestone"].includes(plan.item)
  )
    return;
  return { job, item: plan.item, amount: plan.count };
}

export type MiningOrder = NonNullable<ReturnType<typeof miningOrder>>;

export function shortIronOreDetour(block: string, fuel: number) {
  const ore = block.replace(/^deepslate_/, "");
  return ore === "iron_ore" || (ore === "coal_ore" && fuel < 4);
}

// Persist the initial baseline before the first action. A login or a change
// of route must not add another requested batch to the target.
export function observeOrder(
  order: MiningOrder,
  carried: number,
  save: () => void,
) {
  const { job, item, amount } = order;
  job.target ??= carried + amount;
  const progress = carried + "/" + job.target + " " + item;
  const done = carried >= job.target;
  const status = done ? "done" : "running";
  if (job.status !== status || job.progress !== progress) {
    job.status = status;
    job.progress = progress;
    job.failures = 0;
    delete job.error;
    save();
  }
  return done;
}

export function orderFailure(order: MiningOrder, save: () => void) {
  const job = order.job;
  job.error = "No verified mining progress. Check route, provisions and tools.";
  if (++job.failures >= 4) job.status = "blocked";
  save();
  return job.status === "blocked";
}
