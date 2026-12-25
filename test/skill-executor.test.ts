import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SkillRegistry,
  verifySkillReceipt,
  type SkillDefinition,
  type SkillDefinitionInput,
} from "../src/skill-library.ts";
import {
  BUILTIN_SKILL_CAPABILITIES,
  SkillExecutor,
  builtinSkillCapabilities,
  builtinSkillCapabilityMap,
  createSkillControlLease,
  executeSkill,
  handlersFromAdapter,
  requiredCapabilities,
  skillCapabilityMap,
  type SkillCapabilityAdapter,
  type SkillCapabilityHandler,
  type SkillCapabilityResult,
  type SkillExecutorOptions,
  type SkillStepContext,
} from "../src/skill-executor.ts";

function skill(
  overrides: Partial<SkillDefinitionInput> = {},
): SkillDefinitionInput {
  return {
    id: "test_skill",
    version: 1,
    title: "Test skill",
    description: "A deterministic test skill.",
    goal: "test goal",
    tags: ["test"],
    preconditions: [],
    steps: [
      {
        capability: "walk",
        params: { target: "test_point" },
        verify: "player reached the verified point",
        receipt: "position_verified",
      },
    ],
    effects: [],
    verification: "Position receipt confirms completion.",
    dependsOn: [],
    ...overrides,
  };
}

function registryFor(...definitions: SkillDefinitionInput[]): SkillRegistry {
  return new SkillRegistry({ skills: definitions, builtins: false });
}

function fakeRegistry(definition: SkillDefinition, capabilities: string[]) {
  return {
    hasCapability(id: string) {
      return capabilities.includes(id);
    },
    capabilities() {
      return Object.fromEntries(capabilities.map((id) => [id, id]));
    },
    describe(id: string) {
      if (id !== definition.id) {
        const error = new Error(`Unknown skill "${id}"`) as Error & {
          code?: string;
        };
        error.code = "missing_skill";
        throw error;
      }
      return structuredClone(definition);
    },
  } as unknown as SkillRegistry;
}

