// Bounded natural-generation smoke through the ordinary profile runner.
// Run only through lab/natural-check so the server stays private and isolated.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import mf from "mineflayer";
import { Vec3 } from "vec3";

const dir = process.argv[2];
const entry = resolve(process.env.CRAFTMIND_ENTRY ?? "src/main.ts");
assert.match(dir, /^\/tmp\/natural-lab\.[a-zA-Z0-9]+$/);
process.chdir(dir);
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
  "gamerule minecraft:spawn_mobs false",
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
    scout.quit();
    await delay(700);
  }
}

let output = "";
const runnerLog = resolve(dir, "runner.log");
const child: ChildProcess = spawn(process.execPath, [entry, "run", "natural"], {
  cwd: dir,
  stdio: ["ignore", "pipe", "pipe"],
});
let teleported = false;
for (const stream of [child.stdout, child.stderr])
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

const homeFile = resolve(state, "home.json");
const surveyFile = resolve(state, "survey.json");
function readHome() {
  try {
    return JSON.parse(readFileSync(homeFile, "utf8")) as {
      site?: { base: number[]; wood?: string };
      claimed?: boolean;
      job?: { status?: string; progress?: string };
    };
  } catch {
    return undefined;
  }
}
function readSurvey() {
  try {
    return JSON.parse(readFileSync(surveyFile, "utf8")) as {
      chosen?: { base: number[]; wood?: string; reachable?: boolean };
      palette?: { wood?: string };
    };
  } catch {
    return undefined;
  }
}
const deadline = Date.now() + budgetMs;
let lastProgress = "";
let lastMetricAt = Date.now();
try {
  while (Date.now() < deadline) {
    if (child.exitCode != null)
      throw Error(
        "runner exited early (" +
          child.exitCode +
          "): " +
          output.slice(-1200),
      );
    const home = readHome();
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
          elapsedSeconds: Math.round((budgetMs - (deadline - Date.now())) / 1000),
          progress: home?.job?.progress ?? null,
          status: home?.job?.status ?? null,
          claimed: home?.claimed === true,
          deaths: count(/MISSION_RETRY death|death\b/gi),
          failures: count(/MISSION_RETRY/g),
          verifiedReceipts: count(/Verified completion:/g),
        }),
      );
    }
    const progress = Number((home?.job?.progress ?? "0").split("/")[0]);
    const done = home?.job?.status === "done";
    if (home?.claimed && (progress >= targetProgress || (requireComplete && done)))
      break;
    if (requireComplete && done && progress >= targetProgress) break;
    await delay(500);
  }
  child.kill("SIGTERM");
  await new Promise<void>((done) => {
    if (child.exitCode != null || child.signalCode != null) return done();
    child.once("exit", () => done());
    setTimeout(done, 5000);
  });
  const survey = readSurvey();
  const home = readHome();
  assert.ok(survey?.chosen, "natural survey did not choose a site: " + output.slice(-1200));
  assert.ok(home?.site?.base, "natural runner did not persist a home site");
  const progress = Number((home?.job?.progress ?? "0").split("/")[0]);
  console.log(
    "NATURAL_RESULT",
    JSON.stringify({
      site: home.site,
      wood: home.site.wood ?? survey.palette?.wood,
      claimed: home.claimed === true,
      job: home.job,
      surveyChosen: survey.chosen,
      progress,
      outputTail: output.slice(-600),
    }),
  );
  if (requireComplete)
    assert.equal(
      home?.job?.status,
      "done",
      "natural runner did not complete the starter cabin: " + output.slice(-1200),
    );
  assert.ok(
    progress >= targetProgress,
    `natural runner progress ${progress} < target ${targetProgress}`,
  );
  console.log("NATURAL_OK");
} finally {
  if (child.exitCode == null && child.signalCode == null) child.kill("SIGKILL");
}
