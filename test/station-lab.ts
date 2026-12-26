// Run only with an isolated flat server through lab/station-check.
import mf from "mineflayer";
import { Vec3 } from "vec3";
import { setTimeout as delay } from "node:timers/promises";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  inspectPotionItem,
  useBrewingStand,
  useSmithingTable,
  useStonecutter,
} from "../src/stations.ts";

const dir = process.argv[2];
assert.match(dir, /^\/tmp\/station-lab\.[a-zA-Z0-9]+$/);
process.chdir(dir);
assert.ok(statSync("console").isFIFO());
const properties = readFileSync("server.properties", "utf8");
assert.match(properties, /^server-ip=127\.0\.0\.1$/m);
assert.match(properties, /^server-port=25683$/m);

const b = mf.createBot({
  host: "127.0.0.1",
  port: 25683,
  version: "26.1",
  username: "LabStation",
  auth: "offline",
});
const cmd = async (lines: string[] | string, wait = 550) => {
  writeFileSync(
    "console",
    (Array.isArray(lines) ? lines : [lines]).join("\n") + "\n",
  );
  await delay(wait);
};
const waitFor = async <T>(
  probe: () => T | undefined | false | null,
  label: string,
  timeoutMs = 5000,
): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() >= deadline)
      throw new Error(`timed out waiting for ${label}`);
    await delay(50);
  }
};
const itemCount = (name: string) =>
  b.inventory
    .items()
    .filter((item) => item.name === name)
    .reduce((sum, item) => sum + item.count, 0);
const teleportNear = async (x: number, y: number, z: number) => {
  await cmd(`tp LabStation ${x} ${y} ${z}`);
  await waitFor(
    () => b.entity.position.distanceTo(new Vec3(x, y, z)) < 1,
    "teleport",
    3000,
  );
};

