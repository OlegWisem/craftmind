// Bounded natural-generation smoke through the ordinary profile runner.
// Run only through lab/natural-check so the server stays private and isolated.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import mf from "mineflayer";
import { Vec3 } from "vec3";
import {
  naturalDecision,
  type NaturalDecision,
  type NaturalPoll,
} from "./natural-check.ts";
import {
  evaluateStrictEvidence,
  starterGeometry,
  type ObservedBlock,
  type RespawnProbe,
  type ScaffoldBaseline,
  type StrictEvidence,
  type StrictHome,
  type StrictSurvey,
  type StrictRead,
} from "./natural-strict.ts";
import type { Point } from "../src/world.ts";

const dir = process.argv[2];
const entry = resolve(process.env.CRAFTMIND_ENTRY ?? "src/main.ts");
assert.match(dir, /^\/tmp\/natural-lab\.[a-zA-Z0-9]+$/);
process.chdir(dir);
if (process.env.NATURAL_SCENARIO === "survival") {
  const { runNaturalSurvival } = await import("./natural-survival.ts");
  await runNaturalSurvival(dir);
  process.exit(0);
}
if (process.env.NATURAL_SCENARIO === "restart") {
  const { runNaturalRestart } = await import("./natural-restart.ts");
  await runNaturalRestart(dir);
  process.exit(0);
}
const properties = readFileSync("server.properties", "utf8");
const port = Number(properties.match(/^server-port=(\d+)$/m)![1]);
const budgetMs = Number(process.env.NATURAL_TIMEOUT ?? 300) * 1000;
const targetProgress = Math.max(
  1,
  Math.min(2000, Number(process.env.NATURAL_TARGET_PROGRESS ?? 1) || 1),
);
const requireComplete = process.env.NATURAL_REQUIRE_COMPLETE === "1";
const metricsInterval = Math.max(
  5,
  Number(process.env.NATURAL_METRICS_INTERVAL ?? 30) || 30,
) * 1000;
const command = (...lines: string[]) =>
  writeFileSync("console", lines.join("\n") + "\n");

