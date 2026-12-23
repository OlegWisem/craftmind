import { test } from "node:test";
import assert from "node:assert/strict";
import { chatText, publicMessage, recipient, replyDelayMs } from "../src/courtesy.ts";
import { parseDialogue } from "../src/brain.ts";

test("vanilla and localized server chat are parsed without assigning a fixed player identity", () => {
  assert.deepEqual(publicMessage("<Alice> Hello Atlas", "Atlas"), {name:"Alice",text:"Hello Atlas"});
  assert.equal(publicMessage("<Atlas> Hello", "Atlas"), undefined);
  assert.deepEqual(publicMessage("12:00 [Амата] [Guild] Alice: Hello Atlas", "Atlas"), {name:"Alice",text:"Hello Atlas"});
  assert.equal(recipient("@Bob hello",["Atlas","Bob"]),"Bob");
  assert.equal(recipient("where is Atlas?",["Atlas","Bob"]),undefined);
});
test("colored and timed Amata chat lines still parse as player messages", () => {
  const line = "§7[Амата] §f[Игрок] §aAlice§7: §fKiselok, привет";
  assert.equal(chatText(line), "[Амата] [Игрок] Alice: Kiselok, привет");
  assert.deepEqual(publicMessage(line, "Kiselok"), {
    name: "Alice",
    text: "Kiselok, привет",
  });
  assert.deepEqual(publicMessage("23:32 [Амата]  [Msk] Bob: ку", "Kiselok"), {
    name: "Bob",
    text: "ку",
  });
  assert.equal(recipient("привет, киселок", ["Kiselok"]), "Kiselok");
});
test("reply validation preserves the configured chat style while rejecting unsafe content", () => {
  assert.deepEqual(parseDialogue('{"reply":"Hello, Alice!"}'), {reply:"Hello, Alice!"});
  assert.deepEqual(parseDialogue('{"reply":"/spawn"}'), {reply:""});
  assert.throws(() => parseDialogue('{"reply":"hello","command":"/home"}'));
  assert.ok(replyDelayMs("a longer message",()=>0) > replyDelayMs("hi",()=>0));
});
