import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { Courtesy } from "../src/courtesy.ts";

function mockBot() {
  const bot = Object.assign(new EventEmitter(), {
    username: "Kiselok",
    entity: { position: new Vec3(0, 64, 0), yaw: 0, pitch: 0 },
    players: {},
    entities: {},
    controlState: {},
    health: 20,
    food: 20,
    blockAt: () => ({ name: "air" }),
    chat: () => {},
  });
  return bot as unknown as Bot;
}

test("a remote direct message still reaches the reply AI", async () => {
  const bot = mockBot();
  const courtesy = new Courtesy(bot, () => true);
  const calls: { text: string; context: Record<string, unknown> }[] = [];
  courtesy.aiReply = async (text, context) => {
    calls.push({ text, context });
    return { reply: "да" };
  };
  const sent: string[] = [];
  (courtesy as unknown as {
    send: (o: { decision: { reply: string } }) => Promise<string>;
  }).send = async (o) => {
    sent.push(o.decision.reply);
    return "sent";
  };
  courtesy.message("[Амата]  Owner: Kiselok, привет", () => true, "mine", false);
  for (let i = 0; i < 20 && !calls.length; i++)
    await new Promise((ok) => setTimeout(ok, 10));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].text, "Kiselok, привет");
  assert.equal(calls[0].context.mentioned, true);
  assert.equal(calls[0].context.nearby, false);
  for (let i = 0; i < 40 && !sent.length; i++)
    await new Promise((ok) => setTimeout(ok, 20));
  assert.deepEqual(sent, ["да"]);
  (bot as unknown as EventEmitter).emit("end");
});

test("unrelated remote chatter without an address is ignored", async () => {
  const bot = mockBot();
  const courtesy = new Courtesy(bot, () => true);
  let called = 0;
  courtesy.aiReply = async () => {
    called++;
    return { reply: "да" };
  };
  courtesy.message("[Амата]  Owner: привет всем", () => true, "mine", false);
  await new Promise((ok) => setTimeout(ok, 80));
  assert.equal(called, 0);
  (bot as unknown as EventEmitter).emit("end");
});
