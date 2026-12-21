import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateProfile, profilePath, type Profile } from "../src/profile.ts";
import { configureProvider, makeProvider } from "../src/ai-provider.ts";
import { parseMissionChoice, planMission } from "../src/mission.ts";
import { runtimePath } from "../src/runtime-state.ts";
import { permitted } from "../src/land.ts";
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
