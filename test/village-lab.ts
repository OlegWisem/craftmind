import { HomesteadBot } from "../src/homestead.ts";
import mf from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { Skills, inventory } from "../src/skills.ts";
import { works, classic, smithy, precinct } from "../src/smithy.ts";
import { bill } from "../src/estate.ts";
import { setTimeout as delay } from "node:timers/promises";
import { writeFileSync, statSync, readFileSync, existsSync } from "node:fs";
import assert from "node:assert/strict";
import { xyz, pos, type Box } from "../src/world.ts";
const dir = process.argv[2];
assert.match(dir, /^\/tmp\/atlas\.[a-zA-Z0-9]+$/);
process.chdir(dir);
assert.ok(statSync("console").isFIFO());
const properties = readFileSync("server.properties", "utf8");
assert.match(properties, /^server-ip=127\.0\.0\.1$/m);
assert.match(properties, /^server-port=25679$/m);
const cmd = async (s: string) => {
  writeFileSync("console", s + "\n");
  await delay(600);
};
const connect = async (username: string) => {
  const b = mf.createBot({
    host: "127.0.0.1",
    port: 25679,
    version: "26.1",
    username,
    auth: "offline",
  });
  b.loadPlugin(pf.pathfinder);
  await new Promise<void>((ok, fail) => {
    b.once("spawn", ok);
    b.once("error", fail);
    b.once("kicked", (reason) => fail(Error(String(reason))));
  });
  await b.waitForChunksToLoad();
  return b;
};
const entry = new Vec3(0, -60, 0);
const estate = [precinct(entry)];
const zones = { protected: [], forest: [], estate, quarry: [] };
const area: Box = [-23, -61, -13, 15, -42, 20];
const b = await connect("LabBuilder");
try {
  const file = "smithy.json";
  if (!existsSync(file)) {
    await cmd(
      "tp LabBuilder 0.5 -60 -5.5\nclear LabBuilder\n" +
        Object.entries(bill(smithy(entry)))
          .map(([k, n]) => "give LabBuilder " + k + " " + n)
          .join("\n"),
    );
  }
  if (process.argv[4] === "scaffold" || !existsSync(file))
    await cmd("give LabBuilder dirt 112\ngive LabBuilder iron_shovel");
  const s = new Skills(
    b,
    {
      home: xyz(entry),
      travel: area,
      build: estate[0],
      mine: area,
      dimension: b.game.dimension,
    },
    () => b.health > 10,
  );
  const h = new HomesteadBot(b, () => true);
  s.go = (g) => h.walk(s, g);
  const project = works(s, zones, file, xyz(entry), classic);
  console.log("BEGIN", project.report(), inventory(b));
  const end = Date.now() + Number(process.argv[3] ?? 1800) * 1000;
  for (let i = 0; Date.now() < end; i++) {
    const done = await project.step();
    if (done || i % 10 === 0)
      console.log(
        "BUILD",
        project.report().built,
        project.report().temporary,
        xyz(b.entity.position),
        project.report().next?.at,
      );
    if (done) {
      console.log("SMITHY_COMPLETE");
      break;
    }
    await delay(70);
  }
} finally {
  b.quit();
}
