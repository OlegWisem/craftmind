// Build generated houses in survival and compare every block with the plan.
// Invoked via: LAB_TIMEOUT=1500 bash lab/workshop-check --only --design-timber
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import type { HomesteadBot } from "../src/homestead.ts";
import { designHouse, type Brief } from "../src/house-design.ts";
import { designProblems } from "../src/house-review.ts";
import { buildPlannedHouse, choosePlot, openPlannedHouse, plannedHouse, plannedNeeds, savePlannedHouse, type PlannedHouse } from "../src/house-plot.ts";
import { groundSurvey } from "../src/house-ground.ts";
import { air, pos } from "../src/world.ts";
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

/** DESIGN_CASE=rough: bumps and holes up to two blocks high and deep. */
async function roughen(cmd: (s: string) => Promise<void>) {
  const lines: string[] = [];
  for (let x = 6; x < 42; x++)
    for (let z = 6; z < 42; z++) {
      const h = Math.round(1.6 * Math.sin(x / 4) * Math.cos(z / 5));
      if (h > 0) lines.push(`fill ${x} -60 ${z} ${x} ${-61 + h} ${z} dirt`, `setblock ${x} ${-61 + h} ${z} grass_block`);
      if (h < 0) lines.push(`fill ${x} ${-60 + h} ${z} ${x} -61 ${z} air`);
    }
  for (let i = 0; i < lines.length; i += 150) await cmd(lines.slice(i, i + 150).join("\n"));
}

/** Everything around the plot that the builder has no business changing. */
function surroundings(b: Bot, [x0, y0, z0, x1, y1, z1]: number[]) {
  const seen = new Map<string, string>();
  for (let x = x0 - 8; x <= x1 + 8; x++)
    for (let z = z0 - 8; z <= z1 + 8; z++)
      for (let y = y0 - 4; y <= y1 + 2; y++) {
        const out = x < x0 - 2 || x > x1 + 2 || z < z0 - 2 || z > z1 + 2;
        // Grass spreads and dies back on its own.
        if (out || y < y0 - 1) seen.set([x, y, z].join(" "), (b.blockAt(new Vec3(x, y, z), false)?.name ?? "?").replace("grass_block", "dirt"));
      }
  return seen;
}

