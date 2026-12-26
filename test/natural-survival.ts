// Sustained natural survival scenario through the ordinary profile runner.
// No assisted scout, subject teleport, stocked inventory, time change, growth
// acceleration or damage injection is used in the hour window.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import mf from "mineflayer";
import { Vec3 } from "vec3";
import { sendLive } from "../src/live-control.ts";
import type { Point } from "../src/world.ts";
import {
  evaluateStrictEvidence,
  starterGeometry,
  type StrictHome,
  type StrictSurvey,
} from "./natural-strict.ts";
import {
  evaluatePostReplyProgress,
  foodOutcome,
  parseFoodConsumedLine,
  replyBaseline as captureReplyBaseline,
  resumeOutcome,
  strictHomeOutcome,
  windowOutcome,
  type ReplyProgressBaseline,
} from "./natural-survival-evidence.ts";

type HomeState = {
  site?: { base?: number[]; marker?: number[]; wood?: string; score?: number };
  dimension?: string;
  timber?: boolean;
  claimed?: boolean;
  respawn?: boolean;
  bed?: number[];
  job?: {
    status?: string;
    progress?: string;
    base?: number[];
    plan?: Record<string, unknown>;
    scaffold?: unknown[];
  };
  farm?: number[][];
  farmPass?: {
    harvested?: number;
    replanted?: number;
    baked?: number;
    skipped?: number;
  };
  storage?: number[][];
};

type LiveState = {
  connected?: boolean;
  paused?: boolean;
  busy?: boolean;
  goal?: string;
  status?: string;
  task?: {
    id?: number;
    goal?: string;
    status?: string;
    target?: number;
    progress?: string;
    plan?: { action?: string; item?: string; count?: number };
  };
  suspendedTask?: { id?: number; target?: number; progress?: string };
  work?: {
    action?: string;
    reason?: string;
    startedAt?: number;
    lastProgressAt?: number;
    lastResult?: string;
    stalledSlices?: number;
  };
  activity?: string;
  position?: number[];
  health?: number;
  food?: number;
  history?: { action: string; result: string }[];
  inventory?: Record<string, number>;
  stored?: Record<string, number>;
  homesteadWork?: {
    farm?: {
      phase?: string;
      pendingPlots?: number;
      harvested?: number;
      replanted?: number;
      baked?: number;
    };
    mine?: unknown;
  };
  planning?: boolean;
  error?: string;
  ai?: {
    callsLastWindow?: number;
    totalCalls?: number;
    lastError?: string;
    retryAfter?: number;
  };
};

const foodNames = new Set([
  "bread",
  "wheat",
  "carrot",
  "potato",
  "beetroot",
  "cooked_beef",
  "cooked_porkchop",
  "cooked_mutton",
  "cooked_chicken",
  "cooked_cod",
  "cooked_salmon",
  "baked_potato",
  "apple",
  "melon_slice",
  "sweet_berries",
  "mutton",
  "beef",
  "porkchop",
  "chicken",
]);

function foodCount(items: Record<string, number> | undefined, names: Set<string>) {
  let total = 0;
  for (const [name, count] of Object.entries(items ?? {}))
    if (names.has(name)) total += Math.max(0, Number(count) || 0);
  return total;
}

function parseHome(file: string): HomeState | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as HomeState;
  } catch {
    return undefined;
  }
}

function point(value: unknown): Point | undefined {
  return Array.isArray(value) &&
    value.length === 3 &&
    value.every((n) => Number.isSafeInteger(n))
    ? (value as Point)
    : undefined;
}

function readRespawnAck(text: string) {
  return text.match(/^RESPAWN_CONFIRMED (.+)$/m)?.[1]?.trim();
}

