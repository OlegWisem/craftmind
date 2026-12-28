// Ordinary profile runner fixture for goal-scoped completion evidence.
// Run only through lab/workshop-check --only --goal-evidence.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { sendLive } from "../src/live-control.ts";

const directory = process.argv[2];
const projectRoot = process.cwd();
assert.match(directory, /^\/tmp\/atlas\.[a-zA-Z0-9]+$/);
process.chdir(directory);
const properties = readFileSync("server.properties", "utf8");
const port = Number(
  properties.match(/^server-port=(25679|25680)$/m)?.[1],
);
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

function writeProfile(
  name: string,
  username: string,
  goal: string,
  providerPath: string,
  mode: "tasks" | "homestead" = "tasks",
) {
  writeFileSync(
    resolve(profiles, name + ".json"),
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
      ai: { kind: "module", model: "fixture", path: providerPath },
      goal,
      priorities: [],
      mode,
      privateWorld: true,
    }),
  );
  const state = resolve(directory, "state", name);
  if (mode === "homestead") {
    mkdirSync(state, { recursive: true, mode: 0o700 });
    writeFileSync(
      resolve(state, "home.json"),
      JSON.stringify({
        site: { base: [0, -42, 0], marker: [-2, -42, 2], wood: "oak", score: 0 },
        claimed: true,
        respawn: true,
        job: { id: 1, goal: "Fixture cabin", status: "done", failures: 0 },
        farm: [],
      }),
    );
  }
  return state;
}

