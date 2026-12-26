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
    let best: Vec3 | undefined;
    let bestDistance = Infinity;
    for (let dx = -28; dx <= 28; dx++)
      for (let dz = -28; dz <= 28; dz++) {
        const distance = dx * dx + dz * dz;
        if (distance >= bestDistance) continue;
        for (let y = origin.y + 8; y >= origin.y - 48; y--) {
          const at = new Vec3(origin.x + dx, y, origin.z + dz);
          const ground = scout.blockAt(at);
          if (!ground || !natural.test(ground.name)) continue;
          const feet = at.offset(0, 1, 0);
          if (!clear(feet) || !clear(feet.offset(0, 1, 0))) continue;
          // A small open landing keeps the test off cliffs and treetops.
          if (
            !clear(feet.offset(1, 0, 0)) ||
            !clear(feet.offset(-1, 0, 0)) ||
            !clear(feet.offset(0, 0, 1)) ||
            !clear(feet.offset(0, 0, -1))
          )
            continue;
          best = feet;
          bestDistance = distance;
          break;
        }
      }
    if (best) {
      naturalSpawn = best;
      command(`setworldspawn ${best.x} ${best.y} ${best.z}`);
      console.log("NATURAL_SPAWN", JSON.stringify(best.toArray()));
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
    const progress = Number((home?.job?.progress ?? "0").split("/")[0]);
    if (home?.claimed && progress >= 1) break;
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
  assert.ok(progress >= 1, "natural runner made no verified starter-cabin progress");
  console.log("NATURAL_OK");
} finally {
  if (child.exitCode == null && child.signalCode == null) child.kill("SIGKILL");
}
