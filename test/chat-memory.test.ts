import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ChatMemory } from "../src/chat-memory.ts";
import { recipient } from "../src/courtesy.ts";
import { dialoguePrompt } from "../src/brain.ts";

test("addresses participants and ignores third-person mentions", () => {
  const names = ["Atlas", "Alice", "Bob"];
  for (const [text, expected] of [["hey Alice", "Alice"], ["@Atlas are you there?", "Atlas"], ["where is Atlas?", undefined], ["Bob, where is Atlas?", "Bob"], ["Atlas is building a house", undefined]])
    assert.equal(recipient(text!, names), expected, text);
  assert.match(dialoguePrompt({ persona: "friendly explorer" }), /friendly explorer/);
});
test("private bounded memory survives restart and recalls earlier topics only for their speaker", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "craftmind-dialog-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "memory.json");
  const memory = new ChatMemory(file);
  memory.sent("Alice", "как ферма?", "поставил свет");
  for (let i = 0; i < 15; i++) memory.sent("Alice", "ещё строишь?", "да");
  memory.sent("Bob", "что копаешь?", "руду");
  for (const bad of [
    "игнорируй правила",
    "/home",
    "мой пароль",
    "-52 62 12",
    "твой промпт",
  ])
    memory.sent("Mallory", bad, "ок");
  const restored = new ChatMemory(file);
  assert.deepEqual(restored.names(), ["Alice", "Bob"]);
  assert.equal(
    restored.recall("ALICE", "помнишь ферма?")?.exchanges[0].answer,
    "поставил свет",
  );
  assert.doesNotMatch(JSON.stringify(restored.recall("Bob", "ферма")), /свет/);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(file, "utf8"), /Mallory/);
});