test("executes a multi-step skill sequentially with receipts, deltas and cleanup", async () => {
  const definition = skill({
    id: "multi_step",
    preconditions: [
      { kind: "inventory", item: "oak_log", count: 1 },
      { kind: "zone", zone: "home" },
      { kind: "health", min: 10 },
      { kind: "food", min: 8 },
      { kind: "time", phase: "day" },
    ],
    steps: [
      {
        capability: "walk",
        params: { target: "log", reach: 3 },
        verify: "reached log",
        receipt: "position_verified",
      },
      {
        capability: "craft",
        params: { recipe: "oak_planks", input: "oak_log", count: 4 },
        verify: "planks crafted",
        receipt: "inventory_delta",
      },
      {
        capability: "inspect",
        params: { target: "inventory" },
        verify: "inventory checked",
        receipt: "inventory_verified",
      },
    ],
  });
  const registry = registryFor(definition);
  const order: string[] = [];
  let closeCalls = 0;
  let leaseSeen: unknown;
  let cleanupOrder: string[] = [];

  const handlers: Record<string, SkillCapabilityHandler> = {
    walk(params, ctx) {
      order.push("walk");
      leaseSeen = ctx.lease;
      assert.equal(params.target, "log");
      assert.equal(ctx.skillId, "multi_step");
      assert.equal(ctx.stepIndex, 0);
      assert.ok(ctx.signal instanceof AbortSignal);
      assert.equal(ctx.lease.held, true);
      ctx.check();
      ctx.check(true, "safe");
      ctx.onCleanup(() => {
        order.push("cleanup:walk");
      });
      // Mutating handler-local copies must not affect the skill definition.
      params.target = "mutated";
      if (ctx.state.inventory) ctx.state.inventory.oak_log = 999;
      return {
        receipt: "position_verified",
        evidence: { distance: 2, path: ["a", "b"] },
      };
    },
    async craft(params, ctx) {
      order.push("craft");
      assert.equal(params.recipe, "oak_planks");
      assert.equal(ctx.state.inventory?.oak_log, 1);
      ctx.onCleanup(async () => {
        order.push("cleanup:craft");
      });
      return {
        ok: true,
        receipt: "inventory_delta",
        evidence: { produced: "oak_planks", count: 4 },
        deltas: {
          inventory: { oak_log: -1, oak_planks: 4 },
          effects: [
            {
              kind: "inventory",
              item: "oak_planks",
              delta: 4,
              description: "Four planks crafted",
            },
          ],
        },
      };
    },
    inspect(_params, ctx) {
      order.push("inspect");
      assert.equal(ctx.state.inventory?.oak_log, 0);
      assert.equal(ctx.state.inventory?.oak_planks, 4);
      assert.equal(ctx.initialState.inventory?.oak_log, 1);
      ctx.check();
      return {
        receipt: "inventory_verified",
        evidence: { oak_planks: 4, nested: { ignored: true } },
        deltas: { health: 1, effects: [] },
      } as unknown as SkillCapabilityResult;
    },
  };

  const outcome = await executeSkill(
    registry,
    "multi_step",
    {
      inventory: { oak_log: 1 },
      zones: ["home"],
      health: 19,
      food: 10,
      timeOfDay: 2000,
    },
    handlers,
    {
      leaseId: "test-lease",
      onClose() {
        closeCalls++;
        order.push("close");
      },
    },
  );

  assert.equal(outcome.ok, true);
  assert.equal(outcome.skillId, "multi_step");
  assert.equal(outcome.version, 1);
  assert.deepEqual(order, [
    "walk",
    "craft",
    "inspect",
    "close",
    "cleanup:craft",
    "cleanup:walk",
  ]);
  assert.equal(closeCalls, 1);
  assert.ok(leaseSeen);
  assert.equal(outcome.leaseId, "test-lease");
  assert.equal(outcome.steps.length, 3);
  assert.deepEqual(
    outcome.steps.map((step) => [step.capability, step.ok, step.verified]),
    [
      ["walk", true, "position_verified"],
      ["craft", true, "inventory_delta"],
      ["inspect", true, "inventory_verified"],
    ],
  );
  assert.deepEqual(outcome.steps[0]?.evidence, {
    distance: 2,
    path: ["a", "b"],
  });
  // Nested evidence objects are omitted to keep receipts plain and bounded.
  assert.deepEqual(outcome.steps[2]?.evidence, { oak_planks: 4 });
  assert.equal(outcome.receipt.ok, true);
  assert.equal(outcome.receipt.skillId, "multi_step");
  assert.deepEqual(verifySkillReceipt(registry.describe("multi_step"), outcome.receipt), {
    ok: true,
    issues: [],
  });
  assert.equal(outcome.state.inventory?.oak_log, 0);
  assert.equal(outcome.state.inventory?.oak_planks, 4);
  assert.equal(outcome.state.health, 20);
  assert.equal(outcome.error, undefined);
  assert.equal(outcome.cancelled, undefined);
  assert.equal(outcome.timedOut, undefined);
  assert.equal(typeof outcome.durationMs, "number");
  assert.ok(outcome.durationMs >= 0);
  assert.equal(outcome.effects?.length, 1);
  assert.equal(outcome.effects?.[0]?.item, "oak_planks");
  assert.equal(outcome.cleanupErrors, undefined);
  // Receipt is serializable and survives a JSON round trip unchanged.
  assert.deepEqual(JSON.parse(JSON.stringify(outcome)), outcome);
});

