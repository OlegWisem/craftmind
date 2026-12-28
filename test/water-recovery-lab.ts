// Live Java fixture for moving water drops, partial pickup with limited
// inventory, expiry accounting, and resuming interrupted ordinary work after
// water recovery. Run only through lab/workshop-check --only --water-recovery.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import mf from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { sendLive } from "../src/live-control.ts";
import { Skills } from "../src/skills.ts";
import { collectWaterDrops, withinPickupReach } from "../src/water-pickup.ts";

const directory = process.argv[2];
const projectRoot = process.cwd();
assert.match(directory, /^\/tmp\/atlas\.[a-zA-Z0-9]+$/);
process.chdir(directory);
const properties = readFileSync("server.properties", "utf8");
const port = Number(properties.match(/^server-port=(25679|25680)$/m)?.[1]);
assert.ok(port);
const entry = resolve(process.env.CRAFTMIND_PROJECT ?? projectRoot, "src/main.ts");
const consoleFile = resolve(directory, "console");
const command = (...lines: string[]) =>
  writeFileSync(consoleFile, lines.join("\n") + "\n");
const profiles = resolve(directory, "profiles");
mkdirSync(profiles, { recursive: true, mode: 0o700 });

async function until<T>(
  check: () => T | undefined | false | Promise<T | undefined | false>,
  description: string,
  ms = 60000,
) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await delay(150);
  }
  throw Error("Timed out: " + description);
}

const countItems = (bot: mf.Bot, name: string) =>
  bot.inventory
    .items()
    .filter((item) => item.name === name)
    .reduce((sum, item) => sum + Number(item.count ?? 0), 0);