/** DESIGN_CASE=break: what a crash, a creeper or a neighbour would do. */
function troubles(b: Bot, land: Parameters<typeof openPlannedHouse>[2], cmd: (s: string) => Promise<void>) {
  const done: string[] = [];
  let guest: { at: string; left: number } | undefined;
  const journalFile = "state/default/house-design-build.json";
  return {
    done,
    async next(result: { error?: string }) {
      const house = plannedHouse()!, { plan, layout } = openPlannedHouse(house, b, land), stage = house.stats?.stage ?? "";
      if (!existsSync(journalFile)) return;
      const journal = JSON.parse(readFileSync(journalFile, "utf8"));
      const simple = (i: number) => !plan.meta[i].secondary && !plan.pairPrimary.has(i) && !plan.meta[i].finish;
      const exposed = (i: number) => air(b.blockAt(pos(plan.cells[i].at).offset(0, 1, 0))?.name);
      if (guest) {
        assert.equal(b.blockAt(pos(guest.at.split(" ").map(Number) as never))?.name, "gold_block", "a stranger's block was touched");
        if (!guest.left--) { await cmd("setblock " + guest.at + " air"); guest = undefined; }
      }
      if (done.includes("full") && !done.includes("emptied") && /full/.test(result.error ?? "")) {
        done.push("emptied");
        await cmd("clear LabAtlas wooden_sword");
      }
      if (["walls", "roof"].includes(stage) && !journal.pending && !done.includes("unanswered " + stage)) {
        // The server took the block, the process died before noting it.
        const i = journal.verified.filter(simple).at(-1);
        journal.verified = journal.verified.filter((n: number) => n !== i);
        const item = plan.meta[i].item, count = b.inventory.items().reduce((n, x) => n + (x.name === item ? x.count : 0), 0);
        journal.pending = { index: i, step: "place", item, before: count + 1 };
        writeFileSync(journalFile, JSON.stringify(journal));
        done.push("unanswered " + stage);
      } else if (["walls", "roof"].includes(stage) && !done.includes("lost " + stage)) {
        const i = journal.verified.filter((n: number) => simple(n) && exposed(n) && (stage === "roof") === (plan.cells[n].phase === "roof")).at(-1);
        if (i === undefined) return;
        await cmd("setblock " + plan.cells[i].at.join(" ") + " air\ngive LabAtlas " + plan.meta[i].item);
        done.push("lost " + stage);
      } else if (stage === "roof" && !done.includes("guest")) {
        const cell = plan.cells.filter((c, i) => c.phase === "roof" && simple(i) && air(b.blockAt(pos(c.at))?.name)).at(-1);
        if (!cell) return;
        guest = { at: cell.at.join(" "), left: 2 };
        await cmd("setblock " + guest.at + " gold_block");
        done.push("guest");
      } else if (stage === "furniture" && done.includes("guest") && !guest && !done.includes("full")) {
        await cmd("clear LabAtlas cobblestone\ngive LabAtlas wooden_sword 36");
        done.push("full");
      }
      if (layout && done.length) console.log("DESIGN_TROUBLE", stage, done.join(", "));
    },
  };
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
  const scene = process.env.DESIGN_CASE;
  if (scene === "rough") await roughen(cmd);
  await b.waitForChunksToLoad();
  await delay(1500);
  const read = (p: Vec3) => b.blockAt(p, false)?.name;
  // Leaves room for the apron in every rotation.
  const plot = choosePlot(design, new Vec3(24, -60, 2), read, land, travel, [[2, -61, 2, 44, -44, 4]]);
  // Cover the turned placements too, whatever the plot search preferred.
  let house: PlannedHouse = { version: 1, id: "lab-" + style, brief: design.brief, origin: plot.origin, rotation: turns[style], status: "building", temporary: [], order: process.env.DESIGN_ORDER === "layers" ? "layers" : "sections" };
  mkdirSync("state/default", { recursive: true });
  const bounds = openPlannedHouse(house, b, land).layout.bounds;
  const ground = groundSurvey(read, land, travel, [])(bounds);
  assert.ok(typeof ground !== "string", String(ground));
  if (ground.cut.length + ground.fill.length) house.ground = ground;
  console.log("DESIGN_GROUND", ground.cut.length, ground.fill.length, JSON.stringify(plot.rejected));
  const outside = surroundings(b, bounds);
  const { items } = plannedNeeds(house, b, land);
  for (const [item, n] of Object.entries(items)) await cmd(`give LabAtlas ${item} ${n}`);
  await cmd("give LabAtlas iron_pickaxe\ngive LabAtlas bread 16\ngive LabAtlas iron_axe" + (scene === "rough" ? "\ngive LabAtlas iron_shovel\ngive LabAtlas cobblestone 64" : ""));
  await prefill(b, house, land, cmd);
  savePlannedHouse(house);
  const trouble = scene === "break" ? troubles(b, land, cmd) : undefined;
  const skills = new Skills(b, { build: area, mine: area, travel, home: [24, -60, 2], dimension: b.game.dimension } as never, () => home.ready());
  const started = Date.now(), limit = started + Number(process.env.LAB_TIMEOUT ?? 1500) * 1000 - 60000;
  let idle = 0;
  while (Date.now() < limit) {
    // Every slice starts from the files, as after a restart.
    house = plannedHouse()!;
    let result;
    try {
      result = await buildPlannedHouse(house, { bot: b, skills, land, halted: () => false }, trouble ? 20 : 60);
    } catch (error) {
      console.log("DESIGN_ERROR", String(error));
      result = { status: "waiting", progress: 0, error: String(error) };
      await delay(500);
    }
    const needs = plannedNeeds(house, b, land);
    console.log("DESIGN_SLICE", Math.round((Date.now() - started) / 1000), needs.placed + "/" + needs.total, JSON.stringify(result).slice(0, 400));
    if (result.failure || result.error) dump(b, house, land);
    if (result.status === "complete") break;
    if (trouble && result.status !== undefined) await trouble.next(result as { error?: string });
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
  const changed = [...surroundings(b, bounds)].filter(([at, name]) => outside.get(at) !== name && !(house.stats!.moved && Number(at.split(" ")[1]) < bounds[1] && ["dirt", "cobblestone"].includes(name)));
  assert.deepEqual(changed, [], "blocks beside the plot changed");
  const left = Object.values(b.entities).filter((e) => e.name === "item").map((e) => e.getDroppedItem()?.name + " " + e.position.floored());
  const cells = new Set(layout.cells.map((c) => c.at.join()));
  const litter: string[] = [];
  for (let x = bounds[0] - 2; x <= bounds[3] + 2; x++) for (let z = bounds[2] - 2; z <= bounds[5] + 2; z++) for (let y = bounds[1]; y <= bounds[4]; y++)
    if (!cells.has([x, y, z].join()) && !air(read(new Vec3(x, y, z)))) litter.push([read(new Vec3(x, y, z)), x, y, z].join(" "));
  console.log("DESIGN_STATS", JSON.stringify(house.stats), "drops", left.join("; "), "trouble", trouble?.done.join(", "));
  assert.deepEqual(litter, [], "blocks left on the plot");
  if (trouble) for (const what of ["unanswered walls", "lost walls", "unanswered roof", "lost roof", "guest", "full", "emptied"]) assert.ok(trouble.done.includes(what), "never tried: " + what);
  console.log("DESIGN_OK", style, Math.round((Date.now() - started) / 1000) + "s");
}
