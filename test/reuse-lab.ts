// Paired local-world comparison of CraftMind primitives and Mineflayer plugins.
// Run through lab/reuse-check so every scenario uses an isolated loopback server.
import mf from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { Skills } from "../src/skills.ts";
import { guard } from "../src/defense.ts";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import {
  isTimeoutError,
  reuseCaseKind,
  summarizeReuseResults,
  type ReuseRawResult,
} from "./reuse-result.ts";

const dir = process.argv[2];
assert.match(dir, /^\/tmp\/reuse-lab\.[a-zA-Z0-9]+$/);
process.chdir(dir);
const properties = readFileSync("server.properties", "utf8");
const port = Number(properties.match(/^server-port=(\d+)$/m)![1]);
const b = mf.createBot({
  host: "127.0.0.1",
  port,
  version: "26.1",
  username: "LabReuse",
  auth: "offline",
});
b.loadPlugin(pf.pathfinder);
const collectBlockModule = await import("mineflayer-collectblock");
const toolModule = await import("mineflayer-tool");
const pvpModule = await import("mineflayer-pvp");
const baritoneModule = "@miner-org/mineflayer-baritone";
const baritoneLibrary = ((await import(baritoneModule).catch(() => undefined)) as any)
  ?.default;
const collectBlock = collectBlockModule.default ?? collectBlockModule;
const pvp = pvpModule.default ?? pvpModule;
b.loadPlugin(toolModule.plugin);
b.loadPlugin(collectBlock.plugin);
let pvpLoaded = false;
// collectblock needs safeToBreak=true (so canDig must stay true), while the
// default Movements enables parkour/towers and made flat A* time out. Match
// CraftMind's bounded movement options as closely as the plugin permits.
const pluginMovements = () => {
  const m = new pf.Movements(b);
  m.canDig = true;
  m.allowParkour = false;
  m.allow1by1towers = false;
  m.scafoldingBlocks = [];
  m.maxDropDown = 3;
  m.infiniteLiquidDropdownDistance = false;
  return m;
};

const cmd = async (lines: string | string[], wait = 550) => {
  writeFileSync(
    "console",
    (Array.isArray(lines) ? lines : [lines]).join("\n") + "\n",
  );
  await delay(wait);
};
const zone = {
  travel: [-24, -64, -24, 24, -30, 24] as const,
  build: [-12, -61, -12, 12, -50, 12] as const,
  mine: [-12, -61, -12, 12, -50, 12] as const,
  home: [0, -60, 0] as const,
  dimension: "overworld",
};
const reset = async (x = 0, z = 0) => {
  await cmd([
    "difficulty peaceful",
    "time set noon",
    "kill @e[type=!player]",
    "clear LabReuse",
    "effect give LabReuse instant_health 1 10 true",
    "effect give LabReuse saturation 1 10 true",
    `tp LabReuse ${x + 0.5} -60 ${z + 0.5}`,
  ]);
  b.clearControlStates();
  b.pathfinder.setGoal(null);
};
const clearArea = () => cmd(["fill -12 -60 -12 12 -52 12 air"]);
const count = (name: string) =>
  b.inventory
    .items()
    .filter((i) => i.name === name)
    .reduce((n, i) => n + i.count, 0);
const settled = async (name: string) => {
  for (let i = 0; i < 20 && b.blockAt(new Vec3(5, -60, 0))?.name !== name; i++)
    await delay(50);
};
const results: ReuseRawResult[] = [];
const timed = async (label: string, fn: () => Promise<void>) => {
  const started = Date.now();
  try {
    await fn();
    const result = {
      label,
      kind: reuseCaseKind(label),
      ok: true,
      outcome: "passed",
      ms: Date.now() - started,
    };
    results.push(result);
    console.log("RESULT", JSON.stringify(result));
  } catch (error) {
    const message = String(error);
    const timedOut = isTimeoutError(error);
    const result = {
      label,
      kind: reuseCaseKind(label),
      ok: false,
      outcome: timedOut ? "timeout" : "failed",
      timedOut,
      ms: Date.now() - started,
      error: message.slice(0, 200),
    };
    results.push(result);
    console.log("RESULT", JSON.stringify(result));
  }
};
const skillsFor = () =>
  new Skills(
    b,
    { ...zone, dimension: b.game.dimension } as any,
    () => true,
  );

