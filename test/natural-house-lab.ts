// Permanent permanent-house lab from surveyed world resources. Generates and
// previews owner-preferred designs, lets the campaign procure logs, stone,
// coal and crafts from the world, interrupts the live client at a persisted
// checkpoint, reconnects the same profile and verifies the strict house.
// Run via: LAB_TIMEOUT=3300 bash lab/workshop-check --only --natural-house
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { readFileSync as readFile } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import mf from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { HomesteadBot } from "../src/homestead.ts";
import { workshop } from "../src/workshop.ts";
import { plannedHouse, openPlannedHouse, plannedNeeds } from "../src/house-plot.ts";
import { verifyHouse } from "../src/house-build.ts";
import { rawMaterials } from "../src/house-review.ts";
import { designHouse } from "../src/house-design.ts";

const directory = process.argv[2];
const projectRoot = process.cwd();
assert.match(directory, /^\/tmp\/atlas\.[a-zA-Z0-9]+$/);
process.chdir(directory);
const properties = readFile("server.properties", "utf8");
const port = Number(properties.match(/^server-port=(25679|25680)$/m)?.[1]);
assert.ok(port);
const stateDir = "state/default";
mkdirSync(stateDir, { recursive: true });
const homeFile = `${stateDir}/home.json`;
const surveyFile = `${stateDir}/survey.json`;
const landFile = `${stateDir}/land.json`;
const budgetSeconds = Math.max(
  30,
  Number(process.env.NATURAL_HOUSE_TIMEOUT ?? 3000) || 3000,
);
const smoke = process.env.NATURAL_HOUSE_SMOKE === "1";

const land = {
  protected: [],
  forest: [[-40, -64, -40, 46, -40, 46]],
  quarry: [[-40, -64, -40, 46, -40, 46]],
  estate: [[-20, -61, -20, -4, -44, 0]],
};
writeFileSync(landFile, JSON.stringify(land));
writeFileSync(
  homeFile,
  JSON.stringify({
    site: { base: [0, -60, 0], marker: [-2, -60, 2], wood: "jungle", score: 0 },
    dimension: "overworld",
    timber: true,
    claimed: true,
    respawn: true,
    job: { id: 1, goal: "Starter cabin", status: "done", failures: 0 },
    farm: [],
  }),
);
writeFileSync(
  surveyFile,
  JSON.stringify({
    version: 1,
    at: Date.now(),
    refreshedAt: Date.now(),
    center: [0, -59, 0],
    resources: {
      oak_log: { count: 40, reachable: true },
      stone: { count: 12, reachable: true },
      sand: { count: 0, reachable: true },
      coal: { count: 1, reachable: true },
    },
    palette: { wood: "oak", preferredUnavailable: "birch", missing: ["birch_log", "sand"] },
    chosen: { base: [0, -60, 0], marker: [-2, -60, 2], wood: "oak", reachable: true },
  }),
);

const lines: string[] = [];
const originalLog = console.log.bind(console);
console.log = (...args: unknown[]) => {
  lines.push(args.map((value) => typeof value === "string" ? value : JSON.stringify(value)).join(" "));
  if (lines.length > 4000) lines.splice(0, lines.length - 4000);
  originalLog(...args);
};

let bot: mf.Bot | undefined;
async function connect() {
  const client = mf.createBot({
    host: "127.0.0.1",
    port,
    version: "26.1",
    username: "LabHouse",
    auth: "offline",
  });
  client.loadPlugin(pf.pathfinder);
  await new Promise<void>((resolveReady, reject) => {
    client.once("spawn", resolveReady);
    client.once("error", reject);
  });
  await client.waitForChunksToLoad().catch(() => {});
  return client;
}
function makeHome(client: mf.Bot) {
  const home = new HomesteadBot(client, () => client.health > 0);
  home.goal = "Build a permanent cottage from surveyed local materials";
  home.priorities = ["Use surveyed local oak and keep the homestead"];
  home.preferredWood = "oak";
  home.houseWish = { style: "cottage", wood: "oak" };
  home.progression = "basic";
  let selected: Record<string, unknown> | undefined;
  home.ai = {
    design: async (data: { options: Array<Record<string, unknown>> }) => {
      assert.ok(data.options.length > 1, "expected several previewed house options");
      const index = data.options.findIndex((option) => option.depth === 9);
      selected = data.options[index >= 0 ? index : 0];
      console.log("NATURAL_HOUSE_DESIGN_CHOICE", JSON.stringify({
        offered: data.options.length,
        selected: selected && {
          style: selected.style,
          width: selected.width,
          depth: selected.depth,
          wood: selected.wood,
          accent: selected.accent,
          blocks: selected.blocks,
          raw: selected.raw,
        },
      }));
      return { number: index >= 0 ? index : 0, reason: "owner-preferred compact cottage" };
    },
    campaign: async () => undefined,
    recover: async () => undefined,
    status: () => ({}),
  } as never;
  return home;
}

