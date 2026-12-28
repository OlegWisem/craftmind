// Bounded reproduction of the natural-hour mine recovery failure: a death in
// an unreachable sealed mine drops carried items, the runner keeps bounded
// failed recovery accounting, and useful farm work resumes afterward.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { sendLive } from "../src/live-control.ts";
import type { FarmPass } from "../src/work-plan.ts";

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
const profile = "mine-recovery";
const username = "MineRecovery";
const state = resolve(directory, "state", profile);
mkdirSync(state, { recursive: true, mode: 0o700 });
const homeFile = resolve(state, "home.json");
const plots: [number, number, number][] = [];
for (let x = -7; x <= -4; x++)
  for (let z = 0; z < 5; z++) plots.push([x, -41, z]);
writeFileSync(
  homeFile,
  JSON.stringify({
    site: {
      base: [0, -42, 0],
      marker: [-2, -42, 2],
      wood: "jungle",
      score: 0,
    },
    claimed: true,
    respawn: true,
    job: { id: 1, goal: "Fixture cabin", status: "done", failures: 0 },
    farm: plots,
  }),
);
const provider = resolve(directory, "mine-recovery-provider.mjs");
writeFileSync(
  provider,
  `export default async ({ prompt }) => {
  if (prompt.includes("Observations: ")) {
    const at = prompt.lastIndexOf("Observations: ");
    const data = JSON.parse(prompt.slice(at + 14));
    if (Array.isArray(data.history) && data.history.some((entry) =>
      entry.action === "farm" && /^Verified completion:/.test(entry.result ?? "")))
      return { message: JSON.stringify({ kind: "blocked", reason: "farm receipt observed" }) };
    return { message: JSON.stringify({
      kind: "workshop",
      action: "farm",
      reason: "Harvest and replenish the pantry",
    }) };
  }
  if (prompt.includes("Choose an available recovery action"))
    return { message: JSON.stringify({
      action: "wait", reason: "fixture recovery", proposal: "",
      message: "wait safely", waitSeconds: 5,
    }) };
  if (prompt.includes("Choose one safe next action"))
    return { message: JSON.stringify({
      action: "farm", reason: "fixture campaign", proposal: "",
      message: "continue useful work",
    }) };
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
    goal: "Harvest the wheat, replant, bake and store excess bread",
    priorities: [],
    mode: "homestead",
    privateWorld: true,
  }),
);
command(
  "difficulty peaceful",
  "gamerule keep_inventory false",
  "time set noon",
  "tick freeze",
  "fill -12 -48 -6 10 -43 12 stone",
  "fill -12 -42 -6 10 -37 12 air",
  "fill 0 -42 0 4 -42 6 jungle_planks",
  "fill -8 -42 -1 -3 -42 5 stone",
  "fill -7 -42 0 -4 -42 4 farmland[moisture=7]",
  ...plots.map((p) => "setblock " + p.join(" ") + " wheat[age=7]"),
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

let output = "";
function start() {
  const child = spawn(process.execPath, [entry, "run", profile], {
    cwd: directory,
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      output += String(chunk);
    });
  return child;
}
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
  throw Error("Timed out: " + description + ": " + output.slice(-1600));
}
async function stop(child: ChildProcess) {
  if (child.exitCode != null || child.signalCode) return;
  const ended = new Promise<void>((done) => child.once("exit", () => done()));
  child.kill("SIGTERM");
  await Promise.race([ended, delay(8000)]);
  if (child.exitCode == null && child.signalCode == null) child.kill("SIGKILL");
  await until(
    () => !existsSync(resolve(state, "runner.pid")),
    "runner pid closed",
    5000,
  );
}
type Live = {
  status?: string;
  connected?: boolean;
  health?: number;
  task?: unknown;
  work?: { action?: string };
  graveRecovery?: {
    attempts?: number;
    retryAt?: number;
    accounting?: {
      totals?: { carried?: number; recovered?: number; missing?: number; expired?: number };
    };
  };
  history: { action: string; result: string; operationId?: string }[];
};
const live = async () => {
  const reply = await sendLive(resolve(state, "control"), "__state", 5000);
  assert.ok(reply.ok, reply.error);
  return reply.state as Live;
};
const checkpoint = () =>
  (JSON.parse(readFileSync(homeFile, "utf8")) as { farmPass?: FarmPass })
    .farmPass;

const child = start();
try {
  await until(() => output.includes("READY "), "runner ready", 90000);
  command(
    `tp ${username} 2.5 -41 2.5`,
    `give ${username} wheat_seeds 64`,
    `give ${username} bread 8`,
    `give ${username} diamond 6`,
    `give ${username} iron_ingot 3`,
  );
  await until(() => {
    const pass = checkpoint();
    return pass && (pass.replanted > 0 || pass.pending.length > 0);
  }, "durable farm checkpoint before interruption", 60000);
  await until(async () => {
    const current = await live();
    return (
      (current as Live & { inventory?: Record<string, number> }).inventory
        ?.diamond === 6 &&
      (current as Live & { inventory?: Record<string, number> }).inventory
        ?.iron_ingot === 3
    );
  }, "fixture items visible in the live inventory", 10000);
  await delay(300);
  const beforeDeath = await live();
  const baselineHistory = new Set(
    beforeDeath.history.map((entry) => entry.action + "|" + entry.result),
  );
  const deathAt = output.length;
  command(
    "fill 28 -59 -4 34 -48 4 bedrock",
    "fill 30 -57 -2 32 -55 2 air",
    `tp ${username} 31 -57 -1`,
    `kill ${username}`,
  );
  const failed = await until(async () => {
    const current = await live();
    const recovery = current.graveRecovery;
    if (!recovery || (recovery.attempts ?? 0) < 1) return undefined;
    const errors = current.history.filter(
      (entry) =>
        entry.action === "recovery" &&
        /path (?:noPath|timeout)|No grave or item pickup confirmed/i.test(
          entry.result,
        ) &&
        !baselineHistory.has(entry.action + "|" + entry.result),
    );
    if (!errors.length) return undefined;
    return {
      current,
      log: errors.map((entry) => entry.result).join("\n"),
    };
  }, "bounded mine recovery failure observed", 70000);
  const accounting = failed.current.graveRecovery?.accounting?.totals;
  const liveInventory =
    (failed.current as Live & { inventory?: Record<string, number> })
      .inventory ?? {};
  assert.equal(
    liveInventory.diamond ?? 0,
    0,
    "sealed mine diamonds should remain unrecovered",
  );
  assert.equal(
    liveInventory.iron_ingot ?? 0,
    0,
    "sealed mine iron should remain unrecovered",
  );
  assert.equal(accounting?.recovered ?? 0, 0);
  assert.equal(failed.current.status, "running");
  assert.equal(failed.current.connected, true);
  const failures = [
    ...new Set(
      (failed.log.match(/path (?:noPath|timeout)/g) ?? []),
    ),
  ];
  console.log(
    "MINE_RECOVERY_FAILURE_OK",
    JSON.stringify({
      failures,
      carried: accounting?.carried,
      recovered: accounting?.recovered,
      missing: accounting?.missing,
      missingObserved: {
        diamond: 6 - (liveInventory.diamond ?? 0),
        iron_ingot: 3 - (liveInventory.iron_ingot ?? 0),
      },
      attempts: failed.current.graveRecovery?.attempts,
      retryAt: failed.current.graveRecovery?.retryAt,
      task: failed.current.task ?? null,
      work: failed.current.work?.action,
    }),
  );
  const resumed = await until(async () => {
    const current = await live();
    const receipt = current.history.find(
      (entry) =>
        entry.action === "farm" &&
        /^(?:Verified completion:|\d+:\s*)?/.test(entry.result) &&
        /Harvested|\+\d+ wheat|replanted/i.test(entry.result) &&
        typeof entry.operationId === "string" &&
        !baselineHistory.has(entry.action + "|" + entry.result),
    );
    if (!receipt) return undefined;
    return { current, receipt };
  }, "useful work resumed after mine recovery failure", 100000);
  assert.equal(resumed.current.status, "running");
  assert.equal(resumed.current.connected, true);
  assert.ok((resumed.current.health ?? 0) > 0);
  assert.ok(
    resumed.receipt.operationId?.startsWith("work:farm:"),
    "resumed farm receipt lacks durable operation identity",
  );
  console.log(
    "MINE_RECOVERY_RESUME_OK",
    JSON.stringify({
      operationId: resumed.receipt.operationId,
      result: resumed.receipt.result,
      health: resumed.current.health,
      attemptsBefore: failed.current.graveRecovery?.attempts,
      beforeDeathWork: beforeDeath.work?.action,
    }),
  );
  console.log("MINE_RECOVERY_OK");
} catch (error) {
  console.error(output.slice(-14000));
  throw error;
} finally {
  await stop(child).catch(() => {});
}