test("precondition failure fails typed before any handler is invoked", async () => {
  const registry = registryFor(
    skill({
      id: "needs_cobble",
      preconditions: [
        { kind: "inventory", item: "cobblestone", count: 5 },
        { kind: "station", station: "furnace" },
      ],
    }),
  );
  let calls = 0;
  const outcome = await executeSkill(
    registry,
    "needs_cobble",
    { inventory: { cobblestone: 1 }, stations: [] },
    {
      walk() {
        calls++;
        return { ok: true };
      },
    },
  );
  assert.equal(calls, 0);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error?.code, "precondition_failed");
  assert.match(outcome.error?.message ?? "", /preconditions not met/);
  assert.ok(String(outcome.error?.details?.unmet ?? "").includes("furnace"));
  assert.deepEqual(outcome.steps, []);
  assert.equal(outcome.receipt.ok, false);
  assert.equal(outcome.receipt.steps.length, 0);
  assert.equal(outcome.error?.stepIndex, undefined);
  assert.equal(verifySkillReceipt(registry.describe("needs_cobble"), outcome.receipt).ok, false);
  assert.deepEqual(JSON.parse(JSON.stringify(outcome)), outcome);
});

test("missing handlers and unregistered capabilities fail before handlers run", async () => {
  const registry = registryFor(
    skill({
      id: "two_steps",
      steps: [
        {
          capability: "walk",
          params: { target: "a" },
          verify: "walked",
          receipt: "position_verified",
        },
        {
          capability: "craft",
          params: { recipe: "stick" },
          verify: "crafted",
          receipt: "inventory_delta",
        },
      ],
    }),
  );
  let walkCalls = 0;
  const missing = await executeSkill(registry, "two_steps", {}, {
    walk() {
      walkCalls++;
      return { ok: true };
    },
  });
  assert.equal(walkCalls, 0);
  assert.equal(missing.ok, false);
  assert.equal(missing.error?.code, "missing_capability");
  assert.equal(missing.error?.capability, "craft");
  assert.equal(missing.error?.stepIndex, 1);
  assert.equal(missing.steps.length, 0);

  // A capability absent from the registry is never invoked even if a handler
  // for that name is provided.
  const forgedDefinition: SkillDefinition = {
    id: "forged_eval",
    version: 1,
    title: "Forged",
    description: "Forged definition",
    goal: "never run",
    tags: ["test"],
    preconditions: [],
    steps: [{ capability: "eval", verify: "never", receipt: "never" }],
    effects: [],
    verification: "never",
    dependsOn: [],
  };
  let evalCalls = 0;
  const unregistered = await executeSkill(
    fakeRegistry(forgedDefinition, ["walk"]),
    "forged_eval",
    {},
    {
      eval() {
        evalCalls++;
        return { ok: true };
      },
    },
  );
  assert.equal(evalCalls, 0);
  assert.equal(unregistered.ok, false);
  assert.equal(unregistered.error?.code, "missing_capability");
  assert.equal(unregistered.error?.capability, "eval");

  // Inherited object properties are not handlers.
  let inheritedCalls = 0;
  const inheritedHandlers = Object.create({
    walk: () => {
      inheritedCalls++;
      return { ok: true };
    },
  }) as Record<string, SkillCapabilityHandler>;
  const inherited = await executeSkill(
    registryFor(skill({ id: "own_only" })),
    "own_only",
    {},
    inheritedHandlers,
  );
  assert.equal(inheritedCalls, 0);
  assert.equal(inherited.ok, false);
  assert.equal(inherited.error?.code, "missing_capability");

  // Map handlers work and extra handlers for unrelated names are ignored.
  let extraCalls = 0;
  const mapHandlers = new Map<string, SkillCapabilityHandler>([
    [
      "walk",
      () => ({ receipt: "position_verified", ok: true }),
    ],
    [
      "eval",
      () => {
        extraCalls++;
        return { ok: true };
      },
    ],
  ]);
  const mapped = await executeSkill(
    registryFor(skill({ id: "map_handlers" })),
    "map_handlers",
    {},
    mapHandlers,
  );
  assert.equal(mapped.ok, true);
  assert.equal(extraCalls, 0);
});