try {
  await new Promise<void>((ok, fail) => {
    b.once("spawn", ok);
    b.once("error", fail);
  });
  await b.waitForChunksToLoad();
  assert.equal(b.game.gameMode, "survival");
  await cmd([
    "difficulty peaceful",
    "time set noon",
    "gamerule minecraft:spawn_mobs false",
    "gamerule minecraft:advance_time false",
    "fill -2 -60 -2 10 -58 2 air",
    "fill -2 -61 -2 10 -61 2 stone",
    "clear LabStation",
  ]);
  await b.waitForChunksToLoad();

  // Stonecutter: automatic recipe discovery must select stone_bricks without
  // an explicit index and reuse the discovered index for the second cut.
  await cmd([
    "clear LabStation",
    "setblock 2 -60 0 stonecutter",
    "give LabStation stone 3",
    "tp LabStation 1.5 -60 0.5",
  ]);
  await waitFor(() => itemCount("stone") === 3, "stone grant");
  await teleportNear(1.5, -60, 0.5);
  const stonecutterPos = new Vec3(2, -60, 0);
  assert.equal(b.blockAt(stonecutterPos)?.name, "stonecutter");
  const writes: number[] = [];
  const originalWrite = b._client.write.bind(b._client);
  (b._client as any).write = (name: string, params: Record<string, unknown>) => {
    if (name === "enchant_item") writes.push(Number(params.enchantment));
    return originalWrite(name, params);
  };
  let stoneReceipt;
  try {
    stoneReceipt = await useStonecutter(
      b,
      stonecutterPos,
      "stone",
      "stone_bricks",
      2,
      { pollMs: 10, actionTimeoutMs: 2500, scanTimeoutMs: 500 },
    );
  } finally {
    (b._client as any).write = originalWrite;
  }
  assert.equal(stoneReceipt.station, "stonecutter");
  assert.equal(stoneReceipt.inputItem, "stone");
  assert.equal(stoneReceipt.outputItem, "stone_bricks");
  assert.ok(
    Number.isInteger(stoneReceipt.recipeIndex) &&
      stoneReceipt.recipeIndex! >= 0,
  );
  assert.ok(writes.length >= 2);
  assert.equal(writes[0], 0);
  assert.equal(writes[writes.length - 1], stoneReceipt.recipeIndex);
  assert.equal(stoneReceipt.producedCount, 2);
  assert.equal(stoneReceipt.runs, 2);
  assert.deepEqual(stoneReceipt.inventoryDelta, {
    stone: -2,
    stone_bricks: 2,
  });
  assert.equal(itemCount("stone"), 1);
  assert.equal(itemCount("stone_bricks"), 2);
  assert.equal(b.blockAt(stonecutterPos)?.name, "stonecutter");
  console.log(
    "STONECUTTER_OK",
    JSON.stringify({
      recipeIndex: stoneReceipt.recipeIndex,
      produced: stoneReceipt.producedCount,
      delta: stoneReceipt.inventoryDelta,
      scanWrites: writes.length,
    }),
  );

  // Smithing table: netherite upgrade consumes all three inputs exactly once.
  await cmd([
    "clear LabStation",
    "setblock 4 -60 0 smithing_table",
    "give LabStation netherite_upgrade_smithing_template",
    "give LabStation diamond_pickaxe",
    "give LabStation netherite_ingot",
    "tp LabStation 3.5 -60 0.5",
  ]);
  await waitFor(
    () =>
      itemCount("netherite_upgrade_smithing_template") === 1 &&
      itemCount("diamond_pickaxe") === 1 &&
      itemCount("netherite_ingot") === 1,
    "smithing grants",
  );
  await teleportNear(3.5, -60, 0.5);
  const smithingPos = new Vec3(4, -60, 0);
  assert.equal(b.blockAt(smithingPos)?.name, "smithing_table");
  const smithingReceipt = await useSmithingTable(
    b,
    smithingPos,
    "netherite_upgrade_smithing_template",
    "diamond_pickaxe",
    "netherite_ingot",
    "netherite_pickaxe",
    { pollMs: 10, actionTimeoutMs: 2500 },
  );
  assert.equal(smithingReceipt.station, "smithing_table");
  assert.equal(smithingReceipt.output, "netherite_pickaxe");
  assert.deepEqual(smithingReceipt.inventoryDelta, {
    diamond_pickaxe: -1,
    netherite_ingot: -1,
    netherite_pickaxe: 1,
    netherite_upgrade_smithing_template: -1,
  });
  assert.equal(itemCount("diamond_pickaxe"), 0);
  assert.equal(itemCount("netherite_ingot"), 0);
  assert.equal(itemCount("netherite_upgrade_smithing_template"), 0);
  assert.equal(itemCount("netherite_pickaxe"), 1);
  console.log(
    "SMITHING_OK",
    JSON.stringify({
      output: smithingReceipt.output,
      delta: smithingReceipt.inventoryDelta,
    }),
  );

  // Brewing stand: water -> awkward with real brew time and 26.1 numeric ids.
  await cmd([
    "clear LabStation",
    "setblock 6 -60 0 brewing_stand",
    'give LabStation potion[minecraft:potion_contents={potion:"minecraft:water"}] 1',
    'give LabStation potion[minecraft:potion_contents={potion:"minecraft:water"}] 1',
    "give LabStation nether_wart 1",
    "give LabStation blaze_powder 1",
    "tp LabStation 5.5 -60 0.5",
  ]);
  await waitFor(
    () =>
      itemCount("potion") === 2 &&
      itemCount("nether_wart") === 1 &&
      itemCount("blaze_powder") === 1,
    "brewing grants",
  );
  await teleportNear(5.5, -60, 0.5);
  const brewingPos = new Vec3(6, -60, 0);
  assert.equal(b.blockAt(brewingPos)?.name, "brewing_stand");
  const inputInfos = b.inventory
    .items()
    .filter((item) => item.name === "potion")
    .map((item) => inspectPotionItem(item, "26.1"));
  assert.equal(inputInfos.length, 2);
  for (const info of inputInfos) {
    assert.equal(info.readable, true);
    assert.equal(info.variant, "water");
    assert.equal(info.rawPotionId, 0);
  }
  const brewReceipt = await useBrewingStand(
    b,
    brewingPos,
    "nether_wart",
    ["water_bottle", "water_bottle"],
    "awkward_potion",
    {
      pollMs: 25,
      brewTimeoutMs: 45000,
      settleMs: 500,
      actionTimeoutMs: 3000,
    },
  );
  assert.equal(brewReceipt.station, "brewing_stand");
  assert.equal(brewReceipt.outputVerified, true);
  assert.equal(brewReceipt.variantVerified, true);
  assert.equal(brewReceipt.bottles, 2);
  assert.deepEqual(brewReceipt.outputItems, ["potion", "potion"]);
  assert.equal(brewReceipt.fuelLoaded, true);
  assert.equal(brewReceipt.fuelConsumed, true);
  assert.deepEqual(brewReceipt.inventoryDelta, {
    blaze_powder: -1,
    nether_wart: -1,
  });
  assert.equal(itemCount("nether_wart"), 0);
  assert.equal(itemCount("blaze_powder"), 0);
  const outputPots = b.inventory
    .items()
    .filter((item) => item.name === "potion");
  assert.equal(
    outputPots.reduce((sum, item) => sum + item.count, 0),
    2,
  );
  for (const item of outputPots) {
    const info = inspectPotionItem(item, "26.1");
    assert.equal(info.readable, true);
    assert.equal(info.variant, "awkward");
    assert.equal(info.rawPotionId, 3);
  }
  console.log(
    "BREWING_OK",
    JSON.stringify({
      outputVariant: "awkward",
      bottles: brewReceipt.bottles,
      fuelConsumed: brewReceipt.fuelConsumed,
      delta: brewReceipt.inventoryDelta,
    }),
  );
  console.log("STATION_OK");
} finally {
  b.quit();
}