const state = resolve(dir, "state", "natural");
const profileDir = resolve(dir, "profiles");
mkdirSync(state, { recursive: true, mode: 0o700 });
mkdirSync(profileDir, { recursive: true, mode: 0o700 });
const provider = resolve(dir, "natural-provider.mjs");
writeFileSync(
  provider,
  `const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
export default async ({ prompt, signal }) => {
  await wait(120);
  if (signal?.aborted) throw signal.reason;
  if (prompt.includes("Choose an available recovery action"))
    return { message: JSON.stringify({ action: "wait", reason: "natural smoke", proposal: "", message: "wait", waitSeconds: 15 }) };
  if (prompt.includes("Choose one safe next action"))
    return { message: JSON.stringify({ action: "wait", reason: "natural smoke", proposal: "", message: "wait" }) };
  if (prompt.includes("Observations: "))
    return { message: JSON.stringify({ kind: "workshop", action: "auto", reason: "Continue natural-world survival" }) };
  if (prompt.includes("Choose the permanent house"))
    return { message: JSON.stringify({ number: 0, reason: "natural smoke" }) };
  return { message: JSON.stringify({ reply: "ok" }) };
};
`,
);
writeFileSync(
  resolve(profileDir, "natural.json"),
  JSON.stringify(
    {
      server: {
        host: "127.0.0.1",
        port,
        version: "26.1",
        auth: "offline",
        adapter: "vanilla",
      },
      username: "LabNatural",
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
command(
  "difficulty peaceful",
  "gamerule minecraft:advance_time false",
  "gamerule minecraft:respawn_radius 0",
  "time set noon",
);
await delay(1000);

// Pick a nearby natural ground spawn before the real runner joins. The
// vanilla spawn algorithm can choose a treetop; this keeps the smoke focused
// on surviving from natural terrain while still starting on untouched ground.
let naturalSpawn: Vec3 | undefined;
{
  const scout = mf.createBot({
    host: "127.0.0.1",
    port,
    version: "26.1",
    username: "LabScout",
    auth: "offline",
  });
  try {
    await new Promise<void>((ok, fail) => {
      scout.once("spawn", ok);
      scout.once("error", fail);
    });
    await scout.waitForChunksToLoad();
    const origin = scout.entity.position.floored();
    const natural = /^(grass_block|dirt|coarse_dirt|podzol|rooted_dirt|mycelium|stone|andesite|diorite|granite|sand|red_sand|gravel|moss_block)$/;
    const clear = (p: Vec3) => {
      const name = scout.blockAt(p);
      return !!name && /^(air|cave_air|short_grass|tall_grass|fern|leaf_litter)$/.test(name.name);
    };
    type Candidate = { feet: Vec3; valid: number; logs: number; score: number };
    const countNearbyLogs = (feet: Vec3) => {
      let logs = 0;
      for (let dx = -24; dx <= 24; dx += 2)
        for (let dz = -24; dz <= 24; dz += 2) {
          if (dx * dx + dz * dz > 24 * 24) continue;
          for (let dy = -6; dy <= 10; dy++) {
            const b = scout.blockAt(feet.offset(dx, dy, dz));
            if (b && /_(log|wood)$/.test(b.name)) {
              logs++;
              break;
            }
          }
        }
      return logs;
    };
    const scanProbe = (cx: number, cz: number): Candidate | undefined => {
      const candidates: Array<{ feet: Vec3; valid: number }> = [];
      for (let dx = -12; dx <= 12; dx++)
        for (let dz = -12; dz <= 12; dz++) {
          for (let y = 140; y >= 40; y--) {
            const at = new Vec3(cx + dx, y, cz + dz);
            const ground = scout.blockAt(at);
            if (!ground || !natural.test(ground.name)) continue;
            const feet = at.offset(0, 1, 0);
            if (!clear(feet) || !clear(feet.offset(0, 1, 0))) continue;
            // Score a 5x7 starter-cabin footprint around this natural column.
            let valid = 0;
            for (let fx = -3; fx <= 3; fx++)
              for (let fz = -4; fz <= 4; fz++) {
                const floor = scout.blockAt(new Vec3(at.x + fx, at.y, at.z + fz));
                if (!floor || !natural.test(floor.name)) continue;
                if (
                  clear(new Vec3(at.x + fx, feet.y, at.z + fz)) &&
                  clear(new Vec3(at.x + fx, feet.y + 1, at.z + fz))
                )
                  valid++;
              }
            if (valid >= 24) candidates.push({ feet, valid });
            break;
          }
        }
      candidates.sort((a, b) => b.valid - a.valid);
      let best: Candidate | undefined;
      for (const candidate of candidates.slice(0, 12)) {
        const logs = countNearbyLogs(candidate.feet);
        if (logs <= 0) continue;
        const score = candidate.valid * 3 + Math.min(logs, 12) * 4;
        if (!best || score > best.score)
          best = { ...candidate, logs, score };
      }
      return best;
    };
    const offsets: Array<[number, number]> = [
      [0, 0],
      [64, 0],
      [-64, 0],
      [0, 64],
      [0, -64],
      [128, 0],
      [-128, 0],
      [0, 128],
      [0, -128],
      [64, 64],
      [-64, 64],
      [64, -64],
      [-64, -64],
      [192, 0],
      [-192, 0],
      [0, 192],
      [0, -192],
    ];
    let best: Candidate | undefined;
    for (const [ox, oz] of offsets) {
      if (ox !== 0 || oz !== 0) {
        command(`tp LabScout ${origin.x + ox} 160 ${origin.z + oz}`);
        await delay(850);
        await scout.waitForChunksToLoad().catch(() => {});
      }
      const candidate = scanProbe(origin.x + ox, origin.z + oz);
      console.log(
        "NATURAL_PROBE",
        JSON.stringify({
          offset: [ox, oz],
          valid: candidate?.valid ?? 0,
          logs: candidate?.logs ?? 0,
          feet: candidate?.feet.toArray() ?? null,
        }),
      );
      if (candidate && (!best || candidate.score > best.score)) best = candidate;
      if (best && best.valid >= 28 && best.logs >= 2) break;
    }
    if (!best) {
      // Last-resort open landing near the probe origin (same natural world).
      const base = scout.entity.position.floored();
      for (let dx = -28; dx <= 28 && !best; dx++)
        for (let dz = -28; dz <= 28 && !best; dz++)
          for (let y = origin.y + 8; y >= origin.y - 48; y--) {
            const at = new Vec3(origin.x + dx, y, origin.z + dz);
            const ground = scout.blockAt(at);
            if (!ground || !natural.test(ground.name)) continue;
            const feet = at.offset(0, 1, 0);
            if (!clear(feet) || !clear(feet.offset(0, 1, 0))) continue;
            if (
              !clear(feet.offset(1, 0, 0)) ||
              !clear(feet.offset(-1, 0, 0)) ||
              !clear(feet.offset(0, 0, 1)) ||
              !clear(feet.offset(0, 0, -1))
            )
              continue;
            best = { feet, valid: 1, logs: 0, score: 1 };
            break;
          }
      void base;
    }
    if (best) {
      naturalSpawn = best.feet;
      command(`setworldspawn ${best.feet.x} ${best.feet.y} ${best.feet.z}`);
      console.log(
        "NATURAL_SPAWN",
        JSON.stringify(best.feet.toArray()),
        JSON.stringify({ valid: best.valid, logs: best.logs }),
      );
      await delay(500);
    }
  } finally {
    const ended = new Promise<void>((resolve) => {
      scout.once("end", () => resolve());
      setTimeout(resolve, 2000);
    });
    scout.quit();
    await ended;
    await delay(200);
  }
}

let output = "";
const runnerLog = resolve(dir, "runner.log");
let child = null as unknown as ChildProcess;
let exited = false;
let exitCode: number | null = null;
let exitSignal: NodeJS.Signals | null = null;
let teleported = false;
function startRunner() {
  exited = false;
  exitCode = null;
  exitSignal = null;
  const proc = spawn(process.execPath, [entry, "run", "natural"], {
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
    stream?.on("data", (chunk) => {
      const text = String(chunk);
      output += text;
      writeFileSync(runnerLog, output);
      if (!teleported && naturalSpawn && output.includes("READY ")) {
        teleported = true;
        command(
          `tp LabNatural ${naturalSpawn.x + 0.5} ${naturalSpawn.y} ${naturalSpawn.z + 0.5}`,
        );
      }
    });
}
startRunner();

const subjectUsername = "LabNatural";
const observerUsername = "LabObserver";
let observer: mf.Bot | undefined;
let observerReady = false;
let observerClosed = false;
let observerError = "";
let observerStart: Promise<void> | undefined;
if (requireComplete) {
  observerStart = (async () => {
    const bot = mf.createBot({
      host: "127.0.0.1",
      port,
      version: "26.1",
      username: observerUsername,
      auth: "offline",
    });
    observer = bot;
    bot.on("error", (error) => {
      observerError = String(error);
      console.log("OBSERVER_ERROR", String(error).slice(0, 200));
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("observer spawn timeout")),
        30000,
      );
      const ok = () => {
        clearTimeout(timer);
        resolve();
      };
      bot.once("spawn", ok);
      bot.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    await bot.waitForChunksToLoad().catch(() => {});
    command(`gamemode spectator ${observerUsername}`);
    await delay(250);
    observerReady = true;
  })().catch((error) => {
    observerError = String(error);
    console.log("OBSERVER_START_FAILED", String(error).slice(0, 200));
  });
}

function observeBlock(p: Point): ObservedBlock | undefined {
  if (!observer || !observerReady || observerClosed) return undefined;
  try {
    const block = observer.blockAt(new Vec3(p[0], p[1], p[2]));
    if (!block || typeof block.name !== "string") return undefined;
    const props =
      typeof block.getProperties === "function"
        ? (block.getProperties() as Record<string, unknown>)
        : {};
    return { name: block.name, state: props };
  } catch {
    return undefined;
  }
}

async function stopObserver() {
  if (!observer || observerClosed) return;
  observerClosed = true;
  try {
    observer.quit();
  } catch {}
  await delay(500);
}

async function settleObserver(ms = 900) {
  await delay(ms);
  if (observer)
    await Promise.race([
      observer.waitForChunksToLoad().catch(() => {}),
      delay(2000),
    ]);
  await delay(150);
}

const naturalGroundName =
  /^(grass_block|dirt|coarse_dirt|podzol|rooted_dirt|mycelium|stone|andesite|diorite|granite|sand|red_sand|gravel|moss_block)$/;

async function findSeparatedWorldSpawn(bed: Point) {
  if (!observer) return undefined;
  const minY = (observer.game as { minY?: number }).minY ?? -64;
  const height = (observer.game as { height?: number }).height ?? 384;
  const top = minY + height - 1;
  const offsets: [number, number][] = [
    [96, 0],
    [-96, 0],
    [0, 96],
    [0, -96],
    [128, 0],
    [-128, 0],
    [0, 128],
    [0, -128],
    [96, 96],
    [-96, 96],
    [96, -96],
    [-96, -96],
  ];
  for (const [dx, dz] of offsets) {
    if (Math.hypot(dx, dz) < 64) continue;
    const cx = bed[0] + dx;
    const cz = bed[2] + dz;
    command(
      `tp ${observerUsername} ${cx + 0.5} ${Math.min(top - 2, bed[1] + 40)} ${cz + 0.5}`,
    );
    await settleObserver(900);
    let found: Point | undefined;
    for (const [ox, oz] of [
      [0, 0],
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [2, 0],
      [-2, 0],
      [0, 2],
      [0, -2],
      [4, 0],
      [-4, 0],
      [0, 4],
      [0, -4],
    ]) {
      const x = cx + ox;
      const z = cz + oz;
      for (
        let y = Math.min(top - 2, bed[1] + 80);
        y >= Math.max(minY + 1, bed[1] - 64);
        y--
      ) {
        const ground = observeBlock([x, y, z]);
        if (!ground) break;
        if (!naturalGroundName.test(ground.name)) continue;
        const feet = observeBlock([x, y + 1, z]);
        const head = observeBlock([x, y + 2, z]);
        if (feet?.name === "air" && head?.name === "air") {
          found = [x, y + 1, z];
          break;
        }
      }
      if (found) break;
    }
    if (!found) continue;
    const distance = Math.hypot(found[0] - bed[0], found[2] - bed[2]);
    if (distance < 64) continue;
    command(`setworldspawn ${found[0]} ${found[1]} ${found[2]}`);
    await delay(300);
    const ground = observeBlock([found[0], found[1] - 1, found[2]]);
    const feet = observeBlock(found);
    const head = observeBlock([found[0], found[1] + 1, found[2]]);
    if (
      ground &&
      naturalGroundName.test(ground.name) &&
      feet?.name === "air" &&
      head?.name === "air"
    )
      return { point: found, distance };
  }
  return undefined;
}

async function runRespawnProbe(
  bed: Point,
  dimensionBefore: string,
): Promise<RespawnProbe> {
  const result: RespawnProbe = {
    performed: true,
    ok: false,
    dimensionBefore,
    bed,
  };
  const blockers: string[] = [];
  let onMessage: ((text: string) => void) | undefined;
  try {
    if (!observer) {
      result.blockers = ["respawn-observer-missing"];
      return result;
    }
    const safeSpawn = await findSeparatedWorldSpawn(bed);
    if (!safeSpawn) {
      result.blockers = ["respawn-safe-spawn-missing"];
      return result;
    }
    result.worldSpawn = safeSpawn.point;
    result.worldSpawnDistanceToBed = safeSpawn.distance;

    command(
      `tp ${observerUsername} ${bed[0] + 0.5} ${bed[1] + 3} ${bed[2] + 0.5}`,
    );
    await settleObserver(900);
    const subjectEntity = () => {
      const direct = observer?.players?.[subjectUsername]?.entity;
      if (direct?.isValid) return direct;
      return Object.values(observer?.entities ?? {}).find(
        (entity: any) =>
          entity?.isValid &&
          entity.type === "player" &&
          entity.username === subjectUsername,
      );
    };
    // Wait for the subject entity to be visible before killing it.
    for (let i = 0; i < 30 && !subjectEntity(); i++) await delay(100);
    const beforeId = subjectEntity()?.id;

    const logFile = resolve(dir, "test.log");
    let logBefore = "";
    try {
      logBefore = readFileSync(logFile, "utf8");
    } catch {}
    let deathMessage = "";
    onMessage = (text: string) => {
      if (
        text.includes(subjectUsername) &&
        /(?:killed|died|slain|shot|fell|out of the world|умер|погиб|убит|упал)/i.test(text)
      )
        deathMessage = text;
    };
    observer.on("messagestr", onMessage);
    command(`kill ${subjectUsername}`);
    let deathSeen = false;
    const deathDeadline = Date.now() + 8000;
    while (Date.now() < deathDeadline) {
      if (deathMessage) {
        deathSeen = true;
        break;
      }
      try {
        const now = readFileSync(logFile, "utf8");
        const added = now.startsWith(logBefore)
          ? now.slice(logBefore.length)
          : now;
        if (
          added.includes(subjectUsername) &&
          /(?:killed|died|slain|shot|fell|out of the world|умер|погиб|убит|упал)/i.test(added)
        ) {
          deathSeen = true;
          break;
        }
      } catch {}
      await delay(100);
    }
    result.detail = deathSeen
      ? deathMessage || "death recorded in server log"
      : "death not observed";
    // A new entity near the bed after the kill command is the probe proof;
    // keep the missing death line as detail rather than masking a real respawn.
    if (!deathSeen) result.detail = `${result.detail}; respawn checked after kill`;

    let respawn: Point | undefined;
    let lastSubject: Record<string, unknown> | undefined;
    const nearDeadline = Date.now() + 20000;
    while (Date.now() < nearDeadline) {
      const entity = subjectEntity();
      if (entity) {
        const pos = entity.position;
        lastSubject = {
          id: entity.id,
          beforeId,
          position: [pos.x, pos.y, pos.z],
          distance: Math.hypot(pos.x - bed[0], pos.y - bed[1], pos.z - bed[2]),
        };
        // The old entity may use the same numeric id after respawn in some
        // versions; once the server confirmed death, a valid subject entity
        // near the bed is the respawn (or its immediate safe-spot adjustment).
        if (
          Math.hypot(pos.x - bed[0], pos.y - bed[1], pos.z - bed[2]) <= 6
        ) {
          respawn = [Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z)];
          break;
        }
      }
      await delay(100);
    }
    result.observedSubject = lastSubject;
    if (!respawn && safeSpawn.point) {
      // Distinguish a missed bed binding from a slow respawn by checking the
      // separated world spawn location.
      command(
        `tp ${observerUsername} ${safeSpawn.point[0] + 0.5} ${safeSpawn.point[1] + 3} ${safeSpawn.point[2] + 0.5}`,
      );
      await settleObserver(900);
      const spawnDeadline = Date.now() + 5000;
      while (Date.now() < spawnDeadline) {
        const entity = subjectEntity();
        if (entity) {
          const pos = entity.position;
          if (
            Math.hypot(
              pos.x - safeSpawn.point[0],
              pos.z - safeSpawn.point[2],
            ) < 8
          ) {
            respawn = [
              Math.floor(pos.x),
              Math.floor(pos.y),
              Math.floor(pos.z),
            ];
            result.detail = "respawned at separated world spawn";
            break;
          }
          lastSubject = {
            id: entity.id,
            beforeId,
            position: [pos.x, pos.y, pos.z],
            distance: Math.hypot(
              pos.x - safeSpawn.point[0],
              pos.z - safeSpawn.point[2],
            ),
          };
        }
        await delay(100);
      }
      result.observedSubject = lastSubject;
    }
    if (respawn) {
      result.respawn = respawn;
      result.distanceToBed = Math.hypot(
        respawn[0] - bed[0],
        respawn[1] - bed[1],
        respawn[2] - bed[2],
      );
    } else blockers.push("respawn-position-not-observed");
    result.dimensionAfter = observer.game.dimension;
    result.dimensionSame = result.dimensionAfter === dimensionBefore;
    if (result.worldSpawnDistanceToBed !== undefined &&
        result.worldSpawnDistanceToBed < 64)
      blockers.push("respawn-spawn-margin");
    if (result.distanceToBed !== undefined && result.distanceToBed > 4)
      blockers.push("respawn-not-near-bed");
    if (!result.dimensionSame) blockers.push("respawn-dimension-changed");
    result.blockers = [...new Set(blockers)];
    result.ok =
      result.blockers.length === 0 && !!result.respawn && !!result.worldSpawn;
    return result;
  } catch (error) {
    blockers.push(`respawn-probe-error:${String(error).slice(0, 120)}`);
    result.blockers = [...new Set(blockers)];
    return result;
  } finally {
    if (onMessage && observer) observer.off("messagestr", onMessage);
    if (observer && observerReady && !observerClosed) {
      command(
        `tp ${observerUsername} ${bed[0] + 0.5} ${bed[1] + 3} ${bed[2] + 0.5}`,
      );
      await settleObserver(500);
    }
  }
}

let terminatedSignal: NodeJS.Signals | undefined;
const onTerminate = (signal: NodeJS.Signals) => {
  terminatedSignal = signal;
};
process.once("SIGINT", onTerminate);
process.once("SIGTERM", onTerminate);

const homeFile = resolve(state, "home.json");
const surveyFile = resolve(state, "survey.json");
function readHome() {
  try {
    return JSON.parse(readFileSync(homeFile, "utf8")) as StrictHome & {
      job?: {
        status?: string;
        progress?: string;
        base?: number[];
        plan?: Record<string, unknown>;
        scaffold?: unknown[];
      };
    };
  } catch {
    return undefined;
  }
}
function readSurvey() {
  try {
    return JSON.parse(readFileSync(surveyFile, "utf8")) as StrictSurvey & {
      palette?: { wood?: string };
    };
  } catch {
    return undefined;
  }
}
function readRespawnAck(text: string) {
  const match = text.match(/^RESPAWN_CONFIRMED (.+)$/m);
  return match?.[1]?.trim();
}

const mode = requireComplete ? "strict" : "smoke";
const scenario = requireComplete ? "strict-cabin" : "smoke";
const startedAt = Date.now();
const deadline = startedAt + budgetMs;
let lastProgress = "";
let lastMetricAt = Date.now();
let currentPhase = "starting";
let decision: NaturalDecision | undefined;
let pollError: unknown;
let strictEvidence: StrictEvidence | undefined;
let scaffoldBaseline: ScaffoldBaseline = {};
let baselineCaptured = false;
let observerBaselineKey = "";
let observerNavKey = "";
let observerNavAt = 0;
let probeResult: RespawnProbe | undefined;
let probeStarted = false;
const restartAt = process.env.NATURAL_RESTART_AT ?? "";
type RestartEvidence = {
  checkpoint: string;
  oldPid?: number;
  newPid?: number;
  siteBase?: Point;
  plan?: unknown;
  scaffold?: number;
  progressBefore: number;
  progressAfter?: number;
  sameSite?: boolean;
  samePlan?: boolean;
  ready?: boolean;
  resumed: boolean;
  outputOffset?: number;
};
let restartEvidence: RestartEvidence | undefined;

function staticStrictReady(evidence: StrictEvidence, home: StrictHome) {
  return (
    home.job?.status === "done" &&
    evidence.survey.ok &&
    evidence.claim.ok &&
    evidence.permanent.ok &&
    evidence.door.ok &&
    evidence.bed.ok &&
    evidence.scaffold.ok &&
    evidence.respawn.flag &&
    evidence.respawn.ack &&
    evidence.respawn.bedVerified &&
    evidence.respawn.blockers.every((b) => b === "respawn-probe-pending")
  );
}

async function updateStrictObserver(home: StrictHome, survey: StrictSurvey) {
  if (!observerReady || !observer || !home || home.claimed !== true) return;
  const base = Array.isArray(home.job?.base) ? home.job!.base : undefined;
  if (
    base &&
    base.length === 3 &&
    base.every((n) => Number.isSafeInteger(n))
  ) {
    const geometry = starterGeometry(home);
    const baselineKey = JSON.stringify([
      geometry.base,
      home.job?.plan,
      !!home.timber,
    ]);
    if (geometry.ok && observerBaselineKey !== baselineKey) {
      observerBaselineKey = baselineKey;
      baselineCaptured = false;
      scaffoldBaseline = {};
      strictEvidence = undefined;
      probeStarted = false;
      probeResult = undefined;
    }
    const navKey = base.join(",");
    if (observerNavKey !== navKey) {
      observerNavKey = navKey;
      observerNavAt = Date.now();
      command(
        `tp ${observerUsername} ${base[0] + 0.5} ${base[1] + 8} ${base[2] + 0.5}`,
      );
    }
    if (
      geometry.ok &&
      !baselineCaptured &&
      Date.now() - observerNavAt >= 500
    ) {
      const reads = geometry.scaffoldCells.map((cell) =>
        observeBlock(cell.at),
      );
      if (reads.every(Boolean)) {
        scaffoldBaseline = {};
        for (const [index, cell] of geometry.scaffoldCells.entries())
          scaffoldBaseline[cell.at.join(",")] = reads[index]!.name;
        baselineCaptured = true;
        console.log(
          "NATURAL_SCAFFOLD_BASELINE",
          JSON.stringify({
            cells: geometry.scaffoldCells.length,
            baseline: scaffoldBaseline,
          }),
        );
      }
    }
    if (baselineCaptured) {
      strictEvidence = evaluateStrictEvidence({
        home,
        survey,
        read: observeBlock as StrictRead,
        baseline: scaffoldBaseline,
        dimension: observer.game.dimension,
        respawnAck: readRespawnAck(output),
        probe: probeResult,
      });
      if (
        !probeStarted &&
        !probeResult &&
        staticStrictReady(strictEvidence, home) &&
        home.bed &&
        home.bed.length === 3
      ) {
        probeStarted = true;
        currentPhase = "strict:respawn-probe";
        const bed = home.bed as Point;
        probeResult = await runRespawnProbe(bed, observer.game.dimension);
        console.log("NATURAL_RESPAWN_PROBE", JSON.stringify(probeResult));
        strictEvidence = evaluateStrictEvidence({
          home,
          survey,
          read: observeBlock as StrictRead,
          baseline: scaffoldBaseline,
          dimension: observer.game.dimension,
          respawnAck: readRespawnAck(output),
          probe: probeResult,
        });
      }
    }
  }
}

try {
  while (true) {
    const home = readHome();
    const survey = readSurvey();
    const progress = Number((home?.job?.progress ?? "0").split("/")[0]);
    currentPhase = home?.job?.status
      ? `${home.job.status}:${home.job.progress ?? "?"}`
      : survey?.chosen
        ? "surveyed"
        : "starting";
    if (
      restartAt &&
      !restartEvidence &&
      home &&
      home.claimed === true &&
      home.job?.status === "running" &&
      Array.isArray(home.job.scaffold) &&
      home.job.scaffold.length > 0 &&
      home.site?.base &&
      home.job?.plan
    ) {
      const basePoint = home.site.base as Point;
      restartEvidence = {
        checkpoint: restartAt,
        oldPid: child.pid,
        siteBase: basePoint,
        plan: home.job.plan,
        scaffold: home.job.scaffold.length,
        progressBefore: progress,
        sameSite: undefined,
        samePlan: undefined,
        ready: false,
        resumed: false,
      };
      console.log(
        "NATURAL_RESTART",
        JSON.stringify({ phase: "stopping", ...restartEvidence }),
      );
      await stopChild();
      const pidFile = resolve(state, "runner.pid");
      for (let i = 0; i < 50 && existsSync(pidFile); i++) await delay(100);
      restartEvidence.outputOffset = output.length;
      startRunner();
      restartEvidence.newPid = child.pid;
      console.log(
        "NATURAL_RESTART",
        JSON.stringify({
          phase: "started",
          checkpoint: restartAt,
          oldPid: restartEvidence.oldPid,
          newPid: restartEvidence.newPid,
        }),
      );
      continue;
    }
    if (restartEvidence && !restartEvidence.resumed && home) {
      const sameSite =
        JSON.stringify(home.site?.base) ===
        JSON.stringify(restartEvidence.siteBase);
      const samePlan =
        JSON.stringify(home.job?.plan) === JSON.stringify(restartEvidence.plan);
      if (restartEvidence.sameSite !== sameSite || restartEvidence.samePlan !== samePlan) {
        restartEvidence.sameSite = sameSite;
        restartEvidence.samePlan = samePlan;
        if (!sameSite || !samePlan)
          console.log(
            "NATURAL_RESTART_MISMATCH",
            JSON.stringify({ sameSite, samePlan }),
          );
      }
      const ready = output
        .slice(restartEvidence.outputOffset ?? 0)
        .includes("READY ");
      if (ready && !restartEvidence.ready) {
        restartEvidence.ready = true;
        console.log(
          "NATURAL_RESTART_READY",
          JSON.stringify({
            sameSite,
            samePlan,
            progress: home.job?.progress,
          }),
        );
      }
      if (ready && sameSite && samePlan && progress > restartEvidence.progressBefore) {
        restartEvidence.progressAfter = progress;
        restartEvidence.resumed = true;
        console.log(
          "NATURAL_RESTART_RESUMED",
          JSON.stringify(restartEvidence),
        );
      }
    }
    if (requireComplete && home && observerReady && observer) {
      await updateStrictObserver(home, (survey ?? {}) as StrictSurvey);
      if (strictEvidence && home.job?.status === "done" && !strictEvidence.ok)
        currentPhase = `strict:${strictEvidence.blockers[0] ?? "pending"}`;
      else if (strictEvidence?.ok) currentPhase = "strict-verified";
    }
    if (terminatedSignal)
      decision = {
        action: "fail",
        mode,
        reason: `terminated:${terminatedSignal}`,
        blockers: ["lab-terminated"],
      };
    else {
      const strictSummary = requireComplete
        ? strictEvidence
          ? { ok: strictEvidence.ok, blockers: strictEvidence.blockers }
          : {
              ok: false,
              blockers: [
                observerError
                  ? `observer-error:${observerError.slice(0, 120)}`
                  : "observer-not-ready",
              ],
            }
        : undefined;
      const poll: NaturalPoll = {
        mode,
        surveyChosen: !!survey?.chosen,
        homeSiteBase: Array.isArray(home?.site?.base),
        claimed: home?.claimed === true,
        progress,
        targetProgress,
        jobStatus: home?.job?.status,
        strictEvidence: strictSummary,
        childExitCode: exited ? exitCode : undefined,
        childSignal: exited ? exitSignal : undefined,
        expired: Date.now() >= deadline,
      };
      decision = naturalDecision(poll);
    }
    if (decision.action !== "continue") break;
    if (home?.job?.progress && home.job.progress !== lastProgress) {
      lastProgress = home.job.progress;
      console.log("NATURAL_PROGRESS", JSON.stringify(home.job));
    }
    if (Date.now() - lastMetricAt >= metricsInterval) {
      lastMetricAt = Date.now();
      const count = (re: RegExp) => (output.match(re) ?? []).length;
      console.log(
        "NATURAL_METRIC",
        JSON.stringify({
          elapsedSeconds: Math.round((Date.now() - startedAt) / 1000),
          progress: home?.job?.progress ?? null,
          status: home?.job?.status ?? null,
          claimed: home?.claimed === true,
          strict: strictEvidence
            ? {
                ok: strictEvidence.ok,
                permanent: `${strictEvidence.permanent.matching}/${strictEvidence.permanent.cells}`,
                door: strictEvidence.door.ok,
                bed: strictEvidence.bed.ok,
                scaffold: strictEvidence.scaffold.ok,
                respawn: strictEvidence.respawn.ok,
                blockers: strictEvidence.blockers.slice(0, 4),
              }
            : undefined,
          deaths: count(/MISSION_RETRY death|death\b/gi),
          failures: count(/MISSION_RETRY/g),
          verifiedReceipts: count(/Verified completion:/g),
        }),
      );
    }
    await delay(500);
  }
} catch (error) {
  pollError = error;
}

async function stopChild() {
  if (child.exitCode != null || child.signalCode != null) return;
  child.kill("SIGTERM");
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      if (child.exitCode == null && child.signalCode == null)
        child.kill("SIGKILL");
      finish();
    }, 5000);
    child.once("exit", finish);
  });
  if (child.exitCode == null && child.signalCode == null) {
    child.kill("SIGKILL");
    await delay(100);
  }
}

