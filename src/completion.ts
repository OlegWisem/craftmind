// Goal-scoped completion evidence for mission planning.

import { localPlan, type Decision } from "./brain.ts";
import type { Job } from "./store.ts";

export type CompletionChoice = {
  reason: string;
  inventory?: { item: string; count: number };
};

export type CompletionProjectIdentity = {
  id: string;
  name?: string;
  kind?: string;
  goal?: string;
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
  /** Durable task/work operation identity that produced this receipt. */
  operationId?: string;
  taskId?: number;
  /** Verified construction plan/project identity, never a generic block count. */
  project?: CompletionProjectIdentity;
  /** Requested site or discovery for survey receipts. */
  subject?: string;
};

export type CompletionOptions = {
  /** Structured local plan for the current owner goal, when one exists. */
  plan?: Decision;
  /** Completed/current task evidence, when available. */
  task?: Pick<Job, "goal" | "status" | "plan" | "target" | "progress">;
};

export const taskOperationId = (id: number) => `task:${id}`;
export const workOperationId = (work: { action: string; startedAt: number }) =>
  `work:${work.action}:${work.startedAt}`;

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
  "nearby",
  "around",
  "local",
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

type BuildCriteria = {
  kind: "build";
  goal: string;
  targetTokens: string[];
};
type DiscoveryCriteria = {
  kind: "discovery";
  goal: string;
  targetTokens: string[];
};
type GenericCriteria = { kind: "generic"; goal: string };
type Requirement = ItemCriteria | BuildCriteria | DiscoveryCriteria | GenericCriteria;
type GoalCriteria = Requirement[];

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
const discoveryWords = new Set([
  "explore",
  "explores",
  "exploring",
  "survey",
  "surveys",
  "surveying",
  "find",
  "search",
  "investigate",
  "locate",
  "discover",
]);
const isDiscoveryWord = (word: string) =>
  discoveryWords.has(word) ||
  /^(?:исслед|обслед|развед|найд|ищи|поиск)/u.test(word);

