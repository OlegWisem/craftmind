// Separate fresh normal-difficulty restart scenario for the ordinary profile
// runner. Stops at a durable building checkpoint, waits for the old process
// and control files to close, restarts the same profile in the same world,
// and verifies goal/site/placement preservation plus new verified progress.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import mf from "mineflayer";
import { Vec3 } from "vec3";
import { sendLive } from "../src/live-control.ts";
import {
  starterGeometry,
  type ObservedBlock,
  type StrictHome,
} from "./natural-strict.ts";

type RestartHome = StrictHome & {
  dimension?: string;
  claimed?: boolean;
  job?: {
    status?: string;
    progress?: string;
    base?: number[];
    plan?: Record<string, unknown>;
    scaffold?: unknown[];
  };
};

type LiveState = {
  connected?: boolean;
  status?: string;
  goal?: string;
  task?: unknown;
  work?: unknown;
  position?: number[];
  health?: number;
  food?: number;
  history?: { action: string; result: string }[];
};

function parseHome(file: string): RestartHome | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as RestartHome;
  } catch {
    return undefined;
  }
}

export async function runNaturalRestart(
  directory = process.argv[2],
): Promise<void> {
  assert.match(directory, /^\/tmp\/natural-lab\.[a-zA-Z0-9]+$/);
  const dir = resolve(directory);
  process.chdir(dir);
  const properties = readFileSync("server.properties", "utf8");
  const port = Number(properties.match(/^server-port=(\d+)$/m)?.[1]);
  const seed = Number(properties.match(/^level-seed=([-0-9]+)$/m)?.[1] ?? 0);
  assert.ok(port > 0, "restart lab needs a loopback server port");
  assert.match(
    properties,
    /^difficulty=normal$/m,
    "restart world must use normal difficulty",
  );
  assert.match(
    properties,
    /^level-type=minecraft\\:normal$/m,
    "restart world must use normal generation",
  );
  const budgetSeconds = Math.max(
    120,
    Number(process.env.NATURAL_TIMEOUT ?? 1800) || 1800,
  );
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const entry = process.env.CRAFTMIND_ENTRY
    ? resolve(process.env.CRAFTMIND_ENTRY)
    : resolve(projectRoot, "src/main.ts");
  const consoleFile = resolve(dir, "console");
  const fixtureCommands: string[] = [];
  const command = (...lines: string[]) => {
    fixtureCommands.push(...lines);
    writeFileSync(consoleFile, lines.join("\n") + "\n");
  };

  const stateDir = resolve(dir, "state", "restart");
  const profileDir = resolve(dir, "profiles");
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  const provider = resolve(dir, "restart-provider.mjs");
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
    const action = ["timber", "farm", "store", "explore", "wait"].find((name) =>
      available.includes(name)) ?? "wait";
    return { message: JSON.stringify({
      action,
      reason: "continue useful survival work while recovering",
      proposal: "",
      message: "resume from current observations",
      waitSeconds: 15,
    }) };
  }
  if (prompt.includes("Choose one safe next action"))
    return { message: JSON.stringify({
      action: "farm",
      reason: "advance useful work",
      proposal: "",
      message: "keep the homestead productive",
    }) };
  if (prompt.includes("Observations: "))
    return { message: JSON.stringify({
      kind: "workshop",
      action: "auto",
      reason: "Continue natural-world homestead survival",
    }) };
  if (prompt.includes("Choose the permanent house"))
    return { message: JSON.stringify({ number: 0, reason: "natural restart" }) };
  return { message: JSON.stringify({ reply: "ok" }) };
};
`,
  );
  writeFileSync(
    resolve(profileDir, "restart.json"),
    JSON.stringify(
      {
        server: {
          host: "127.0.0.1",
          port,
          version: "26.1",
          auth: "offline",
          adapter: "vanilla",
        },
        username: "LabRestart",
        persona: "Concise friendly survival player.",
        goal:
          "Survey the natural world, establish a compact survival homestead and build a starter cabin from local resources",
        priorities: [
          "Keep food and health safe",
          "Build a compact cabin from local materials",
        ],
        mode: "homestead",
        chat: false,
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
  let child: ChildProcess | undefined;
  let exited = false;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;
  const startRunner = () => {
    exited = false;
    exitCode = null;
    exitSignal = null;
    const proc = spawn(process.execPath, [entry, "run", "restart"], {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
    });
    child = proc;
    proc.once("exit", (code, signal) => {
      if (child !== proc) return;
      exited = true;
      exitCode = code;
      exitSignal = signal;
    });
    for (const stream of [proc.stdout, proc.stderr])
      stream?.setEncoding("utf8").on("data", (chunk: string) => {
        output += chunk;
        appendFileSync(outputLog, chunk);
      });
    return proc;
  };
  const stopRunner = async () => {
    const proc = child;
    if (!proc) return;
    if (proc.exitCode == null && proc.signalCode == null) {
      const ended = new Promise<void>((done) =>
        proc.once("exit", () => done()),
      );
      proc.kill("SIGTERM");
      await Promise.race([ended, delay(8000)]);
      if (proc.exitCode == null && proc.signalCode == null) {
        proc.kill("SIGKILL");
        await delay(300);
      }
    }
    const pidFile = resolve(stateDir, "runner.pid");
    for (let i = 0; i < 100 && existsSync(pidFile); i++) await delay(100);
    assert.ok(!existsSync(pidFile), "old runner pid/control marker stayed open");
  };

  const startedAt = Date.now();
  const deadline = startedAt + budgetSeconds * 1000;
  const checkpointDeadline = Math.max(
    startedAt + 180000,
    deadline - 360000,
  );
  const homeFile = resolve(stateDir, "home.json");
  const control = resolve(stateDir, "control");
  const live = async (): Promise<LiveState> => {
    const reply = await sendLive(control, "__state", 5000);
    assert.ok(reply.ok, reply.error);
    return reply.state as LiveState;
  };
  const waitUntil = async <T>(
    check: () => T | undefined | false | Promise<T | undefined | false>,
    label: string,
    ms: number,
    failWhenExited = false,
  ): Promise<T> => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const value = await check();
      if (value) return value;
      if (failWhenExited && exited)
        throw Error(
          `runner exited while waiting for ${label} (code ${exitCode}, signal ${exitSignal}): ${output.slice(-1200)}`,
        );
      await delay(250);
    }
    throw Error("Timed out waiting for " + label + ": " + output.slice(-1200));
  };

  let observer: mf.Bot | undefined;
  let observerReady = false;
  const observerUsername = "LabRestartObs";
  async function ensureObserver() {
    if (observerReady) return observer!;
    const bot = mf.createBot({
      host: "127.0.0.1",
      port,
      version: "26.1",
      username: observerUsername,
      auth: "offline",
    });
    observer = bot;
    await new Promise<void>((resolveReady, reject) => {
      const timer = setTimeout(
        () => reject(Error("restart observer spawn timeout")),
        20000,
      );
      bot.once("spawn", () => {
        clearTimeout(timer);
        resolveReady();
      });
      bot.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    await bot.waitForChunksToLoad().catch(() => {});
    command(`gamemode spectator ${observerUsername}`);
    observerReady = true;
    await delay(300);
    return bot;
  }
  const readBlock = (point: number[]): ObservedBlock | undefined => {
    if (!observer || !observerReady) return undefined;
    const block = observer.blockAt(
      new Vec3(point[0], point[1], point[2]),
      false,
    );
    if (!block || typeof block.name !== "string") return undefined;
    const state =
      typeof block.getProperties === "function"
        ? (block.getProperties() as Record<string, unknown>)
        : {};
    return { name: block.name, state };
  };
  async function scanPlacements(home: RestartHome) {
    const bot = await ensureObserver();
    const geometry = starterGeometry(home);
    if (!geometry.ok || !geometry.base)
      return {
        ok: false,
        blockers: geometry.blockers,
        cells: geometry.cells.length,
        matching: 0,
        matchedKeys: [] as string[],
      };
    const base = geometry.base;
    command(
      `tp ${observerUsername} ${base[0] + 0.5} ${base[1] + 8} ${base[2] + 0.5}`,
    );
    await delay(900);
    await bot.waitForChunksToLoad().catch(() => {});
    await delay(250);
    const matchedKeys: string[] = [];
    let unloaded = 0;
    for (const cell of geometry.cells) {
      const at = readBlock(cell.at);
      if (!at) {
        unloaded++;
        continue;
      }
      if (at.name === cell.name) matchedKeys.push(cell.at.join(","));
    }
    return {
      ok: unloaded === 0,
      blockers: unloaded ? ["unloaded-cells:" + unloaded] : [],
      cells: geometry.cells.length,
      matching: matchedKeys.length,
      matchedKeys,
      base,
    };
  }

  let restart: Record<string, unknown> | undefined;
  let stopReason = "deadline";
  let outstanding: string[] = [];
  let pollError = "";
  let preserved = false;
  let newProgress = false;
  try {
    startRunner();
    await waitUntil(
      () => output.includes("READY "),
      "first runner ready",
      120000,
      true,
    );
    const checkpoint = await waitUntil(async () => {
      const home = parseHome(homeFile);
      const progress = Number((home?.job?.progress ?? "0").split("/")[0]);
      if (
        home?.claimed === true &&
        home.job?.status === "running" &&
        progress > 0 &&
        Array.isArray(home.job.scaffold) &&
        home.job.scaffold.length > 0 &&
        home.site?.base &&
        home.job?.plan
      ) {
        const state = await live().catch(() => undefined);
        if (state?.connected === true)
          return { home, progress, state };
      }
      return undefined;
    }, "durable building checkpoint with scaffold ledger", Math.max(
      1000,
      checkpointDeadline - Date.now(),
    ), true);
    const beforeHome = checkpoint.home;
    const beforeProgress = checkpoint.progress;
    const beforeState = checkpoint.state;
    const beforeGoal = beforeState.goal;
    const beforeSite = JSON.stringify({
      base: beforeHome.site?.base,
      marker: beforeHome.site?.marker,
      wood: beforeHome.site?.wood,
    });
    const beforePlan = JSON.stringify(beforeHome.job?.plan);
    const beforeLedger = JSON.stringify(beforeHome.job?.scaffold ?? []);
    const beforeScan = await scanPlacements(beforeHome);
    assert.ok(beforeScan.ok, "pre-restart placement scan incomplete: " + beforeScan.blockers?.join(","));
    assert.ok(
      beforeScan.matching > 0,
      "checkpoint must preserve at least one verified permanent placement",
    );
    const remainingBefore = beforeScan.cells - beforeProgress;
    console.log(
      "NATURAL_RESTART_CHECKPOINT",
      JSON.stringify({
        kind: "building",
        progress: beforeProgress,
        total: beforeScan.cells,
        remaining: remainingBefore,
        scaffold: JSON.parse(beforeLedger).length,
        verifiedPlacements: beforeScan.matching,
        base: beforeHome.site?.base,
      }),
    );

    const oldPid = child?.pid;
    await stopRunner();
    assert.ok(exited, "old runner process did not close before restart");
    const outputOffset = output.length;
    startRunner();
    const newPid = child?.pid;
    await waitUntil(
      () => output.slice(outputOffset).includes("READY "),
      "restarted runner ready",
      120000,
      true,
    );
    const afterState = await waitUntil(async () => {
      const state = await live().catch(() => undefined);
      return state?.connected === true && state;
    }, "restarted runner control ready", 30000);
    const afterHome = parseHome(homeFile)!;
    const sameGoal = afterState.goal === beforeGoal;
    const afterSite = JSON.stringify({
      base: afterHome.site?.base,
      marker: afterHome.site?.marker,
      wood: afterHome.site?.wood,
    });
    const sameSite = afterSite === beforeSite;
    const samePlan = JSON.stringify(afterHome.job?.plan) === beforePlan;
    const scaffoldAfter = JSON.stringify(afterHome.job?.scaffold ?? []);
    const sameCheckpoint =
      afterHome.claimed === true &&
      Array.isArray(afterHome.job?.scaffold) &&
      JSON.parse(scaffoldAfter).length > 0;
    const afterScan = await scanPlacements(afterHome);
    assert.ok(afterScan.ok, "post-restart placement scan incomplete: " + afterScan.blockers?.join(","));
    const preservedBefore = new Set(beforeScan.matchedKeys);
    const afterKeys = new Set(afterScan.matchedKeys);
    const lost = [...preservedBefore].filter((key) => !afterKeys.has(key));
    preserved = lost.length === 0 && afterScan.matching >= beforeScan.matching;
    console.log(
      "NATURAL_RESTART_PRESERVED",
      JSON.stringify({
        oldPid,
        newPid,
        sameGoal,
        sameSite,
        samePlan,
        sameCheckpoint,
        scaffoldBefore: JSON.parse(beforeLedger).length,
        scaffoldAfter: JSON.parse(scaffoldAfter).length,
        verifiedPlacementsBefore: beforeScan.matching,
        verifiedPlacementsAfter: afterScan.matching,
        lostPlacements: lost.slice(0, 8),
        preserved,
      }),
    );
    assert.equal(sameGoal, true, "mission goal changed across restart");
    assert.equal(sameSite, true, "saved site changed across restart");
    assert.equal(samePlan, true, "saved building plan changed across restart");
    assert.equal(sameCheckpoint, true, "resumed runner lost its scaffold checkpoint ledger");
    assert.equal(preserved, true, "verified placements were lost across restart");

    const receipt = await waitUntil(async () => {
      const home = parseHome(homeFile);
      const progress = Number((home?.job?.progress ?? "0").split("/")[0]);
      if (!(progress > beforeProgress)) return undefined;
      const newOutput = output.slice(outputOffset);
      const progressLines = [...newOutput.matchAll(/^HOME_PROGRESS (\d+)\/(\d+)/gm)];
      const line = progressLines
        .map((match) => ({
          placed: Number(match[1]),
          total: Number(match[2]),
          text: match[0],
        }))
        .find((entry) => entry.placed > beforeProgress);
      if (!line) return undefined;
      const scan = await scanPlacements(home!);
      if (!scan.ok || scan.matching <= beforeScan.matching) return undefined;
      const remainingAfter = scan.cells - line.placed;
      return {
        progress: line.placed,
        total: line.total,
        remaining: remainingAfter,
        verifiedPlacements: scan.matching,
        receipt: line.text,
      };
    }, "new verified building progress after reconnect", Math.max(
      30000,
      deadline - Date.now(),
    ), true);
    const finalHome = parseHome(homeFile)!;
    newProgress = receipt.progress > beforeProgress &&
      receipt.verifiedPlacements > beforeScan.matching;
    stopReason = "restart-verified";
    restart = {
      checkpoint: "building",
      oldPid,
      newPid,
      goal: beforeGoal,
      sameGoal,
      sameSite,
      samePlan,
      sameCheckpoint: sameCheckpoint,
      scaffoldBefore: JSON.parse(beforeLedger).length,
      scaffoldAfter: JSON.parse(scaffoldAfter).length,
      site: {
        base: beforeHome.site?.base,
        marker: beforeHome.site?.marker,
        wood: beforeHome.site?.wood,
      },
      plan: beforeHome.job?.plan,
      progressBefore: beforeProgress,
      progressAfter: receipt.progress,
      totalCells: beforeScan.cells,
      remainingBefore,
      remainingAfter: receipt.remaining,
      verifiedPlacementsBefore: beforeScan.matching,
      verifiedPlacementsAfter: receipt.verifiedPlacements,
      lostPlacements: lost,
      preserved,
      newProgress,
      receipt: receipt.receipt,
      resumed: newProgress,
      verifiedPlacements: receipt.verifiedPlacements,
      remaining: receipt.remaining,
      food: {
        before: beforeState.food,
        after: afterState.food,
        final: finalHome ? (await live().catch(() => undefined))?.food : undefined,
      },
      runnerConnectedFinal: (await live().catch(() => undefined))?.connected === true,
    };
    console.log(
      "NATURAL_RESTART_RESUMED",
      JSON.stringify({
        sameGoal,
        sameSite,
        samePlan,
        sameCheckpoint,
        preserved,
        progressBefore: beforeProgress,
        progressAfter: receipt.progress,
        totalCells: beforeScan.cells,
        remainingBefore,
        remainingAfter: receipt.remaining,
        verifiedPlacementsBefore: beforeScan.matching,
        verifiedPlacementsAfter: receipt.verifiedPlacements,
        receipt: receipt.receipt,
        newProgress,
      }),
    );
  } catch (error) {
    pollError = error instanceof Error ? error.message : String(error);
    stopReason = "error";
    outstanding = [pollError.slice(0, 240)];
  } finally {
    await stopRunner().catch(() => {});
    if (observer) {
      try {
        observer.quit();
      } catch {}
      await delay(300);
    }
  }

  const finalHome = parseHome(homeFile);
  console.log(
    "NATURAL_RESULT",
    JSON.stringify({
      scenario: "restart",
      seed,
      version: "26.1",
      difficulty: "normal",
      provider: "module fixture",
      budgetSeconds,
      elapsedSeconds: Math.round((Date.now() - startedAt) / 1000),
      stopReason,
      outstanding,
      goal: restart?.goal,
      site: restart?.site ?? {
        base: finalHome?.site?.base,
        marker: finalHome?.site?.marker,
        wood: finalHome?.site?.wood,
      },
      restart,
      fixtureCommands,
      outputTail: output.slice(-800),
    }),
  );
  if (pollError || stopReason !== "restart-verified" || !newProgress || !preserved)
    throw Error(
      `natural restart incomplete (${stopReason}); outstanding: ${outstanding.join(", ")}`,
    );
  assert.ok(restart?.sameGoal && restart?.sameSite && restart?.samePlan);
  assert.ok((restart?.progressAfter as number) > (restart?.progressBefore as number));
  assert.ok(
    (restart?.verifiedPlacementsAfter as number) >
      (restart?.verifiedPlacementsBefore as number),
  );
  console.log("NATURAL_RESTART_OK");
}