async function directWaterRecovery() {
  const username = "LabWater";
  command(
    "difficulty peaceful",
    "time set noon",
    "fill 6 -61 -9 20 -61 4 stone",
    "fill 6 -60 -9 20 -57 4 air",
    "fill 10 -61 -6 15 -61 -3 water",
  );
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
    const zone = {
      home: [9, -60, -2] as [number, number, number],
      build: [4, -62, -10, 22, -54, 8] as [number, number, number, number, number, number],
      mine: [4, -62, -10, 22, -54, 8] as [number, number, number, number, number, number],
      travel: [0, -63, -16, 28, -50, 12] as [number, number, number, number, number, number],
      dimension: "overworld",
    };
    const skills = new Skills(bot, zone, () => bot.health > 0);
    const waterSkills = skills as unknown as Parameters<typeof collectWaterDrops>[0];
    command(`tp ${username} 9.5 -60 -2.5`);
    await delay(700);
    await bot.waitForChunksToLoad().catch(() => {});

    // 1. Moving drop inside water: fixture nudges the real item entity between
    // pool cells while the production executor replans from live positions.
    command(
      "kill @e[type=item]",
      "summon item 12.5 -60.7 -4.5 {Item:{id:\"minecraft:diamond\",count:2},PickupDelay:0s,Age:0s,Motion:[0.05,0.05,0.05]}",
    );
    await delay(700);
    let moving = true;
    let moves = 0;
    const positions: Array<[number, number, number]> = [
      [11.5, -60.7, -4.5],
      [13.5, -60.7, -4.5],
      [13.5, -60.7, -5.5],
      [11.5, -60.7, -5.5],
    ];
    const mover = (async () => {
      let index = 0;
      while (moving) {
        const [x, y, z] = positions[index++ % positions.length];
        command(`tp @e[type=item,x=8,y=-62,z=-8,dx=8,dy=4,dz=7] ${x} ${y} ${z}`);
        moves++;
        await delay(300);
      }
    })();
    let movingReceipt;
    try {
      movingReceipt = await collectWaterDrops(waterSkills, new Vec3(12, -60, -4), {
        radius: 8,
        item: "diamond",
        pickupWaitMs: 3500,
        maxAttempts: 6,
        walkTimeoutMs: 6000,
        allowBridge: false,
        allowed: (point) =>
          point.x >= 3 && point.x <= 23 && point.z >= -15 && point.z <= 12,
      });
    } finally {
      moving = false;
      await mover;
    }
    const movingEntity = Object.values(bot.entities).find(
      (entity: any) => entity?.name === "item" && entity.isValid,
    );
    assert.ok(
      !movingEntity || movingReceipt.collected,
      "moving drop was not picked up",
    );
    assert.equal(movingReceipt.collected, true, JSON.stringify(movingReceipt));
    assert.equal(movingReceipt.accounting.initial.diamond, 2);
    assert.equal(movingReceipt.accounting.recovered.diamond, 2);
    assert.equal(movingReceipt.accounting.missing.diamond ?? 0, 0);
    assert.equal(movingReceipt.accounting.expired.diamond ?? 0, 0);
    assert.equal(countItems(bot, "diamond"), 2);
    assert.ok(moves > 1, "fixture did not move the drop");
    console.log(
      "WATER_RECOVERY_MOVING_OK",
      JSON.stringify({
        strategy: movingReceipt.strategy,
        moves,
        gained: movingReceipt.gained,
        accounting: movingReceipt.accounting,
        waterEntries: movingReceipt.waterEntries,
      }),
    );

    // 2. Partial pickup with limited inventory: 35 full stacks plus a partial
    // diamond stack (60/64) leave room for exactly four of ten diamonds.
    command(
      "kill @e[type=item]",
      `tp ${username} 9.5 -60 -2.5`,
      "clear " + username,
    );
    await delay(400);
    for (let i = 0; i < 35; i++) command(`give ${username} stone 64`);
    await delay(1100);
    command(
      `give ${username} diamond 60`,
      "summon item 13.5 -60.7 -5.5 {Item:{id:\"minecraft:diamond\",count:10},PickupDelay:0s,Age:0s}",
    );
    await delay(800);
    assert.equal(countItems(bot, "stone"), 35 * 64);
    assert.equal(countItems(bot, "diamond"), 60);
    assert.equal(bot.inventory.emptySlotCount(), 0);
    const partial = await collectWaterDrops(waterSkills, new Vec3(12, -60, -4), {
      radius: 8,
      item: "diamond",
      pickupWaitMs: 3500,
      maxAttempts: 3,
      walkTimeoutMs: 6000,
      allowBridge: false,
    });
    assert.equal(partial.collected, true, JSON.stringify(partial));
    assert.equal(partial.accounting.initial.diamond, 10);
    assert.equal(partial.accounting.recovered.diamond, 4);
    assert.equal(partial.accounting.missing.diamond, 6);
    assert.equal(partial.accounting.expired.diamond ?? 0, 0);
    assert.equal(partial.outcomes[0]?.partial, true);
    assert.equal(countItems(bot, "diamond"), 64);
    console.log(
      "WATER_RECOVERY_PARTIAL_OK",
      JSON.stringify({
        initial: partial.accounting.initial,
        recovered: partial.accounting.recovered,
        missing: partial.accounting.missing,
        expired: partial.accounting.expired,
        partial: partial.outcomes[0]?.partial,
      }),
    );

    // Free the filler stacks, then finish the remaining six diamonds.
    command(
      "clear " + username + " stone",
      `tp ${username} 9.5 -60 -2.5`,
    );
    await delay(600);
    const rest = await collectWaterDrops(waterSkills, new Vec3(12, -60, -4), {
      radius: 8,
      item: "diamond",
      pickupWaitMs: 3500,
      maxAttempts: 4,
      walkTimeoutMs: 6000,
      allowBridge: false,
    });
    assert.equal(rest.collected, true, JSON.stringify(rest));
    assert.equal(rest.accounting.recovered.diamond, 6);
    assert.equal(rest.accounting.missing.diamond ?? 0, 0);
    assert.equal(countItems(bot, "diamond"), 70);
    console.log("WATER_RECOVERY_REMAINDER_OK", JSON.stringify(rest.accounting));

    // 3. Expired drop: one-second item age at the far pool edge expires while
    // the bot walks from the distant shore.
    command(
      "kill @e[type=item]",
      "summon item 14.5 -60.7 -5.5 {Item:{id:\"minecraft:iron_ingot\",count:5},PickupDelay:0s,Age:5985s}",
    );
    command(`tp ${username} 7.5 -60 4.5`);
    await delay(120);
    const expired = await collectWaterDrops(waterSkills, new Vec3(14, -60, -5), {
      radius: 20,
      item: "iron_ingot",
      pickupWaitMs: 800,
      maxAttempts: 2,
      walkTimeoutMs: 4000,
      allowBridge: false,
    });
    assert.equal(expired.collected, false);
    assert.equal(expired.accounting.initial.iron_ingot, 5);
    assert.equal(expired.accounting.recovered.iron_ingot ?? 0, 0);
    assert.equal(expired.accounting.missing.iron_ingot ?? 0, 0);
    assert.equal(expired.accounting.expired.iron_ingot, 5);
    assert.equal(countItems(bot, "iron_ingot"), 0);
    console.log(
      "WATER_RECOVERY_EXPIRED_OK",
      JSON.stringify({
        accounting: expired.accounting,
        reason: expired.outcomes[0]?.reason,
      }),
    );
  } finally {
    try {
      bot.quit();
    } catch {}
    await delay(500);
  }
}

