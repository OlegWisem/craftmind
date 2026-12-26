import test from "node:test";
import assert from "node:assert/strict";
import {
  requiredReuseCases,
  summarizeReuseResults,
  type ReuseRawResult,
} from "./reuse-result.ts";

const passingRequired = (): ReuseRawResult[] =>
  requiredReuseCases.map((label, index) => ({
    label,
    ok: true,
    ms: 100 + index,
  }));

test("reuse exit decision succeeds only when every required CraftMind case passes", () => {
  const summary = summarizeReuseResults([
    ...passingRequired(),
    { label: "collectblock.logs.short", ok: true, ms: 200 },
    { label: "baritone.walk.step", skipped: "optional package not installed" },
  ], "26.1");
  assert.equal(summary.exitCode, 0);
  assert.equal(summary.requiredPassed, 5);
  assert.deepEqual(summary.requiredFailed, []);
  assert.deepEqual(summary.skipped, ["baritone.walk.step"]);
  assert.equal(summary.results.find((r) => r.label === "baritone.walk.step")?.outcome, "skipped");
  assert.equal(summary.results.find((r) => r.label === "craft.walk.step")?.kind, "required");
});

test("a missing required case fails the run", () => {
  const missing = passingRequired().filter(
    (result) => result.label !== "craft.walk.step",
  );
  const summary = summarizeReuseResults(missing);
  assert.equal(summary.exitCode, 1);
  assert.deepEqual(summary.requiredMissing, ["craft.walk.step"]);
  assert.ok(summary.requiredFailed.includes("craft.walk.step:missing"));
  assert.equal(
    summary.results.find((result) => result.label === "craft.walk.step")?.outcome,
    "missing",
  );
});

test("an own required failure fails the run", () => {
  const results = passingRequired().map((result) =>
    result.label === "craft.defense.zombie"
      ? { ...result, ok: false, error: "zombie killed the lab bot" }
      : result,
  );
  const summary = summarizeReuseResults(results);
  assert.equal(summary.exitCode, 1);
  assert.ok(summary.requiredFailed.includes("craft.defense.zombie:failed"));
  assert.equal(summary.results.find((r) => r.label === "craft.defense.zombie")?.outcome, "failed");
});

test("an upstream timeout stays visible without masking a passing required set", () => {
  const summary = summarizeReuseResults([
    ...passingRequired(),
    {
      label: "collectblock.ore",
      kind: "comparison",
      ok: false,
      error: "Timed out collecting the vein",
    },
    { label: "pvp.zombie", kind: "comparison", ok: true, ms: 44 },
    { label: "baritone.walk.step", skipped: "optional package not installed" },
  ]);
  assert.equal(summary.exitCode, 0);
  assert.deepEqual(summary.timeouts, ["collectblock.ore"]);
  assert.ok(summary.comparisonIssues.includes("collectblock.ore:timeout"));
  const timedOut = summary.results.find((result) => result.label === "collectblock.ore");
  assert.equal(timedOut?.outcome, "timeout");
  assert.equal(timedOut?.timedOut, true);
  assert.equal(timedOut?.kind, "comparison");
});

test("optional skip does not fail the run and comparison failures remain classified", () => {
  const summary = summarizeReuseResults([
    ...passingRequired(),
    { label: "collectblock.logs.short", ok: false, error: "assertion failed" },
    { label: "baritone.walk.step", skipped: "optional package not installed" },
  ]);
  assert.equal(summary.exitCode, 0);
  assert.deepEqual(summary.skipped, ["baritone.walk.step"]);
  assert.equal(summary.results.find((r) => r.label === "collectblock.logs.short")?.kind, "comparison");
  assert.ok(summary.comparisonIssues.includes("collectblock.logs.short:failed"));
  assert.equal(summary.failed, 1);
});
