// Goal-scoped completion evidence for mission planning.

import { localPlan, type Decision } from "./brain.ts";
import type { Job } from "./store.ts";

export type CompletionChoice = {
  reason: string;
  inventory?: { item: string; count: number };
};

export type CompletionRecord = {
  action: string;
  result: string;
  /** Goal identity at the time the record was produced. */
  goal?: string;
  /** Structured task/plan evidence for a verified completion. */
  plan?: Decision;
  target?: number;
  progress?: string;
  taskStatus?: Job["status"];
};

export type CompletionOptions = {
  /** Structured local plan for the current owner goal, when one exists. */
  plan?: Decision;
  /** Completed/current task evidence, when available. */
  task?: Pick<Job, "goal" | "status" | "plan" | "target" | "progress">;
};

const stopwords = new Set([
  "with",
  "from",
  "that",
  "this",
  "into",
  "over",
  "under",
  "after",
  "before",
  "then",
  "and",
  "the",
  "for",
  "your",
  "have",
  "keep",
  "safe",
  "more",
  "some",
  "additional",
  "excess",
  "useful",
  "enough",
  "survival",
]);

export function goalTokens(goal: string) {
  return [...new Set(
    goal
      .toLocaleLowerCase("ru")
      .split(/[^\p{L}\p{N}_]+/u)
      .filter((word) => word.length >= 4 && !stopwords.has(word)),
  )];
}

type ItemCriteria = {
  kind: "item";
  action: "collect" | "craft";
  item: string;
  count: number;
};

type BuildCriteria = { kind: "build" };
type GenericCriteria = { kind: "generic"; goal: string };
type GoalCriteria = ItemCriteria | BuildCriteria | GenericCriteria;

const wordsOf = (text: string) =>
  text.toLocaleLowerCase("ru").split(/[^\p{L}\p{N}_]+/u).filter(Boolean);

const buildWords = new Set([
  "build",
  "builds",
  "building",
  "construct",
  "constructing",
  "erect",
  "построить",
  "построй",
  "постройте",
  "построим",
  "возвести",
  "возведи",
  "соорудить",
]);
const isBuildGoal = (goal: string) =>
  wordsOf(goal).some(
    (word) =>
      buildWords.has(word) ||
      (word.length >= 6 && (word.startsWith("постро") || word.startsWith("возвед"))),
  );

const collectWords = new Set([
  "collect",
  "gather",
  "mine",
  "get",
  "добудь",
  "добудьте",
  "добыть",
  "собери",
  "соберите",
  "накопай",
  "накопать",
]);
const craftWords = new Set([
  "craft",
  "make",
  "сделай",
  "сделайте",
  "скрафти",
  "выплавь",
  "изготовь",
]);

const itemAliases: Record<string, readonly string[]> = {
  raw_iron: ["raw_iron", "raw iron", "iron ore", "iron", "железн", "железо"],
  raw_gold: ["raw_gold", "raw gold", "gold ore", "gold", "золот"],
  raw_copper: ["raw_copper", "raw copper", "copper ore", "copper", "медн", "медь"],
  diamond: ["diamond", "алмаз"],
  coal: ["coal", "уголь", "угля"],
  lapis_lazuli: ["lapis", "лазурит"],
  redstone: ["redstone", "редстоун"],
  emerald: ["emerald", "изумруд"],
  sand: ["sand", "песок", "песка"],
  cobblestone: ["cobblestone", "булыжник"],
  stone: ["stone", "камен", "камень"],
  oak_log: ["oak_log", "oak log", "дубов", "дуб"],
  spruce_log: ["spruce_log", "spruce log", "елов", "ель"],
  birch_log: ["birch_log", "birch log", "берез", "берёз"],
  jungle_log: ["jungle_log", "jungle log", "тропическ"],
  bread: ["bread", "хлеб"],
  white_wool: ["white_wool", "white wool", "бел"],
};

const itemFromGoal = (goal: string) => {
  const text = goal.toLocaleLowerCase("ru");
  for (const [item, aliases] of Object.entries(itemAliases))
    if (aliases.some((alias) => text.includes(alias))) return item;
  return undefined;
};

const goalMentionsItem = (goal: string, item: string) => {
  const text = goal.toLocaleLowerCase("ru");
  const aliases = itemAliases[item] ?? [item, item.replaceAll("_", " ")];
  return aliases.some((alias) => text.includes(alias));
};

