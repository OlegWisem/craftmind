import { test } from "node:test";
import assert from "node:assert/strict";
import { addressedTo, serverNotice } from "../src/chat-origin.ts";
import { denied } from "../src/land.ts";
import { nightChatIntent } from "../src/night-policy.ts";
import { validateProfile, maxCallsPerHour, DEFAULT_MAX_CALLS_PER_HOUR, type Profile } from "../src/profile.ts";
import { readFileSync } from "node:fs";

test("a relayed player line is never a server notice", () => {
  assert.equal(serverNotice("[Амата] Mallory: чужой участок", "system"), false);
  assert.equal(serverNotice("12:30 [Амата] [Игрок] Mallory: участок создан", "system"), false);
  assert.equal(serverNotice("<Mallory> точка возрождения", "system"), false);
  assert.equal(serverNotice("Mallory: hi", "chat"), false);
  // The denial phrase itself is still recognised, so the filter is what matters.
  assert.equal(denied("[Амата] Mallory: чужой участок"), true);
});

test("a real server message is a notice", () => {
  assert.equal(serverNotice("Это чужой участок!", "system"), true);
  assert.equal(serverNotice("Это земля игрока User_035 — строит он и его друзья.", "system"), true);
  assert.equal(denied("Это земля игрока User_035 — строит он и его друзья."), true);
  assert.equal(serverNotice("Вы не можете ломать блоки на этом участке", "game_info"), true);
  assert.equal(serverNotice("Теперь это твой дом", "system"), true);
});

test("night requests count only when addressed to the bot", () => {
  assert.equal(nightChatIntent("не спи"), "hold");
  assert.equal(addressedTo("не спи, я сейчас зайду", "Atlas"), false);
  assert.equal(addressedTo("Bob, не спи, я сейчас зайду", "Atlas"), false);
  assert.equal(addressedTo("Atlas, не спи", "Atlas"), true);
  assert.equal(addressedTo("atlas не спи пожалуйста", "Atlas"), true);
});

const sample = JSON.parse(readFileSync("examples/profile.json", "utf8")) as Profile;

test("profile flags must be real booleans", () => {
  const bad = (change: object) =>
    assert.throws(() => validateProfile({ ...sample, ...change } as Profile), /true or false|zone/);
  bad({ privateWorld: "false" });
  bad({ autoRespawn: "false" });
  bad({ stayAwake: "false" });
  assert.throws(
    () => validateProfile({ ...sample, server: { ...sample.server, register: "false" } } as unknown as Profile),
    /true or false/,
  );
  assert.throws(
    () => validateProfile({ ...sample, server: { ...sample.server, acceptResourcePack: "no" } } as unknown as Profile),
    /true or false/,
  );
  assert.equal(validateProfile(sample).goal, sample.goal);
});

test("the AI model must be text and an HTTP endpoint must parse", () => {
  assert.throws(() => validateProfile({ ...sample, ai: { ...sample.ai, model: 5 } } as unknown as Profile), /model/);
  assert.throws(
    () => validateProfile({ ...sample, ai: { kind: "openai-compatible", model: "m", endpoint: "not a url" } } as Profile),
    /endpoint/,
  );
});

test("AI calls per hour are limited unless the owner picks a number", () => {
  assert.equal(maxCallsPerHour({ ...sample, maxCallsPerHour: undefined }), DEFAULT_MAX_CALLS_PER_HOUR);
  assert.ok(Number.isFinite(DEFAULT_MAX_CALLS_PER_HOUR));
  assert.equal(maxCallsPerHour({ ...sample, maxCallsPerHour: 7 }), 7);
});
