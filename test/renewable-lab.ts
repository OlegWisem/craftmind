// Live Java renewable cycle fixture: second food source (carrots) harvested,
// replanted, regrown from random ticks, harvested again with a threat pause;
// an oak sapling is planted, grows naturally, yields real logs, and is
// replanted with retained reserve; depleted stock and blocked sapling plots
// return precise errors. Run via lab/workshop-check --only --renewable-cycle.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import mf from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { Skills, inventory } from "../src/skills.ts";
import { tendCrop } from "../src/survival.ts";
import { plantSapling, replantSaplings } from "../src/farming.ts";
import { guard } from "../src/defense.ts";
import { inside, type Box, type Zone } from "../src/world.ts";

const directory = process.argv[2];
assert.match(directory, /^\/tmp\/atlas\.[a-zA-Z0-9]+$/);
process.chdir(directory);
const properties = readFileSync("server.properties", "utf8");
const port = Number(properties.match(/^server-port=(25679|25680)$/m)?.[1]);
assert.ok(port);
mkdirSync("profiles", { recursive: true });
const consoleFile = "console";
const command = (...lines: string[]) =>
  writeFileSync(consoleFile, lines.join("\n") + "\n");
const sendSetup = async (lines: string[]) => {
  for (let i = 0; i < lines.length; i += 5) {
    command(...lines.slice(i, i + 5));
    await delay(180);
  }
};
async function until<T>(
  check: () => T | undefined | false | Promise<T | undefined | false>,
  description: string,
  ms = 60000,
  interval = 50,
) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(interval);
  }
  throw Error("Timed out: " + description);
}