export async function runNaturalSurvival(
  directory = process.argv[2],
): Promise<void> {
  assert.match(directory, /^\/tmp\/natural-lab\.[a-zA-Z0-9]+$/);
  const dir = resolve(directory);
  process.chdir(dir);
  const properties = readFileSync("server.properties", "utf8");
  const port = Number(properties.match(/^server-port=(\d+)$/m)?.[1]);
  const seed = Number(properties.match(/^level-seed=([-0-9]+)$/m)?.[1] ?? 0);
  assert.ok(port > 0, "survival lab needs a loopback server port");
  assert.match(properties, /^difficulty=normal$/m, "survival world must use normal difficulty");
  assert.match(properties, /^level-type=minecraft\\:normal$/m, "survival world must use normal generation");
  const budgetSeconds = Math.max(
    10,
    Number(process.env.NATURAL_TIMEOUT ?? 5400) || 5400,
  );
  const targetSeconds = Math.max(
    1,
    Number(process.env.NATURAL_TARGET_SECONDS ?? 3600) || 3600,
  );
  const metricsInterval = Math.max(
    5,
    Number(process.env.NATURAL_METRICS_INTERVAL ?? 60) || 60,
  ) * 1000;
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const entry = process.env.CRAFTMIND_ENTRY
    ? resolve(process.env.CRAFTMIND_ENTRY)
    : resolve(projectRoot, "src/main.ts");
  const consoleCommands: string[] = [];
  const command = (...lines: string[]) => {
    consoleCommands.push(...lines);
    writeFileSync("console", lines.join("\n") + "\n");
  };

  const stateDir = resolve(dir, "state", "survival");
  const profileDir = resolve(dir, "profiles");
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  const provider = resolve(dir, "survival-provider.mjs");
  writeFileSync(
    provider,
    `const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
function after(prompt, marker) {
  const at = prompt.lastIndexOf(marker);
  if (at < 0) return undefined;
  try { return JSON.parse(prompt.slice(at + marker.length)); } catch { return undefined; }
}
export default async ({ prompt, signal }) => {
  await wait(120);
  if (signal?.aborted) throw signal.reason;
  if (prompt.includes("Choose an available recovery action")) {
    const data = after(prompt, "Data: ") ?? {};
    const available = Array.isArray(data.available) ? data.available : [];
    const action = ["farm", "store", "timber", "new-mine", "explore", "wait", "blocked"]
      .find((name) => available.includes(name)) ?? "wait";
    return { message: JSON.stringify({
      action,
      reason: "continue useful survival work while recovering",
      proposal: "",
      message: "resume from current observations",
      waitSeconds: 15,
    }) };
  }
  if (prompt.includes("Choose one safe next action")) {
    const data = after(prompt, "Data: ") ?? {};
    const available = Array.isArray(data.available) ? data.available : [];
    const action = ["farm", "timber", "mine", "deep", "forge", "store", "explore", "audit"]
      .find((name) => available.includes(name)) ?? available[0] ?? "wait";
    return { message: JSON.stringify({
      action,
      reason: "advance food reserve and useful workshop work",
      proposal: "",
      message: "keep the homestead productive",
    }) };
  }
  if (!prompt.includes("Observations: "))
    return { message: JSON.stringify({ reply: "working the homestead, all good" }) };
  const input = JSON.parse(prompt.slice(prompt.lastIndexOf("Observations: ") + 14));
  const inventory = input.inventory ?? {};
  const stored = input.stored ?? {};
  const history = Array.isArray(input.history) ? input.history : [];
  const farmFood = history.some((entry) =>
    entry.action === "farm" && /baked [1-9]\\d*/i.test(entry.result ?? ""));
  const breadReserve = (inventory.bread ?? 0) + (stored.bread ?? 0);
  const farmReady = farmFood || (breadReserve >= 3 && history.some((entry) => entry.action === "farm"));
  const miningDone = history.some((entry) =>
    entry.action === "collect" && /^Verified completion:/.test(entry.result ?? ""));
  if (!farmReady)
    return { message: JSON.stringify({
      kind: "workshop",
      action: "farm",
      reason: "Harvest, replant and bake the natural food plots",
    }) };
  if (!miningDone) {
    const wood = input.home?.site?.wood ?? "oak";
    return { message: JSON.stringify({
      kind: "task",
      reason: "Mine three additional raw iron for tools",
      decision: {
        action: "collect",
        item: "raw_iron",
        count: 3,
        wood,
        width: 5,
        length: 7,
        roof: "stepped",
        site: 0,
        radius: 32,
        reason: "Collect three additional raw iron",
        proposal: "",
        message: "",
      },
    }) };
  }
  return { message: JSON.stringify({
    kind: "workshop",
    action: "farm",
    reason: "Resume the food reserve and homestead work",
  }) };
}
`,
  );
  writeFileSync(
    resolve(profileDir, "survival.json"),
    JSON.stringify(
      {
        server: {
          host: "127.0.0.1",
          port,
          version: "26.1",
          auth: "offline",
          adapter: "vanilla",
        },
        username: "LabSurvival",
        persona: "Concise friendly survival player.",
        goal:
          "Establish a safe natural homestead, build the starter cabin, harvest and bake food, and mine three additional raw iron",
        priorities: [
          "Keep food and health safe",
          "Build and improve the homestead",
          "Farm and gather useful resources",
        ],
        mode: "homestead",
        chat: true,
        privateWorld: true,
        progression: "basic",
        autoRespawn: true,
        house: { style: "cottage" },
        maxCallsPerHour: 240,
        ai: { kind: "module", path: provider, model: "fixture" },
      },
      null,
      2,
    ),
  );

  const outputLog = resolve(dir, "runner.log");
  let output = "";
  const child: ChildProcess = spawn(
    process.execPath,
    [entry, "run", "survival"],
    { cwd: dir, stdio: ["ignore", "pipe", "pipe"] },
  );
  let exited = false;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;
  child.once("exit", (code, signal) => {
    exited = true;
    exitCode = code;
    exitSignal = signal;
  });
  for (const stream of [child.stdout, child.stderr])
    stream?.on("data", (chunk) => {
      output += String(chunk);
      writeFileSync(outputLog, output);
    });

  const waitUntil = async (
    check: () => boolean,
    label: string,
    ms = 120000,
  ) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (check()) return;
      if (exited)
        throw Error(
          `runner exited while waiting for ${label} (code ${exitCode}, signal ${exitSignal}): ${output.slice(-1000)}`,
        );
      await delay(200);
    }
    throw Error("Timed out waiting for " + label + ": " + output.slice(-1200));
  };
  await waitUntil(() => output.includes("READY "), "runner ready", 120000);
  const connectedAt = process.hrtime.bigint();
  const connectedSeconds = () =>
    Number(process.hrtime.bigint() - connectedAt) / 1_000_000_000;
  const overallDeadlineMs = budgetSeconds * 1000;
  const homeFile = resolve(stateDir, "home.json");
  const surveyFile = resolve(stateDir, "survey.json");
  const control = resolve(stateDir, "control");

  const readyLine = output
    .split(/\r?\n/)
    .find((line) => line.startsWith("READY ")) ?? "";
  const spawnPosition = (() => {
    try {
      return JSON.parse(readyLine.slice("READY ".length)).position;
    } catch {
      return undefined;
    }
  })();
  const evidence: Record<string, any> = {
    connectedRunnerPid: child.pid,
    sameRunnerProcess: true,
    subjectTeleportUsed: false,
    injectedDamage: false,
    assistedScoutUsed: false,
    timeChanges: [],
    gameplayConsoleCommands: [] as string[],
    spawnPosition,
    zoneSource: "fresh privateWorld profile from observed spawn",
    seed,
    minecraftVersion: "26.1",
    provider: "module fixture",
    home: {},
    food: {
      harvestObserved: false,
      replantObserved: false,
      bakeObserved: false,
      consumedEvents: [] as any[],
      consumedItems: {},
      ignoredFoodEvents: 0,
      surplus: {},
      reserveThroughTrip: {},
      farmPasses: [] as any[],
    },
    mining: {
      targetItem: "raw_iron",
      targetAdditional: 3,
      taskObserved: false,
      receiptObserved: false,
      picked: 0,
      converted: 0,
      stored: 0,
      totalEquivalent: 0,
      safeReturn: false,
      endReason: "",
    },
    resume: {
      chatMessageSent: false,
      replies: 0,
      sameTaskOrWorkAfterChat: false,
      progressAfterChat: false,
      newResultAfterReply: false,
      goal: "",
      taskOrWork: "",
      milestoneAfter: "",
    },
    survival: {
      connectedMs: 0,
      sameConnection: true,
      healthLow: 20,
      foodLow: 20,
      healthFinal: 20,
      foodFinal: 20,
      deaths: 0,
      deathsRecovered: 0,
      warpReasons: [] as string[],
      noProgressMs: 0,
      longestNoProgressMs: 0,
      reportedWaitMs: 0,
      idleWithoutWorkMs: 0,
    },
    observer: {},
  };

  const capturedHistory = new Set<string>();
  let lastProgressSignature = "";
  let lastProgressAt = Date.now();
  let lastMetricAt = Date.now();
  let lastSampleAt = Date.now();
  let currentState: LiveState | undefined;
  let lastInventory: Record<string, number> = {};
  let lastStored: Record<string, number> = {};
  let prevFoodTotal = 0;
  let prevBread = 0;
  let prevStoredBread = 0;
  let prevHealth = 20;
  let currentZeroHealth = false;
  let farmHarvestedMax = 0;
  let farmReplantedMax = 0;
  let farmBakedMax = 0;
  let outputScanOffset = 0;
  let currentNoProgressMs = 0;
  let foodTripReserve:
    | {
        bread?: number;
        totalFood?: number;
        stored?: Record<string, number>;
        minDuringTrip?: number;
        end?: number;
      }
    | undefined;
  let miningStart: {
    raw: number;
    ingot: number;
    storedRaw: number;
    storedIngot: number;
    bread: number;
    storedBread: number;
    food: number;
    time?: number;
  } | undefined;
  let miningTaskId: number | undefined;
  let miningTarget: number | undefined;
  let miningReceiptAt = 0;
  let chatPlayer: mf.Bot | undefined;
  let chatSentAt = 0;
  let chatBaseline:
    | {
        goal?: string;
        taskId?: number;
        workAction?: string;
      }
    | undefined;
  let replyProgressBaseline: ReplyProgressBaseline | undefined;
  let chatReplyCountBase = 0;
  let connectedMs = 0;
  let lastConnectionMark: bigint = connectedAt;
  let sameConnection = true;
  let running = true;
  let pollError = "";
  let stopReason = "deadline";
  let earlyExit = false;

  const sampleState = async (): Promise<LiveState | undefined> => {
    const reply = await sendLive(control, "__state", 5000);
    if (!reply.ok) return undefined;
    return reply.state as LiveState;
  };

  const transport = () => {
    const inv = currentState?.inventory ?? {};
    return {
      raw_iron: inv.raw_iron ?? 0,
      iron_ingot: inv.iron_ingot ?? 0,
      stored_raw_iron: currentState?.stored?.raw_iron ?? 0,
      stored_iron_ingot: currentState?.stored?.iron_ingot ?? 0,
    };
  };

  const totalFood = (state: LiveState) =>
    foodCount(state.inventory, foodNames) + foodCount(state.stored, foodNames);

  try {
    while (running) {
      const elapsedMs = Number(process.hrtime.bigint() - connectedAt) / 1_000_000;
      if (elapsedMs > overallDeadlineMs) {
        stopReason = "deadline";
        break;
      }
      if (exited) {
        stopReason = `runner-exit:${exitSignal ?? `code ${exitCode}`}`;
        earlyExit = true;
        break;
      }
      let state: LiveState | undefined;
      try {
        state = await sampleState();
      } catch (error) {
        pollError = String(error).slice(0, 160);
      }
      const sampleEndNs = process.hrtime.bigint();
      if (state && state.connected !== false && !exited) {
        connectedMs += Number(sampleEndNs - lastConnectionMark) / 1_000_000;
      }
      lastConnectionMark = sampleEndNs;
      if (!state) {
        // Do not count an unverified poll interval as connected gameplay.
      } else if (state.connected === false) {
        sameConnection = false;
      }
      evidence.survival.connectedMs = connectedMs;
      evidence.survival.sameConnection = sameConnection;
      if (state) {
        currentState = state;
        const liveHome = parseHome(homeFile);
        const homeBase = point(liveHome?.site?.base);
        const inv = state.inventory ?? {};
        const stored = state.stored ?? {};
        // Bounded runner diagnostics from output appended since the last poll.
        const newOutput = output.slice(outputScanOffset);
        outputScanOffset = output.length;
        evidence.survival.failedPaths =
          (evidence.survival.failedPaths ?? 0) +
          (newOutput.match(/path (?:noPath|timeout)|walk stuck/gi) ?? []).length;
        if ((output.match(/^READY /gm) ?? []).length > 1)
          sameConnection = false;
        for (const line of newOutput.split(/\r?\n/)) {
          if (/^(SESSION_STOP|CONNECTION_ERROR)\b/.test(line))
            sameConnection = false;
          if (/^(HOME_TELEPORT|RANDOM_TRAVEL|WARP|TELEPORT)\b/.test(line))
            evidence.survival.warpReasons.push(line.slice(0, 120));
          const consumed = parseFoodConsumedLine(line);
          if (consumed) {
            evidence.food.consumedEvents.push(consumed);
            if (evidence.food.consumedEvents.length > 200)
              evidence.food.consumedEvents.splice(
                0,
                evidence.food.consumedEvents.length - 200,
              );
            evidence.food.consumedItems.total =
              (evidence.food.consumedItems.total ?? 0) + consumed.count;
            evidence.food.consumedItems[consumed.item] =
              (evidence.food.consumedItems[consumed.item] ?? 0) +
              consumed.count;
          } else if (/^FOOD_CONSUMED\b/.test(line.trim())) {
            evidence.food.ignoredFoodEvents++;
          }
        }
        const healthNow = typeof state.health === "number" ? state.health : 20;
        if (healthNow <= 0 && !currentZeroHealth) {
          currentZeroHealth = true;
          evidence.survival.deaths++;
        } else if (healthNow > 0) currentZeroHealth = false;
        prevHealth = healthNow;
        evidence.survival.healthLow = Math.min(
          evidence.survival.healthLow,
          typeof state.health === "number" ? state.health : 20,
        );
        evidence.survival.foodLow = Math.min(
          evidence.survival.foodLow,
          typeof state.food === "number" ? state.food : 20,
        );
        evidence.survival.healthFinal = state.health ?? 20;
        evidence.survival.foodFinal = state.food ?? 20;

        for (const entry of state.history ?? []) {
          const key = entry.action + "|" + entry.result;
          if (!capturedHistory.has(key)) {
            capturedHistory.add(key);
            if (/Recovering items from the latest death/.test(entry.result))
              evidence.survival.deaths = Math.max(evidence.survival.deaths, 1);
            if (/Recovered dropped items|Grave recovery settled/i.test(entry.result))
              evidence.survival.deathsRecovered++;
            const farmMatch =
              /Harvested (\d+), replanted (\d+), baked (\d+)/i.exec(
                entry.result ?? "",
              );
            if (farmMatch) {
              const harvested = Number(farmMatch[1]);
              const replanted = Number(farmMatch[2]);
              const baked = Number(farmMatch[3]);
              farmHarvestedMax = Math.max(farmHarvestedMax, harvested);
              farmReplantedMax = Math.max(farmReplantedMax, replanted);
              farmBakedMax = Math.max(farmBakedMax, baked);
              if (harvested > 0) evidence.food.harvestObserved = true;
              if (replanted > 0) evidence.food.replantObserved = true;
              if (baked > 0) evidence.food.bakeObserved = true;
            }
          }
        }
        const homeWork = state.homesteadWork?.farm;
        if (homeWork) {
          farmHarvestedMax = Math.max(farmHarvestedMax, homeWork.harvested ?? 0);
          farmReplantedMax = Math.max(farmReplantedMax, homeWork.replanted ?? 0);
          farmBakedMax = Math.max(farmBakedMax, homeWork.baked ?? 0);
          if (homeWork.harvested && homeWork.harvested > 0)
            evidence.food.harvestObserved = true;
          if (homeWork.replanted && homeWork.replanted > 0)
            evidence.food.replantObserved = true;
          if (homeWork.baked && homeWork.baked > 0)
            evidence.food.bakeObserved = true;
          const last = evidence.food.farmPasses.at(-1);
          const snapshot = JSON.stringify(homeWork);
          if (snapshot !== last) evidence.food.farmPasses.push(homeWork);
        }
        const breadNow = (inv.bread ?? 0) + (stored.bread ?? 0);
        if (breadNow > 0 && evidence.food.farmPasses.length)
          evidence.food.bakeObserved = evidence.food.bakeObserved || false;

        // Actual inventory deltas are kept for reserve/surplus accounting.
        // Meals are counted only from confirmed FOOD_CONSUMED diagnostics;
        // baking 3 wheat into 1 bread is not consumption.
        const carriedFoodNow = foodCount(inv, foodNames);
        const storedFoodNow = foodCount(stored, foodNames);
        const foodNow = carriedFoodNow + storedFoodNow;
        if ((stored.bread ?? 0) > 0 || (inv.bread ?? 0) > 0) {
          evidence.food.surplus = {
            ...(evidence.food.surplus ?? {}),
            breadCarried: inv.bread ?? 0,
            breadStored: stored.bread ?? 0,
            totalFood: foodNow,
          };
          if ((stored.bread ?? 0) > 0 && (evidence.food.bakeObserved || farmBakedMax > 0))
            evidence.food.bakeObserved = true;
        }

        // Quantified mining task tracking.
        const task = state.task;
        if (
          task &&
          task.plan?.action === "collect" &&
          task.plan.item === "raw_iron"
        ) {
          if (!evidence.mining.taskObserved) {
            evidence.mining.taskObserved = true;
            miningTaskId = task.id;
            miningTarget = task.target ?? task.plan.count ?? 3;
            evidence.mining.targetAdditional = miningTarget ?? 3;
            evidence.mining.targetObserved = task.target ?? null;
            const t = transport();
            const start = {
              raw: t.raw_iron,
              ingot: t.iron_ingot,
              storedRaw: t.stored_raw_iron,
              storedIngot: t.stored_iron_ingot,
              bread: inv.bread ?? 0,
              storedBread: stored.bread ?? 0,
              food: state.food ?? 20,
              time: Date.now(),
            };
            if (!miningStart) miningStart = start;
            foodTripReserve = {
              bread: (inv.bread ?? 0) + (stored.bread ?? 0),
              totalFood: foodNow,
              stored: stored,
              minDuringTrip: foodNow,
            };
            evidence.food.reserveThroughTrip = { ...foodTripReserve };
          } else if (!miningStart) {
            const t = transport();
            miningStart = {
              raw: t.raw_iron,
              ingot: t.iron_ingot,
              storedRaw: t.stored_raw_iron,
              storedIngot: t.stored_iron_ingot,
              bread: inv.bread ?? 0,
              storedBread: stored.bread ?? 0,
              food: state.food ?? 20,
              time: Date.now(),
            };
          }
          const t = transport();
          const equivalent =
            t.raw_iron + t.iron_ingot + t.stored_raw_iron + t.stored_iron_ingot;
          evidence.mining.observedEquivalent = Math.max(
            evidence.mining.observedEquivalent ?? 0,
            equivalent,
          );
          evidence.mining.progress = task.progress;
          evidence.mining.target = task.target ?? miningTarget;
          if (foodTripReserve) {
            foodTripReserve.minDuringTrip = Math.min(
              foodTripReserve.minDuringTrip ?? foodTripReserve.totalFood ?? foodNow,
              foodNow,
            );
            foodTripReserve.end = foodNow;
            evidence.food.reserveThroughTrip = { ...foodTripReserve };
          }
        }
        const miningDone = (state.history ?? []).some(
          (entry) =>
            entry.action === "collect" &&
            /^Verified completion:/.test(entry.result),
        );
        if (miningDone) {
          if (!evidence.mining.receiptObserved) {
            evidence.mining.receiptObserved = true;
            miningReceiptAt = Date.now();
            evidence.mining.endReason = "verified collect receipt";
          }
        }
        if (miningStart && (miningDone || miningReceiptAt)) {
          const t = transport();
          const rawDelta =
            t.raw_iron - miningStart.raw;
          const ingotDelta =
            t.iron_ingot - miningStart.ingot;
          const storedRawDelta =
            t.stored_raw_iron - miningStart.storedRaw;
          const storedIngotDelta =
            t.stored_iron_ingot - miningStart.storedIngot;
          evidence.mining.picked = Math.max(0, rawDelta + storedRawDelta);
          evidence.mining.converted = Math.max(0, ingotDelta + storedIngotDelta);
          evidence.mining.stored = Math.max(
            0,
            t.stored_raw_iron + t.stored_iron_ingot,
          );
          const total = rawDelta + ingotDelta + storedRawDelta + storedIngotDelta;
          evidence.mining.totalEquivalent = Math.max(0, total);
        }

        // A safe checkpoint is one with the runner active, healthy, fed and
        // doing work for a stable same task/work identity.
        const activeIdentity =
          task?.id != null
            ? `task:${task.id}`
            : state.work?.action
              ? `work:${state.work.action}:${state.work.startedAt ?? ""}`
              : state.activity
                ? `activity:${state.activity}`
                : "";
        const chatWorkEligible =
          task?.id != null || state.work?.action === "farm";
        if (
          !evidence.resume.chatMessageSent &&
          evidence.home.claimed &&
          evidence.home.jobDone &&
          state.status === "running" &&
          !state.paused &&
          (state.health ?? 0) >= 14 &&
          (state.food ?? 0) >= 14 &&
          activeIdentity &&
          chatWorkEligible &&
          !String(activeIdentity).includes("idle") &&
          !String(activeIdentity).includes("wait")
        ) {
          evidence.resume.chatMessageSent = true;
          evidence.resume.goal = state.goal ?? "";
          evidence.resume.taskOrWork = activeIdentity;
          chatBaseline = {
            goal: state.goal,
            taskId: task?.id,
            workAction: state.work?.action,
          };
          chatReplyCountBase = (output.match(/CHAT_REPLY/g) ?? []).length;
          chatSentAt = Date.now();
          try {
            chatPlayer = mf.createBot({
              host: "127.0.0.1",
              port,
              version: "26.1",
              username: "LabOwner",
              auth: "offline",
            });
            await new Promise<void>((resolveReady, reject) => {
              const timer = setTimeout(
                () => reject(Error("chat probe spawn timeout")),
                15000,
              );
              chatPlayer!.once("spawn", () => {
                clearTimeout(timer);
                resolveReady();
              });
              chatPlayer!.once("error", (error) => {
                clearTimeout(timer);
                reject(error);
              });
            });
            chatPlayer.chat("LabSurvival how is the homestead going?");
          } catch (error) {
            evidence.resume.chatError = String(error).slice(0, 180);
          }
        }
        if (chatBaseline) {
          const repliesNow = (output.match(/CHAT_REPLY/g) ?? []).length;
          evidence.resume.replies = Math.max(0, repliesNow - chatReplyCountBase);
          if (evidence.resume.replies > 0 && !replyProgressBaseline) {
            replyProgressBaseline = captureReplyBaseline(
              {
                goal: state.goal,
                task: task
                  ? {
                      id: task.id,
                      target: task.target,
                      progress: task.progress,
                      plan: task.plan,
                    }
                  : undefined,
                work: state.work
                  ? {
                      action: state.work.action,
                      startedAt: state.work.startedAt,
                      lastProgressAt: state.work.lastProgressAt,
                      lastResult: state.work.lastResult,
                    }
                  : undefined,
                history: state.history,
                inventory: inv,
                stored,
              },
              "",
            );
          } else if (replyProgressBaseline && evidence.resume.replies > 0) {
            const progress = evaluatePostReplyProgress(replyProgressBaseline, {
              goal: state.goal,
              task: task
                ? {
                    id: task.id,
                    target: task.target,
                    progress: task.progress,
                    plan: task.plan,
                  }
                : undefined,
              work: state.work
                ? {
                    action: state.work.action,
                    startedAt: state.work.startedAt,
                    lastProgressAt: state.work.lastProgressAt,
                    lastResult: state.work.lastResult,
                  }
                : undefined,
              history: state.history,
              inventory: inv,
              stored,
            });
            if (progress.sameIdentity)
              evidence.resume.sameTaskOrWorkAfterChat = true;
            if (progress.sameIdentity && progress.newResult) {
              evidence.resume.progressAfterChat = true;
              evidence.resume.newResultAfterReply = true;
              evidence.resume.milestoneAfter = progress.detail;
            }
          }
          if (
            chatPlayer &&
            chatSentAt &&
            Date.now() - chatSentAt > 12000 &&
            evidence.resume.replies > 0
          ) {
            try {
              chatPlayer.quit();
            } catch {}
            chatPlayer = undefined;
          }
        }

        // Safe-return evidence for the quantified mining task.
        if (state.position && homeBase) {
          const [px, , pz] = state.position;
          evidence.mining.safeReturn =
            Math.hypot(px - homeBase[0], pz - homeBase[2]) <= 24;
        }
        if (
          evidence.mining.receiptObserved &&
          miningStart &&
          !evidence.mining.endReason
        ) {
          evidence.mining.endReason = "verified collect receipt";
        }

        // Goal-specific progress signature for no-progress metrics.
        const signature = JSON.stringify([
          inv,
          stored,
          state.task?.progress,
          state.work?.lastProgressAt,
          state.homesteadWork,
          state.history?.at(-1)?.result,
        ]);
        if (signature !== lastProgressSignature) {
          lastProgressSignature = signature;
          lastProgressAt = Date.now();
          currentNoProgressMs = 0;
        }
        const waiting =
          state.work?.lastResult !== undefined &&
          /waiting/i.test(state.work.lastResult ?? "");
        const sampleDelta = Math.max(0, Date.now() - lastSampleAt);
        if (waiting) {
          evidence.survival.reportedWaitMs += sampleDelta;
        } else if (
          state.status === "running" &&
          Date.now() - lastProgressAt > 60000
        ) {
          const delta = Math.min(sampleDelta, Date.now() - lastProgressAt - 60000);
          if (delta > 0) {
            evidence.survival.noProgressMs += delta;
            currentNoProgressMs += delta;
            evidence.survival.longestNoProgressMs = Math.max(
              evidence.survival.longestNoProgressMs,
              currentNoProgressMs,
            );
          }
        }
        if (
          state.status === "running" &&
          !state.task &&
          !state.work &&
          !waiting &&
          evidence.home.jobDone
        )
          evidence.survival.idleWithoutWorkMs += sampleDelta;
        lastSampleAt = Date.now();
      }
      if (Date.now() - lastMetricAt >= metricsInterval) {
        lastMetricAt = Date.now();
        console.log(
          "NATURAL_METRIC",
          JSON.stringify({
            scenario: "survival",
            elapsedSeconds: Math.round(connectedSeconds()),
            connectedSeconds: Math.floor(connectedMs / 1000),
            sameConnection,
            status: currentState?.status ?? null,
            task: currentState?.task
              ? {
                  id: currentState.task.id,
                  action: currentState.task.plan?.action,
                  item: currentState.task.plan?.item,
                  progress: currentState.task.progress,
                  target: currentState.task.target,
                }
              : null,
            work: currentState?.work?.action ?? null,
            activity: currentState?.activity ?? null,
            health: currentState?.health ?? null,
            food: currentState?.food ?? null,
            inventory: currentState?.inventory ?? {},
            stored: currentState?.stored ?? {},
            home: {
              claimed: parseHome(homeFile)?.claimed === true,
              job: parseHome(homeFile)?.job?.status ?? null,
              progress: parseHome(homeFile)?.job?.progress ?? null,
              respawn: parseHome(homeFile)?.respawn === true,
              bed: !!parseHome(homeFile)?.bed,
            },
            farm: {
              harvested: farmHarvestedMax,
              replanted: farmReplantedMax,
              baked: farmBakedMax,
            },
            mining: {
              taskObserved: evidence.mining.taskObserved,
              receiptObserved: evidence.mining.receiptObserved,
              totalEquivalent: evidence.mining.totalEquivalent,
            },
            chat: {
              sent: evidence.resume.chatMessageSent,
              replies: evidence.resume.replies,
              progress: evidence.resume.progressAfterChat,
            },
          }),
        );
      }
      const home = parseHome(homeFile);
      evidence.home.claimed = home?.claimed === true;
      evidence.home.jobDone = home?.job?.status === "done";
      evidence.home.progress = home?.job?.progress ?? null;
      evidence.home.respawn = home?.respawn === true;
      evidence.home.respawnAck = output.includes("RESPAWN_CONFIRMED");
      evidence.home.bedRecorded = Array.isArray(home?.bed);
      evidence.home.site = home?.site;
      const survey = (() => {
        try {
          return JSON.parse(readFileSync(surveyFile, "utf8")) as {
            chosen?: { base?: number[]; reachable?: boolean };
          };
        } catch {
          return undefined;
        }
      })();
      evidence.home.surveyChosen = survey?.chosen;
      evidence.food.harvested = farmHarvestedMax;
      evidence.food.replanted = farmReplantedMax;
      evidence.food.baked = farmBakedMax;

      const homeReady =
        evidence.home.claimed &&
        evidence.home.jobDone &&
        evidence.home.respawn &&
        evidence.home.respawnAck &&
        evidence.home.bedRecorded &&
        evidence.gameplayConsoleCommands.length === 0;
      const foodResult = foodOutcome({
        ...evidence.food,
        farmBaked: farmBakedMax,
      });
      const miningReady =
        evidence.mining.taskObserved &&
        evidence.mining.receiptObserved &&
        evidence.mining.totalEquivalent >= 3 &&
        evidence.mining.safeReturn;
      const resumeResult = resumeOutcome(evidence.resume);
      evidence.survival.connectedMs = connectedMs;
      evidence.survival.sameConnection = sameConnection;
      evidence.survival.sameRunnerProcess = !earlyExit;
      evidence.survival.healthFinal =
        currentState?.health ?? evidence.survival.healthFinal;
      const windowResult = windowOutcome(evidence.survival, targetSeconds);
      if (
        windowResult.ok &&
        homeReady &&
        foodResult.ok &&
        miningReady &&
        resumeResult.ok
      ) {
        stopReason = "verified-window";
        break;
      }
      await delay(1500);
    }
  } catch (error) {
    pollError = String(error).slice(0, 180);
    stopReason = "poll-error";
  }

  // Gameplay console commands are recorded before the read-only final observer
  // scan; the survival hour itself must not use any subject/world command.
  evidence.gameplayConsoleCommands = [...consoleCommands];
  // Stop the single runner cleanly, then collect independent final world checks.
  if (child.exitCode == null && child.signalCode == null) {
    child.kill("SIGTERM");
    await new Promise<void>((resolveExit) => {
      if (child.exitCode != null || child.signalCode != null) return resolveExit();
      child.once("exit", () => resolveExit());
      setTimeout(resolveExit, 5000);
    });
    if (child.exitCode == null && child.signalCode == null) child.kill("SIGKILL");
  }
  if (chatPlayer) {
    try {
      chatPlayer.quit();
    } catch {}
    await delay(300);
  }
  const connectedSecondsFinal = Math.floor(connectedMs / 1000);
  evidence.survival.connectedMs = Math.round(connectedMs);
  evidence.survival.connectedSeconds = connectedSecondsFinal;
  evidence.survival.sameConnection = sameConnection;
  evidence.survival.sameRunnerProcess = !earlyExit;
  evidence.survival.healthFinal = currentState?.health ?? evidence.survival.healthFinal;
  evidence.survival.foodFinal = currentState?.food ?? evidence.survival.foodFinal;
  evidence.survival.noProgressMs = Math.round(evidence.survival.noProgressMs);
  evidence.survival.longestNoProgressMs = Math.round(
    evidence.survival.longestNoProgressMs,
  );
  evidence.survival.reportedWaitMs = Math.round(evidence.survival.reportedWaitMs);
  evidence.survival.idleWithoutWorkMs = Math.round(
    evidence.survival.idleWithoutWorkMs,
  );
  const finalHome = parseHome(homeFile);
  const savedHome = finalHome;

  // Independent read-only observer scan of the house, access, bed, farm and
  // chest at the end of the window. It only moves itself and never edits.
  let observer: mf.Bot | undefined;
  try {
    const base = point(savedHome?.site?.base);
    const plan = savedHome?.job?.plan;
    const marker = point(savedHome?.site?.marker);
    if (base && plan) {
      observer = mf.createBot({
        host: "127.0.0.1",
        port,
        version: "26.1",
        username: "LabObserver",
        auth: "offline",
      });
      await new Promise<void>((resolveReady, reject) => {
        const timer = setTimeout(
          () => reject(Error("observer spawn timeout")),
          15000,
        );
        observer!.once("spawn", () => {
          clearTimeout(timer);
          resolveReady();
        });
        observer!.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
      });
      await observer.waitForChunksToLoad().catch(() => {});
      command(`gamemode spectator LabObserver`);
      command(
        `tp LabObserver ${base[0] + 0.5} ${base[1] + 8} ${base[2] + 0.5}`,
      );
      await delay(1200);
      await observer.waitForChunksToLoad().catch(() => {});
      const readBlock = (p: Point) => {
        const block = observer?.blockAt(new Vec3(...p));
        if (!block) return undefined;
        return {
          name: block.name,
          state: block.getProperties?.() ?? {},
        };
      };
      let wheatBlocks = 0;
      let matureWheat = 0;
      let farmlandBlocks = 0;
      let chestBread = 0;
      let chestCount = 0;
      if (marker || base) {
        const center = marker ?? base;
        for (let dx = -24; dx <= 24; dx += 2)
          for (let dz = -24; dz <= 24; dz += 2) {
            for (let dy = -4; dy <= 8; dy++) {
              const p: Point = [center[0] + dx, center[1] + dy, center[2] + dz];
              const at = readBlock(p);
              if (!at) continue;
              if (at.name === "farmland") farmlandBlocks++;
              if (at.name === "wheat") {
                wheatBlocks++;
                if (Number(at.state?.age) >= 7) matureWheat++;
              }
              if (at.name === "chest" && chestCount < 8) {
                chestCount++;
                try {
                  const block = observer.blockAt(new Vec3(...p));
                  if (block) {
                    const container = await observer.openContainer(block);
                    try {
                      for (const item of container.containerItems())
                        if (item?.name === "bread")
                          chestBread += Number(item.count ?? 0);
                    } finally {
                      try {
                        container.close();
                      } catch {}
                    }
                    await delay(150);
                  }
                } catch {}
              }
            }
          }
      }
      const savedSurvey = (() => {
        try {
          return JSON.parse(readFileSync(surveyFile, "utf8")) as StrictSurvey;
        } catch {
          return undefined;
        }
      })();
      const geometry = starterGeometry(savedHome as StrictHome);
      const baseline: Record<string, string> = {};
      for (const cell of geometry.scaffoldCells)
        baseline[cell.at.join(",")] = "air";
      const strict = evaluateStrictEvidence({
        home: savedHome as StrictHome,
        survey: savedSurvey,
        read: readBlock,
        baseline,
        dimension: observer.game.dimension,
        respawnAck: readRespawnAck(output),
      });
      const accessRemaining = geometry.scaffoldCells.filter(
        (cell) => readBlock(cell.at)?.name !== "air",
      ).length;
      const missing = geometry.cells
        .filter((cell) => readBlock(cell.at)?.name !== cell.name)
        .map((cell) => {
          const at = readBlock(cell.at);
          return cell.at.join(",") + ":" + (at?.name ?? "unloaded");
        });
      evidence.observer = {
        dimension: observer.game.dimension,
        subjectTeleportUsedByFixture: false,
        observerTeleportUsedForReadOnlyScan: true,
        house: {
          cells: strict.permanent.cells,
          matching: strict.permanent.matching,
          missing: missing.slice(0, 10),
          accessCells: geometry.scaffoldCells.length,
          accessRemaining,
        },
        door: { ok: strict.door.ok, lower: strict.door.lower, upper: strict.door.upper },
        bed: { ok: strict.bed.ok, saved: savedHome?.bed },
        farm: { wheatBlocks, matureWheat, farmlandBlocks },
        chests: { scanned: chestCount, bread: chestBread },
        claimed: savedHome?.claimed === true,
        jobStatus: savedHome?.job?.status,
        respawn: savedHome?.respawn === true,
        scaffoldLedger: savedHome?.job?.scaffold?.length ?? 0,
        strict,
      };
      const accessOk =
        savedHome?.job?.scaffold?.length === 0 &&
        accessRemaining === 0 &&
        strict.scaffold.ok;
      const staticWorldOk =
        strict.survey.ok &&
        strict.claim.ok &&
        strict.permanent.ok &&
        strict.door.ok &&
        strict.bed.ok &&
        strict.scaffold.ok &&
        strict.respawn.flag &&
        strict.respawn.ack &&
        strict.respawn.bedVerified &&
        accessOk;
      evidence.home.claimed = savedHome?.claimed === true;
      evidence.home.jobDone = savedHome?.job?.status === "done";
      evidence.home.respawn = strict.respawn.flag;
      evidence.home.respawnAck = strict.respawn.ack;
      evidence.home.bedRecorded = Array.isArray(savedHome?.bed);
      evidence.home.surveyMatchesSite = strict.survey.ok;
      evidence.home.dimension = savedHome?.dimension;
      evidence.home.observerDimension = observer.game.dimension;
      evidence.home.strict = strict;
      evidence.home.worldVerified = staticWorldOk;
      evidence.home.scaffoldCleanup = accessOk;
      evidence.food.observerFarm = evidence.observer.farm;
      evidence.food.surplus = {
        ...(evidence.food.surplus ?? {}),
        chestBread,
        observerWheat: wheatBlocks,
        observerMatureWheat: matureWheat,
        observerFarmland: farmlandBlocks,
      };
    }
  } catch (error) {
    evidence.observer.error = String(error).slice(0, 180);
  } finally {
    if (observer) {
      try {
        observer.quit();
      } catch {}
      await delay(300);
    }
  }

  // Verify the mining trip's return position from the final sampled position.
  if (currentState?.position && savedHome?.site?.base) {
    const [x, y, z] = currentState.position as number[];
    const [bx, by, bz] = savedHome.site.base as number[];
    evidence.mining.safeReturn =
      Math.hypot(x - bx, z - bz) <= 24 && Math.abs(y - by) <= 12;
    evidence.mining.returnPosition = currentState.position;
  }
  if (
    evidence.mining.receiptObserved &&
    miningStart &&
    evidence.mining.totalEquivalent < 3
  ) {
    evidence.mining.endReason =
      "verified completion receipt without measured three-equivalent delta";
  }

  const homeResult = strictHomeOutcome({
    worldVerified: evidence.home.worldVerified,
    jobDone: evidence.home.jobDone,
    surveyMatchesSite: evidence.home.surveyMatchesSite,
    respawn: evidence.home.respawn,
    respawnAck: evidence.home.respawnAck,
    bedRecorded: evidence.home.bedRecorded,
    strict: evidence.home.strict,
    gameplayConsoleCommands: evidence.gameplayConsoleCommands,
  });
  const homeReady = homeResult.ok;
  const foodResult = foodOutcome({
    ...evidence.food,
    farmBaked: farmBakedMax,
  });
  const foodReady = foodResult.ok;
  const miningReady =
    evidence.mining.taskObserved &&
    evidence.mining.receiptObserved &&
    evidence.mining.totalEquivalent >= 3 &&
    evidence.mining.safeReturn;
  const resumeResult = resumeOutcome(evidence.resume);
  const resumeReady = resumeResult.ok;
  evidence.survival.connectedMs = Math.round(connectedMs);
  evidence.survival.sameRunnerProcess = !earlyExit;
  evidence.survival.sameConnection = sameConnection;
  evidence.survival.healthFinal =
    currentState?.health ?? evidence.survival.healthFinal;
  const windowResult = windowOutcome(evidence.survival, targetSeconds);
  const survivalReady = windowResult.ok;
  const outstanding: string[] = [];
  if (!homeReady)
    outstanding.push("home:" + (homeResult.blockers.join(",") || "unknown"));
  if (!foodReady)
    outstanding.push("food:" + (foodResult.blockers.join(",") || "unknown"));
  if (!miningReady)
    outstanding.push(
      `mining:task=${evidence.mining.taskObserved},receipt=${evidence.mining.receiptObserved},equiv=${evidence.mining.totalEquivalent},return=${evidence.mining.safeReturn}`,
    );
  if (!resumeReady)
    outstanding.push(
      `resume:${resumeResult.blockers.join(",")};sent=${evidence.resume.chatMessageSent},replies=${evidence.resume.replies},same=${evidence.resume.sameTaskOrWorkAfterChat},progress=${evidence.resume.progressAfterChat},newResult=${evidence.resume.newResultAfterReply}`,
    );
  if (!survivalReady)
    outstanding.push(
      `window:${windowResult.blockers.join(",")};connected=${windowResult.connectedSeconds}/${targetSeconds},sameProcess=${evidence.survival.sameRunnerProcess},sameConnection=${evidence.survival.sameConnection},health=${evidence.survival.healthFinal}`,
    );
  if (pollError) outstanding.push("poll-error:" + pollError);
  if (stopReason !== "verified-window" && stopReason !== "deadline")
    outstanding.push("stop:" + stopReason);

  console.log(
    "NATURAL_RESULT",
    JSON.stringify({
      scenario: "survival",
      seed,
      version: "26.1",
      provider: "module fixture",
      budgetSeconds,
      targetSeconds,
      connectedSeconds: windowResult.connectedSeconds,
      sameRunnerProcess: evidence.survival.sameRunnerProcess,
      stopReason,
      outstanding,
      ...evidence,
      outputTail: output.slice(-800),
    }),
  );
  if (
    outstanding.length ||
    !homeReady ||
    !foodReady ||
    !miningReady ||
    !resumeReady ||
    !survivalReady
  )
    throw Error(
      `natural survival incomplete; outstanding: ${outstanding.join(", ")}`,
    );
  console.log("NATURAL_SURVIVAL_OK");
}
