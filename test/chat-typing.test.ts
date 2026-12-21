import { test } from "node:test";
import assert from "node:assert/strict";
import {
  REPLY_WINDOW_MS,
  replyDelayMs,
  typingDelayMs,
} from "../src/courtesy.ts";

const longest = "x".repeat(60);

test("the longest allowed reply can take longer to type than the validity window", () => {
  // Documents why the typing delay must be bounded by what is left of the window.
  assert.ok(replyDelayMs(longest, () => 0.5) > REPLY_WINDOW_MS);
});

test("typing never outlasts the remaining validity window", () => {
  for (const rng of [() => 0, () => 0.5, () => 1])
    for (const age of [0, 3000, 10000, 20000]) {
      const wait = typingDelayMs(longest, age, rng);
      assert.ok(wait >= 0);
      assert.ok(age + wait < REPLY_WINDOW_MS, `age ${age} wait ${wait}`);
    }
});

test("a reply that fits is delayed exactly as before", () => {
  assert.equal(typingDelayMs("hi", 0, () => 0), replyDelayMs("hi", () => 0));
});

test("a reply whose window is already used up is not delayed further", () => {
  assert.equal(typingDelayMs("hi", REPLY_WINDOW_MS, () => 0), 0);
  assert.equal(typingDelayMs("hi", REPLY_WINDOW_MS + 5000, () => 0), 0);
});