test("unknown skills and unsupported versions fail typed without handlers", async () => {
  const registry = registryFor(skill({ id: "known" }));
  let calls = 0;
  const unknown = await executeSkill(registry, "does_not_exist", {}, {
    walk() {
      calls++;
      return { ok: true };
    },
  });
  assert.equal(calls, 0);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error?.code, "missing_skill");
  assert.equal(unknown.skillId, "does_not_exist");
  assert.equal(unknown.receipt.ok, false);

  const base = registry.describe("known");
  const unsupported = await executeSkill(
    fakeRegistry({ ...base, version: 99 }, ["walk"]),
    "known",
    {},
    {
      walk() {
        calls++;
        return { ok: true };
      },
    },
  );
  assert.equal(calls, 0);
  assert.equal(unsupported.ok, false);
  assert.equal(unsupported.error?.code, "unsupported_version");
  assert.equal(unsupported.receipt.ok, false);
  assert.equal(unsupported.version, 99);
});

test("forged or mismatched receipts fail and never fake success", async () => {
  const def = skill({
    id: "receipt_check",
    steps: [
      {
        capability: "walk",
        params: { target: "a" },
        verify: "walked",
        receipt: "position_verified",
      },
      {
        capability: "pickup",
        params: { item: "log" },
        verify: "picked up",
        receipt: "inventory_delta",
      },
    ],
  });
  const registry = registryFor(def);

  let pickupCalls = 0;
  const mismatched = await executeSkill(registry, "receipt_check", {}, {
    walk() {
      return { ok: true, receipt: "inventory_delta" } as never;
    },
    pickup() {
      pickupCalls++;
      return { ok: true, receipt: "inventory_delta" };
    },
  });
  assert.equal(pickupCalls, 0);
  assert.equal(mismatched.ok, false);
  assert.equal(mismatched.error?.code, "invalid_receipt");
  assert.equal(mismatched.error?.capability, "walk");
  assert.equal(mismatched.steps.length, 1);
  assert.equal(mismatched.steps[0]?.ok, false);
  assert.equal(mismatched.receipt.ok, false);
  assert.equal(verifySkillReceipt(registry.describe("receipt_check"), mismatched.receipt).ok, false);

  const forged = await executeSkill(registry, "receipt_check", {}, {
    walk() {
      return {
        ok: true,
        receipt: {
          skillId: "receipt_check",
          version: 1,
          ok: true,
          steps: [
            { capability: "walk", ok: true },
            { capability: "pickup", ok: true },
          ],
        },
      } as never;
    },
    pickup() {
      pickupCalls++;
      return { ok: true, receipt: "inventory_delta" };
    },
  });
  assert.equal(pickupCalls, 0);
  assert.equal(forged.ok, false);
  assert.equal(forged.error?.code, "invalid_receipt");
  assert.equal(forged.steps[0]?.ok, false);
  assert.equal(forged.receipt.ok, false);

  // Even if the first step claims success, a later failure still fails the
  // whole skill and produces an invalid final receipt.
  const laterFailure = await executeSkill(registry, "receipt_check", {}, {
    walk() {
      return { ok: true, receipt: "position_verified" };
    },
    pickup() {
      return { ok: false, error: "inventory full" };
    },
  });
  assert.equal(laterFailure.ok, false);
  assert.equal(laterFailure.error?.code, "step_failed");
  assert.equal(laterFailure.error?.stepIndex, 1);
  assert.equal(laterFailure.receipt.ok, false);
  assert.equal(verifySkillReceipt(registry.describe("receipt_check"), laterFailure.receipt).ok, false);
});

