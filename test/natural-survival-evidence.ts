// Pure evidence criteria for the natural survival hour scenario. Keeping these
// independent from the live runner allows short regressions to reject false
// success (crafting conversions, unrelated inventory changes, short timers)
// before spending an hour on the full Java lab.
import type { StrictHome, StrictSurvey } from "./natural-strict.ts";
import {
  taskOperationId,
  workOperationId,
  type CompletionRecord,
} from "../src/completion.ts";

export type ConsumedEvent = {
  item?: unknown;
  foodBefore?: unknown;
  foodAfter?: unknown;
  countBefore?: unknown;
  countAfter?: unknown;
  confirmedBy?: unknown;
};

export type FoodEvidence = {
  harvestObserved?: boolean;
  replantObserved?: boolean;
  bakeObserved?: boolean;
  farmBaked?: number;
  consumedEvents?: readonly ConsumedEvent[];
  consumedItems?: Record<string, number>;
  surplus?: {
    breadStored?: number;
    chestBread?: number;
    breadCarried?: number;
  } & Record<string, unknown>;
  reserveThroughTrip?: { minDuringTrip?: number } & Record<string, unknown>;
};

export type ReplyProgressBaseline = {
  goal?: string;
  taskId?: number;
  taskTarget?: number;
  taskProgress?: string;
  taskAction?: string;
  workAction?: string;
  workStartedAt?: number;
  workLastProgressAt?: number;
  historyLastKey?: string;
};

export type ReplyProgressSample = {
  goal?: string;
  task?: {
    id?: number;
    target?: number;
    progress?: string;
    plan?: { action?: string };
  };
  work?: {
    action?: string;
    startedAt?: number;
    lastProgressAt?: number;
    lastResult?: string;
  };
  history?: readonly {
    action: string;
    result: string;
    goal?: string;
    operationId?: string;
    taskId?: number;
  }[];
  inventory?: Record<string, number>;
  stored?: Record<string, number>;
};

export type ResumeEvidence = {
  chatMessageSent?: boolean;
  replies?: number;
  sameTaskOrWorkAfterChat?: boolean;
  progressAfterChat?: boolean;
  newResultAfterReply?: boolean;
  milestoneAfter?: string;
};

export type SurvivalWindowEvidence = {
  connectedSeconds?: number;
  connectedMs?: number;
  sameRunnerProcess?: boolean;
  sameConnection?: boolean;
  healthFinal?: number;
  warpReasons?: readonly string[];
};

export type StrictHomeLike = {
  survey?: { ok?: boolean; blockers?: string[] };
  claim?: { ok?: boolean; blockers?: string[] };
  permanent?: { ok?: boolean; blockers?: string[] };
  door?: { ok?: boolean; blockers?: string[] };
  bed?: { ok?: boolean; blockers?: string[] };
  scaffold?: { ok?: boolean; blockers?: string[] };
  respawn?: {
    flag?: boolean;
    ack?: boolean;
    bedVerified?: boolean;
    blockers?: string[];
  };
  blockers?: string[];
};

export type HomeEvidence = {
  worldVerified?: boolean;
  jobDone?: boolean;
  surveyMatchesSite?: boolean;
  respawn?: boolean;
  respawnAck?: boolean;
  bedRecorded?: boolean;
  strict?: StrictHomeLike;
  gameplayConsoleCommands?: string[];
};

export function initialSiteOutcome(
  home: StrictHome | undefined,
  survey: StrictSurvey | undefined,
  position: number[] | undefined,
) {
  const site = home?.site;
  const chosen = survey?.chosen;
  const isPoint = (value: number[] | undefined): value is number[] =>
    Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
  const matches = (a: number[] | undefined, b: number[] | undefined) =>
    isPoint(a) && isPoint(b) && a.every((value, i) => value === b[i]);
  const blockers: string[] = [];
  if (chosen?.reachable !== true) blockers.push("survey-route");
  if (!site || !chosen || !site.wood || site.wood !== chosen.wood ||
      !matches(site.base, chosen.base) || !matches(site.marker, chosen.marker))
    blockers.push("survey-site");
  if (home?.claimed !== true || home.dimension !== "overworld")
    blockers.push("claim");
  const base = site?.base;
  if (!isPoint(position) || !isPoint(base) ||
      Math.hypot(...position.map((value, i) => value - base[i])) > 8)
    blockers.push("arrived");
  return { ok: blockers.length === 0, blockers };
}

