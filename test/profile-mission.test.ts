import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateProfile, profilePath, type Profile } from "../src/profile.ts";
import { configureProvider, makeProvider } from "../src/ai-provider.ts";
import {
  MISSION_SKILL_INDEX_MAX_CHARS,
  parseMissionChoice,
  planMission,
} from "../src/mission.ts";
import { SkillRegistry } from "../src/skill-library.ts";
import { runtimePath } from "../src/runtime-state.ts";
import { permitted } from "../src/land.ts";
import { inside, pos, zoneAround } from "../src/world.ts";
import { waitForRandomTravel } from "../src/servers/amata.ts";
import { Vec3 } from "vec3";

const sample = JSON.parse(
  readFileSync("examples/profile.json", "utf8"),
) as Profile;
const decision = {
  action: "collect",
  item: "oak_log",
  count: 3,
  wood: "oak",
  width: 5,
  length: 5,
  roof: "flat",
  site: 0,
  radius: 16,
  reason: "Gather logs",
  proposal: "",
  message: "",
};
test("profiles require a user goal, model, and explicit permissions", () => {
  assert.equal(validateProfile(sample).goal, sample.goal);
  assert.throws(() => validateProfile({ ...sample, goal: "" }), /goal/);
  assert.throws(
    () => validateProfile({ ...sample, privateWorld: false }),
    /authorized zone/,
  );
  assert.throws(() => profilePath("../other"));
  assert.ok(profilePath("one") !== profilePath("two"));
});
test("optional browser viewer settings are validated", () => {
  assert.equal(
    validateProfile({
      ...sample,
      viewer: { port: 3007, host: "127.0.0.1", firstPerson: true, viewDistance: 6 },
    }).viewer?.port,
    3007,
  );
  for (const viewer of [
    null,
    [],
    { port: 0 },
    { port: 70000 },
    { host: " " },
    { firstPerson: "yes" },
    { viewDistance: 0 },
    { viewDistance: 17 },
  ])
    assert.throws(
      () => validateProfile({ ...sample, viewer: viewer as never }),
      /Invalid viewer settings/,
    );
});