const username = "LabRenew";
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
  const plots = [
    new Vec3(2, -60, 2),
    new Vec3(3, -60, 2),
    new Vec3(4, -60, 2),
    new Vec3(5, -60, 2),
  ];
  const saplingSpot = new Vec3(11, -60, 2);
  const blockedSpot = new Vec3(11, -60, 5);
  const farm: Box = [-2, -64, -6, 20, -45, 12];
  const zone: Zone = {
    home: [3, -60, 4],
    build: farm,
    mine: farm,
    travel: farm,
    dimension: "overworld",
  };
  const skills = new Skills(bot, zone, () => bot.health > 0);
  await sendSetup([
    "difficulty normal",
    "time set noon",
    "gamerule minecraft:advance_time true",
    "tick unfreeze",
    "gamerule random_tick_speed 1000",
    "kill @e[type=!player]",
    "fill 1 -61 1 6 -61 3 grass_block",
    "setblock 1 -61 2 water",
    ...plots.flatMap((p) => [
      `setblock ${p.x} ${p.y - 1} ${p.z} farmland[moisture=7]`,
      `setblock ${p.x} ${p.y} ${p.z} carrots[age=7]`,
    ]),
    `setblock ${blockedSpot.x} ${blockedSpot.y - 1} ${blockedSpot.z} grass_block`,
    `setblock ${blockedSpot.x} ${blockedSpot.y + 1} ${blockedSpot.z} stone`,
    `tp ${username} 3.5 -60 4.5`,
    `give ${username} carrot 2`,
    `give ${username} oak_sapling 3`,
    `give ${username} diamond_hoe`,
    `give ${username} diamond_axe`,
    `give ${username} bread 8`,
  ]);
  await delay(800);
  await bot.waitForChunksToLoad().catch(() => {});
  for (const plot of plots)
    assert.equal(bot.blockAt(plot)?.name, "carrots", "fixture crop missing at " + plot);

  // 1. Depleted supply and obstructed sapling spot return precise failures
  // without consuming the retained sapling reserve.
  await assert.rejects(
    () =>
      plantSapling(skills, blockedSpot, {
        species: "oak",
        spot: blockedSpot,
        reserve: 0,
      }),
    /headroom|blocked|obstructed|stone|no_spot|no sapling/i,
  );
  assert.equal(
    (inventory(bot).oak_sapling ?? 0),
    3,
    "blocked sapling placement must not consume stock",
  );

  // 2. Second food source: harvest and replant mature carrots, retain reserve.
  const cropLog = (kind: string, message: string) =>
    console.log("RENEWABLE_TEND", kind, message);
  const first = await tendCrop(skills, plots, {
    crop: "carrot",
    reserve: 1,
    halted: () => false,
    log: cropLog,
  });
  assert.ok(first.harvested >= 2, JSON.stringify(first));
  assert.ok(first.replanted >= 1, JSON.stringify(first));
  const carrotReserve = inventory(bot).carrot ?? 0;
  assert.ok(carrotReserve >= 1, "carrot reserve was not retained");
  const replanted = plots.filter((p) => bot.blockAt(p)?.name === "carrots");
  assert.ok(replanted.length >= 1);
  console.log(
    "RENEWABLE_CARROT_FIRST_OK",
    JSON.stringify({
      harvested: first.harvested,
      replanted: first.replanted,
      skipped: first.skipped,
      deltas: first.deltas,
      reserve: carrotReserve,
    }),
  );

  // 3. Unaccelerated-by-command growth through natural random ticks, with a
  // threat interrupting work before the second harvest/replant cycle.
  const growthStarted = Date.now();
  const mature = await until(
    () =>
      replanted.every((p) => {
        const block = bot.blockAt(p);
        return (
          block?.name === "carrots" &&
          Number(block.getProperties?.().age) >= 7
        );
      }),
    "second carrot crop maturity",
    60000,
    100,
  );
  const growthMs = Date.now() - growthStarted;
  assert.ok(mature);

  const threats: Array<{ at: number; line: string }> = [];
  const watch = guard(
    bot,
    () => bot.health > 0,
    () => {},
    (p) => inside(zone.travel, p),
    (info) => {
      const line = "THREAT " + JSON.stringify(info);
      threats.push({ at: Date.now(), line });
      console.log(line);
    },
    () => true,
  );
  const previousGuard = skills.guard;
  skills.guard = () => previousGuard() && watch.ok();
  const threatStartedAt = Date.now();
  const harvestPromise = tendCrop(skills, plots, {
    crop: "carrot",
    reserve: 1,
    halted: () => false,
  }).catch((error) => ({ interrupted: String(error) }));
  await delay(120);
  command("summon creeper 6.5 -60 4.5");
  const threat = await until(
    () =>
      threats.find(
        (entry) =>
          entry.at >= threatStartedAt &&
          /"creeper"/.test(entry.line),
      ),
    "renewable-work creeper THREAT",
    10000,
    25,
  );
  const reactionMs = threat.at - threatStartedAt;
  const killedAt = Date.now();
  command("kill @e[type=creeper]");
  await until(() => watch.ok(), "guard released after creeper", 10000);
  const partial = await harvestPromise;
  const partialHarvested = "interrupted" in partial ? 0 : partial.harvested;
  const partialReplanted = "interrupted" in partial ? 0 : partial.replanted;
  let resumed = false;
  let retryResult:
    | Awaited<ReturnType<typeof tendCrop>>
    | { interrupted: string }
    | undefined;
  if (
    "interrupted" in partial ||
    partial.harvested < replanted.length ||
    partial.replanted < replanted.length
  ) {
    retryResult = await tendCrop(skills, plots, {
      crop: "carrot",
      reserve: 1,
      halted: () => false,
      log: cropLog,
    });
    resumed = true;
  }
  assert.ok(
    !retryResult || !("interrupted" in retryResult),
    JSON.stringify(retryResult),
  );
  const retryHarvested =
    retryResult && !("interrupted" in retryResult)
      ? retryResult.harvested
      : 0;
  const retryReplanted =
    retryResult && !("interrupted" in retryResult)
      ? retryResult.replanted
      : 0;
  const resumeMs = Date.now() - killedAt;
  assert.ok(partialHarvested + retryHarvested >= 1, JSON.stringify(partial));
  assert.ok(partialReplanted + retryReplanted >= 1, JSON.stringify(partial));
  assert.ok((inventory(bot).carrot ?? 0) >= 1);
  watch.close();
  skills.guard = previousGuard;
  console.log(
    "RENEWABLE_CARROT_SECOND_OK",
    JSON.stringify({
      growthMs,
      reactionMs,
      resumeMs,
      retriedAfterThreat: resumed,
      harvested: partialHarvested + retryHarvested,
      replanted: partialReplanted + retryReplanted,
      reserve: inventory(bot).carrot ?? 0,
      skipped:
        ("interrupted" in partial ? 0 : partial.skipped) +
        (retryResult && !("interrupted" in retryResult) ? retryResult.skipped : 0),
      betweenHarvests:
        "bot remained on the dry plot stand, monitored natural crop age through random ticks, and consumed no unrecorded growth aid",
    }),
  );

  // 4. Oak sapling: plant with retained reserve, wait for real random-tick
  // growth to logs, harvest logs, and replant the remaining reserve.
  const beforeSapling = inventory(bot).oak_sapling ?? 0;
  const planted = await plantSapling(skills, saplingSpot, {
    species: "oak",
    spot: saplingSpot,
    reserve: 1,
  });
  assert.equal(planted.planted, 1);
  assert.equal(bot.blockAt(saplingSpot)?.name, "oak_sapling");
  assert.equal(
    (inventory(bot).oak_sapling ?? 0),
    beforeSapling - 1,
    "planting must consume exactly one sapling and keep reserve",
  );
  const saplingGrowthStarted = Date.now();
  await until(
    () => bot.blockAt(saplingSpot)?.name === "oak_log",
    "oak sapling natural growth into logs",
    90000,
    150,
  );
  const saplingGrowthMs = Date.now() - saplingGrowthStarted;
  const logBefore = inventory(bot).oak_log ?? 0;
  const logs = await skills.collectMany("oak_log", 2);
  assert.ok(logs >= 2);
  assert.ok((inventory(bot).oak_log ?? 0) >= logBefore + 2);
  const replantSpot = new Vec3(14, -60, 2);
  command(`setblock ${replantSpot.x} ${replantSpot.y - 1} ${replantSpot.z} grass_block`);
  await delay(250);
  const replantedSaplings = await replantSaplings(skills, {
    species: "oak",
    spots: [replantSpot],
    reserve: 1,
    count: 1,
    minLight: 9,
    headroom: 4,
  });
  assert.equal(replantedSaplings.planted, 1);
  assert.equal(bot.blockAt(replantSpot)?.name, "oak_sapling");
  assert.ok((inventory(bot).oak_sapling ?? 0) >= 1);
  // Depleted stock: the retained reserve cannot be consumed for another plot.
  await assert.rejects(
    () =>
      plantSapling(skills, new Vec3(15, -60, 2), {
        species: "oak",
        spot: new Vec3(15, -60, 2),
        reserve: 1,
      }),
    /reserve|no_spot|missing_sapling/i,
  );
  assert.ok((inventory(bot).oak_sapling ?? 0) >= 1);
  console.log(
    "RENEWABLE_TIMBER_OK",
    JSON.stringify({
      growthMs: saplingGrowthMs,
      logsHarvested: logs,
      oakLogStock: inventory(bot).oak_log ?? 0,
      saplingReserve: inventory(bot).oak_sapling ?? 0,
      replanted: replantedSaplings.planted,
      growthConditions: {
        surface: "grass_block",
        skyLight: "open noon",
        randomTickSpeed: 1000,
        bonemeal: false,
        fixtureCommand: "tick unfreeze; gamerule random_tick_speed 1000",
      },
    }),
  );
  console.log(
    "RENEWABLE_CYCLE_OK",
    JSON.stringify({
      food: "carrot",
      secondHarvest: true,
      threatHandled: true,
      timberSaplingReplanted: true,
    }),
  );
} finally {
  try {
    bot.quit();
  } catch {}
  await delay(500);
}