const countFromGoal = (goal: string) => {
  const match = /(?:^|\s)(\d{1,3})(?:\s|$)/.exec(goal.trim());
  const count = match ? Number(match[1]) : undefined;
  return count && Number.isSafeInteger(count) && count > 0 ? count : undefined;
};

function goalCriteria(goal: string, options: CompletionOptions): GoalCriteria {
  const plan = options.plan ?? localPlan(goal);
  if (plan?.action === "build" && plan.item === "none")
    return { kind: "build" };
  if (
    (plan?.action === "collect" || plan?.action === "craft") &&
    plan.item &&
    plan.item !== "none"
  )
    return {
      kind: "item",
      action: plan.action,
      item: plan.item,
      count: Math.max(1, plan.count || 1),
    };
  if (isBuildGoal(goal)) return { kind: "build" };
  const words = wordsOf(goal);
  const action = words.some((word) => craftWords.has(word))
    ? "craft"
    : words.some((word) => collectWords.has(word))
      ? "collect"
      : undefined;
  if (action) {
    const item = itemFromGoal(goal);
    if (item)
      return {
        kind: "item",
        action,
        item,
        count: countFromGoal(goal) ?? 1,
      };
  }
  return { kind: "generic", goal };
}

const recordGoalMatches = (entry: CompletionRecord, goal: string) =>
  entry.goal === undefined || entry.goal === goal;

const verifiedDetail = (entry: { result: string }) =>
  entry.result.startsWith("Verified completion:")
    ? entry.result.slice("Verified completion:".length).trim()
    : undefined;

const parseProgress = (text: string | undefined) => {
  if (!text) return undefined;
  const match = /^(\d+)\s*\/\s*(\d+)\s+([a-z0-9_]+)\b/i.exec(text.trim());
  if (!match) return undefined;
  const carried = Number(match[1]);
  const target = Number(match[2]);
  if (!Number.isSafeInteger(carried) || !Number.isSafeInteger(target))
    return undefined;
  return { carried, target, item: match[3] };
};

const buildProgressComplete = (text: string | undefined) => {
  if (!text) return false;
  const match = /(\d+)\s*\/\s*(\d+)\s+blocks?\b/i.exec(text);
  if (!match) return false;
  const placed = Number(match[1]);
  const total = Number(match[2]);
  return Number.isSafeInteger(placed) && Number.isSafeInteger(total) &&
    total > 0 && placed >= total;
};

const verifiedBuildDetail = (action: string, detail: string) => {
  if (action.startsWith("skill:")) return false;
  if (buildProgressComplete(detail)) return true;
  if (!["build", "house-build", "house", "rebuild"].includes(action)) return false;
  return /^(?:Building executor verified(?: the project)?|House (?:blocks and scaffold removal )?verified|Verified \d+\/\d+ house blocks|House verified)\b/i.test(
    detail,
  );
};

function itemReceiptConfirms(
  entry: CompletionRecord,
  criteria: ItemCriteria,
  goal: string,
) {
  if (!recordGoalMatches(entry, goal) || entry.action !== criteria.action)
    return false;
  const detail = verifiedDetail(entry);
  if (detail === undefined) return false;
  if (entry.plan) {
    if (
      entry.plan.action !== criteria.action ||
      entry.plan.item !== criteria.item ||
      entry.plan.count !== criteria.count
    )
      return false;
  }
  if (entry.plan && !entry.progress && entry.taskStatus === "done") return true;
  const progress =
    parseProgress(entry.progress) ??
    parseProgress(detail);
  if (!progress) return !!entry.plan && entry.taskStatus === "done";
  return (
    progress.item === criteria.item &&
    progress.carried >= progress.target &&
    progress.target >= criteria.count
  );
}

function taskConfirmsItem(
  task: CompletionOptions["task"],
  criteria: ItemCriteria,
  goal: string,
) {
  if (!task || task.status !== "done") return false;
  if (task.goal && task.goal !== goal) return false;
  const plan = task.plan;
  if (!plan) return false;
  if (
    plan.action !== criteria.action ||
    plan.item !== criteria.item ||
    plan.count !== criteria.count
  )
    return false;
  const progress = parseProgress(task.progress);
  if (!progress)
    return !!task.target && task.target >= criteria.count;
  return (
    progress.item === criteria.item &&
    progress.carried >= progress.target &&
    progress.target >= criteria.count
  );
}