let output = "";
let runner: ChildProcess | undefined;
function start(name: string) {
  const child = spawn(process.execPath, [entry, "run", name], {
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

async function stop(child: ChildProcess, state: string) {
  if (child.exitCode == null && child.signalCode == null) {
    const exited = new Promise<void>((done) => child.once("exit", () => done()));
    child.kill("SIGTERM");
    await Promise.race([exited, delay(8000)]);
    if (child.exitCode == null && child.signalCode == null) {
      child.kill("SIGKILL");
      await delay(200);
    }
  }
  await until(
    () => !existsSync(resolve(state, "runner.pid")),
    "old runner pid marker removed",
    5000,
  );
}

type Live = {
  status: string;
  goal: string;
  busy?: boolean;
  paused?: boolean;
  error?: string;
  planner?: { state?: string; cause?: string; detail?: string };
  task?: { id?: number; plan?: { action?: string; item?: string; count?: number }; progress?: string };
  suspendedTask?: unknown;
  inventory: Record<string, number>;
  history: {
    action: string;
    result: string;
    goal?: string;
    operationId?: string;
    taskId?: number;
    plan?: { action?: string; item?: string; count?: number };
    progress?: string;
    taskStatus?: string;
  }[];
};
async function liveState(state: string): Promise<Live> {
  const reply = await sendLive(resolve(state, "control"), "__state", 5000);
  assert.ok(reply.ok, reply.error);
  return reply.state as Live;
}

async function verifyRecognizedOrder() {
  const provider = resolve(directory, "order-provider.mjs");
  writeFileSync(
    provider,
    `export default async ({ prompt }) => {
  if (prompt.includes("Observations: "))
    return { message: JSON.stringify({ kind: "blocked", reason: "local item order should not need a model" }) };
  if (prompt.includes("Choose an available recovery action"))
    return { message: JSON.stringify({ action: "wait", reason: "fixture", proposal: "", message: "wait", waitSeconds: 5 }) };
  if (prompt.includes("Choose one safe next action"))
    return { message: JSON.stringify({ action: "wait", reason: "fixture", proposal: "", message: "wait" }) };
  return { message: JSON.stringify({ reply: "ok" }) };
};
`,
  );
  const profile = "evidence-order";
  const username = "EvidenceOrder";
  const state = writeProfile(profile, username, "fixture setup", provider, "homestead");
  const control = resolve(state, "control");
  command(
    "fill 8 -55 -2 17 -48 2 stone",
    "fill 8 -52 0 16 -51 0 air",
    "setblock 10 -52 -1 iron_ore",
    "setblock 12 -52 1 iron_ore",
    "setblock 14 -52 -1 iron_ore",
    "setblock 9 -52 1 iron_ore",
    "setworldspawn 0 -60 0",
  );
  const readyAt = output.length;
  const child = start(profile);
  await until(
    () => output.slice(readyAt).includes("READY "),
    "order runner ready",
    90000,
  );
  command(
    `give ${username} stone_pickaxe`,
    `give ${username} torch 10`,
    `give ${username} bread 8`,
    `tp ${username} 8.5 -52 0.5`,
  );
  await delay(900);
  const paused = await sendLive(control, "halt", 5000);
  assert.ok(paused.ok, paused.error);
  await until(async () => {
    const current = await liveState(state);
    return current.paused === true && current.busy === false && current;
  }, "runner safely paused before assigning local order", 20000);
  const assigned = await sendLive(control, "task добудь 3 железной руды", 5000);
  assert.ok(assigned.ok, "task rejected: " + assigned.error);
  const done = await until(async () => {
    const current = await liveState(state);
    return current.status === "complete" && current;
  }, "exact Russian three-iron order complete", 120000);
  assert.equal(done.goal, "добудь 3 железной руды");
  assert.equal(done.inventory.raw_iron, 3);
  const receipt = done.history.find(
    (entry) =>
      entry.action === "collect" &&
      entry.result === "Verified completion: 3/3 raw_iron",
  );
  assert.ok(receipt, "verified 3/3 raw_iron receipt missing");
  assert.equal(receipt.goal, "добудь 3 железной руды");
  assert.equal(receipt.plan?.action, "collect");
  assert.equal(receipt.plan?.item, "raw_iron");
  assert.equal(receipt.plan?.count, 3);
  assert.equal(receipt.progress, "3/3 raw_iron");
  assert.equal(receipt.taskStatus, "done");
  assert.ok(
    typeof receipt.operationId === "string" && receipt.operationId.startsWith("task:"),
    "structured task operation identity missing",
  );
  assert.equal(typeof receipt.taskId, "number");
  console.log("GOAL_EVIDENCE_ORDER_OK", done.inventory.raw_iron, receipt.operationId);
  await stop(child, state);
  runner = undefined;
}

async function verifyModelLedRecoveryReview() {
  const provider = resolve(directory, "evidence-provider.mjs");
  writeFileSync(
    provider,
    `let missionCalls = 0;
const wait = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => {
    clearTimeout(timer);
    reject(signal.reason ?? Error("aborted"));
  }, { once: true });
});
export default async ({ prompt, signal }) => {
  if (!prompt.includes("Observations: ")) {
    if (prompt.includes("Choose an available recovery action"))
      return { message: JSON.stringify({ action: "wait", reason: "fixture", proposal: "", message: "wait", waitSeconds: 5 }) };
    if (prompt.includes("Choose one safe next action"))
      return { message: JSON.stringify({ action: "wait", reason: "fixture", proposal: "", message: "wait" }) };
    return { message: JSON.stringify({ reply: "ok" }) };
  }
  missionCalls++;
  if (missionCalls === 1) {
    // Fixture supplies the logs after READY. Give the command time to land,
    // then claim completion from logs alone while no chest exists.
    await wait(2500, signal);
    return { message: JSON.stringify({
      kind: "complete",
      reason: "Logs alone are ready",
      inventory: { item: "oak_log", count: 32 },
    }) };
  }
  if (missionCalls === 2) {
    return { message: JSON.stringify({
      kind: "task",
      reason: "Craft the missing chest",
      decision: {
        action: "craft", item: "chest", count: 1, wood: "oak",
        width: 5, length: 5, roof: "flat", site: 0, radius: 32,
        reason: "Craft the missing chest", proposal: "", message: "",
      },
    }) };
  }
  if (missionCalls === 3) throw Error("fixture provider outage during completion review");
  return { message: JSON.stringify({
    kind: "complete",
    reason: "Both logs and chest verified",
    inventory: { item: "oak_log", count: 32 },
  }) };
};
`,
  );
  const profile = "evidence-goal";
  const username = "EvidenceGoal";
  const goal = "Gather 32 oak logs and make a chest";
  const state = writeProfile(profile, username, goal, provider);
  command(
    "fill -8 -61 -8 8 -61 8 stone",
    "fill -8 -60 -8 8 -55 8 air",
    "setblock 1 -60 1 crafting_table",
    "fill -5 -60 -7 -3 -59 7 oak_log",
  );
  const readyAt = output.length;
  const child = start(profile);
  await until(
    () => output.slice(readyAt).includes("READY "),
    "model-led runner ready",
    90000,
  );
  command(
    `give ${username} oak_log 34`,
    `tp ${username} 0.5 -60 0.5`,
  );
  await until(
    () =>
      output.includes('"cause":"completion-rejected"') &&
      output.includes("still missing: craft 1 chest"),
    "partial compound completion rejected",
    45000,
  );
  const rejected = await liveState(state);
  assert.equal(rejected.status, "running");
  assert.equal(rejected.goal, goal);
  assert.ok(!rejected.history.some((entry) => entry.result.startsWith("Verified completion: 1/1 chest")));
  console.log("GOAL_EVIDENCE_REJECTED_OK");

  await until(async () => {
    const current = await liveState(state);
    return (
      current.inventory.chest === 1 &&
      current.history.some(
        (entry) =>
          entry.action === "craft" &&
          entry.result === "Verified completion: 1/1 chest",
      ) &&
      current
    );
  }, "chest craft receipt recorded", 90000);
  const operated = await liveState(state);
  const receipt = operated.history.find(
    (entry) =>
      entry.action === "craft" &&
      entry.result === "Verified completion: 1/1 chest",
  );
  assert.ok(receipt, "chest completion receipt missing");
  assert.equal(receipt.plan?.action, "craft");
  assert.equal(receipt.plan?.item, "chest");
  assert.equal(receipt.plan?.count, 1);
  assert.equal(receipt.progress, "1/1 chest");
  assert.equal(receipt.taskStatus, "done");
  assert.ok(
    typeof receipt.operationId === "string" && receipt.operationId.startsWith("task:"),
    "durable operation identity missing on execution receipt",
  );
  assert.equal(typeof receipt.taskId, "number");

  await until(async () => {
    const current = await liveState(state);
    return (
      current.status === "running" &&
      current.planner?.state === "provider unavailable" &&
      current.task === undefined &&
      /fixture provider outage/.test(current.planner?.detail ?? "") &&
      current
    );
  }, "provider failure retained goal after execution", 30000);
  const failed = await liveState(state);
  assert.equal(failed.goal, goal);
  assert.equal(failed.inventory.oak_log, 32);
  assert.equal(failed.inventory.chest, 1);
  assert.ok(failed.history.some((entry) => entry.operationId === receipt.operationId));
  console.log("GOAL_EVIDENCE_OPERATION_OK", receipt.operationId);

  const done = await until(async () => {
    const current = await liveState(state);
    return current.status === "complete" && current;
  }, "completion accepted after provider recovery", 60000);
  assert.equal(done.goal, goal);
  assert.equal(done.inventory.oak_log, 32);
  assert.equal(done.inventory.chest, 1);
  assert.equal(done.error ?? "", "");
  console.log("GOAL_EVIDENCE_RECOVERY_OK", done.inventory.oak_log, done.inventory.chest);
  console.log("GOAL_EVIDENCE_OK");
  await stop(child, state);
  runner = undefined;
}

try {
  await verifyRecognizedOrder();
  await verifyModelLedRecoveryReview();
} catch (error) {
  console.error(output.slice(-14000));
  throw error;
} finally {
  if (runner) {
    runner.kill("SIGTERM");
    await delay(1000);
    if (runner.exitCode == null && runner.signalCode == null) runner.kill("SIGKILL");
  }
}
