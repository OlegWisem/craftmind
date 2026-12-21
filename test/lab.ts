import mf from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Skills, inventory } from "../src/skills.ts";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
const c = JSON.parse(readFileSync("lab.json", "utf8"));
const b = mf.createBot({
  host: "127.0.0.1",
  port: 25576,
  version: "26.1",
  username: c.username,
  auth: "offline",
});
b.loadPlugin(pf.pathfinder);
try {
  await new Promise<void>((ok, fail) => {
    b.once("spawn", ok);
    b.once("error", fail);
  });
  await b.waitForChunksToLoad();
  await delay(400);
  const s = new Skills(b, c.zone, () => true);
  console.log(b.entity.position, inventory(b), s.candidates(5, 5));
  for (const item of process.argv.slice(2)) {
    if (item === "home") await s.home();
    else if (item.startsWith("craft:")) await s.craft(item.slice(6));
    else await s.collect(item);
    console.log(item, b.entity.position, inventory(b));
  }
} finally {
  b.quit();
}
