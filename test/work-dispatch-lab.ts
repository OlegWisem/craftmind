import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import mf from "mineflayer";
import { Vec3 } from "vec3";
import { sendLive } from "../src/live-control.ts";
import type { FarmPass } from "../src/work-plan.ts";

const directory = process.argv[2];
const nightBlockers = process.argv.includes("--night-blockers");
assert.match(directory, /^\/tmp\/atlas\.[a-zA-Z0-9]+$/);
const entry = resolve("src/main.ts");
const profile = "dispatch";
const state = resolve(directory, "state", profile);
const control = resolve(state, "control");
const homeFile = resolve(state, "home.json");
const consoleFile = resolve(directory, "console");
const port = Number(
  readFileSync(resolve(directory, "server.properties"), "utf8").match(
    /^server-port=(25679|25680)$/m,
  )?.[1],
);
assert.ok(port);
const command = (...lines: string[]) =>
  writeFileSync(consoleFile, lines.join("\n") + "\n");
const plots: [number, number, number][] = [];
for (let x = -7; x <= -4; x++)
  for (let z = 0; z < 5; z++) plots.push([x, -41, z]);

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

mkdirSync(state, { recursive: true });
mkdirSync(resolve(directory, "profiles"));
writeFileSync(
  homeFile,
  JSON.stringify({
    site: { base: [0, -42, 0], marker: [-2, -42, 2], wood: "jungle", score: 0 },
    claimed: true,
    respawn: true,
    job: { id: 1, goal: "Fixture cabin", status: "done", failures: 0 },
    farm: plots,
  }),
);
const provider = resolve(directory, "dispatch-provider.mjs");
const adapter = resolve(directory, "dispatch-adapter.mjs");
const homeEnabled = resolve(directory, "enable-fixture-home");
if (nightBlockers)
  writeFileSync(adapter, `import { existsSync } from "node:fs";
    export default { id: "fixture", get homeCommand() {
      return existsSync(${JSON.stringify(homeEnabled)}) ? "/craftmind-fixture-home" : undefined;
    }};`);
writeFileSync(
  provider,
  `
  export default async ({prompt, signal}) => {
    if (!prompt.includes("Observations: ")) return {message: JSON.stringify({reply:"привет"})};
    const input = JSON.parse(prompt.slice(prompt.lastIndexOf("Observations: ") + 14));
    await import("node:timers/promises").then(({setTimeout}) => setTimeout(800, null, {signal}));
    if (input.goal.startsWith("Collect")) {
      const count = input.goal.includes("eight") ? 8 : 2;
      if (count === 2 && input.inventory.raw_iron >= 3)
        return {message: JSON.stringify({kind:"complete",reason:"Three iron ore verified",inventory:{item:"raw_iron",count:3}})};
      return {message: JSON.stringify({kind:"task",reason:"Collect two more iron ore",decision:{
        action:"collect", item:"raw_iron", count, wood:"jungle", width:5, length:5, roof:"flat", site:0,
        radius:32, reason:"Mine two additional ore", proposal:"", message:"",
      }})};
    }
    if (input.history.some(({action,result}) => action === "farm" && result.startsWith("complete:")))
      return {message:JSON.stringify({kind:"complete",reason:"Harvest and pantry cycle verified"})};
    return {message:JSON.stringify({kind:"workshop",action:"farm",reason:"Harvest and replenish the pantry"})};
  };
`,
);
writeFileSync(
  resolve(directory, "profiles", profile + ".json"),
  JSON.stringify({
    username: "DispatchBot",
    persona: "Friendly and concise",
    chat: true,
    server: {
      host: "127.0.0.1",
      port,
      version: "26.1",
      auth: "offline",
      adapter: "vanilla",
    },
    ai: { kind: "module", model: "fixture", path: provider },
    adapterModule: nightBlockers ? adapter : undefined,
    goal: "Harvest the wheat, replant, bake and store excess bread",
    priorities: [],
    mode: "homestead",
    privateWorld: true,
  }),
);
command(
  "difficulty peaceful",
  "time set noon",
  "tick freeze",
  "fill -9 -43 -2 6 -43 7 stone",
  "fill -9 -42 -2 6 -37 7 air",
  "fill 0 -42 0 4 -42 6 jungle_planks",
  "fill -8 -42 -1 -3 -42 5 stone",
  "fill -7 -42 0 -4 -42 4 farmland[moisture=7]",
  ...plots.map((p, index) => "setblock " + p.join(" ") +
    (nightBlockers && index >= 3 ? " wheat[age=0]" : " wheat[age=7]")),
  "setblock 2 -41 0 jungle_door[half=lower]",
  "setblock 2 -40 0 jungle_door[half=upper]",
  "setblock 1 -41 2 crafting_table",
  "setblock 1 -41 5 chest",
  "setblock 3 -41 5 chest",
  "setworldspawn 2 -41 2",
  "tick unfreeze",
  "time set noon",
);
await delay(1000);