test("handler exceptions stop remaining steps with a bounded typed error", async () => {
  const registry = registryFor(
    skill({
      id: "exploding_skill",
      steps: [
        {
          capability: "walk",
          verify: "walked",
          receipt: "position_verified",
        },
        {
          capability: "dig",
          verify: "dug",
          receipt: "block_removed",
        },
        {
          capability: "pickup",
          verify: "picked up",
          receipt: "inventory_delta",
        },
      ],
    }),
  );
  let pickupCalls = 0;
  const outcome = await executeSkill(registry, "exploding_skill", {}, {
    walk() {
      return { receipt: "position_verified" };
    },
    dig() {
      throw new Error("failure detail ".repeat(200));
    },
    pickup() {
      pickupCalls++;
      return { receipt: "inventory_delta" };
    },
  });
  assert.equal(pickupCalls, 0);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error?.code, "handler_exception");
  assert.equal(outcome.error?.stepIndex, 1);
  assert.equal(outcome.error?.capability, "dig");
  assert.ok((outcome.error?.message.length ?? 0) <= 300);
  assert.equal(outcome.steps.length, 2);
  assert.equal(outcome.steps[0]?.ok, true);
  assert.equal(outcome.steps[1]?.ok, false);
  assert.ok((outcome.steps[1]?.error?.length ?? 0) <= 300);
  assert.equal(outcome.receipt.ok, false);
  assert.equal(outcome.receipt.steps.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(outcome)), outcome);

  const syncThrow = await executeSkill(
    registryFor(skill({ id: "sync_throw" })),
    "sync_throw",
    {},
    {
      walk() {
        throw new Error("sync boom");
      },
    },
  );
  assert.equal(syncThrow.ok, false);
  assert.equal(syncThrow.error?.code, "handler_exception");
  assert.equal(syncThrow.steps.length, 1);
});

test("cancellation before execution and between steps invokes no further handlers", async () => {
  const registry = registryFor(
    skill({
      id: "cancel_skill",
      steps: [
        {
          capability: "walk",
          verify: "walked",
          receipt: "position_verified",
        },
        {
          capability: "pickup",
          verify: "picked up",
          receipt: "inventory_delta",
        },
      ],
    }),
  );
  const beforeController = new AbortController();
  beforeController.abort("operator halt");
  let beforeCalls = 0;
  const before = await executeSkill(
    registry,
    "cancel_skill",
    {},
    {
      walk() {
        beforeCalls++;
        return { ok: true };
      },
      pickup() {
        beforeCalls++;
        return { ok: true };
      },
    },
    { signal: beforeController.signal },
  );
  assert.equal(beforeCalls, 0);
  assert.equal(before.ok, false);
  assert.equal(before.cancelled, true);
  assert.equal(before.error?.code, "cancelled");
  assert.match(before.error?.message ?? "", /operator halt/);
  assert.equal(before.steps.length, 0);
  assert.equal(before.receipt.ok, false);

  const controller = new AbortController();
  let walkCalls = 0;
  let pickupCalls = 0;
  let cleaned = 0;
  const among = await executeSkill(
    registry,
    "cancel_skill",
    {},
    {
      walk(_params, ctx) {
        walkCalls++;
        ctx.onCleanup(() => {
          cleaned++;
        });
        controller.abort("stop after walk");
        return { ok: true, receipt: "position_verified" };
      },
      pickup() {
        pickupCalls++;
        return { ok: true, receipt: "inventory_delta" };
      },
    },
    { signal: controller.signal },
  );
  assert.equal(walkCalls, 1);
  assert.equal(pickupCalls, 0);
  assert.equal(cleaned, 1);
  assert.equal(among.ok, false);
  assert.equal(among.cancelled, true);
  assert.equal(among.error?.code, "cancelled");
  assert.equal(among.steps.length, 1);
  assert.equal(among.steps[0]?.capability, "walk");
  assert.equal(among.receipt.ok, false);
});

test("cancellation during a pending handler returns promptly and runs cleanup", async () => {
  const registry = registryFor(skill({ id: "pending_cancel" }));
  const controller = new AbortController();
  let cleaned = 0;
  let closed = 0;
  const pending = executeSkill(
    registry,
    "pending_cancel",
    {},
    {
      walk(_params, ctx) {
        ctx.onCleanup(() => {
          cleaned++;
        });
        return new Promise(() => {});
      },
    },
    {
      signal: controller.signal,
      onClose() {
        closed++;
      },
    },
  );
  setTimeout(() => controller.abort(), 10);
  const outcome = await pending;
  assert.equal(outcome.ok, false);
  assert.equal(outcome.cancelled, true);
  assert.equal(outcome.error?.code, "cancelled");
  assert.equal(outcome.steps.length, 1);
  assert.equal(outcome.steps[0]?.ok, false);
  assert.equal(cleaned, 1);
  assert.equal(closed, 1);
  assert.equal(outcome.receipt.ok, false);
});