export type IronStock = {
  raw: number;
  ingot: number;
  storedRaw: number;
  storedIngot: number;
};

export function ironStockChange(before: IronStock, after: IronStock) {
  const raw = after.raw - before.raw + after.storedRaw - before.storedRaw;
  const ingot = after.ingot - before.ingot + after.storedIngot - before.storedIngot;
  return {
    picked: Math.max(0, raw),
    converted: Math.max(0, ingot),
    stored: Math.max(0, after.storedRaw - before.storedRaw + after.storedIngot - before.storedIngot),
    totalEquivalent: Math.max(0, raw + ingot),
  };
}

export function ironOrderCompleted(
  receipt: CompletionRecord,
  goal: string,
  target: number,
) {
  const progress = progressValue(receipt.progress);
  return receipt.action === "collect" && receipt.goal === goal &&
    receipt.result.startsWith("Verified completion:") && receipt.taskStatus === "done" &&
    receipt.plan?.action === "collect" && receipt.plan.item === "raw_iron" &&
    receipt.plan.count === 3 && receipt.target === target &&
    progress?.target === target && progress.current >= target &&
    receipt.progress?.endsWith(" raw_iron") === true;
}

export function backAtHome(position: number[] | undefined, marker: number[] | undefined) {
  return Array.isArray(position) && position.length === 3 &&
    Array.isArray(marker) && marker.length === 3 &&
    Math.hypot(position[0] - marker[0], position[2] - marker[2]) <= 12 &&
    Math.abs(position[1] - marker[1]) <= 4;
}

export function parseFoodConsumedLine(line: string) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("FOOD_CONSUMED ")) return undefined;
  let data: ConsumedEvent;
  try {
    data = JSON.parse(trimmed.slice("FOOD_CONSUMED ".length)) as ConsumedEvent;
  } catch {
    return undefined;
  }
  const item = typeof data.item === "string" ? data.item : "";
  const foodBefore = Number(data.foodBefore);
  const foodAfter = Number(data.foodAfter);
  const countBefore = Number(data.countBefore);
  const countAfter = Number(data.countAfter);
  const count = countBefore - countAfter;
  // Crafting/baking converts one item into another and never emits this
  // diagnostic. A confirmed meal additionally raises the hunger bar.
  if (
    !item ||
    !Number.isFinite(foodBefore) ||
    !Number.isFinite(foodAfter) ||
    !Number.isFinite(countBefore) ||
    !Number.isFinite(countAfter) ||
    count < 1 ||
    foodAfter <= foodBefore
  )
    return undefined;
  return { item, count, foodBefore, foodAfter, countBefore, countAfter };
}

export function foodOutcome(food: FoodEvidence) {
  const consumed: Record<string, number> = {};
  let consumedMeals = 0;
  for (const event of food.consumedEvents ?? []) {
    const parsed = parseFoodConsumedLine(
      "FOOD_CONSUMED " + JSON.stringify(event),
    );
    if (!parsed) continue;
    consumed[parsed.item] = (consumed[parsed.item] ?? 0) + parsed.count;
    consumedMeals += parsed.count;
  }
  const surplus = food.surplus ?? {};
  const blockers: string[] = [];
  if (!food.harvestObserved) blockers.push("harvest");
  if (!food.replantObserved) blockers.push("replant");
  if (!(food.bakeObserved || (food.farmBaked ?? 0) > 0)) blockers.push("bake");
  if (consumedMeals <= 0) blockers.push("consumed");
  if (
    !((surplus.breadStored ?? 0) > 0 ||
      (surplus.chestBread ?? 0) > 0 ||
      (surplus.breadCarried ?? 0) > 0)
  )
    blockers.push("surplus");
  if (typeof food.reserveThroughTrip?.minDuringTrip !== "number")
    blockers.push("reserve-through-trip");
  return {
    ok: blockers.length === 0,
    blockers,
    consumedMeals,
    consumed,
  };
}