await new Promise<void>((ok, fail) => {
  b.once("spawn", ok);
  b.once("error", fail);
});
await b.waitForChunksToLoad();

// A. Oak trunk with a persistent leaf canopy and a stone axe.
const tree = async (height: number) => {
  await reset();
  await clearArea();
  const commands = [
    `fill 5 -60 0 5 ${-61 + height} 0 oak_log`,
    "give LabReuse stone_axe 1",
  ];
  if (height >= 5) {
    commands.push(
      "fill 4 -55 0 4 -55 0 oak_leaves[persistent=true]",
      "fill 6 -55 0 6 -55 0 oak_leaves[persistent=true]",
      "fill 5 -55 -1 5 -55 1 oak_leaves[persistent=true]",
      "fill 4 -54 0 6 -54 0 oak_leaves[persistent=true]",
    );
  } else {
    commands.push(
      "fill 4 -56 0 4 -56 0 oak_leaves[persistent=true]",
      "fill 6 -56 0 6 -56 0 oak_leaves[persistent=true]",
      "fill 5 -56 -1 5 -56 1 oak_leaves[persistent=true]",
      "fill 4 -55 0 6 -55 0 oak_leaves[persistent=true]",
    );
  }
  await cmd(commands);
  await settled("oak_log");
};
const collectLogs = async (height: number) => {
  const skills = skillsFor();
  for (let i = 0; i < height; i++) await skills.collect("oak_log");
  assert.equal(count("oak_log"), height);
};
const collectBlockLogs = async (height: number) => {
  const logs = b
    .findBlocks({
      matching: b.registry.blocksByName.oak_log.id,
      maxDistance: 16,
      count: 8,
    })
    .map((p) => b.blockAt(p))
    .filter((block): block is NonNullable<typeof block> => !!block);
  assert.equal(logs.length, height);
  b.pathfinder.setMovements(pluginMovements());
  (b.collectBlock as any).movements = null;
  await b.collectBlock.collect(logs);
  assert.equal(count("oak_log"), height);
};
await tree(3);
await timed("craft.collect.logs.short", () => collectLogs(3));
await tree(3);
await timed("collectblock.logs.short", () => collectBlockLogs(3));
await tree(5);
await timed("craft.collect.logs.tall", () => collectLogs(5));
await tree(5);
await timed("collectblock.logs.tall", () => collectBlockLogs(5));