let runner: ChildProcess | undefined;
let output = "";
function start() {
  const child = spawn(process.execPath, [entry, "run", profile], {
    cwd: directory,
    stdio: ["ignore", "pipe", "pipe"],
  });
  runner = child;
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      output += String(chunk);
    });
  return child;
}
function stop(child: ChildProcess) {
  return new Promise<void>((done) => {
    if (child.exitCode != null || child.signalCode) return done();
    child.once("exit", () => done());
    child.kill("SIGTERM");
  });
}
const checkpoint = () =>
  (JSON.parse(readFileSync(homeFile, "utf8")) as { farmPass?: FarmPass })
    .farmPass;
const player = mf.createBot({
  host: "127.0.0.1",
  port,
  version: "26.1",
  username: "LabFarmer",
});
async function verifyDispatch() {
  const first = start();
  await until(() => output.includes("READY "), "runner ready");
  command(
    "tp DispatchBot 2.5 -41 2.5",
    "gamemode spectator LabFarmer",
    "tp LabFarmer -8.5 -42 -1.5",
    "give DispatchBot wheat_seeds 64",
    "give DispatchBot bread 8",
  );
  await until(() => {
    const pass = checkpoint();
    return pass && pass.replanted >= 2 && pass.pending.length > 0;
  }, "partial farm pass");
  const pause = await sendLive(control, "halt", 5000);
  assert.ok(pause.ok);
  await stop(first);
  const mid = checkpoint();
  assert.ok(mid && mid.replanted >= 2 && mid.pending.length > 0);
  console.log("FARM_CHECKPOINT", mid.replanted, mid.pending.length);

  const marker = output.length;
  start();
  await until(
    () => output.slice(marker).includes("READY "),
    "resumed runner ready",
  );
  player.chat("DispatchBot привет");
  await until(
    () => output.slice(marker).includes("CHAT_REPLY"),
    "reply while resuming farm",
    30000,
  );
  await until(
    () => output.includes("Harvested 20, replanted 20, baked"),
    "complete farm batch",
    90000,
  );
  const status = await sendLive(control, "__state", 5000);
  assert.ok(status.ok);
  const inv = (status.state as { inventory: Record<string, number> }).inventory;
  assert.equal(inv.bread, 8);
  assert.equal(checkpoint(), undefined);
  for (const p of plots) {
    const wheat = player.blockAt(new Vec3(...p));
    assert.equal(wheat?.name, "wheat");
    assert.ok(Number(wheat?.getProperties().age) < 7);
  }
  const stored = (status.state as { stored?: Record<string, number> }).stored
    ?.bread;
  assert.equal(
    player.inventory.items().find((item) => item.name === "wheat"),
    undefined,
  );
  assert.equal(stored, 6);
  console.log("FARM_DISPATCH_OK", plots.length, inv.bread, stored);
  command(
    "fill -6 -57 -4 10 -50 4 stone",
    "fill 0 -54 0 6 -53 0 air",
    "setblock 3 -54 -1 iron_ore",
    "setblock 5 -54 1 iron_ore",
    "give DispatchBot stone_pickaxe",
    "give DispatchBot torch 10",
    "give DispatchBot raw_iron",
    "tp DispatchBot 0.5 -54 0.5",
  );
  await delay(1200);
  assert.ok(
    (await sendLive(control, "task Collect two additional raw iron", 5000)).ok,
  );
  const miningStarted = output.length;
  await until(
    () =>
      output
        .slice(miningStarted)
        .includes("Verified completion: 3/3 raw_iron") ||
      output.slice(miningStarted).includes('"reason":"3/3 raw_iron"'),
    "quantified mining order",
  );
  const mined = await sendLive(control, "__state", 5000);
  const ore = (mined.state as { inventory: Record<string, number> }).inventory
    .raw_iron;
  assert.equal(ore, 3);
  assert.ok(!output.slice(miningStarted).includes("HOME_TELEPORT"));
  console.log("WORK_DISPATCH_OK", ore);

  // Recover several valuable stacks while the runner is otherwise idle.
  command(
    "gamerule keep_inventory false",
    "spawnpoint DispatchBot 2 -41 2",
    "fill 5 -42 -3 18 -42 8 stone",
    "tp DispatchBot 10.5 -41 2.5",
    "give DispatchBot gold_ingot 7",
  );
  await delay(800);
  const diedAt = output.length;
  command("kill DispatchBot");
  const afterDeath = await until(async () => {
    const status = await sendLive(control, "__state", 5000);
    const state = status.state as {
      inventory: Record<string, number>;
      history: { result: string }[];
      graveRecovery?: unknown;
    };
    return state.history.some(({ result }) => result === "Recovered dropped items") &&
      !state.graveRecovery && state;
  }, "death recovery", 45000);
  assert.equal(afterDeath.inventory.raw_iron, 3);
  assert.equal(afterDeath.inventory.gold_ingot, 7);
  assert.equal(afterDeath.graveRecovery, undefined);
  assert.ok(!output.slice(diedAt).includes("HOME_TELEPORT"));
  console.log("GRAVE_RECOVERY_OK", afterDeath.inventory.raw_iron, afterDeath.inventory.gold_ingot);
}

