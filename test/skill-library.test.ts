import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BUILTIN_SKILLS,
  CRAFTMIND_CAPABILITIES,
  DEFAULT_SKILL_INDEX_MAX_CHARS,
  SKILL_SCHEMA_VERSION,
  SkillLibraryError,
  SkillRegistry,
  builtinCapabilities,
  builtinSkills,
  checkRequirements,
  createSkillRegistry,
  deserializeSkillRegistry,
  evaluateRequirement,
  serializeSkillRegistry,
  validateSkillDefinitions,
  verifySkillReceipt,
  type SkillDefinitionInput,
  type SkillReceipt,
} from "../src/skill-library.ts";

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

function expectError(
  fn: () => unknown,
  code: string,
): SkillLibraryError {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof SkillLibraryError, `expected SkillLibraryError, got ${String(error)}`);
    assert.equal(error.code, code);
    return error;
  }
  assert.fail(`expected SkillLibraryError ${code}`);
}

test("builtin registry exposes validated, serializable deterministic skills", () => {
  const registry = new SkillRegistry();
  assert.equal(registry.size, BUILTIN_SKILLS.length);
  assert.ok(registry.size >= 22);
  assert.deepEqual(registry.validate(), []);
  registry.assertValid();
  assert.deepEqual(
    registry.ids(),
    [
      "assess_farms",
      "breed_livestock",
      "brew_potion",
      "build_starter_step",
      "collect_wood",
      "craft_basic_tools",
      "craft_planks",
      "craft_sticks",
      "cut_stone",
      "fish_food",
      "harvest_berries",
      "harvest_stalks",
      "make_bread",
      "place_bed",
      "place_crafting_table",
      "plant_stalks",
      "recover_drops",
      "replant_saplings",
      "shear_sheep",
      "smelt_batch",
      "upgrade_netherite",
      "water_recovery",
    ],
  );
  for (const id of registry.ids()) {
    const definition = registry.describe(id);
    assert.equal(definition.id, id);
    assert.ok(definition.steps.length > 0);
    for (const step of definition.steps)
      assert.ok(
        registry.hasCapability(step.capability),
        `builtin ${id} uses unknown capability ${step.capability}`,
      );
    for (const dependency of definition.dependsOn)
      assert.ok(registry.has(dependency), `missing dependency ${dependency}`);
    // Definitions are pure JSON data and round-trip unchanged.
    assert.deepEqual(JSON.parse(JSON.stringify(definition)), definition);
  }
  const original = registry.describe("smelt_batch");
  original.tags.push("mutated");
  original.steps[0]!.verify = "mutated";
  const fresh = registry.describe("smelt_batch");
  assert.ok(!fresh.tags.includes("mutated"));
  assert.notEqual(fresh.steps[0]!.verify, "mutated");

  const listed = registry.list({ tags: ["smelt"] });
  assert.deepEqual(listed.map((entry) => entry.id), ["smelt_batch"]);
  assert.equal(listed[0]!.stepCount, 4);
  assert.deepEqual(
    registry.list({ capability: "open_station" }).map((entry) => entry.id),
    ["smelt_batch"],
  );
  assert.equal(builtinSkills().length, BUILTIN_SKILLS.length);
  assert.deepEqual(builtinCapabilities(), CRAFTMIND_CAPABILITIES);
  expectError(() => registry.describe("missing_skill"), "missing_skill");
});