try {
  // Prepare a small furnished starter base on the surface.
  bot = await connect();
  writeFileSync(
    "console",
    [
      "difficulty peaceful",
      "time set noon",
      "gamerule minecraft:advance_time false",
      "gamerule spawn_mobs false",
      "fill 0 -59 0 4 -55 6 air",
      "fill 0 -60 0 4 -60 6 jungle_planks",
      "setblock 2 -59 0 jungle_door[half=lower]",
      "setblock 2 -58 0 jungle_door[half=upper]",
      "setblock 1 -59 2 crafting_table",
      "setblock 1 -59 3 furnace",
      "setblock 3 -59 3 furnace",
      "setblock 1 -59 5 chest",
      "setblock 3 -59 1 torch",
      "clear LabHouse",
      "give LabHouse stone_axe",
      "give LabHouse iron_pickaxe 1",
      "give LabHouse iron_sword",
      "give LabHouse torch 16",
      "give LabHouse bread 16",
      "item replace entity LabHouse armor.head with iron_helmet",
      "item replace entity LabHouse armor.chest with iron_chestplate",
      "item replace entity LabHouse armor.legs with iron_leggings",
      "item replace entity LabHouse armor.feet with iron_boots",
      "tp LabHouse 2.5 -59 1.5",
    ].join("\n") + "\n",
  );
  await delay(900);
  await bot.waitForChunksToLoad().catch(() => {});

  // World resource field: 24 five-log oak trees with a natural leaf canopy,
  // kept close enough to the estate that the builder stays within one trip.
  const treeCommands: string[] = [];
  const treeBases: Array<[number, number]> = [];
  const treeCoords: Array<[number, number]> = [];
  for (let ix = 0; ix < 4; ix++)
    for (let iz = 0; iz < 5; iz++)
      treeCoords.push([12 + ix * 5, -14 + iz * 5]);
  for (let iz = 0; iz < 4; iz++) treeCoords.push([32, -14 + iz * 5]);
  for (const [x, z] of treeCoords) {
    treeBases.push([x, z]);
    treeCommands.push(
      `fill ${x} -60 ${z} ${x} -56 ${z} oak_log`,
    );
    treeCommands.push(
      `fill ${x - 2} -55 ${z - 2} ${x + 2} -55 ${z + 2} oak_leaves`,
    );
    treeCommands.push(
      `fill ${x - 2} -56 ${z - 2} ${x + 2} -56 ${z + 2} oak_leaves`,
    );
    treeCommands.push(`setblock ${x} -56 ${z} oak_log`);
  }
  // Exposed stone quarry cube with a few coal ore faces, outside the estate.
  treeCommands.push(
    "fill 18 -60 -26 26 -55 -18 stone",
    "setblock 18 -58 -22 coal_ore",
    "setblock 22 -55 -20 coal_ore",
    "setblock 26 -58 -18 coal_ore",
    "setblock 18 -57 -24 coal_ore",
  );
  for (let i = 0; i < treeCommands.length; i += 15) {
    writeFileSync("console", treeCommands.slice(i, i + 15).join("\n") + "\n");
    await delay(1100);
  }
  await bot.waitForChunksToLoad().catch(() => {});
  await delay(500);
  for (const [x, z] of treeBases)
    assert.equal(
      bot.blockAt(new Vec3(x, -60, z))?.name,
      "oak_log",
      `fixture tree missing at ${x},${z}`,
    );
  assert.equal(bot.blockAt(new Vec3(18, -60, -22))?.name, "stone");

  const started = Date.now();
  const deadline = started + budgetSeconds * 1000;
  let interrupted = false;
  let beforeInterrupt = 0;
  let afterInterrupt = 0;
  let planBeforeInterrupt = "";
  let home = makeHome(bot);
  while (Date.now() < deadline) {
    const house = plannedHouse();
    const card = house
      ? plannedNeeds(house, bot, land as never)
      : undefined;
    const placed = card?.placed ?? 0;
    const total = card?.total ?? 0;
    if (
      !interrupted &&
      house &&
      placed >= 48 &&
      total > placed
    ) {
      interrupted = true;
      beforeInterrupt = placed;
      planBeforeInterrupt = JSON.stringify({
        id: house.id,
        origin: house.origin,
        rotation: house.rotation,
        brief: house.brief,
      });
      console.log(
        "NATURAL_HOUSE_INTERRUPT",
        JSON.stringify({ placed, total, temporary: house.temporary.length }),
      );
      const old = bot;
      const ended = new Promise<void>((resolveEnd) =>
        old.once("end", () => resolveEnd()),
      );
      old.quit();
      await Promise.race([ended, delay(4000)]);
      await delay(600);
      bot = await connect();
      const current = plannedHouse()!;
      assert.equal(
        JSON.stringify({
          id: current.id,
          origin: current.origin,
          rotation: current.rotation,
          brief: current.brief,
        }),
        planBeforeInterrupt,
        "saved permanent house plan changed across reconnect",
      );
      home = makeHome(bot);
    }
    await workshop(home, ["house", smoke ? "25" : "40"], -64);
    const after = plannedHouse();
    const needs = after ? plannedNeeds(after, bot, land as never) : undefined;
    const nowPlaced = needs?.placed ?? 0;
    console.log(
      "NATURAL_HOUSE_PROGRESS",
      JSON.stringify({
        elapsedSeconds: Math.round((Date.now() - started) / 1000),
        status: after?.status,
        placed: nowPlaced,
        total: needs?.total ?? 0,
      }),
    );
    if (interrupted && afterInterrupt === 0 && nowPlaced > beforeInterrupt) {
      afterInterrupt = nowPlaced;
      console.log(
        "NATURAL_HOUSE_RESUMED",
        JSON.stringify({
          before: beforeInterrupt,
          after: afterInterrupt,
          samePlan: after?.id === JSON.parse(planBeforeInterrupt).id,
          temporary: after?.temporary.length ?? 0,
        }),
      );
    }
    if (
      smoke &&
      after &&
      (lines.some((line) => /^HOUSE_WORK (cut |collected |made )/.test(line)) ||
        nowPlaced > 0)
    ) {
      console.log(
        "NATURAL_HOUSE_SMOKE_OK",
        JSON.stringify({
          placed: nowPlaced,
          total: needs?.total,
          offered: lines.some((line) => /HOUSE_DESIGN/.test(line)),
        }),
      );
      break;
    }
    if (after?.status === "done") break;
  }
  const house = plannedHouse();
  assert.ok(house, "house was not planned");
  assert.ok(!smoke || lines.some((line) => /^HOUSE_WORK /.test(line)));
  if (!smoke) {
    assert.equal(house.status, "done", "permanent house did not finish");
    assert.ok(interrupted, "controlled house interruption did not happen");
    assert.ok(beforeInterrupt > 0 && afterInterrupt > beforeInterrupt);
    const opened = openPlannedHouse(house, bot, land as never);
    const verified = verifyHouse(opened.layout, opened.reader, opened.plan);
    assert.equal(verified.complete, true, "strict house verification failed");
    assert.equal(verified.matching, verified.cells);
    assert.equal(house.temporary.length, 0, "owned temporary scaffold ledger is not empty");
    assert.equal(
      JSON.parse(readFileSync("state/default/house-design-build.json", "utf8")).pending,
      undefined,
      "unanswered placement intent remains in the build journal",
    );
    assert.ok(statSync("state/default/house-design.png").size > 1000);
    assert.ok(statSync("state/default/house-design-layers.png").size > 1000);
    assert.ok(existsSync("state/default/house-schedule.json"));
    assert.ok(JSON.parse(readFileSync("state/default/house-schedule.json", "utf8")).stages.length > 0);
    assert.ok(lines.some((line) => /^HOUSE_DESIGN /.test(line)));
    assert.ok(lines.some((line) => /^HOUSE_WORK (cut |collected )/.test(line)));
    const excursion = lines.filter((line) => /^HOUSE_WORK /.test(line));
    console.log(
      "NATURAL_HOUSE_OK",
      JSON.stringify({
        style: house.brief.style,
        width: house.brief.width,
        depth: house.brief.depth,
        wood: house.brief.wood,
        accent: house.brief.accent ?? null,
        cells: verified.cells,
        matching: verified.matching,
        temporary: house.temporary.length,
        beforeInterrupt,
        afterInterrupt,
        workEvents: excursion.length,
        raw: rawMaterials(designHouse(house.brief)).raw,
        elapsedSeconds: Math.round((Date.now() - started) / 1000),
        procurementObserved: [...new Set(
          lines
            .filter((line) => /^HOUSE_WORK (cut |collected |made |fetched )/.test(line))
            .map((line) => line.replace(/^HOUSE_WORK /, "").slice(0, 80)),
        )].slice(0, 16),
      }),
    );
  } else {
    assert.ok(existsSync("state/default/house-design.png"));
  }
} catch (error) {
  originalLog(lines.slice(-30).join("\n"));
  throw error;
} finally {
  if (bot) {
    try {
      bot.quit();
    } catch {}
    await delay(400);
  }
}