// B. Three exposed iron ore blocks with a stone pickaxe.
const ore = async () => {
  await reset(1, 1);
  await clearArea();
  await cmd([
    "fill 5 -60 0 7 -60 0 iron_ore",
    "give LabReuse stone_pickaxe 1",
  ]);
  await settled("iron_ore");
};
await ore();
await timed("craft.collect.ore", async () => {
  const skills = skillsFor();
  for (let i = 0; i < 3; i++) await skills.collect("raw_iron");
  assert.equal(count("raw_iron"), 3);
});
await ore();
await timed("collectblock.ore", async () => {
  const first = b.findBlock({
    matching: b.registry.blocksByName.iron_ore.id,
    maxDistance: 16,
  });
  assert.ok(first);
  // findFromVein 1.6.0 compares Block object identity while bot.blockAt
  // creates a fresh object, so dedupe by position before collecting.
  const seen = new Set<string>();
  const vein = b.collectBlock
    .findFromVein(first, 16, 16, 1)
    .filter((block: any) => {
      const key = block.position.toString();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  assert.equal(vein.length, 3);
  b.pathfinder.setMovements(pluginMovements());
  (b.collectBlock as any).movements = null;
  await b.collectBlock.collect(vein);
  assert.equal(count("raw_iron"), 3);
});

// C. One zombie in an open arena with a stone sword.
const zombie = async () => {
  await reset();
  await clearArea();
  await cmd([
    "difficulty normal",
    "gamerule minecraft:spawn_mobs false",
    "give LabReuse stone_sword 1",
    "summon zombie 3 -60 0 {PersistenceRequired:1b}",
  ]);
  for (let i = 0; i < 30; i++) {
    if (Object.values(b.entities).some((e) => e.name === "zombie")) break;
    await delay(100);
  }
  await delay(300);
};
await zombie();
await timed("craft.defense.zombie", async () => {
  const before = b.health;
  const g = guard(
    b,
    () => true,
    () => {},
    () => true,
    () => {},
    () => true,
  );
  try {
    const deadline = Date.now() + 15000;
    while (
      Object.values(b.entities).some((e) => e.name === "zombie" && e.isValid) &&
      Date.now() < deadline
    )
      await delay(100);
    assert.ok(
      !Object.values(b.entities).some(
        (e) => e.name === "zombie" && e.isValid,
      ),
    );
    console.log(
      "DAMAGE",
      JSON.stringify({ label: "craft.defense", taken: before - b.health }),
    );
  } finally {
    g.close();
    b.pathfinder.setGoal(null);
    b.clearControlStates();
  }
});
await zombie();
await timed("pvp.zombie", async () => {
  if (!pvpLoaded) {
    b.loadPlugin(pvp.plugin);
    pvpLoaded = true;
  }
  const before = b.health;
  const target = Object.values(b.entities).find(
    (e) => e.name === "zombie" && e.isValid,
  );
  assert.ok(target);
  await b.pvp.attack(target);
  const deadline = Date.now() + 15000;
  while (target.isValid && Date.now() < deadline) await delay(100);
  await b.pvp.stop().catch(() => {});
  assert.ok(!target.isValid);
  console.log(
    "DAMAGE",
    JSON.stringify({ label: "pvp", taken: before - b.health }),
  );
});

// D. One-block rise from flat ground.
const step = async () => {
  await reset();
  await clearArea();
  await cmd([
    "fill 4 -60 0 10 -60 0 stone",
    "tp LabReuse 0.5 -60 0.5",
  ]);
};
await step();
await timed("craft.walk.step", async () => {
  const skills = skillsFor();
  await skills.go(new pf.goals.GoalBlock(10, -59, 0), 15000, 1500);
  assert.equal(Math.floor(b.entity.position.x), 10);
});
await step();
if (baritoneLibrary) {
  b.quit();
  await delay(500);
  const pathBot = mf.createBot({
    host: "127.0.0.1",
    port,
    version: "26.1",
    username: "LabPath",
    auth: "offline",
  });
  pathBot.loadPlugin(pf.pathfinder);
  baritoneLibrary.loader(pathBot, {});
  (pathBot as any).ashfinder.config.primaryTimeoutMs = 5000;
  (pathBot as any).ashfinder.config.failureTimeoutMs = 5000;
  await new Promise<void>((ok, fail) => {
    pathBot.once("spawn", ok);
    pathBot.once("error", fail);
  });
  await pathBot.waitForChunksToLoad();
  await cmd("tp LabPath 0.5 -60 0.5");
  await timed("baritone.walk.step", async () => {
    const goal = new baritoneLibrary.goals.GoalExact(new Vec3(10, -59, 0));
    const result = await (pathBot as any).ashfinder.goto(goal);
    assert.equal(result?.status, "success");
    assert.equal(Math.floor(pathBot.entity.position.x), 10);
  });
  await new Promise<void>((resolve) => {
    pathBot.once("end", () => resolve());
    pathBot.quit();
    setTimeout(resolve, 3000);
  });
} else {
  const skipped = {
    label: "baritone.walk.step",
    kind: reuseCaseKind("baritone.walk.step"),
    outcome: "skipped",
    skipped: "optional package not installed",
  };
  results.push(skipped);
  console.log("RESULT", JSON.stringify(skipped));
  await new Promise<void>((resolve) => {
    b.once("end", () => resolve());
    b.quit();
    setTimeout(resolve, 3000);
  });
}
// Finish client cleanup before printing the summary or setting the exit code.
await delay(200);
const summary = summarizeReuseResults(results, b.version);
console.log("SUMMARY", JSON.stringify(summary));
process.exitCode = summary.exitCode;
