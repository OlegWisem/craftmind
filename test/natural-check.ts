// Pure polling decision for the natural-world lab. Kept beside the lab tests
// as a deterministic helper so the smoke/strict exit rules can be checked
// with synthetic state before spending time on a live server.

export type NaturalMode = "smoke" | "strict";

export type StrictEvidenceSummary = {
  ok: boolean;
  blockers?: string[];
};

export type NaturalPoll = {
  mode: NaturalMode;
  surveyChosen: boolean;
  homeSiteBase: boolean;
  claimed: boolean;
  progress: number;
  targetProgress: number;
  jobStatus?: string;
  strictEvidence?: StrictEvidenceSummary;
  childExitCode?: number | null;
  childSignal?: string | null;
  expired: boolean;
};

export type NaturalDecision =
  | { action: "continue"; mode: NaturalMode; reason: string; blockers: string[] }
  | { action: "accept"; mode: NaturalMode; reason: string; blockers: [] }
  | { action: "fail"; mode: NaturalMode; reason: string; blockers: string[] };

function pendingCriteria(state: NaturalPoll): string[] {
  const blockers: string[] = [];
  if (state.jobStatus === "blocked") blockers.push("job-blocked");
  if (!state.surveyChosen) blockers.push("survey-chosen-missing");
  if (!state.homeSiteBase) blockers.push("home-site-missing");
  if (!state.claimed) blockers.push("home-unclaimed");
  if (!(state.progress >= state.targetProgress))
    blockers.push(`progress-${state.progress}/${state.targetProgress}`);
  if (state.mode === "strict") {
    if (state.jobStatus !== "done")
      blockers.push(`job-${state.jobStatus ?? "missing"}`);
    if (state.jobStatus === "blocked") blockers.pop();
    if (!state.strictEvidence?.ok) {
      const detail = state.strictEvidence?.blockers?.filter(Boolean) ?? [];
      if (detail.length) blockers.push(...detail);
      else blockers.push("strict-evidence-missing");
    }
  }
  return [...new Set(blockers)];
}

/**
 * Decide whether the natural lab should keep polling, accept the run, or
 * stop with an explicit terminal failure reason.
 *
 * Smoke accepts a claimed surveyed site as soon as the requested verified
 * block threshold is observed. Strict additionally requires a finished job
 * and the independent completion evidence from the strict observer.
 */
export function naturalDecision(state: NaturalPoll): NaturalDecision {
  const mode = state.mode;
  const blockers = pendingCriteria(state);

  if (state.childExitCode != null || state.childSignal != null) {
    const detail =
      state.childSignal != null
        ? `signal ${state.childSignal}`
        : `code ${state.childExitCode}`;
    return { action: "fail", mode, reason: `runner-exit:${detail}`, blockers };
  }
  if (state.jobStatus === "blocked")
    return { action: "fail", mode, reason: "blocked", blockers };

  if (!blockers.length)
    return {
      action: "accept",
      mode,
      reason: mode === "strict" ? "strict-complete" : "smoke-progress",
      blockers: [],
    };

  if (state.expired)
    return {
      action: "fail",
      mode,
      reason: "deadline",
      blockers,
    };

  const reason =
    mode === "strict" && state.jobStatus === "done" && state.strictEvidence && !state.strictEvidence.ok
      ? `strict:${blockers.filter((b) => !b.startsWith("job-") && !["survey-chosen-missing", "home-site-missing", "home-unclaimed"].includes(b) && !b.startsWith("progress-")).join(",") || "evidence-missing"}`
      : `waiting:${blockers[0] ?? "progress"}`;
  return { action: "continue", mode, reason, blockers };
}