function progressValue(progress: string | undefined) {
  if (!progress) return undefined;
  const match = /^(\d+)\s*\/\s*(\d+)(?:\s+\([^)]*\))?(?:\s|$)/.exec(
    progress.trim(),
  );
  if (!match) return undefined;
  const current = Number(match[1]);
  const target = Number(match[2]);
  if (!Number.isSafeInteger(current) || !Number.isSafeInteger(target))
    return undefined;
  return { current, target };
}

const historyKey = (entry: { action: string; result: string }) =>
  entry.action + "|" + entry.result;

const baselineOperations = (baseline: ReplyProgressBaseline) => {
  const ids = new Set<string>();
  if (baseline.taskId != null) ids.add(taskOperationId(baseline.taskId));
  if (baseline.workAction != null && baseline.workStartedAt != null)
    ids.add(workOperationId({
      action: baseline.workAction,
      startedAt: baseline.workStartedAt,
    }));
  return ids;
};

export function evaluatePostReplyProgress(
  baseline: ReplyProgressBaseline,
  sample: ReplyProgressSample,
) {
  const sameGoal = sample.goal === baseline.goal;
  const sameTask =
    sameGoal &&
    baseline.taskId != null &&
    sample.task?.id === baseline.taskId &&
    (baseline.taskTarget == null || sample.task?.target === baseline.taskTarget);
  const sameWork =
    sameGoal &&
    baseline.workAction != null &&
    sample.work?.action === baseline.workAction &&
    sample.work?.startedAt === baseline.workStartedAt;
  const lastHistory = sample.history?.at(-1);
  const lastKey = lastHistory ? historyKey(lastHistory) : "";
  const expectedActions = new Set(
    [baseline.taskAction, baseline.workAction].filter(
      (action): action is string => typeof action === "string" && !!action,
    ),
  );
  const farmCounts = lastHistory?.result.match(/Harvested (\d+), replanted (\d+), baked (\d+)/i)?.slice(1);
  const hasVerifiedResult = farmCounts
    ? farmCounts.some((value) => Number(value) > 0)
    : !!lastHistory?.result.startsWith("Verified completion:");
  const operations = baselineOperations(baseline);
  const receiptIdentityMatches =
    !!lastHistory &&
    ((lastHistory.operationId !== undefined &&
      operations.has(lastHistory.operationId)) ||
      (baseline.taskId != null && lastHistory.taskId === baseline.taskId));
  const newHistoryResult =
    !!lastHistory &&
    lastKey !== (baseline.historyLastKey ?? "") &&
    expectedActions.has(lastHistory.action) &&
    hasVerifiedResult &&
    receiptIdentityMatches;
  const taskProgressBefore = progressValue(baseline.taskProgress);
  const taskProgressAfter = progressValue(sample.task?.progress);
  const taskProgressAdvanced =
    sameTask &&
    sample.task?.progress !== baseline.taskProgress &&
    !!taskProgressAfter &&
    taskProgressAfter.current > (taskProgressBefore?.current ?? -1);
  const workProgressAdvanced =
    sameWork &&
    typeof sample.work?.lastProgressAt === "number" &&
    typeof baseline.workLastProgressAt === "number" &&
    sample.work.lastProgressAt > baseline.workLastProgressAt;
  const newResult =
    taskProgressAdvanced || workProgressAdvanced || newHistoryResult;
  const sameIdentity =
    sameGoal && (sameTask || sameWork || newHistoryResult);
  const detail = newHistoryResult
    ? lastHistory!.action + ": " + lastHistory!.result.slice(0, 120)
    : taskProgressAdvanced
      ? `task ${baseline.taskId}: ${baseline.taskProgress} -> ${sample.task?.progress}`
      : workProgressAdvanced
        ? `work ${baseline.workAction}: new progress at ${sample.work?.lastProgressAt}`
        : "";
  return { sameGoal, sameIdentity, newResult, detail };
}

