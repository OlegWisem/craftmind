import { Courtesy } from "../src/courtesy.ts";
import mf from "mineflayer";
import pf from "mineflayer-pathfinder";
import { setTimeout as delay } from "node:timers/promises";
import { writeFileSync, statSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
const dir = process.argv[2];
assert.match(dir, /^\/tmp\/atlas\.[a-zA-Z0-9]+$/);
process.chdir(dir);
assert.ok(statSync("console").isFIFO());
const properties = readFileSync("server.properties", "utf8");
assert.match(properties, /^server-ip=127\.0\.0\.1$/m);
assert.match(properties, /^server-port=25680$/m);
const cmd = async (s: string) => {
  writeFileSync("console", s + "\n");
  await delay(850);
};
const bots: mf.Bot[] = [];
async function connect(username: string) {
  const b = mf.createBot({
    host: "127.0.0.1",
    port: 25680,
    version: "26.1",
    username,
    auth: "offline",
  });
  bots.push(b);
  b.loadPlugin(pf.pathfinder);
  await new Promise<void>((ok, fail) => {
    b.once("spawn", ok);
    b.once("error", fail);
    b.once("kicked", (reason) => fail(Error(String(reason))));
  });
  await b.waitForChunksToLoad();
  return b;
}
async function observe(condition: () => boolean, label: string) {
  for (let i = 0; i < 80; i++) {
    if (condition()) return;
    await delay(50);
  }
  assert.fail("not observed: " + label);
}
try {
  const atlas = await connect("LabAtlas");
  const guest = await connect("LabGuest");
  await cmd("tp LabAtlas -2.5 -60 -3.5 0 0\ntp LabGuest 0.5 -60 -3.5 90 0");
  const greeting = new Courtesy(atlas, () => true);
  await observe(
    () => greeting.nearby().some((e) => e.username === guest.username),
    "guest nearby",
  );
  const peer = guest.players[atlas.username]?.entity;
  assert.ok(peer);
  const facingGuest = () => {
    const delta = guest.entity.position.minus(peer.position).normalize();
    return (
      -Math.sin(peer.yaw) * delta.x - Math.cos(peer.yaw) * delta.z > 0.99 &&
      Math.abs(peer.pitch) < 0.15
    );
  };
  assert.ok(!facingGuest(), "turn must be visible");
  const gestures: boolean[] = [];
  guest.on("entityCrouch", (e) => {
    if (e === peer && !gestures.at(-1)) gestures.push(true);
  });
  guest.on("entityUncrouch", (e) => {
    if (e === peer && gestures.at(-1)) gestures.push(false);
  });
  const messages: string[] = [],
    answers: string[] = [];
  atlas.on("chat", (name, text) => {
    if (name !== guest.username) return;
    messages.push(text);
    greeting.message(
      "[Амата] " + name + ": " + text,
      () => true,
      "mine",
      false,
    );
  });
  guest.on("chat", (name, text) => {
    if (name === atlas.username) answers.push(text);
  });
  greeting.aiReply = async (text) => ({
    reply: text.includes("привет") ? "ку" : "копаю",
  });
  guest.setControlState("sneak", true);
  await delay(350);
  guest.setControlState("sneak", false);
  const attention = greeting.greet();
  await observe(facingGuest, "observer sees turn");
  await observe(
    () => gestures.length >= 2,
    "observer sees crouches: " + gestures,
  );
  guest.chat("Атлас, привет!");
  await observe(() => messages.length === 1, "first question");
  await observe(() => answers.length === 1, "first reply");
  await delay(300);
  guest.chat("Что делаешь?");
  await observe(() => messages.length === 2, "follow-up");
  await observe(() => answers.length === 2, "conversation reply");
  await guest.look(0, 0, true);
  await attention;
  await delay(400);
  assert.deepEqual(gestures, [true, false]);
  assert.deepEqual(answers, ["ку", "копаю"]);
  assert.ok(facingGuest());
  console.log("SOCIAL_OK", gestures.length / 2, answers);
} finally {
  for (const bot of bots) bot.quit();
}