test("station skills expose validated capabilities, receipts and retrieval readiness", () => {
  const registry = new SkillRegistry();
  const stationSkills = [
    {
      id: "cut_stone",
      capability: "stonecutter",
      station: "stonecutter",
      receipt: "stonecutter_output",
    },
    {
      id: "upgrade_netherite",
      capability: "smithing",
      station: "smithing_table",
      receipt: "smithing_output",
    },
    {
      id: "brew_potion",
      capability: "brewing",
      station: "brewing_stand",
      receipt: "brewing_output",
    },
  ] as const;
  for (const entry of stationSkills) {
    assert.ok(registry.has(entry.id));
    assert.ok(registry.hasCapability(entry.capability));
    assert.ok(entry.capability in CRAFTMIND_CAPABILITIES);
    const definition = registry.describe(entry.id);
    assert.equal(definition.steps[0]?.capability, entry.capability);
    assert.equal(definition.steps[0]?.receipt, entry.receipt);
    assert.ok(
      definition.preconditions.some(
        (requirement) =>
          requirement.kind === "station" &&
          requirement.station === entry.station,
      ),
    );
    assert.ok(definition.effects.length > 0);
  }

  const cut = registry.retrieve(
    {
      goal: "cut stone slabs with a stonecutter",
      state: {
        inventory: { stone: 1 },
        stations: ["stonecutter"],
      },
    },
    3,
  );
  assert.equal(cut[0]?.id, "cut_stone");
  assert.equal(cut[0]?.ready, true);

  const smith = registry.retrieve(
    {
      goal: "upgrade diamond pickaxe to netherite at smithing table",
      state: {
        inventory: {
          netherite_upgrade_smithing_template: 1,
          diamond_pickaxe: 1,
          netherite_ingot: 1,
        },
        stations: ["smithing_table"],
      },
    },
    3,
  );
  assert.equal(smith[0]?.id, "upgrade_netherite");
  assert.equal(smith[0]?.ready, true);

  const brew = registry.retrieve(
    {
      goal: "brew splash potion at brewing stand",
      state: {
        inventory: { potion: 1, gunpowder: 1, blaze_powder: 1 },
        stations: ["brewing_stand"],
      },
    },
    3,
  );
  assert.equal(brew[0]?.id, "brew_potion");
  assert.equal(brew[0]?.ready, true);
});

test("retrieval ranks by goal, tags and verifiable inventory readiness", () => {
  const registry = new SkillRegistry();
  const ready = registry.retrieve(
    {
      goal: "smelt iron ingot batch",
      tags: ["smelt"],
      state: {
        inventory: { raw_iron: 4, coal: 2 },
        stations: ["furnace"],
      },
    },
    3,
  );
  assert.equal(ready[0]?.id, "smelt_batch");
  assert.equal(ready[0]?.ready, true);
  assert.ok(ready[0]!.matchedTags.includes("smelt"));
  assert.ok(ready[0]!.matchedTokens.includes("smelt"));
  assert.ok(ready[0]!.score > 0);
  assert.deepEqual(ready[0]!.unmet, []);

  const unready = registry.retrieve(
    {
      goal: "smelt iron ingot batch",
      tags: ["smelt"],
      state: { inventory: { raw_iron: 4 }, stations: [] },
    },
    1,
  );
  assert.equal(unready[0]?.id, "smelt_batch");
  assert.equal(unready[0]?.ready, false);
  assert.equal(unready[0]!.unmet.length, 2);
  assert.ok(unready[0]!.score < ready[0]!.score);

  const planks = registry.retrieve(
    {
      goal: "craft planks from logs",
      inventory: { oak_log: 2 },
    },
    10,
  );
  assert.equal(planks[0]?.id, "craft_planks");
  assert.equal(planks[0]?.ready, true);
  assert.ok(planks.some((entry) => entry.id === "collect_wood"));

  const bread = registry.retrieve(
    {
      goal: "bake bread food",
      state: {
        zones: ["build"],
        stations: ["crafting_table"],
        inventory: { wheat: 3 },
      },
    },
    3,
  );
  assert.equal(bread[0]?.id, "make_bread");
  assert.equal(bread[0]?.ready, true);

  const recovery = registry.retrieve(
    {
      goal: "recover death drops",
      state: { health: 16, food: 14 },
    },
    3,
  );
  assert.equal(recovery[0]?.id, "recover_drops");
  assert.equal(recovery[0]?.ready, true);

  assert.deepEqual(
    registry.retrieve({ goal: "smelt iron", exclude: ["smelt_batch"] }, 10).map(
      (entry) => entry.id,
    ),
    [],
  );
  assert.ok(
    registry
      .retrieve({ goal: "smelt iron", limit: 2 }, 10)
      .length <= 2,
  );
  const readyOnly = registry.retrieve(
    {
      goal: "smelt iron",
      requireReady: true,
      state: { inventory: {}, stations: [] },
    },
    10,
  );
  assert.ok(!readyOnly.some((entry) => entry.id === "smelt_batch"));
  assert.deepEqual(registry.retrieve({ limit: 0 }), []);
});

