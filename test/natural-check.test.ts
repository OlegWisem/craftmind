import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { naturalDecision, type NaturalPoll } from "./natural-check.ts";

const base: NaturalPoll = {
  mode: "smoke",
  surveyChosen: true,
  homeSiteBase: true,
  claimed: true,
  progress: 143,
  targetProgress: 143,
  jobStatus: "running",
  expired: false,
};

test("smoke accepts initial progress while a running job keeps building", () => {
  const decision = naturalDecision(base);
  assert.equal(decision.action, "accept");
  assert.equal(decision.reason, "smoke-progress");
});

test("strict keeps observing a running job at the progress threshold", () => {
  const decision = naturalDecision({
    ...base,
    mode: "strict",
    jobStatus: "running",
    strictEvidence: { ok: true },
  });
  assert.equal(decision.action, "continue");
  assert.match(decision.reason, /job-running/);
});

test("a finished job below the requested threshold stays unaccepted", () => {
  for (const mode of ["smoke", "strict"] as const) {
    const decision = naturalDecision({
      ...base,
      mode,
      progress: 142,
      jobStatus: "done",
      strictEvidence: { ok: true },
    });
    assert.equal(decision.action, "continue");
    assert.ok(decision.blockers.includes("progress-142/143"));
  }
});

test("strict does not accept a finished job without completion evidence", () => {
  const missing = naturalDecision({ ...base, mode: "strict", jobStatus: "done" });
  assert.equal(missing.action, "continue");
  assert.ok(missing.blockers.includes("strict-evidence-missing"));

  const unfinished = naturalDecision({
    ...base,
    mode: "strict",
    jobStatus: "done",
    strictEvidence: { ok: false, blockers: ["door-missing", "scaffold-left"] },
  });
  assert.equal(unfinished.action, "continue");
  assert.ok(unfinished.blockers.includes("door-missing"));
  assert.ok(unfinished.blockers.includes("scaffold-left"));
  assert.match(unfinished.reason, /door-missing/);
});

test("strict accepts only a finished job with every strict observation", () => {
  const decision = naturalDecision({
    ...base,
    mode: "strict",
    jobStatus: "done",
    strictEvidence: { ok: true },
  });
  assert.equal(decision.action, "accept");
  assert.equal(decision.reason, "strict-complete");
  assert.deepEqual(decision.blockers, []);
});

test("missing site, claim or threshold keeps polling", () => {
  for (const patch of [
    { surveyChosen: false },
    { homeSiteBase: false },
    { claimed: false },
    { progress: 0 },
  ]) {
    const decision = naturalDecision({ ...base, ...patch });
    assert.equal(decision.action, "continue");
  }
});

test("blocked, early exit and deadline are explicit terminal failures", () => {
  assert.deepEqual(
    naturalDecision({ ...base, jobStatus: "blocked" }),
    {
      action: "fail",
      mode: "smoke",
      reason: "blocked",
      blockers: ["job-blocked"],
    },
  );
  const byCode = naturalDecision({ ...base, childExitCode: 2 });
  assert.equal(byCode.action, "fail");
  assert.equal(byCode.reason, "runner-exit:code 2");
  const bySignal = naturalDecision({ ...base, childSignal: "SIGKILL" });
  assert.equal(bySignal.action, "fail");
  assert.equal(bySignal.reason, "runner-exit:signal SIGKILL");
  const deadline = naturalDecision({
    ...base,
    mode: "strict",
    jobStatus: "running",
    expired: true,
  });
  assert.equal(deadline.action, "fail");
  assert.equal(deadline.reason, "deadline");
  assert.ok(deadline.blockers.includes("job-running"));
});

test("natural shell timeout expansion default, explicit values and validation", () => {
  const script = new URL("../lab/natural-check", import.meta.url).pathname;
  const run = (env: Record<string, string | undefined>) => {
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env))
      if (!k.startsWith("NATURAL_") && v !== undefined) clean[k] = v;
    for (const [k, v] of Object.entries(env))
      if (v !== undefined) clean[k] = v;
    return spawnSync("bash", [script], {
      env: clean,
      encoding: "utf8",
      timeout: 5000,
    });
  };
  const unset = run({ NATURAL_CHECK_DRY_RUN: "1" });
  assert.equal(unset.status, 0, unset.stderr);
  assert.equal(
    unset.stdout.trim(),
    "NATURAL_TIMEOUT_OK 300 360 scenario=assisted seed=1567 difficulty=peaceful",
  );
  const explicit = run({ NATURAL_CHECK_DRY_RUN: "1", NATURAL_TIMEOUT: "1800" });
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.equal(
    explicit.stdout.trim(),
    "NATURAL_TIMEOUT_OK 1800 1860 scenario=assisted seed=1567 difficulty=peaceful",
  );
  const survival = run({
    NATURAL_CHECK_DRY_RUN: "1",
    NATURAL_SCENARIO: "survival",
  });
  assert.equal(survival.status, 0, survival.stderr);
  assert.equal(
    survival.stdout.trim(),
    "NATURAL_TIMEOUT_OK 5400 5580 scenario=survival seed=1567 difficulty=normal",
  );
  const restart = run({
    NATURAL_CHECK_DRY_RUN: "1",
    NATURAL_SCENARIO: "restart",
  });
  assert.equal(restart.status, 0, restart.stderr);
  assert.equal(
    restart.stdout.trim(),
    "NATURAL_TIMEOUT_OK 1800 1980 scenario=restart seed=1567 difficulty=normal",
  );
  const seeded = run({
    NATURAL_CHECK_DRY_RUN: "1",
    NATURAL_SCENARIO: "survival",
    NATURAL_SEED: "-42",
  });
  assert.equal(seeded.status, 0, seeded.stderr);
  assert.match(seeded.stdout, /scenario=survival seed=-42 difficulty=normal/);
  const alternatePort = run({
    NATURAL_CHECK_DRY_RUN: "1",
    NATURAL_PORT: "44922",
  });
  assert.equal(alternatePort.status, 0, alternatePort.stderr);
  for (const value of ["0", "65536", "1.5", "abc", ""]) {
    const invalid = run({ NATURAL_CHECK_DRY_RUN: "1", NATURAL_PORT: value });
    assert.equal(invalid.status, 2);
    assert.match(invalid.stderr, /integer from 1 to 65535/);
  }
  for (const value of ["0", "-5", "1.5", "abc", ""]) {
    const invalid = run({ NATURAL_CHECK_DRY_RUN: "1", NATURAL_TIMEOUT: value });
    assert.notEqual(invalid.status, 0, `expected invalid timeout ${value}`);
    assert.match(invalid.stderr, /positive integer/);
  }
  const badSeed = run({ NATURAL_CHECK_DRY_RUN: "1", NATURAL_SEED: "abc" });
  assert.notEqual(badSeed.status, 0);
  assert.match(badSeed.stderr, /integer/);
  const badScenario = run({ NATURAL_CHECK_DRY_RUN: "1", NATURAL_SCENARIO: "other" });
  assert.notEqual(badScenario.status, 0);
  assert.match(badScenario.stderr, /assisted, survival or restart/);
});
