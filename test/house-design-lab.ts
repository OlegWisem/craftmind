// Build generated houses in survival and compare every block with the plan.
// Invoked via: LAB_TIMEOUT=1500 bash lab/workshop-check --only --design-timber
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import type { HomesteadBot } from "../src/homestead.ts";
import { designHouse, type Brief } from "../src/house-design.ts";
import { designProblems } from "../src/house-review.ts";
import { buildPlannedHouse, choosePlot, openPlannedHouse, plannedNeeds, type PlannedHouse } from "../src/house-plot.ts";
import { matchesHouseState } from "../src/house.ts";
import { verifyHouse } from "../src/house-build.ts";
import { buildStages } from "../src/house-schedule.ts";
import { Skills } from "../src/skills.ts";
import type { Box } from "../src/world.ts";

const briefs: Record<string, Brief> = {
  timber: { style: "timber", width: 9, depth: 9, wood: "spruce", accent: "birch", stone: true, glass: true, bed: true },
  hall: { style: "hall", width: 9, depth: 11, wood: "dark_oak", accent: "oak", stone: true, glass: true, bed: true },
  cottage: { style: "cottage", width: 7, depth: 9, wood: "jungle", stone: true, glass: false, bed: false },
};
const turns: Record<string, number> = { timber: 0, hall: 90, cottage: 180 };

/** DESIGN_PREFILL=walls or roof starts a run from a later stage. */
async function prefill(b: Bot, house: PlannedHouse, land: Parameters<typeof openPlannedHouse>[2], cmd: (s: string) => Promise<void>) {
  const stage = process.env.DESIGN_PREFILL;
  if (!stage) return;
  const { design, layout, plan } = openPlannedHouse(house, b, land);
  const later = /_door$|_bed$|^(chest|barrel|furnace|crafting_table)$/;
  const cells = plan.cells.filter((c) => !later.test(c.name) && (/roof|finish/.test(stage) || c.phase !== "roof") && (stage !== "lower" || c.at[1] - house.origin[1] <= 2))
    .sort((p, q) => Number(/torch|ladder/.test(p.name)) - Number(/torch|ladder/.test(q.name)) || p.at[1] - q.at[1]);
  for (let i = 0; i < cells.length; i += 60)
    await cmd(cells.slice(i, i + 60).map((c) => `setblock ${c.at.join(" ")} ${c.name}[${Object.entries(c.state).map(([k, v]) => k + "=" + v).join(",")}] strict`).join("\n"));
  if (stage === "finish") {
    house.temporary = buildStages(design, layout).flatMap((s) => s.up);
    await cmd(house.temporary.map((p) => `setblock ${p.join(" ")} cobblestone`).join("\n"));
  }
  await delay(1000);
}

let dumps = 0;
function dump(b: Bot, house: PlannedHouse, land: Parameters<typeof openPlannedHouse>[2]) {
  if (dumps++ > 2) return;
  const [x0, y0, z0, x1, y1, z1] = openPlannedHouse(house, b, land).layout.bounds, me = b.entity.position;
  console.log("DUMP origin", house.origin, "bot", String(me));
  for (let y = y0; y <= Math.min(y1, Math.floor(me.y) + 3); y++) {
    console.log("DUMP y", y - y0);
    for (let z = z0 - 2; z <= z1 + 2; z++) {
      let row = "";
      for (let x = x0 - 2; x <= x1 + 2; x++) {
        const block = b.blockAt(new Vec3(x, y, z));
        row += Math.floor(me.x) === x && Math.floor(me.z) === z && Math.floor(me.y) === y ? "@" :
          !block || block.name === "air" ? "." : /stairs/.test(block.name) ? "s" : /slab/.test(block.name) ? "-" :
          /torch|ladder/.test(block.name) ? "t" : /fence|pane/.test(block.name) ? "f" : block.name === "cobblestone" ? "C" : "#";
      }
      console.log("DUMP", row);
    }
  }
}

export async function houseDesignLab(b: Bot, home: HomesteadBot, cmd: (s: string) => Promise<void>, style: string) {
  const design = designHouse(briefs[style]);
  assert.deepEqual(designProblems(design, b.registry as never), []);
  const area: Box = [2, -61, 2, 44, -44, 44];
  const travel: Box = [-10, -64, -10, 60, 0, 60];
  const land = { protected: [], forest: [], quarry: [], estate: [area] };
  await cmd("difficulty peaceful\ntime set noon\nclear LabAtlas\ntp LabAtlas 25.5 -60 4.5");
  await b.waitForChunksToLoad();
  await delay(1500);
  const read = (p: Vec3) => b.blockAt(p, false)?.name;
  // Leaves room for the apron in every rotation.
  const plot = choosePlot(design, new Vec3(24, -60, 2), read, land, travel, [[2, -61, 2, 44, -44, 4]]);
  // Cover the turned placements too, whatever the plot search preferred.
  const house: PlannedHouse = { version: 1, id: "lab-" + style, brief: design.brief, origin: plot.origin, rotation: turns[style], status: "building", temporary: [] };
  mkdirSync("state/default", { recursive: true });
  const { items } = plannedNeeds(house, b, land);
  for (const [item, n] of Object.entries(items)) await cmd(`give LabAtlas ${item} ${n}`);
  await cmd("give LabAtlas iron_pickaxe\ngive LabAtlas bread 16");
  await prefill(b, house, land, cmd);
  const skills = new Skills(b, { build: area, mine: area, travel, home: [24, -60, 2], dimension: b.game.dimension } as never, () => home.ready());
  const started = Date.now(), limit = started + Number(process.env.LAB_TIMEOUT ?? 1500) * 1000 - 60000;
  let idle = 0;
  while (Date.now() < limit) {
    let result;
    try {
      result = await buildPlannedHouse(house, { bot: b, skills, land, halted: () => false }, 60);
    } catch (error) {
      console.log("DESIGN_ERROR", String(error));
      result = { status: "waiting", progress: 0, error: String(error) };
      await delay(500);
    }
    const needs = plannedNeeds(house, b, land);
    console.log("DESIGN_SLICE", Math.round((Date.now() - started) / 1000), needs.placed + "/" + needs.total, JSON.stringify(result).slice(0, 400));
    if (result.failure || result.error) dump(b, house, land);
    if (result.status === "complete") break;
    idle = result.progress ? 0 : idle + 1;
    if (idle >= 6) break;
  }
  const { layout, plan, reader } = openPlannedHouse(house, b, land);
  const verified = verifyHouse(layout, reader, plan);
  const wrong = plan.cells.filter((c) => !matchesHouseState(c, reader.read(c)?.state ?? {}) || reader.read(c)?.name !== c.name);
  console.log("DESIGN_RESULT", style, JSON.stringify(verified), wrong.slice(0, 8).map((c) => c.local + " " + c.name + "=" + reader.read(c)?.name + JSON.stringify([c.state, reader.read(c)?.state])).join("; "));
  writeFileSync("state/default/design-result.json", JSON.stringify(verified));
  assert.equal(verified.complete, true);
  assert.equal(house.temporary.length, 0);
  console.log("DESIGN_OK", style, Math.round((Date.now() - started) / 1000) + "s");
}