test("serializable requirement descriptors check inventory, tools, zones and time", () => {
  const requirements = [
    { kind: "inventory" as const, item: "coal", count: 1, alternatives: ["charcoal"] },
    { kind: "station" as const, station: "furnace" },
    { kind: "tool" as const, tool: "pickaxe", minTier: 1 },
    { kind: "zone" as const, zone: "mine" },
    { kind: "health" as const, min: 10 },
    { kind: "food" as const, min: 8 },
    { kind: "time" as const, phase: "day" as const },
  ];
  const state = {
    inventory: { charcoal: 2, stone_pickaxe: 1 },
    stations: ["furnace"],
    zones: ["mine"],
    health: 20,
    food: 18,
    timeOfDay: 4000,
  };
  const good = checkRequirements(requirements, state);
  assert.equal(good.ok, true);
  assert.deepEqual(good.unmet, []);

  const bad = checkRequirements(requirements, {
    inventory: { charcoal: 1, wooden_pickaxe: 1 },
    stations: [],
    zones: ["home"],
    health: 6,
    food: 4,
    timeOfDay: 15000,
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.unmet.length, 6);
  assert.deepEqual(
    bad.unmet.map((entry) => entry.requirement.kind),
    ["station", "tool", "zone", "health", "food", "time"],
  );
  assert.equal(
    evaluateRequirement({ kind: "tool", tool: "stone_pickaxe" }, { tools: ["stone_pickaxe"] }).ok,
    true,
  );
  assert.equal(
    evaluateRequirement({ kind: "tool", tool: "pickaxe", minTier: 2 }, { inventory: { stone_pickaxe: 1 } }).ok,
    false,
  );
  assert.equal(
    evaluateRequirement({ kind: "tool", tool: "shears" }, { inventory: { shears: 1 } }).ok,
    true,
  );
  assert.equal(
    evaluateRequirement({ kind: "zone", zone: "any" }, {}).ok,
    true,
  );
  assert.equal(
    evaluateRequirement({ kind: "time", phase: "night" }, { timeOfDay: 13000 }).ok,
    true,
  );
  assert.equal(
    evaluateRequirement({ kind: "time", phase: "night" }, { timeOfDay: 13000 + 24000 }).ok,
    true,
  );
  assert.equal(
    evaluateRequirement({ kind: "inventory", item: "coal", count: 1 }, {}).ok,
    false,
  );
});

test("registration validates duplicates, capabilities, dependencies and cycles atomically", () => {
  const empty = new SkillRegistry({ skills: [] });
  assert.equal(empty.size, 0);
  const registered = empty.register(skill({ id: "custom_walk" }));
  assert.equal(registered.id, "custom_walk");
  assert.equal(empty.describe("custom_walk").version, 1);
  expectError(
    () => empty.register(skill({ id: "custom_walk" })),
    "duplicate_skill",
  );

  const duplicateBatch = expectError(
    () => empty.registerMany([skill({ id: "dup_batch" }), skill({ id: "dup_batch" })]),
    "duplicate_skill",
  );
  assert.equal(duplicateBatch.skillId, "dup_batch");
  assert.equal(empty.has("dup_batch"), false);

  expectError(
    () =>
      empty.register(
        skill({
          id: "bad_capability",
          steps: [{ capability: "eval_script", verify: "bad" }],
        }),
      ),
    "missing_capability",
  );
  assert.equal(empty.has("bad_capability"), false);

  expectError(
    () => empty.register(skill({ id: "missing_dep", dependsOn: ["not_here"] })),
    "missing_dependency",
  );

  const cyclicA = skill({ id: "cycle_a", dependsOn: ["cycle_b"] });
  const cyclicB = skill({ id: "cycle_b", dependsOn: ["cycle_a"] });
  const cycleError = expectError(
    () => empty.registerMany([cyclicA, cyclicB]),
    "dependency_cycle",
  );
  assert.ok(Array.isArray(cycleError.details?.cycle));
  assert.equal(empty.has("cycle_a"), false);
  assert.equal(empty.has("cycle_b"), false);
  expectError(
    () => empty.register(skill({ id: "self_cycle", dependsOn: ["self_cycle"] })),
    "dependency_cycle",
  );

  // Forward dependencies inside one batch are valid.
  const added = empty.registerMany([
    skill({ id: "parent_skill", dependsOn: ["child_skill"] }),
    skill({ id: "child_skill" }),
  ]);
  assert.deepEqual(added.map((entry) => entry.id), ["parent_skill", "child_skill"]);
  assert.equal(empty.size, 3);

  // Version checks cover both skill and serialized registry versions.
  expectError(
    () => empty.register(skill({ id: "future_skill", version: 2 })),
    "unsupported_version",
  );
  assert.equal(empty.has("future_skill"), false);
  const versionIssues = validateSkillDefinitions([
    skill({ id: "future_skill", version: 99 }),
  ]);
  assert.deepEqual(
    versionIssues.map((issue) => issue.code),
    ["unsupported_version"],
  );
  const capIssues = validateSkillDefinitions(
    [skill({ id: "custom_cap", steps: [{ capability: "walk", verify: "x" }] })],
    ["other_capability"],
  );
  assert.ok(capIssues.some((issue) => issue.code === "missing_capability"));

  // Atomic constructor validation when builtins are mixed with bad skills.
  expectError(
    () =>
      new SkillRegistry({
        skills: [skill({ id: "explicit_only" })],
        builtins: true,
        capabilities: ["walk"],
      }),
    "missing_capability",
  );

  const extended = createSkillRegistry({
    extraCapabilities: { survey_extra: "Extra survey capability" },
    extraSkills: [
      skill({
        id: "extra_skill",
        steps: [{ capability: "survey_extra", verify: "extra surveyed" }],
      }),
    ],
  });
  assert.ok(extended.hasCapability("survey_extra"));
  assert.ok(extended.has("extra_skill"));
  assert.ok(extended.has("collect_wood"));
});

test("registry serialization round-trips and rejects malformed envelopes", () => {
  const registry = new SkillRegistry();
  const envelope = registry.toJSON();
  assert.equal(envelope.schemaVersion, SKILL_SCHEMA_VERSION);
  assert.deepEqual(Object.keys(envelope.capabilities), registry.capabilityIds());
  assert.equal(JSON.stringify(registry), JSON.stringify(envelope));
  const json = JSON.stringify(envelope);
  const restored = SkillRegistry.fromJSON(json);
  assert.deepEqual(restored.toJSON(), registry.toJSON());
  assert.deepEqual(restored.validate(), []);
  assert.equal(
    restored.retrieve({ goal: "smelt iron", tags: ["smelt"] }, 1)[0]?.id,
    "smelt_batch",
  );
  assert.deepEqual(
    deserializeSkillRegistry(serializeSkillRegistry(registry)).toJSON(),
    registry.toJSON(),
  );

  const custom = new SkillRegistry({
    capabilities: { walk: "Walk to a verified point" },
    skills: [
      skill({
        id: "custom_serial",
        steps: [
          {
            capability: "walk",
            params: { tags: ["a", "b"], n: 2, ok: true },
            verify: "walked",
          },
        ],
        effects: [
          {
            kind: "inventory",
            item: "stick",
            delta: 2,
            description: "sticks gained",
          },
        ],
      }),
    ],
  });
  const customRestored = SkillRegistry.fromJSON(JSON.stringify(custom));
  assert.deepEqual(customRestored.toJSON(), custom.toJSON());
  assert.equal(customRestored.capabilityIds().length, 1);

  expectError(() => SkillRegistry.fromJSON("{not json"), "invalid_serialization");
  expectError(() => SkillRegistry.fromJSON("[]"), "invalid_serialization");
  expectError(
    () =>
      SkillRegistry.fromJSON({
        ...envelope,
        schemaVersion: 2,
      }),
    "unsupported_version",
  );
  expectError(
    () =>
      SkillRegistry.fromJSON({
        ...envelope,
        extra: true,
      }),
    "invalid_serialization",
  );
});

test("compact prompt index is deterministic and strictly bounded", () => {
  const registry = new SkillRegistry();
  const defaultIndex = registry.index();
  assert.equal(defaultIndex, registry.index());
  assert.ok(defaultIndex.length > 0);
  assert.ok(defaultIndex.length <= DEFAULT_SKILL_INDEX_MAX_CHARS);
  assert.match(defaultIndex, /^SKILLS v1 \(22\)/);
  assert.ok(defaultIndex.includes("collect_wood@1"));
  assert.ok(defaultIndex.includes("smelt_batch@1"));
  assert.ok(
    defaultIndex.includes("walk>dig>pickup") ||
      defaultIndex.includes("walk>open_station>smelt>pickup"),
  );

  for (const maxChars of [0, 1, 5, 16, 40, 80, 160, 300, 600]) {
    const text = registry.index({ maxChars });
    assert.ok(
      text.length <= maxChars,
      `index length ${text.length} exceeded ${maxChars}`,
    );
  }
  assert.equal(registry.index({ maxChars: 0 }), "");
  const narrow = registry.index({ maxChars: 200 });
  assert.ok(narrow.length <= 200);
  assert.match(narrow, /more skills?/);
  const limited = registry.index({ maxSkills: 2, maxChars: 4000 });
  const skillLines = limited
    .split("\n")
    .filter((line) => line.startsWith("- ") && !line.includes("more skill"));
  assert.equal(skillLines.length, 2);
  assert.match(limited, /20 more skills/);

  const filtered = registry.index({ tags: ["smelt"] });
  assert.ok(filtered.includes("smelt_batch@1"));
  assert.ok(!filtered.includes("collect_wood@1"));
  assert.match(filtered, /\(1\)/);
});

test("receipt verification checks step order, capabilities and success", () => {
  const registry = new SkillRegistry();
  const definition = registry.describe("smelt_batch");
  const receipt: SkillReceipt = {
    skillId: "smelt_batch",
    version: 1,
    ok: true,
    steps: [
      { capability: "walk", ok: true, evidence: { distance: 2 } },
      { capability: "open_station", ok: true },
      { capability: "smelt", ok: true, evidence: { output: "iron_ingot" } },
      { capability: "pickup", ok: true, evidence: { count: 1 } },
    ],
  };
  assert.deepEqual(verifySkillReceipt(definition, receipt), {
    ok: true,
    issues: [],
  });
  const bad = verifySkillReceipt(definition, {
    ...receipt,
    skillId: "other",
    steps: [
      { capability: "walk", ok: true },
      { capability: "smelt", ok: false },
      { capability: "pickup", ok: true },
    ],
  });
  assert.equal(bad.ok, false);
  assert.ok(bad.issues.some((issue) => issue.includes("skillId")));
  assert.ok(bad.issues.some((issue) => issue.includes("does not match expected")));
  assert.ok(bad.issues.some((issue) => issue.includes("missing required step")));

  const optionalSkill = skill({
    id: "optional_step",
    steps: [
      { capability: "walk", verify: "walked" },
      { capability: "pickup", verify: "picked up", optional: true },
    ],
  });
  const optionalDef = new SkillRegistry({ skills: [optionalSkill] }).describe(
    "optional_step",
  );
  assert.equal(
    verifySkillReceipt(optionalDef, {
      skillId: "optional_step",
      version: 1,
      ok: true,
      steps: [{ capability: "walk", ok: true }],
    }).ok,
    true,
  );
});

test("registry rejects code, scripts and non-JSON payloads", () => {
  const empty = new SkillRegistry({ skills: [] });
  const withCode = {
    ...skill({ id: "code_skill" }),
    code: "process.exit(1)",
  } as unknown as SkillDefinitionInput;
  expectError(() => empty.register(withCode), "invalid_skill");

  const withScriptStep = skill({
    id: "script_step",
    steps: [
      {
        capability: "walk",
        verify: "walked",
        script: "await bot.chat('owned')",
      } as unknown as SkillDefinitionInput["steps"][number],
    ],
  });
  expectError(() => empty.register(withScriptStep), "invalid_skill");

  const withFunction = skill({
    id: "function_param",
    steps: [
      {
        capability: "walk",
        verify: "walked",
        params: { action: (() => "nope") as unknown as string },
      },
    ],
  });
  expectError(() => empty.register(withFunction), "invalid_skill");

  const nestedParams = skill({
    id: "nested_param",
    steps: [
      {
        capability: "walk",
        verify: "walked",
        params: { nested: { run: "x" } as unknown as string },
      },
    ],
  });
  expectError(() => empty.register(nestedParams), "invalid_skill");

  expectError(
    () =>
      SkillRegistry.fromJSON({
        schemaVersion: 1,
        capabilities: { walk: "Walk" },
        skills: [
          {
            ...skill({ id: "json_script" }),
            steps: [
              {
                capability: "walk",
                verify: "walked",
                command: "rm -rf /",
              },
            ],
          },
        ],
      }),
    "invalid_skill",
  );

  // The registry surface exposes data APIs, not an execution entry point.
  assert.equal(
    (empty as unknown as Record<string, unknown>).execute,
    undefined,
  );
  assert.equal((empty as unknown as Record<string, unknown>).run, undefined);
  const frozenCheck = validateSkillDefinitions([
    skill({
      id: "safe_values",
      steps: [
        {
          capability: "walk",
          params: { target: "home", count: 2, dry: true, tags: ["a", "b"] },
          verify: "walked",
        },
      ],
    }),
  ]);
  assert.deepEqual(frozenCheck, []);
});
