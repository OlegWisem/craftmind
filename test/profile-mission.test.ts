import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateProfile, profilePath, type Profile } from "../src/profile.ts";
import { configureProvider, makeProvider } from "../src/ai-provider.ts";
import { parseMissionChoice, planMission } from "../src/mission.ts";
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
