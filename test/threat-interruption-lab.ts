// Focused live Java interruptions during real block work: ranged skeleton,
// creeper and drowning/water reflex. Uses the production guard/reflex
// controller and records reaction and resume latency, failed routes and warp
// reasons. Run via lab/workshop-check --only --threat-interruptions.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import mf from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { guard } from "../src/defense.ts";
import { Skills, inventory } from "../src/skills.ts";
import { inside, type Box, type Zone } from "../src/world.ts";

const directory = process.argv[2];
assert.match(directory, /^\/tmp\/atlas\.[a-zA-Z0-9]+$/);
process.chdir(directory);
const properties = readFileSync("server.properties", "utf8");
const port = Number(properties.match(/^server-port=(25679|25680)$/m)?.[1]);
assert.ok(port);
const consoleFile = resolve(directory, "console");
const command = (...lines: string[]) =>
  writeFileSync(consoleFile, lines.join("\n") + "\n");
mkdirSync(resolve(directory, "profiles"), { recursive: true, mode: 0o700 });

async function until<T>(
  check: () => T | undefined | false | Promise<T | undefined | false>,
  description: string,
  ms = 60000,
) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(25);
  }
  throw Error("Timed out: " + description);
}

const username = "LabThreat";
const threats: Array<{ at: number; line: string; info: Record<string, unknown> }> = [];
const bot = mf.createBot({
  host: "127.0.0.1",
  port,
  version: "26.1",
  username,
  auth: "offline",
});
bot.loadPlugin(pf.pathfinder);