type Live = {
  status?: string;
  goal?: string;
  paused?: boolean;
  busy?: boolean;
  task?: {
    id?: number;
    target?: number;
    progress?: string;
    plan?: { action?: string; item?: string; count?: number };
  };
  suspendedTask?: { id?: number; target?: number } | null;
  graveRecovery?: unknown;
  inventory: Record<string, number>;
  history: {
    action: string;
    result: string;
    operationId?: string;
    taskId?: number;
    plan?: { action?: string; item?: string; count?: number };
  }[];
};

async function runnerWaterResumption() {
  const profile = "water-runner";
  const username = "WaterRunner";
  const state = resolve(directory, "state", profile);
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const provider = resolve(directory, "water-runner-provider.mjs");
  writeFileSync(
    provider,
    `export default async ({ prompt }) => {
  if (prompt.includes("Observations: "))
    return { message: JSON.stringify({ kind: "blocked", reason: "fixture setup" }) };
  if (prompt.includes("Choose an available recovery action"))
    return { message: JSON.stringify({ action: "wait", reason: "fixture", proposal: "", message: "wait", waitSeconds: 5 }) };
  if (prompt.includes("Choose one safe next action"))
    return { message: JSON.stringify({ action: "wait", reason: "fixture", proposal: "", message: "wait" }) };
  return { message: JSON.stringify({ reply: "ok" }) };
};
`,
  );
  writeFileSync(
    resolve(profiles, profile + ".json"),
    JSON.stringify({
      username,
      persona: "Concise fixture player",
      chat: false,
      server: {
        host: "127.0.0.1",
        port,
        version: "26.1",
        auth: "offline",
        adapter: "vanilla",
      },
      ai: { kind: "module", model: "fixture", path: provider },
      goal: "fixture setup",
      priorities: [],
      mode: "homestead",
      privateWorld: true,
    }),
  );
  writeFileSync(
    resolve(state, "home.json"),
    JSON.stringify({
      site: { base: [0, -25, 0], marker: [-2, -35, 2], wood: "oak", score: 0 },
      claimed: true,
      respawn: true,
      job: { id: 1, goal: "Fixture cabin", status: "done", failures: 0 },
      farm: [],
    }),
  );
  command(
    "gamerule keep_inventory false",
    "gamerule minecraft:advance_time false",
    "time set noon",
    "fill -6 -43 -4 10 -43 4 stone",
    "fill -6 -42 -4 10 -42 4 stone",
    "fill -6 -41 -4 10 -35 4 air",
    "fill 0 -42 0 1 -42 0 water",
    "setblock 3 -41 -1 iron_ore",
    "setblock 5 -41 1 iron_ore",
    "setworldspawn 6 -41 0",
  );
  let output = "";
  let runner: ChildProcess | undefined;
  const child = spawn(process.execPath, [entry, "run", profile], {
    cwd: directory,
    stdio: ["ignore", "pipe", "pipe"],
  });
  runner = child;
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      output += String(chunk);
    });
  const live = async () => {
    const reply = await sendLive(resolve(state, "control"), "__state", 5000);
    assert.ok(reply.ok, reply.error);
    return reply.state as Live;
  };
  try {
    await until(() => output.includes("READY "), "water runner ready", 90000);
    command(
      `give ${username} stone_pickaxe`,
      `give ${username} torch 10`,
      `give ${username} bread 8`,
      `give ${username} diamond 5`,
      `give ${username} iron_ingot 2`,
      `tp ${username} 4.5 -41 0.5`,
    );
    await delay(800);
    const control = resolve(state, "control");
    assert.ok((await sendLive(control, "halt", 5000)).ok);
    await until(async () => {
      const current = await live();
      return current.paused === true && current.busy === false && current;
    }, "runner paused for task setup", 15000);
    const assigned = await sendLive(control, "task добудь 2 железной руды", 5000);
    assert.ok(assigned.ok, assigned.error);
    const active = await until(async () => {
      const current = await live();
      return (
        current.task?.plan?.item === "raw_iron" &&
        current.task.target === 2 &&
        current.task.id != null &&
        current
      );
    }, "mining task observed before interruption", 20000);
    const taskId = active.task!.id!;
    const beforeProgress = active.task!.progress;
    const beforeDeathAt = output.length;
    // Move into the shallow pool and kill in the same server input batch so
    // dropped inventory entities land in water while the task is active.
    command(
      `tp ${username} 0.5 -42 0.5`,
      `kill ${username}`,
    );
    const recovered = await until(async () => {
      const current = await live();
      if (current.graveRecovery) return undefined;
      const result = current.history.find(
        (entry) =>
          entry.action === "recovery" &&
          /Recovered dropped items|Grave recovery settled/i.test(entry.result),
      );
      if (!result) return undefined;
      return current;
    }, "runner death recovery settled", 70000);
    const waterLine = output
      .slice(beforeDeathAt)
      .split(/\r?\n/)
      .find((line) => line.startsWith("WATER_DROPS "));
    let waterRecoveredTotal = 0;
    let waterAccounting:
      | {
          initial: Record<string, number>;
          recovered: Record<string, number>;
          missing: Record<string, number>;
          expired: Record<string, number>;
        }
      | undefined;
    if (waterLine) {
      const waterRecord = JSON.parse(waterLine.slice("WATER_DROPS ".length)) as {
        accounting: {
          initial: Record<string, number>;
          recovered: Record<string, number>;
          missing: Record<string, number>;
          expired: Record<string, number>;
        };
        gained: Record<string, number>;
      };
      waterAccounting = waterRecord.accounting;
      waterRecoveredTotal = Object.values(
        waterRecord.accounting.recovered,
      ).reduce((sum, count) => sum + count, 0);
      const initialTotal = Object.values(
        waterRecord.accounting.initial,
      ).reduce((sum, count) => sum + count, 0);
      assert.ok(initialTotal > 0, "water recovery saw no dropped stack: " + waterLine);
      assert.ok(
        waterRecoveredTotal > 0,
        "water recovery path made no inventory recovery: " + waterLine,
      );
    }
    assert.equal(
      recovered.inventory.diamond ?? 0,
      5,
      "diamonds were not restored after water death recovery",
    );
    assert.equal(
      recovered.inventory.iron_ingot ?? 0,
      2,
      "iron ingots were not restored after water death recovery",
    );
    const recoveredReceipt = recovered.history.find(
      (entry) =>
        entry.action === "collect" &&
        entry.result === "Verified completion: 2/2 raw_iron",
    );
    const survivingTask = recovered.task ?? recovered.suspendedTask;
    assert.equal(
      recoveredReceipt?.taskId ??
        survivingTask?.id,
      taskId,
      "task identity changed after water recovery",
    );
    if (survivingTask?.target !== undefined)
      assert.equal(survivingTask.target, 2, "absolute task quota changed");
    console.log(
      "WATER_RECOVERY_DEATH_OK",
      JSON.stringify({
        taskId,
        beforeProgress,
        usedWaterPath: !!waterLine,
        waterRecoveredTotal,
        waterAccounting,
        inventory: recovered.inventory,
      }),
    );
    const done = await until(async () => {
      const current = await live();
      const receipt = current.history.find(
        (entry) =>
          entry.action === "collect" &&
          entry.result === "Verified completion: 2/2 raw_iron",
      );
      return receipt && current;
    }, "original mining work resumed and completed", 100000);
    const receipt = done.history.find(
      (entry) =>
        entry.action === "collect" &&
        entry.result === "Verified completion: 2/2 raw_iron",
    )!;
    assert.equal(receipt.taskId, taskId, "resumed receipt lost original task id");
    assert.equal(receipt.operationId, `task:${taskId}`);
    assert.ok((done.inventory.raw_iron ?? 0) >= 2);
    console.log(
      "WATER_RECOVERY_RESUME_OK",
      JSON.stringify({
        taskId,
        operationId: receipt.operationId,
        rawIron: done.inventory.raw_iron,
        diamonds: done.inventory.diamond,
        ironIngot: done.inventory.iron_ingot,
      }),
    );
    console.log("WATER_RECOVERY_OK");
  } catch (error) {
    console.error(output.slice(-16000));
    throw error;
  } finally {
    if (runner && runner.exitCode == null && runner.signalCode == null) {
      const ended = new Promise<void>((resolveExit) =>
        runner!.once("exit", () => resolveExit()),
      );
      runner.kill("SIGTERM");
      await Promise.race([ended, delay(5000)]);
      if (runner.exitCode == null && runner.signalCode == null)
        runner.kill("SIGKILL");
    }
    await until(
      () => !existsSync(resolve(state, "runner.pid")),
      "runner pid closed",
      5000,
    ).catch(() => {});
  }
}

try {
  await directWaterRecovery();
  await runnerWaterResumption();
} catch (error) {
  console.error(String(error));
  process.exitCode = 1;
}