test("a shared profile may begin with verified random travel and a bounded landing zone", () => {
  const shared: Profile = {
    ...sample,
    privateWorld: false,
    server: { ...sample.server, adapter: "amata", randomTravel: true },
  };
  const zone = zoneAround([100, 64, 200], 63, "overworld", -64, 319);
  assert.equal(validateProfile(shared).server.randomTravel, true);
  assert.throws(
    () => validateProfile({ ...shared, zone }),
    /fixed zone/,
  );
  assert.throws(
    () => validateProfile({ ...shared, land: { protected: [], forest: [], quarry: [], estate: [] } }),
    /fixed land/,
  );
  assert.throws(
    () => validateProfile({ ...shared, server: { ...sample.server, randomTravel: "yes" as never } }),
    /true or false/,
  );
  assert.equal(zone.dimension, "overworld");
  assert.ok(inside(zone.travel, pos([100, 64, 200])));
  assert.ok(inside(zone.build, pos([100, 15, 200])));
  assert.ok(!inside(zone.build, pos([100, 135, 200])));
  assert.ok(inside(zone.travel, pos([zone.build[0], 64, zone.build[2]])));
  assert.ok(inside(zone.mine, pos([zone.build[3], 64, zone.build[5]])));
});
test("random travel requires an observed world transition before confirming", async () => {
  const position = { x: 0, y: 70, z: 0, clone() { return { ...this }; } };
  const bot = {
    entity: { position },
    game: { dimension: "overworld" },
  } as unknown as Parameters<typeof waitForRandomTravel>[0];
  await assert.rejects(
    waitForRandomTravel(bot, position, "overworld", 150),
    /not confirmed/,
  );
  const moving = {
    entity: { position: { x: 0, y: 70, z: 0, clone() { return { ...this }; } } },
    game: { dimension: "overworld" },
  };
  const pending = waitForRandomTravel(
    moving as unknown as Parameters<typeof waitForRandomTravel>[0],
    { x: 0, y: 70, z: 0 },
    "overworld",
    1000,
  );
  setTimeout(() => {
    moving.entity.position = { x: 120, y: 70, z: 30, clone() { return { ...this }; } };
  }, 30);
  const landed = await pending;
  assert.equal(landed.x, 120);
});
test("a model can plan executable tasks but cannot invent commands", async () => {
  configureProvider(async ({ prompt, model }) => {
    assert.equal(model, "provider/any-model");
    assert.match(prompt, /owner-selected goal/);
    return {
      message: JSON.stringify({
        kind: "task",
        decision,
        reason: "Gather logs",
      }),
    };
  });
  try {
    assert.deepEqual(
      await planMission(
        { goal: "owner-selected goal" },
        "provider/any-model",
        false,
      ),
      { kind: "task", decision, reason: "Gather logs" },
    );
  } finally {
    configureProvider(undefined);
  }
  assert.throws(() =>
    parseMissionChoice(
      JSON.stringify({
        kind: "task",
        reason: "bad",
        decision: { ...decision, action: "shell" },
      }),
      true,
    ),
  );
  assert.throws(() =>
    parseMissionChoice(
      '{"kind":"workshop","action":"auto","reason":"play"}',
      false,
    ),
  );
});
test("mission planning retries a malformed model reply without leaking special tokens", async () => {
  let calls = 0;
  configureProvider(async ({ prompt }) => {
    calls++;
    if (calls === 1) return { message: '<｜DSML｜ invalid' };
    assert.match(prompt, /previous reply was not valid JSON/);
    return {
      message: JSON.stringify({
        kind: "task",
        decision,
        reason: "Gather logs",
      }),
    };
  });
  try {
    const choice = await planMission({ goal: "test" }, "provider/model", false);
    assert.equal(calls, 2);
    assert.equal(choice.kind, "task");
  } finally {
    configureProvider(undefined);
  }
  configureProvider(async () => ({ message: "<｜DSML｜ still bad" }));
  try {
    await assert.rejects(
      planMission({ goal: "test" }, "provider/model", false),
      /^Error: invalid model response$/,
    );
  } finally {
    configureProvider(undefined);
  }
});
test("mission skill choices require strict ids and plain bounded parameters", () => {
  const valid = {
    kind: "skill",
    skillId: "smelt_batch",
    params: { output: "iron_ingot", count: 4, dry: true, tags: ["a", "b"] },
    reason: "Smelt the iron supply",
  };
  assert.deepEqual(parseMissionChoice(JSON.stringify(valid), true), valid);
  assert.deepEqual(
    parseMissionChoice(
      JSON.stringify({ kind: "skill", skillId: "make_bread", reason: "Bake" }),
      true,
    ),
    { kind: "skill", skillId: "make_bread", reason: "Bake" },
  );
  const registry = new SkillRegistry();
  assert.deepEqual(
    parseMissionChoice(JSON.stringify(valid), true, registry),
    valid,
  );
  assert.throws(
    () => parseMissionChoice(JSON.stringify(valid), false),
    /homestead/,
  );
  const invalidChoices: unknown[] = [
    { kind: "skill", skillId: "Craft_Planks", reason: "bad case" },
    { kind: "skill", skillId: "../escape", reason: "path" },
    { kind: "skill", skillId: "craft-planks", reason: "dash" },
    { kind: "skill", skillId: "a", reason: "too short" },
    { kind: "skill", skillId: "x".repeat(65), reason: "too long" },
    { kind: "skill", skillId: 7, reason: "number id" },
    { kind: "skill", skillId: "craft_planks", params: [], reason: "array" },
    { kind: "skill", skillId: "craft_planks", params: null, reason: "null" },
    {
      kind: "skill",
      skillId: "craft_planks",
      params: { nested: { value: 1 } },
      reason: "nested",
    },
    {
      kind: "skill",
      skillId: "craft_planks",
      params: { list: [{ value: 1 }] },
      reason: "nested array",
    },
    {
      kind: "skill",
      skillId: "craft_planks",
      params: { constructor: "x" },
      reason: "constructor",
    },
    {
      kind: "skill",
      skillId: "craft_planks",
      params: { script: "run()" },
      reason: "script",
    },
    {
      kind: "skill",
      skillId: "craft_planks",
      params: { "bad-key": 1 },
      reason: "bad key",
    },
    {
      kind: "skill",
      skillId: "craft_planks",
      params: { text: "x".repeat(201) },
      reason: "oversized string",
    },
    {
      kind: "skill",
      skillId: "craft_planks",
      params: { list: Array.from({ length: 17 }, (_, i) => i) },
      reason: "oversized array",
    },
    {
      kind: "skill",
      skillId: "craft_planks",
      params: Object.fromEntries(
        Array.from({ length: 25 }, (_, i) => [`k${i}`, i]),
      ),
      reason: "too many keys",
    },
    {
      kind: "skill",
      skillId: "craft_planks",
      params: Object.fromEntries(
        Array.from({ length: 20 }, (_, i) => [`k${i}`, "x".repeat(200)]),
      ),
      reason: "oversized json",
    },
    {
      kind: "skill",
      skillId: "craft_planks",
      command: "say hi",
      reason: "extra field",
    },
  ];
  for (const choice of invalidChoices) {
    assert.throws(
      () => parseMissionChoice(JSON.stringify(choice), true, registry),
      `expected invalid skill choice: ${JSON.stringify(choice)}`,
    );
  }
  // JSON.parse preserves __proto__ as an own key; also test a live object.
  assert.throws(
    () =>
      parseMissionChoice(
        '{"kind":"skill","skillId":"craft_planks","params":{"__proto__":{"x":1}},"reason":"proto"}',
        true,
      ),
    /forbidden key/,
  );
  assert.throws(
    () =>
      parseMissionChoice(
        JSON.stringify({
          kind: "skill",
          skillId: "not_a_real_skill",
          reason: "unknown",
        }),
        true,
        registry,
      ),
    /Unknown mission skill/,
  );
});