const itemAliases: Record<string, readonly string[]> = {
  chest: ["chest", "сундук"],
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
  crafting_table: ["crafting_table", "crafting table", "верстак"],
  furnace: ["furnace", "печь"],
  torch: ["torch", "факел"],
  stick: ["stick", "палк"],
  oak_planks: ["oak_planks", "oak planks", "дубовые доски", "дубовых досок"],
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

const splitGoalClauses = (goal: string) =>
  goal
    .split(/\s*[,;]\s*|\s+(?:and|then|и|затем|потом)\s+/iu)
    .map((part) => part.trim())
    .filter(Boolean);

const identityTokens = (text: string) =>
  [...new Set(
    wordsOf(text).filter(
      (word) =>
        word.length >= 3 &&
        !stopwords.has(word) &&
        !buildWords.has(word) &&
        !isDiscoveryWord(word) &&
        !["a", "an", "to", "of", "in", "on", "at", "my", "our"].includes(word),
    ),
  )];

const tokenStem = (token: string) =>
  token.length >= 5 ? token.slice(0, 5) : token.length >= 4 ? token.slice(0, 4) : token;

function tokenAppearsIn(tokens: readonly string[], target: string) {
  if (!target) return false;
  const stem = tokenStem(target);
  return tokens.some(
    (token) =>
      token === target ||
      (token.length >= 4 &&
        target.length >= 4 &&
        (token.startsWith(stem) ||
          target.startsWith(tokenStem(token)) ||
          token.includes(target) ||
          target.includes(token))),
  );
}

function identityMatches(text: string | undefined, targetTokens: readonly string[]) {
  if (!text || !targetTokens.length) return false;
  const tokens = wordsOf(text);
  return targetTokens.every((target) => tokenAppearsIn(tokens, target));
}

function parseStructuredClause(clause: string): Requirement | undefined {
  const plan = localPlan(clause);
  if (plan?.action === "build" && plan.item === "none")
    return {
      kind: "build",
      goal: clause,
      targetTokens: identityTokens(clause),
    };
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
  if (isBuildGoal(clause))
    return {
      kind: "build",
      goal: clause,
      targetTokens: identityTokens(clause),
    };
  const words = wordsOf(clause);
  if (words.some(isDiscoveryWord)) {
    const targetTokens = identityTokens(clause);
    if (targetTokens.length)
      return { kind: "discovery", goal: clause, targetTokens };
  }
  const action = words.some((word) => craftWords.has(word))
    ? "craft"
    : words.some((word) => collectWords.has(word))
      ? "collect"
      : undefined;
  if (action) {
    const item = itemFromGoal(clause);
    if (item)
      return {
        kind: "item",
        action,
        item,
        count: countFromGoal(clause) ?? 1,
      };
  }
  return undefined;
}

function goalCriteria(goal: string, options: CompletionOptions): GoalCriteria {
  const plan = options.plan ?? localPlan(goal);
  if (plan?.action === "build" && plan.item === "none")
    return [{
      kind: "build",
      goal,
      targetTokens: identityTokens(goal),
    }];
  if (
    (plan?.action === "collect" || plan?.action === "craft") &&
    plan.item &&
    plan.item !== "none"
  )
    return [{
      kind: "item",
      action: plan.action,
      item: plan.item,
      count: Math.max(1, plan.count || 1),
    }];
  const clauses = splitGoalClauses(goal);
  if (clauses.length > 1) {
    const parsed = clauses.map(parseStructuredClause);
    if (parsed.every((entry): entry is Requirement => !!entry))
      return parsed;
    // Mixed narrative sentences such as a farm cycle are handled as one
    // generic goal; never collapse them to only the first item clause.
    return [{ kind: "generic", goal }];
  }
  const single = clauses.length === 1 ? parseStructuredClause(clauses[0]) : undefined;
  if (single) return [single];
  return [{ kind: "generic", goal }];
}

const recordGoalMatches = (entry: CompletionRecord, goal: string) =>
  entry.goal === undefined || entry.goal === goal;

const verifiedDetail = (entry: { result: string }) =>
  entry.result.startsWith("Verified completion:")
    ? entry.result.slice("Verified completion:".length).trim()
    : undefined;

const isDurableReceipt = (entry: CompletionRecord) =>
  entry.plan !== undefined ||
  entry.taskStatus === "done" ||
  entry.project !== undefined ||
  entry.subject !== undefined ||
  entry.operationId !== undefined;

/** Return the current verified receipt(s). A trailing provider/failure note
 * does not erase an earlier structured durable receipt, while an old
 * unstructured receipt followed by stale evidence remains rejected. */
function currentReceipts(history: readonly CompletionRecord[], goal: string) {
  if (!history.length) return [];
  const latest = history.at(-1)!;
  let latestVerified = -1;
  for (let i = history.length - 1; i >= 0; i--)
    if (verifiedDetail(history[i]) !== undefined) {
      latestVerified = i;
      break;
    }
  if (latestVerified < 0) return [];
  const newest = history[latestVerified];
  if (latestVerified !== history.length - 1 && !isDurableReceipt(newest))
    return [];
  if (latest !== newest && !recordGoalMatches(newest, goal)) return [newest];
  const receipts: CompletionRecord[] = [newest];
  for (let i = latestVerified - 1; i >= 0; i--) {
    const entry = history[i];
    if (
      verifiedDetail(entry) !== undefined &&
      isDurableReceipt(entry) &&
      recordGoalMatches(entry, goal)
    )
      receipts.push(entry);
  }
  return receipts;
}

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

function buildIdentityText(entry: CompletionRecord) {
  return [
    entry.project?.id,
    entry.project?.name,
    entry.project?.goal,
    entry.plan?.reason,
    entry.plan?.proposal,
    entry.subject,
  ]
    .filter((part): part is string => typeof part === "string" && !!part.trim())
    .join(" ");
}

function buildReceiptConfirms(
  entry: CompletionRecord,
  criteria: BuildCriteria,
  goal: string,
) {
  if (!recordGoalMatches(entry, goal)) return false;
  if (entry.plan && entry.plan.action !== "build") return false;
  const detail = verifiedDetail(entry);
  if (detail === undefined || !verifiedBuildDetail(entry.action, detail))
    return false;
  const hasVerifiedPlan = entry.plan?.action === "build" || !!entry.project;
  if (!hasVerifiedPlan) return false;
  return identityMatches(buildIdentityText(entry), criteria.targetTokens);
}

function taskBuildConfirms(
  task: CompletionOptions["task"],
  criteria: BuildCriteria,
  goal: string,
) {
  if (!task || task.status !== "done") return false;
  if (task.goal && task.goal !== goal) return false;
  if (task.plan?.action !== "build" || !buildProgressComplete(task.progress))
    return false;
  return identityMatches(
    [task.plan.reason, task.plan.proposal].filter(Boolean).join(" "),
    criteria.targetTokens,
  );
}

function discoveryReceiptConfirms(
  entry: CompletionRecord,
  criteria: DiscoveryCriteria,
  goal: string,
) {
  if (!recordGoalMatches(entry, goal)) return false;
  const detail = verifiedDetail(entry);
  if (detail === undefined) return false;
  const identity = [entry.subject, detail].filter(Boolean).join(" ");
  return identityMatches(identity, criteria.targetTokens);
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

function requirementLabel(requirement: Requirement) {
  if (requirement.kind === "item")
    return `${requirement.action} ${requirement.count} ${requirement.item}`;
  if (requirement.kind === "build") return `verified project ${requirement.goal}`;
  if (requirement.kind === "discovery")
    return `discovered ${requirement.targetTokens.join(" ")}`;
  return `receipt for ${requirement.goal}`;
}

function evaluateRequirement(
  requirement: Requirement,
  choice: CompletionChoice,
  goal: string,
  history: readonly CompletionRecord[],
  inventory: Record<string, number>,
  options: CompletionOptions,
  hasInventoryChoice: boolean,
): { confirmed: boolean; detail: string } {
  if (requirement.kind === "item") {
    if (hasInventoryChoice) {
      const count = inventory[requirement.item] ?? 0;
      if (count >= requirement.count)
        return {
          confirmed: true,
          detail: `${requirement.item} ${count}/${requirement.count}`,
        };
    }
    if (options.task && taskConfirmsItem(options.task, requirement, goal))
      return { confirmed: true, detail: "verified completed item task" };
    const receipts = currentReceipts(history, goal);
    if (receipts.some((entry) => itemReceiptConfirms(entry, requirement, goal)))
      return {
        confirmed: true,
        detail: `verified ${requirement.action} ${requirement.count} ${requirement.item}`,
      };
    if (
      hasInventoryChoice &&
      choice.inventory?.item === requirement.item
    ) {
      const count = inventory[requirement.item] ?? 0;
      return {
        confirmed: false,
        detail: `${requirement.item} ${count}/${requirement.count}`,
      };
    }
    const latest = history.at(-1);
    if (!latest)
      return { confirmed: false, detail: "no current verified completion receipt" };
    if (!recordGoalMatches(latest, goal))
      return { confirmed: false, detail: "verified receipt belongs to a previous goal" };
    if (verifiedDetail(latest) === undefined)
      return { confirmed: false, detail: "no current verified completion receipt" };
    return {
      confirmed: false,
      detail: `receipt does not verify ${requirement.action} ${requirement.count} ${requirement.item}`,
    };
  }
  if (requirement.kind === "build") {
    if (hasInventoryChoice)
      return {
        confirmed: false,
        detail: "build goal requires a verified building result, not inventory evidence",
      };
    if (options.task && taskBuildConfirms(options.task, requirement, goal))
      return { confirmed: true, detail: "verified completed build task" };
    const receipt = currentReceipts(history, goal)[0];
    if (!receipt)
      return { confirmed: false, detail: "no verified building result" };
    if (!recordGoalMatches(receipt, goal))
      return {
        confirmed: false,
        detail: "verified receipt belongs to a previous goal",
      };
    if (!buildReceiptConfirms(receipt, requirement, goal))
      return {
        confirmed: false,
        detail: "build goal requires a verified plan or project identity for this goal",
      };
    return {
      confirmed: true,
      detail: `verified building result ${receipt.action}`,
    };
  }
  if (requirement.kind === "discovery") {
    if (hasInventoryChoice)
      return {
        confirmed: false,
        detail: "discovery goal requires a verified site or discovery receipt, not inventory evidence",
      };
    const receipts = currentReceipts(history, goal);
    const matched = receipts.find((entry) =>
      discoveryReceiptConfirms(entry, requirement, goal),
    );
    if (matched)
      return {
        confirmed: true,
        detail: `verified discovery ${matched.action}`,
      };
    if (!receipts.length)
      return { confirmed: false, detail: "no current verified completion receipt" };
    if (!recordGoalMatches(receipts[0], goal))
      return {
        confirmed: false,
        detail: "verified receipt belongs to a previous goal",
      };
    return {
      confirmed: false,
      detail: `receipt does not verify requested discovery ${requirement.targetTokens.join(" ")}`,
    };
  }
  if (hasInventoryChoice) {
    if (!goalMentionsItem(goal, choice.inventory!.item))
      return {
        confirmed: false,
        detail: `inventory item ${choice.inventory!.item} is not part of the goal`,
      };
    const count = inventory[choice.inventory!.item] ?? 0;
    return {
      confirmed: count >= choice.inventory!.count,
      detail: `${choice.inventory!.item} ${count}/${choice.inventory!.count}`,
    };
  }
  const receipts = currentReceipts(history, goal);
  const matched = receipts.find((entry) => genericReceiptConfirms(entry, goal));
  if (matched)
    return { confirmed: true, detail: `verified receipt ${matched.action}` };
  if (!receipts.length)
    return { confirmed: false, detail: "no current verified completion receipt" };
  if (!recordGoalMatches(receipts[0], goal))
    return {
      confirmed: false,
      detail: "verified receipt belongs to a previous goal",
    };
  return {
    confirmed: false,
    detail: `verified receipt ${receipts[0].action} is unrelated to goal`,
  };
}

/** Confirm a mission completion claim from the current goal's criteria.
 * Recognised local-plan goals use structured action/item/quantity evidence
 * from the plan and completed task/receipt. Compound item orders require
 * proof for every requested outcome. Build goals only accept a verified
 * building plan/project identity for this goal, never unrelated inventory,
 * skill receipts or a generic block count. Discovery goals require the
 * requested site or discovery. Older callers without structured metadata
 * retain goal-relevant receipt matching for non-build/non-quantified goals. */
export function completionEvidence(
  choice: CompletionChoice,
  goal: string,
  history: readonly CompletionRecord[],
  inventory: Record<string, number>,
  options: CompletionOptions = {},
): { confirmed: boolean; detail: string } {
  const criteria = goalCriteria(goal, options);
  const hasInventoryChoice = choice.inventory !== undefined;
  if (hasInventoryChoice) {
    const cited = choice.inventory!;
    if (!Number.isSafeInteger(cited.count) || cited.count < 1)
      return { confirmed: false, detail: "invalid inventory evidence" };
    const itemRequirements = criteria.filter(
      (entry): entry is ItemCriteria => entry.kind === "item",
    );
    if (
      criteria.length > 1 &&
      itemRequirements.length &&
      !itemRequirements.some((entry) => entry.item === cited.item)
    )
      return {
        confirmed: false,
        detail: `inventory item ${cited.item} is not part of the objective`,
      };
    if (
      criteria.length > 1 &&
      itemRequirements.some((entry) => entry.item === cited.item) &&
      (inventory[cited.item] ?? 0) < cited.count
    )
      return {
        confirmed: false,
        detail: `${cited.item} ${inventory[cited.item] ?? 0}/${cited.count}`,
      };
  }
  if (criteria.length === 1) {
    const requirement = criteria[0];
    if (requirement.kind === "item" && hasInventoryChoice) {
      const cited = choice.inventory!;
      if (cited.item !== requirement.item)
        return {
          confirmed: false,
          detail: `inventory item ${cited.item} does not match goal item ${requirement.item}`,
        };
      const count = inventory[requirement.item] ?? 0;
      const required = Math.max(cited.count, requirement.count);
      return {
        confirmed: count >= required,
        detail: `${requirement.item} ${count}/${required}`,
      };
    }
    const latest = history.at(-1);
    if (
      requirement.kind === "item" &&
      !options.task &&
      latest &&
      !recordGoalMatches(latest, goal) &&
      verifiedDetail(latest) !== undefined
    )
      return {
        confirmed: false,
        detail: "verified receipt belongs to a previous goal",
      };
    return evaluateRequirement(
      requirement,
      choice,
      goal,
      history,
      inventory,
      options,
      hasInventoryChoice,
    );
  }
  const missing: string[] = [];
  const confirmedDetails: string[] = [];
  for (const requirement of criteria) {
    const result = evaluateRequirement(
      requirement,
      choice,
      goal,
      history,
      inventory,
      options,
      hasInventoryChoice,
    );
    if (!result.confirmed) missing.push(`${requirementLabel(requirement)} (${result.detail})`);
    else confirmedDetails.push(result.detail);
  }
  if (missing.length)
    return {
      confirmed: false,
      detail: `objective incomplete; still missing: ${missing.join("; ")}`,
    };
  return {
    confirmed: true,
    detail: confirmedDetails.join("; "),
  };
}