try {
  await stopChild();
  await stopObserver();
  process.off("SIGINT", onTerminate);
  process.off("SIGTERM", onTerminate);
  const survey = readSurvey();
  const home = readHome();
  const progress = Number((home?.job?.progress ?? "0").split("/")[0]);
  const stopReason =
    decision?.action === "accept"
      ? decision.reason
      : decision?.action === "fail"
        ? decision.reason
        : pollError
          ? `error:${String(pollError)}`
          : "unknown";
  const outstanding =
    decision?.blockers ??
    (pollError ? [String(pollError).slice(0, 180)] : ["unknown-stop"]);
  const compactChosen = (chosen: unknown) => {
    if (!chosen || typeof chosen !== "object") return chosen;
    const c = chosen as Record<string, unknown>;
    return {
      base: c.base,
      marker: c.marker,
      wood: c.wood,
      score: c.score,
      reachable: c.reachable,
      spacious: c.spacious,
      parts: c.parts,
    };
  };
  const compactSite = home?.site
    ? {
        base: home.site.base,
        marker: home.site.marker,
        wood: home.site.wood,
        score: home.site.score,
      }
    : undefined;
  const compactStrict = strictEvidence
    ? {
        ...strictEvidence,
        survey: {
          ...strictEvidence.survey,
          chosen: compactChosen(strictEvidence.survey.chosen),
        },
      }
    : undefined;
  console.log(
    "NATURAL_RESULT",
    JSON.stringify({
      scenario,
      budgetSeconds: Math.round(budgetMs / 1000),
      elapsedSeconds: Math.round((Date.now() - startedAt) / 1000),
      stopReason,
      phase: currentPhase,
      outstanding,
      site: compactSite,
      wood: home?.site?.wood ?? survey?.palette?.wood,
      claimed: home?.claimed === true,
      respawn: home?.respawn === true,
      dimension: home?.dimension,
      job: home?.job,
      surveyChosen: compactChosen(survey?.chosen),
      progress,
      strict: compactStrict,
      respawnProbe: probeResult,
      restart: restartEvidence
        ? {
            ...restartEvidence,
            outputOffset: undefined,
          }
        : undefined,
      outputTail: output.slice(-600),
    }),
  );
  if (pollError) throw pollError;
  if (decision?.action !== "accept")
    throw Error(
      `natural lab stopped (${stopReason}); outstanding: ${outstanding.join(", ")}`,
    );
  assert.ok(survey?.chosen, "natural survey did not choose a site: " + output.slice(-1200));
  assert.ok(home?.site?.base, "natural runner did not persist a home site");
  assert.ok(home?.claimed === true, "natural runner did not confirm the claim");
  if (requireComplete) {
    assert.equal(
      home?.job?.status,
      "done",
      "natural runner did not complete the starter cabin: " + output.slice(-1200),
    );
    assert.ok(strictEvidence?.ok, "strict world evidence missing: " + strictEvidence?.blockers.join(", "));
    assert.equal(strictEvidence?.permanent.matching, strictEvidence?.permanent.cells);
    assert.ok(strictEvidence?.door.ok, "door unverified");
    assert.ok(strictEvidence?.bed.ok, "bed unverified");
    assert.ok(strictEvidence?.scaffold.ok, "scaffold cleanup unverified");
    assert.ok(
      strictEvidence?.respawn.ok && probeResult?.ok,
      "respawn binding or probe unverified",
    );
    if (restartAt)
      assert.ok(
        restartEvidence?.resumed &&
          restartEvidence.sameSite === true &&
          restartEvidence.samePlan === true,
        "restart did not resume the same plan with new progress",
      );
  }
  assert.ok(
    progress >= targetProgress,
    `natural runner progress ${progress} < target ${targetProgress}`,
  );
  console.log(requireComplete ? "NATURAL_STRICT_OK" : "NATURAL_OK");
} finally {
  await stopObserver();
  if (child.exitCode == null && child.signalCode == null) child.kill("SIGKILL");
  const pendingObserver = observerStart;
  if (pendingObserver) await Promise.race([pendingObserver, delay(100)]);
}
