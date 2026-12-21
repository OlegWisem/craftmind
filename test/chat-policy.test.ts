import { test } from "node:test";
import assert from "node:assert/strict";
import { dialoguePrompt, parseDialogue } from "../src/brain.ts";

test("dialogue schema is text-only and refusal rules are in the model prompt", () => {
  assert.throws(() =>
    parseDialogue('{"reply":"на","give":{"item":"carrot","count":1}}'),
  );
  assert.throws(() => parseDialogue('{"reply":"да","action":"follow"}'));
  const prompt = dialoguePrompt({});
  assert.match(prompt, /Do not accept trades/);
  assert.match(prompt, /conversations directed at another player/);
  assert.match(prompt, /owner-provided persona/);
});
