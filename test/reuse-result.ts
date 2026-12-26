// Typed exit decision for the paired reuse benchmark. Required CraftMind cases
// gate the command; comparison/upstream outcomes stay visible in the summary.

export const requiredReuseCases = [
  "craft.collect.logs.short",
  "craft.collect.logs.tall",
  "craft.collect.ore",
  "craft.defense.zombie",
  "craft.walk.step",
] as const;

export const optionalReuseCases = ["baritone.walk.step"] as const;

export const comparisonReuseCases = [
  "collectblock.logs.short",
  "collectblock.logs.tall",
  "collectblock.ore",
  "pvp.zombie",
] as const;

export type ReuseCaseKind = "required" | "comparison" | "optional";

export type ReuseRawResult = {
  label: string;
  ok?: boolean;
  ms?: number;
  error?: string;
  skipped?: string;
  [key: string]: unknown;
};

export type ReuseOutcome =
  | "passed"
  | "failed"
  | "timeout"
  | "skipped"
  | "missing";

export type ReuseTypedResult = ReuseRawResult & {
  kind: ReuseCaseKind;
  outcome: ReuseOutcome;
  timedOut?: boolean;
};

export type ReuseSummary = {
  version?: string;
  results: ReuseTypedResult[];
  passed: number;
  failed: number;
  timeouts: string[];
  skipped: string[];
  requiredPassed: number;
  requiredFailed: string[];
  requiredMissing: string[];
  comparisonPassed: number;
  comparisonIssues: string[];
  exitCode: 0 | 1;
  ms: { label: string; ms: number; kind: ReuseCaseKind; outcome: ReuseOutcome }[];
};

export function reuseCaseKind(label: string): ReuseCaseKind {
  if ((requiredReuseCases as readonly string[]).includes(label)) return "required";
  if ((optionalReuseCases as readonly string[]).includes(label)) return "optional";
  return "comparison";
}

export function isTimeoutError(error: unknown) {
  return /timeout|timed out|abort(?:ed)?|ETIMEDOUT/i.test(String(error ?? ""));
}

export function summarizeReuseResults(
  rawResults: readonly ReuseRawResult[],
  version?: string,
): ReuseSummary {
  const byLabel = new Map<string, ReuseRawResult>();
  // Keep the first result for duplicate labels, but preserve every result line.
  for (const result of rawResults)
    if (result?.label && !byLabel.has(result.label)) byLabel.set(result.label, result);

  const results: ReuseTypedResult[] = rawResults.map((result) => {
    const kind = reuseCaseKind(result.label);
    if (result.skipped !== undefined)
      return { ...result, kind, outcome: "skipped" };
    if (result.ok === true)
      return { ...result, kind, outcome: "passed" };
    const timedOut = isTimeoutError(result.error);
    return {
      ...result,
      kind,
      outcome: timedOut ? "timeout" : "failed",
      ...(timedOut ? { timedOut: true } : {}),
    };
  });

  for (const label of requiredReuseCases) {
    if (!byLabel.has(label)) {
      results.push({
        label,
        kind: "required",
        outcome: "missing",
        error: "case produced no result",
      });
    }
  }

  const requiredResults = results.filter((result) => result.kind === "required");
  const requiredFailed = requiredResults
    .filter((result) => result.outcome !== "passed")
    .map((result) => `${result.label}:${result.outcome}`);
  const requiredMissing = requiredResults
    .filter((result) => result.outcome === "missing")
    .map((result) => result.label);
  const requiredPassed = requiredResults.filter(
    (result) => result.outcome === "passed",
  ).length;
  const comparisonResults = results.filter(
    (result) => result.kind === "comparison" || result.kind === "optional",
  );
  const comparisonPassed = comparisonResults.filter(
    (result) => result.outcome === "passed",
  ).length;
  const comparisonIssues = comparisonResults
    .filter(
      (result) =>
        result.outcome === "failed" ||
        result.outcome === "timeout" ||
        result.outcome === "missing",
    )
    .map((result) => `${result.label}:${result.outcome}`);
  const timeouts = results
    .filter((result) => result.outcome === "timeout")
    .map((result) => result.label);
  const skipped = results
    .filter((result) => result.outcome === "skipped")
    .map((result) => result.label);
  const passed = results.filter((result) => result.outcome === "passed").length;
  const failed = results.filter((result) => result.outcome === "failed").length;
  const exitCode: 0 | 1 = requiredFailed.length ? 1 : 0;
  return {
    ...(version ? { version } : {}),
    results,
    passed,
    failed,
    timeouts,
    skipped,
    requiredPassed,
    requiredFailed,
    requiredMissing,
    comparisonPassed,
    comparisonIssues,
    exitCode,
    ms: results
      .filter((result) => typeof result.ms === "number")
      .map((result) => ({
        label: result.label,
        ms: Number(result.ms),
        kind: result.kind,
        outcome: result.outcome,
      })),
  };
}

export function reuseExitCode(summary: ReuseSummary) {
  return summary.requiredFailed.length ? 1 : 0;
}