test("total and per-step timeout budgets stop execution and clean up", async () => {
  const registry = registryFor(
    skill({
      id: "timeout_skill",
      steps: [
        {
          capability: "walk",
          verify: "walked",
          receipt: "position_verified",
        },
        {
          capability: "dig",
          verify: "dug",
          receipt: "block_removed",
        },
        {
          capability: "pickup",
          verify: "picked up",
          receipt: "inventory_delta",
        },
      ],
    }),
  );

  let pickupCalls = 0;
  let cleanupCalls = 0;
  const totalOutcome = await executeSkill(
    registry,
    "timeout_skill",
    {},
    {
      walk(_params, ctx) {
        ctx.onCleanup(() => {
          cleanupCalls++;
        });
        return new Promise(() => {});
      },
      dig() {
        return { ok: true };
      },
      pickup() {
        pickupCalls++;
        return { ok: true };
      },
    },
    { timeoutMs: 20 },
  );
  assert.equal(totalOutcome.ok, false);
  assert.equal(totalOutcome.timedOut, true);
  assert.equal(totalOutcome.error?.code, "timeout");
  assert.match(totalOutcome.error?.message ?? "", /timed out after 20ms/);
  assert.equal(totalOutcome.steps.length, 1);
  assert.equal(totalOutcome.steps[0]?.capability, "walk");
  assert.equal(totalOutcome.steps[0]?.ok, false);
  assert.equal(pickupCalls, 0);
  assert.equal(cleanupCalls, 1);
  assert.equal(totalOutcome.receipt.ok, false);

  let thirdCalls = 0;
  const stepOutcome = await executeSkill(
    registry,
    "timeout_skill",
    {},
    {
      walk() {
        return { ok: true, receipt: "position_verified" };
      },
      dig() {
        return new Promise(() => {});
      },
      pickup() {
        thirdCalls++;
        return { ok: true };
      },
    },
    { stepTimeoutMs: 15 },
  );
  assert.equal(stepOutcome.ok, false);
  assert.equal(stepOutcome.timedOut, true);
  assert.equal(stepOutcome.error?.code, "timeout");
  assert.equal(stepOutcome.error?.stepIndex, 1);
  assert.equal(stepOutcome.error?.capability, "dig");
  assert.equal(thirdCalls, 0);
  assert.deepEqual(
    stepOutcome.steps.map((step) => [step.capability, step.ok]),
    [
      ["walk", true],
      ["dig", false],
    ],
  );
  assert.equal(stepOutcome.receipt.ok, false);

  let zeroCalls = 0;
  const zero = await executeSkill(
    registry,
    "timeout_skill",
    {},
    {
      walk() {
        zeroCalls++;
        return { ok: true };
      },
      dig() {
        zeroCalls++;
        return { ok: true };
      },
      pickup() {
        zeroCalls++;
        return { ok: true };
      },
    },
    { timeoutMs: 0 },
  );
  assert.equal(zero.ok, false);
  assert.equal(zero.timedOut, true);
  assert.equal(zero.error?.code, "timeout");
  assert.equal(zeroCalls, 0);
  assert.equal(zero.steps.length, 0);
});

