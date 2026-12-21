import mf from "mineflayer";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
const b = mf.createBot({
  host: "127.0.0.1",
  port: 25576,
  version: "26.1",
  username: "LabVisitor",
  auth: "offline",
});
try {
  const response = new Promise<string>((ok, fail) => {
    b.once("error", fail);
    b.on("chat", (name, text) => {
      if (name === "Atlas_AI") ok(text);
    });
  });
  await new Promise<void>((ok) => b.once("spawn", ok));
  await delay(1200);
  b.chat("Атлас, привет! Что ты строишь?");
  const reply = await Promise.race([
    response,
    delay(40000, "", { ref: false }),
  ]);
  assert.ok(reply);
  console.log(reply);
} finally {
  b.quit();
}