async function verifyNightBlockers() {
  const status = async () => {
    const reply = await sendLive(control, "__state", 5000);
    assert.ok(reply.ok);
    return reply.state as {
      status: string;
      task?: { target?: number };
      suspendedTask?: { target?: number };
      reason?: string;
      history: { result: string }[];
      position: [number, number, number];
      inventory: Record<string, number>;
    };
  };
  const fullChest = Array.from({ length: 27 }, (_, slot) =>
    `{Slot:${slot}b,id:"minecraft:stone",count:64}`).join(",");
  command(
    "time set noon",
    ...[1, 3].map((x) => `data merge block ${x} -41 5 {Items:[${fullChest}]}`),
  );
  await delay(300);
  start();
  await until(() => output.includes("READY "), "runner ready for full pantry");
  command("give DispatchBot bread 8", "give DispatchBot wheat_seeds 16");
  await until(() => output.includes("kept 1 surplus bread"),
    "completed farm pass despite full chests", 45000);
  assert.equal(checkpoint(), undefined);
  assert.equal((await status()).inventory.bread, 9);
  console.log("PANTRY_DEFER_OK");

  assert.ok((await sendLive(control, "halt", 5000)).ok);
  command(
    "fill 18 -59 -4 24 -48 4 bedrock",
    "fill 20 -55 -1 22 -53 1 air",
    "tp DispatchBot 21.5 -55 0.5",
    "give DispatchBot raw_iron 3",
    "give DispatchBot torch 32",
    "give DispatchBot stone_pickaxe 3",
  );
  await delay(800);
  const mineStart = output.length;
  await until(async () =>
    (await sendLive(control, "task Collect eight additional raw iron", 5000)).ok, "start sealed-mine task");
  await until(() => output.slice(mineStart).includes("No confirmed path from the mine to the surface"),
    "sealed mine recognized", 45000);
  const mineState = JSON.parse(readFileSync(homeFile, "utf8"));
  assert.equal(mineState.blockedMineAreas.length, 1);
  const mine = await status();
  assert.equal((mine.task ?? mine.suspendedTask)?.target, 11);
  assert.equal(mine.inventory.raw_iron, 3);
  console.log("MINE_EXIT_BLOCK_OK");

  assert.ok((await sendLive(control, "halt", 5000)).ok);
  command("tp DispatchBot 1500.5 -59 0.5");
  await until(async () => (await status()).position[0] === 1500, "position outside the authorized zone");
  writeFileSync(homeEnabled, "");
  const homeStart = output.length;
  assert.ok((await sendLive(control, "resume", 5000)).ok);
  await until(async () => (await status()).reason === "Home transfer blocked after two unconfirmed attempts",
    "runner blocks after bounded home attempts", 50000);
  await delay(1500);
  assert.equal((output.slice(homeStart).match(/^HOME_TELEPORT .*outside authorized zone$/gm) ?? []).length, 2);
  const resumeAt = output.length;
  assert.ok((await sendLive(control, "resume", 5000)).ok);
  await until(() => output.slice(resumeAt).includes("outside authorized zone"), "manual home retry");
  command("tp DispatchBot 2.5 -41 2.5");
  await until(async () => (await status()).history.some(
    ({ result }) => result === "Return to the authorized zone confirmed"), "authorized-zone recovery");
  console.log("HOME_RETURN_LIMIT_OK");
}

try {
  await new Promise<void>((ok, fail) => {
    player.once("spawn", ok);
    player.once("error", fail);
  });
  if (nightBlockers) await verifyNightBlockers();
  else await verifyDispatch();
} catch (error) {
  console.error(output.slice(-14000));
  throw error;
} finally {
  if (runner) await stop(runner);
  player.quit();
}