test("mission planning prompt documents verified skills and bounded index", async () => {
  const valid = {
    kind: "skill",
    skillId: "craft_planks",
    params: { input: "oak_log" },
    reason: "Convert carried logs",
  };
  let prompt = "";
  configureProvider(async ({ prompt: captured }) => {
    prompt = captured;
    return { message: JSON.stringify(valid) };
  });
  try {
    const choice = await planMission(
      { goal: "make planks", inventory: { oak_log: 1 } },
      "provider/any-model",
      true,
    );
    assert.deepEqual(choice, valid);
    assert.match(prompt, /"kind":"skill"/);
    assert.match(prompt, /deterministic/i);
    assert.match(prompt, /verified receipt/i);
    assert.match(prompt, /only chooses one registered skill id/i);
    assert.match(prompt, /Verified skill index \(bounded\):/);
    assert.match(prompt, /craft_planks@1/);
    assert.match(prompt, /smelt_batch@1/);
    assert.ok(
      prompt.length < 6000,
      `mission prompt unexpectedly large (${prompt.length})`,
    );
    assert.ok(MISSION_SKILL_INDEX_MAX_CHARS <= 1600);
  } finally {
    configureProvider(undefined);
  }
  const registry = new SkillRegistry({
    capabilities: { craft: "Craft an item" },
    skills: [],
    builtins: false,
  });
  let customPrompt = "";
  configureProvider(async ({ prompt: captured }) => {
    customPrompt = captured;
    return {
      message: JSON.stringify({
        kind: "skill",
        skillId: "not_registered",
        reason: "invalid",
      }),
    };
  });
  try {
    await assert.rejects(
      planMission({ goal: "test" }, "provider/model", true, undefined, registry),
      /^Error: invalid model response$/,
    );
    assert.match(customPrompt, /Verified skill index \(bounded\):/);
  } finally {
    configureProvider(undefined);
  }
});

test("command AI provider receives the prompt and requested model", async () => {
  const provider = await makeProvider({
    kind: "command",
    model: "model-id",
    executable: process.execPath,
    args: [
      "-e",
      "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>console.log(process.env.CRAFTMIND_MODEL+' '+s));",
    ],
  });
  assert.equal(
    (await provider!({ prompt: "hello", model: "model-id" })).message,
    "model-id hello",
  );
});
test("profile runtime state and authorized land stay independent", () => {
  const old = process.env.CRAFTMIND_STATE_DIR;
  try {
    process.env.CRAFTMIND_STATE_DIR = "/tmp/first";
    const first = runtimePath("home.json");
    process.env.CRAFTMIND_STATE_DIR = "/tmp/second";
    assert.notEqual(runtimePath("home.json"), first);
  } finally {
    if (old === undefined) delete process.env.CRAFTMIND_STATE_DIR;
    else process.env.CRAFTMIND_STATE_DIR = old;
  }
  const land = {
    protected: [],
    forest: [],
    estate: [],
    quarry: [],
    bounds: {
      build: [0, 0, 0, 5, 5, 5] as [
        number,
        number,
        number,
        number,
        number,
        number,
      ],
      mine: [10, 0, 10, 20, 5, 20] as [
        number,
        number,
        number,
        number,
        number,
        number,
      ],
    },
  };
  assert.equal(permitted(land, new Vec3(1, 1, 1), "home"), true);
  assert.equal(permitted(land, new Vec3(11, 1, 11), "home"), false);
  assert.equal(permitted(land, new Vec3(1, 1, 1), "tunnel"), false);
});