try {
  await new Promise<void>((resolveReady, reject) => {
    bot.once("spawn", resolveReady);
    bot.once("error", reject);
  });
  await bot.waitForChunksToLoad();
  const travel: Box = [8, -64, -18, 30, -40, 4];
  const zone: Zone = {
    home: [18, -60, -9],
    build: travel,
    mine: travel,
    travel,
    dimension: "overworld",
  };
  const skills = new Skills(bot, zone, () => bot.health > 0);
  command(
    "difficulty normal",
    "time set noon",
    "gamerule minecraft:advance_time false",
    "kill @e[type=!player]",
    // Raised four-deep water column with a solid rim and open top.
    "fill 20 -60 -10 21 -57 -9 stone",
    "fill 20 -60 -10 21 -57 -9 water",
    "fill 19 -60 -10 19 -57 -9 stone",
    "fill 22 -60 -10 22 -57 -9 stone",
    "fill 19 -60 -11 22 -57 -11 stone",
    "fill 19 -60 -8 22 -57 -8 stone",
    `give ${username} diamond_pickaxe`,
    `tp ${username} 18.5 -60 -9.5`,
  );
  await delay(900);
  const pickaxe = bot.inventory
    .items()
    .find((item) => item.name === "diamond_pickaxe");
  assert.ok(pickaxe, "fixture pickaxe missing");
  await bot.equip(pickaxe, "hand");
  const watch = guard(
    bot,
    () => bot.health > 0,
    () => {},
    (p) => inside(travel, p),
    (info) => {
      const line = "THREAT " + JSON.stringify(info);
      const entry = { at: Date.now(), line, info: info as unknown as Record<string, unknown> };
      threats.push(entry);
      console.log(line);
    },
    () => true,
  );
  let failedRoutes: string[] = [];
  const warpReasons: string[] = [];
  const onMessage = (text: string) => {
    if (/path (?:noPath|timeout)|walk stuck/i.test(text))
      failedRoutes.push(text.slice(0, 80));
    if (/^(?:HOME_TELEPORT|RANDOM_TRAVEL|WARP|TELEPORT)\b/.test(text))
      warpReasons.push(text.slice(0, 80));
  };
  bot.on("messagestr", (text: string) => onMessage(text));

  const placeWorkBlock = (x: number, y: number, z: number) =>
    command(`setblock ${x} ${y} ${z} stone`);
  const digBlock = async (x: number, y: number, z: number, stand: Vec3) => {
    await skills.go(
      new pf.goals.GoalNear(stand.x, stand.y, stand.z, 0.7),
      8000,
    );
    const block = bot.blockAt(new Vec3(x, y, z));
    assert.equal(block?.name, "stone");
    const before = inventory(bot).cobblestone ?? 0;
    await bot.lookAt(new Vec3(x + 0.5, y + 0.5, z + 0.5), true);
    await bot.dig(block!, true);
    await delay(250);
    assert.equal(bot.blockAt(new Vec3(x, y, z))?.name, "air");
    if ((inventory(bot).cobblestone ?? 0) <= before) {
      // A knockback escape can leave the bot just outside item pickup range
      // of the mined cell; walk onto the drop column before collecting.
      const drop = await until(
        () =>
          Object.values(bot.entities).find(
            (entity: any) =>
              entity.name === "item" &&
              entity.isValid &&
              entity.getDroppedItem()?.name === "cobblestone" &&
              entity.position.distanceTo(bot.entity.position) < 6,
          ),
        "mined cobblestone drop",
        2000,
      );
      await skills.go(
        new pf.goals.GoalNear(
          drop.position.x,
          drop.position.y,
          drop.position.z,
          0.3,
        ),
        6000,
      );
    }
    await until(
      () => (inventory(bot).cobblestone ?? 0) > before,
      "mined cobblestone pickup",
      4000,
    );
  };

  // 1. Ranged skeleton interruption.
  command("kill @e[type=!player]", "setblock 17 -60 -9 stone", "setblock 17 -60 -7 stone");
  await delay(350);
  const rangedStartedAt = Date.now();
  const rangedDig = bot
    .dig(bot.blockAt(new Vec3(17, -60, -9))!, true)
    .catch(() => {});
  await delay(180);
  command("summon skeleton 15.5 -60 -9.5");
  await delay(500);
  const rangedThreat = await until(
    () =>
      threats.find(
        (entry) =>
          entry.at >= rangedStartedAt &&
          Array.isArray((entry.info as any).names) &&
          (entry.info as any).names.includes("skeleton"),
      ),
    "ranged skeleton THREAT",
    10000,
  );
  const rangedReactionMs = rangedThreat.at - rangedStartedAt;
  const rangedKillAt = Date.now();
  command("kill @e[type=skeleton]");
  await until(() => watch.ok(), "guard released after skeleton", 10000);
  await rangedDig;
  await digBlock(17, -60, -7, new Vec3(18.5, -60, -6.5));
  const rangedResumeMs = Date.now() - rangedKillAt;
  console.log(
    "THREAT_RANGED_OK",
    JSON.stringify({
      threat: rangedThreat.line.slice(0, 240),
      reactionMs: rangedReactionMs,
      resumeMs: rangedResumeMs,
      failedRoutes: failedRoutes.slice(-4),
      warpReasons: warpReasons.slice(-4),
    }),
  );

  // 2. Creeper interruption.
  const creeperBefore = threats.length;
  command(
    "kill @e[type=!player]",
    "setblock 17 -60 -9 stone",
    "setblock 17 -60 -7 stone",
    `tp ${username} 18.5 -60 -9.5`,
  );
  await delay(350);
  const creeperStartedAt = Date.now();
  const creeperDig = bot
    .dig(bot.blockAt(new Vec3(17, -60, -9))!, true)
    .catch(() => {});
  await delay(180);
  command("summon creeper 15.5 -60 -9.5");
  const creeperThreat = await until(
    () =>
      threats
        .slice(creeperBefore)
        .find(
          (entry) =>
            entry.at >= creeperStartedAt &&
            Array.isArray((entry.info as any).names) &&
            (entry.info as any).names.includes("creeper"),
        ),
    "creeper THREAT",
    10000,
  );
  const creeperReactionMs = creeperThreat.at - creeperStartedAt;
  const creeperKillAt = Date.now();
  command("kill @e[type=creeper]");
  await until(() => watch.ok(), "guard released after creeper", 10000);
  await creeperDig;
  await digBlock(17, -60, -7, new Vec3(18.5, -60, -6.5));
  const creeperResumeMs = Date.now() - creeperKillAt;
  console.log(
    "THREAT_CREEPER_OK",
    JSON.stringify({
      threat: creeperThreat.line.slice(0, 240),
      reactionMs: creeperReactionMs,
      resumeMs: creeperResumeMs,
      failedRoutes: failedRoutes.slice(-4),
      warpReasons: warpReasons.slice(-4),
    }),
  );

  // 3. Water/drowning reflex interruption during work.
  const waterBefore = threats.length;
  command(
    "kill @e[type=!player]",
    "setblock 17 -60 -9 stone",
    "setblock 17 -60 -7 stone",
    `tp ${username} 18.5 -60 -9.5`,
  );
  await delay(400);
  const waterDig = bot
    .dig(bot.blockAt(new Vec3(17, -60, -9))!, true)
    .catch(() => {});
  await delay(180);
  const waterStartedAt = Date.now();
  command(`tp ${username} 20.5 -60 -9.5`);
  const waterEscapeAt = await until(
    () => watch.escaped() && Date.now(),
    "water emergency reflex",
    40000,
  );
  const waterThreatLine =
    `RETREAT emergency water oxygen=${bot.oxygenLevel} health=${bot.health}`;
  assert.ok((bot.oxygenLevel ?? 20) <= 3);
  console.log("THREAT", waterThreatLine);
  const waterReactionMs = waterEscapeAt - waterStartedAt;
  const waterRestoreAt = Date.now();
  command(`tp ${username} 18.5 -60 -6.5`);
  await delay(250);
  await waterDig;
  await digBlock(17, -60, -7, new Vec3(18.5, -60, -6.5));
  const waterResumeMs = Date.now() - waterRestoreAt;
  console.log(
    "THREAT_WATER_OK",
    JSON.stringify({
      threat: waterThreatLine,
      reactionMs: waterReactionMs,
      resumeMs: waterResumeMs,
      failedRoutes: failedRoutes.slice(-4),
      warpReasons: warpReasons.slice(-4),
    }),
  );

  watch.close();
  bot.off("messagestr", onMessage as any);
  assert.ok(rangedReactionMs >= 0 && rangedReactionMs < 10000);
  assert.ok(creeperReactionMs >= 0 && creeperReactionMs < 10000);
  assert.ok(waterReactionMs >= 0 && waterReactionMs < 30000);
  console.log(
    "THREAT_INTERRUPTIONS_OK",
    JSON.stringify({
      ranged: { reactionMs: rangedReactionMs, resumeMs: rangedResumeMs },
      creeper: { reactionMs: creeperReactionMs, resumeMs: creeperResumeMs },
      water: { reactionMs: waterReactionMs, resumeMs: waterResumeMs },
      failedRoutes: [...new Set(failedRoutes)],
      warpReasons: [...new Set(warpReasons)],
    }),
  );
} finally {
  try {
    bot.quit();
  } catch {}
  await delay(500);
}
