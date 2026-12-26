// Goal-scoped completion evidence for mission planning.

export type CompletionChoice = {
  reason: string;
  inventory?: { item: string; count: number };
};

export type HistoryEntry = { action: string; result: string };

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
      .toLowerCase()
      .split(/[^\p{L}\p{N}_]+/u)
      .filter((word) => word.length >= 4 && !stopwords.has(word)),
  )];
}

/** A verified receipt satisfies a goal when its observed action/result shares
 * a meaningful token (four-letter stem) with the owner goal. It must also be
 * the latest mission record so stale earlier farm/skill receipts cannot be
 * replayed after a different plan or goal step. */
export function completionEvidence(
  choice: CompletionChoice,
  goal: string,
  history: readonly HistoryEntry[],
  inventory: Record<string, number>,
): { confirmed: boolean; detail: string } {
  if (choice.inventory) {
    const count = inventory[choice.inventory.item] ?? 0;
    return {
      confirmed: count >= choice.inventory.count,
      detail: `${choice.inventory.item} ${count}/${choice.inventory.count}`,
    };
  }
  const latest = history.at(-1);
  if (!latest || !latest.result.startsWith("Verified completion:"))
    return { confirmed: false, detail: "no current verified completion receipt" };
  const tokens = goalTokens(goal);
  if (!tokens.length)
    return { confirmed: false, detail: "goal has no verifiable tokens" };
  const receipt = latest.result.toLowerCase();
  const related = tokens.some((token) => {
    const stem = token.slice(0, 4);
    return receipt.includes(token) || receipt.includes(stem);
  });
  return {
    confirmed: related,
    detail: related
      ? `verified receipt ${latest.action}`
      : `verified receipt ${latest.action} is unrelated to goal`,
  };
}
