import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NIGHT_HOLD_NIGHTS,
  NightPolicy,
  nightChatIntent,
} from "../src/night-policy.ts";

test("chat detects requests not to skip the night", () => {
  for (const text of [
    "Атлас, не скипай ночь",
    "не пропускай эту ночь пожалуйста",
    "не спи, оставь ночь",
    "не ложись спать",
    "не скипай",
    "не скипай ночи",
    "не скипать ночь",
    "оставь ночь",
    "без скипа ночи",
    "давай не будем пропускать ночь",
  ])
    assert.equal(nightChatIntent(text), "hold", text);
});

test("chat detects permission to skip the night again", () => {
  for (const text of [
    "теперь можно",
    "уже можно скипать",
    "можно скипать ночь",
    "можешь спать",
    "скипай ночь",
    "разрешаю скипать",
    "можно",
    "давай спать",
  ])
    assert.equal(nightChatIntent(text), "allow", text);
});

test("ordinary chat and past tense do not change night policy", () => {
  for (const text of [
    "привет",
    "я не скипал ночь",
    "ты спишь?",
    "сколько ночей осталось?",
    "можно мне алмаз?",
    "дай координаты",
  ])
    assert.equal(nightChatIntent(text), undefined, text);
});

test("a chat request protects several full nights and counts them across restarts", () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-night-"));
  try {
    const file = join(dir, "night-skip.json");
    const policy = new NightPolicy(file);
    assert.equal(policy.hold(), false);
    assert.equal(policy.requested("Alex", 1000), NIGHT_HOLD_NIGHTS);
    assert.equal(policy.hold(), true);
    // Asking twice refreshes the minimum but does not stack nights.
    assert.equal(policy.requested("Bob", 2000), NIGHT_HOLD_NIGHTS);

    const reloaded = new NightPolicy(file);
    assert.equal(reloaded.hold(), true);
    assert.equal(reloaded.status().requestedBy, "Bob");

    // Repeated daytime observations are not nights and do not decrement.
    assert.equal(policy.observe(1000).ended, false);
    assert.equal(policy.observe(9000).ended, false);
    assert.equal(policy.observe(1000).remaining, NIGHT_HOLD_NIGHTS);

    for (let night = 0; night < NIGHT_HOLD_NIGHTS; night++) {
      const start = policy.observe(13000);
      assert.equal(start.started, true);
      assert.equal(start.heldBefore, true);
      assert.equal(policy.hold(), true);
      const morning = policy.observe(1000);
      assert.equal(morning.ended, true);
      assert.equal(morning.heldBefore, true);
      assert.equal(morning.remaining, NIGHT_HOLD_NIGHTS - night - 1);
    }
    assert.equal(policy.hold(), false);
    // One more night passes freely.
    policy.observe(13000);
    assert.equal(policy.hold(), false);
    assert.equal(policy.observe(1000).remaining, 0);

    // A broken night (reconnect mid-night) must not count twice.
    policy.requested("Alex", 3000);
    const mid = new NightPolicy(file);
    mid.observe(14000);
    const again = new NightPolicy(file);
    assert.equal(again.observe(15000).started, false);
    assert.equal(again.observe(1000).remaining, NIGHT_HOLD_NIGHTS - 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("explicit chat permission releases the restriction immediately", () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-night-"));
  try {
    const file = join(dir, "night-skip.json");
    const policy = new NightPolicy(file);
    policy.requested("Alex", 1000);
    assert.equal(policy.hold(), true);
    policy.released("Alex", 2000);
    assert.equal(policy.hold(), false);
    assert.equal(new NightPolicy(file).hold(), false);
    assert.equal(policy.status().releasedBy, "Alex");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("profile stayAwake keeps the night unskipped permanently", () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-night-"));
  try {
    const file = join(dir, "night-skip.json");
    const policy = new NightPolicy(file, true);
    assert.equal(policy.hold(), true);
    assert.equal(policy.status().stayAwake, true);
    assert.equal(policy.status().protected, true);
    policy.observe(13000);
    policy.observe(1000);
    policy.released("Alex", 2000);
    assert.equal(policy.hold(), true);
    assert.equal(new NightPolicy(file, true).hold(), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