export function replyBaseline(
  sample: ReplyProgressSample,
  baselineHistoryLastKey: string,
): ReplyProgressBaseline {
  const lastHistory = sample.history?.at(-1);
  return {
    goal: sample.goal,
    taskId: sample.task?.id,
    taskTarget: sample.task?.target,
    taskProgress: sample.task?.progress,
    taskAction: sample.task?.plan?.action,
    workAction: sample.work?.action,
    workStartedAt: sample.work?.startedAt,
    workLastProgressAt: sample.work?.lastProgressAt,
    historyLastKey: lastHistory ? historyKey(lastHistory) : baselineHistoryLastKey,
  };
}

export function resumeOutcome(resume: ResumeEvidence) {
  const blockers: string[] = [];
  if (!resume.chatMessageSent) blockers.push("chat-not-sent");
  if ((resume.replies ?? 0) !== 1) blockers.push("replies");
  if (!resume.sameTaskOrWorkAfterChat) blockers.push("same-task-or-work");
  if (resume.progressAfterChat !== true || resume.newResultAfterReply !== true)
    blockers.push("new-result-after-reply");
  return { ok: blockers.length === 0, blockers };
}

export function windowOutcome(
  survival: SurvivalWindowEvidence,
  targetSeconds: number,
) {
  const connectedMs =
    typeof survival.connectedMs === "number"
      ? survival.connectedMs
      : (survival.connectedSeconds ?? 0) * 1000;
  const blockers: string[] = [];
  if (!Number.isFinite(connectedMs) || connectedMs < targetSeconds * 1000)
    blockers.push("connected-window");
  if (survival.sameRunnerProcess !== true) blockers.push("runner-restarted");
  if (survival.sameConnection !== true) blockers.push("connection-restarted");
  if (!((survival.healthFinal ?? 0) > 0)) blockers.push("health");
  if (survival.warpReasons?.length) blockers.push("warp");
  return {
    ok: blockers.length === 0,
    blockers,
    connectedSeconds: Math.floor(connectedMs / 1000),
  };
}

export function strictHomeOutcome(home: HomeEvidence) {
  const strict = home.strict;
  const staticOk =
    strict?.survey?.ok === true &&
    strict?.claim?.ok === true &&
    strict?.permanent?.ok === true &&
    strict?.door?.ok === true &&
    strict?.bed?.ok === true &&
    strict?.scaffold?.ok === true &&
    strict?.respawn?.flag === true &&
    strict?.respawn?.ack === true &&
    strict?.respawn?.bedVerified === true;
  const blockers: string[] = [];
  if (!home.jobDone) blockers.push("job-done");
  if (!home.surveyMatchesSite) blockers.push("survey-site");
  if (!home.worldVerified) blockers.push("world-verify");
  if (home.respawn !== true) blockers.push("respawn");
  if (home.respawnAck !== true) blockers.push("respawn-ack");
  if (home.bedRecorded !== true) blockers.push("bed");
  if (!strict) blockers.push("strict-home-evidence");
  else if (!staticOk)
    blockers.push(
      ...[
        strict.survey?.ok ? "" : "strict-survey",
        strict.claim?.ok ? "" : "strict-claim",
        strict.permanent?.ok ? "" : "strict-permanent",
        strict.door?.ok ? "" : "strict-door",
        strict.bed?.ok ? "" : "strict-bed",
        strict.scaffold?.ok ? "" : "strict-scaffold",
        strict.respawn?.flag ? "" : "strict-respawn-flag",
        strict.respawn?.ack ? "" : "strict-respawn-ack",
        strict.respawn?.bedVerified ? "" : "strict-bed-verified",
      ].filter(Boolean),
    );
  if ((home.gameplayConsoleCommands?.length ?? 0) > 0)
    blockers.push("console-commands");
  return { ok: blockers.length === 0, blockers, staticOk };
}