function buildReceiptConfirms(entry: CompletionRecord, goal: string) {
  if (!recordGoalMatches(entry, goal)) return false;
  if (entry.plan && entry.plan.action !== "build") return false;
  const detail = verifiedDetail(entry);
  return detail !== undefined && verifiedBuildDetail(entry.action, detail);
}

function genericReceiptConfirms(
  entry: CompletionRecord,
  goal: string,
) {
  if (!recordGoalMatches(entry, goal)) return false;
  const detail = verifiedDetail(entry);
  if (detail === undefined) return false;
  const tokens = goalTokens(goal);
  if (!tokens.length) return false;
  const receipt = detail.toLocaleLowerCase("ru");
  return tokens.some((token) => {
    const stem = token.slice(0, 4);
    return receipt.includes(token) || receipt.includes(stem);
  });
}

/** Confirm a mission completion claim from the current goal's criteria.
 * Recognised local-plan goals use structured action/item/quantity evidence
 * from the plan and completed task/receipt. Build goals only accept a
 * verified building result, never unrelated inventory or skill receipts.
 * Older callers without structured metadata retain goal-relevant receipt
 * matching for non-build/non-quantified goals. */
export function completionEvidence(
  choice: CompletionChoice,
  goal: string,
  history: readonly CompletionRecord[],
  inventory: Record<string, number>,
  options: CompletionOptions = {},
): { confirmed: boolean; detail: string } {
  const criteria = goalCriteria(goal, options);
  const latest = history.at(-1);
  const plan = options.plan ?? localPlan(goal);

  if (criteria.kind === "build") {
    if (choice.inventory)
      return {
        confirmed: false,
        detail: "build goal requires a verified building result, not inventory evidence",
      };
    if (options.task) {
      const task = options.task;
      if (
        task.status === "done" &&
        (!task.goal || task.goal === goal) &&
        task.plan?.action === "build" &&
        buildProgressComplete(task.progress)
      )
        return { confirmed: true, detail: "verified completed build task" };
    }
    if (!latest)
      return { confirmed: false, detail: "no verified building result" };
    const entry = latest;
    if (!recordGoalMatches(entry, goal))
      return {
        confirmed: false,
        detail: "verified receipt belongs to a previous goal",
      };
    if (!buildReceiptConfirms(entry, goal))
      return {
        confirmed: false,
        detail: "build goal requires a verified building result",
      };
    return {
      confirmed: true,
      detail: `verified building result ${entry.action}`,
    };
  }

  if (criteria.kind === "item") {
    if (choice.inventory) {
      if (choice.inventory.item !== criteria.item)
        return {
          confirmed: false,
          detail: `inventory item ${choice.inventory.item} does not match goal item ${criteria.item}`,
        };
      const count = inventory[criteria.item] ?? 0;
      const required = Math.max(choice.inventory.count, criteria.count);
      return {
        confirmed: count >= required,
        detail: `${criteria.item} ${count}/${required}`,
      };
    }
    if (options.task && taskConfirmsItem(options.task, criteria, goal))
      return { confirmed: true, detail: `verified completed ${criteria.action} task` };
    if (!latest)
      return { confirmed: false, detail: "no current verified completion receipt" };
    if (!recordGoalMatches(latest, goal))
      return {
        confirmed: false,
        detail: "verified receipt belongs to a previous goal",
      };
    if (!itemReceiptConfirms(latest, criteria, goal))
      return {
        confirmed: false,
        detail: `receipt does not verify ${criteria.action} ${criteria.count} ${criteria.item}`,
      };
    return {
      confirmed: true,
      detail: `verified ${criteria.action} ${criteria.count} ${criteria.item}`,
    };
  }

  if (choice.inventory) {
    if (!goalMentionsItem(goal, choice.inventory.item))
      return {
        confirmed: false,
        detail: `inventory item ${choice.inventory.item} is not part of the goal`,
      };
    const count = inventory[choice.inventory.item] ?? 0;
    return {
      confirmed: count >= choice.inventory.count,
      detail: `${choice.inventory.item} ${count}/${choice.inventory.count}`,
    };
  }
  if (!latest || verifiedDetail(latest) === undefined)
    return { confirmed: false, detail: "no current verified completion receipt" };
  if (!recordGoalMatches(latest, goal))
    return {
      confirmed: false,
      detail: "verified receipt belongs to a previous goal",
    };
  const related = genericReceiptConfirms(latest, goal);
  return {
    confirmed: related,
    detail: related
      ? `verified receipt ${latest.action}`
      : `verified receipt ${latest.action} is unrelated to goal`,
  };
}