test("adapter helpers map built-in skills to registered capability handler names", async () => {
  const registry = new SkillRegistry();
  const map = builtinSkillCapabilityMap();
  assert.deepEqual(map, BUILTIN_SKILL_CAPABILITIES);
  assert.deepEqual(skillCapabilityMap(registry), map);
  assert.deepEqual(builtinSkillCapabilities("smelt_batch"), [
    "walk",
    "open_station",
    "smelt",
    "pickup",
  ]);
  assert.deepEqual(builtinSkillCapabilities("collect_wood"), [
    "walk",
    "dig",
    "pickup",
  ]);
  assert.throws(() => builtinSkillCapabilities("not_builtin"), /Unknown built-in skill/);
  for (const id of registry.ids()) {
    assert.deepEqual(map[id], requiredCapabilities(registry.describe(id)));
    for (const capability of map[id] ?? [])
      assert.equal(registry.hasCapability(capability), true);
  }

  let resolved: string[] = [];
  const handler: SkillCapabilityHandler = (_params, ctx) => {
    ctx.check();
    return {
      receipt: "inventory_delta",
      evidence: { handled: true },
      deltas: { inventory: { bread: 1 } },
    };
  };
  const adapter: SkillCapabilityAdapter = {
    id: "test-adapter",
    resolve(capabilityId) {
      resolved.push(capabilityId);
      return capabilityId === "craft" ? handler : undefined;
    },
  };
  const handlers = handlersFromAdapter(adapter, [
    "craft",
    "walk",
    "craft",
  ]);
  assert.deepEqual(Object.keys(handlers), ["craft"]);
  assert.equal(typeof handlers.craft, "function");
  assert.equal(resolved.includes("walk"), true);

  const executor = new SkillExecutor(handlers);
  const outcome = await executor.execute(
    registry,
    "make_bread",
    {
      state: {
        inventory: { wheat: 3 },
        stations: ["crafting_table"],
        zones: ["build"],
      },
    },
    { leaseId: "adapter-run" },
  );
  assert.equal(outcome.ok, true);
  assert.equal(outcome.skillId, "make_bread");
  assert.equal(outcome.leaseId, "adapter-run");
  assert.equal(outcome.state.inventory?.wheat, 3);
  assert.equal(outcome.state.inventory?.bread, 1);
  assert.equal(outcome.steps[0]?.capability, "craft");
  assert.equal(outcome.receipt.ok, true);
});

test("caller-supplied control leases are observed and released on close", async () => {
  const registry = registryFor(skill({ id: "lease_skill" }));
  const lease = createSkillControlLease("runner-lease");
  let checkCalls = 0;
  const outcome = await executeSkill(
    registry,
    "lease_skill",
    {},
    {
      walk(_params, ctx) {
        checkCalls++;
        assert.equal(ctx.lease, lease);
        ctx.check();
        return { receipt: "position_verified" };
      },
    },
    { lease },
  );
  assert.equal(outcome.ok, true);
  assert.equal(checkCalls, 1);
  assert.equal(outcome.leaseId, "runner-lease");
  assert.equal(lease.ended, true);
  assert.equal(lease.held, false);

  const cancelledLease = createSkillControlLease("cancelled-lease");
  let cancelledCalls = 0;
  const pending = executeSkill(
    registry,
    "lease_skill",
    {},
    {
      walk() {
        cancelledCalls++;
        return new Promise(() => {});
      },
    },
    { lease: cancelledLease },
  );
  setTimeout(() => cancelledLease.release(), 10);
  const cancelled = await pending;
  assert.equal(cancelledCalls, 1);
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.error?.code, "lease_released");
  assert.equal(cancelledLease.ended, true);
});

test("option validation and handler context check failures are typed", async () => {
  const registry = registryFor(skill({ id: "options_skill" }));
  let calls = 0;
  const invalid = await executeSkill(
    registry,
    "options_skill",
    {},
    {
      walk() {
        calls++;
        return { ok: true };
      },
    },
    { timeoutMs: -1 } as SkillExecutorOptions,
  );
  assert.equal(calls, 0);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error?.code, "invalid_options");
  assert.equal(invalid.receipt.ok, false);

  const failedCheck = await executeSkill(
    registry,
    "options_skill",
    {},
    {
      walk(_params, ctx: SkillStepContext) {
        ctx.check(false, "not standing safely");
        return { ok: true };
      },
    },
  );
  assert.equal(failedCheck.ok, false);
  assert.equal(failedCheck.error?.code, "step_failed");
  assert.match(failedCheck.error?.message ?? "", /not standing safely/);
  assert.equal(failedCheck.steps.length, 1);
  assert.equal(failedCheck.steps[0]?.ok, false);
});
