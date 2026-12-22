import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import { runtimePath } from "./runtime-state.ts";
import { air, inside, pos, xyz, type Box, type Point } from "./world.ts";
import { permitted, type Land } from "./land.ts";
import { compileHouse, type HouseLayout, type HouseProject } from "./house.ts";
import { buildPlan, loadBuildJournal, verifyHouse } from "./house-build.ts";
import { designHouse, type Brief, type Design } from "./house-design.ts";
import { eligibleFace, houseRemainder } from "./house-site.ts";
import { placeHouseCell, runHouseBuildSlice, runtimeHouseReader } from "./house-place.ts";
import { checkBuilder, reachHouseBlock, walkHouse } from "./house-approach.ts";
import { APRON, buildStages, forecourt } from "./house-schedule.ts";
import { temporaryCell } from "./house-scaffold.ts";
import type { Skills } from "./skills.ts";

type Read = (p: Vec3) => string | undefined;
export type PlannedHouse = {
  version: 1;
  id: string;
  brief: Brief;
  origin: Point;
  rotation: number;
  status: "building" | "done";
  /** Steps and decking we placed ourselves and must take away again. */
  temporary: Point[];
};

const file = () => runtimePath("house-design.json");
const journalFile = () => runtimePath("house-design-build.json");
export const plannedHouse = (): PlannedHouse | undefined =>
  existsSync(file()) ? JSON.parse(readFileSync(file(), "utf8")) : undefined;
export function savePlannedHouse(house: PlannedHouse) {
  writeFileSync(file() + ".tmp", JSON.stringify(house) + "\n", { mode: 0o600 });
  renameSync(file() + ".tmp", file());
}

export function designLayout(design: Design, origin: Point, rotation: number, id = "design"): HouseLayout {
  const { roles, blueprint, brief } = design;
  const project: HouseProject = {
    id, generated: true, status: "in_progress", phase: "construction", blueprint: "",
    size: blueprint.bounds.size,
    palette: {
      wood: { preferred: brief.wood, alternative: brief.accent ?? brief.wood, selected: null },
      wall: roles.wall,
      roof: { preferred: roles.roof.block, alternatives: [], selected: null },
    },
    plot: { marker: origin, knownHorizontalBounds: [0, 0, 0, 0], candidateOrigin: origin, confirmedOrigin: origin, rotation },
  };
  return compileHouse(project, blueprint);
}

const footing = /^(grass_block|dirt|coarse_dirt|podzol|rooted_dirt|stone|andesite|diorite|granite|sandstone|(\w+_)?terracotta)$/;
export const weeds = /^(short_grass|tall_grass|fern|large_fern|dead_bush|dandelion|poppy|azure_bluet|oxeye_daisy|cornflower|snow)$/;

/** A level, empty, permitted plot. The apron keeps room to walk around. */
export function plotProblem(box: Box, read: Read, land: Land, travel: Box, avoid: Box[]): string | undefined {
  const [x0, y0, z0, x1, y1, z1] = box;
  const wide: Box = [x0 - APRON, y0, z0 - APRON, x1 + APRON, y1, z1 + APRON];
  if (avoid.some((a) => wide[0] <= a[3] && wide[3] >= a[0] && wide[1] <= a[4] && wide[4] >= a[1] && wide[2] <= a[5] && wide[5] >= a[2]))
    return "occupied";
  for (let x = wide[0]; x <= wide[3]; x++)
    for (let z = wide[2]; z <= wide[5]; z++) {
      const own = x >= x0 && x <= x1 && z >= z0 && z <= z1;
      const ground = new Vec3(x, y0 - 1, z);
      if (!inside(travel, ground) || !permitted(land, ground, "home")) return "not permitted";
      const name = read(ground);
      if (name === undefined) return "unloaded";
      if (!footing.test(name)) return "uneven ground";
      for (let y = y0; y <= (own ? y1 : y0 + 2); y++) {
        const p = new Vec3(x, y, z), here = read(p);
        if (!permitted(land, p, "home") || (own && !permitted(land, p, "estate"))) return "not permitted";
        if (here === undefined) return "unloaded";
        if (!air(here) && !(y <= y0 + 1 && weeds.test(here))) return "obstructed";
      }
    }
}

export function choosePlot(design: Design, base: Vec3, read: Read, land: Land, travel: Box, avoid: Box[]) {
  const options: { origin: Point; rotation: number; score: number }[] = [];
  const reach = 40;
  for (const rotation of [0, 90, 180, 270]) {
    const probe = designLayout(design, [0, 0, 0], rotation);
    const [w, h, d] = probe.size;
    const door = probe.mainDoorLower[0];
    for (const area of land.estate)
      for (let x = Math.max(area[0], base.x - reach); x <= Math.min(area[3] - w + 1, base.x + reach); x += 2)
        for (let z = Math.max(area[2], base.z - reach); z <= Math.min(area[5] - d + 1, base.z + reach); z += 2)
          for (let y = Math.max(area[1], base.y - 3); y <= Math.min(area[4] - h + 1, base.y + 3); y++) {
            if (!footing.test(read(new Vec3(x, y - 1, z)) ?? "")) continue;
            const centre = new Vec3(x + w / 2, y, z + d / 2), entry = new Vec3(x + door[0], y, z + door[2]);
            // The entrance should look towards the existing home.
            const turned = centre.distanceTo(base) - entry.distanceTo(base);
            options.push({ origin: [x, y, z], rotation, score: turned - centre.distanceTo(base) - 2 * Math.abs(y - base.y) });
          }
  }
  options.sort((a, b) => b.score - a.score);
  const rejected: Record<string, number> = {};
  for (const { origin, rotation } of options) {
    const { bounds } = designLayout(design, origin, rotation);
    const problem = plotProblem(bounds, read, land, travel, avoid);
    if (!problem) return { origin, rotation, rejected };
    rejected[problem] = (rejected[problem] ?? 0) + 1;
  }
  throw Error("no level plot for the house: " + JSON.stringify(rejected));
}

export type BuildOptions = {
  bot: Bot;
  skills: Skills;
  land: Land;
  halted: () => boolean;
};

export function openPlannedHouse(house: PlannedHouse, bot: Bot, land: Land) {
  const design = designHouse(house.brief);
  const layout = designLayout(design, house.origin, house.rotation, house.id);
  const plan = buildPlan(layout);
  const reader = runtimeHouseReader(bot, layout, land);
  return { design, layout, plan, reader };
}

/** Without stone nearby the steps are planks. */
const stepBlock = (house: PlannedHouse) => house.brief.stone ? "cobblestone" : house.brief.wood + "_planks";

/** Items still to be placed, including steps that are not up yet. */
export function plannedNeeds(house: PlannedHouse, bot: Bot, land: Land) {
  const { design, layout, plan, reader } = openPlannedHouse(house, bot, land);
  const remaining = houseRemainder(plan, reader);
  if (remaining.unknown) throw Error("house volume not loaded");
  const items = { ...remaining.items };
  const temporary = stepBlock(house);
  let now: Record<string, number> | undefined;
  for (const stage of buildStages(design, layout)) {
    if (!plan.cells.some((c) => stage.includes(c) && air(reader.read(c)?.name))) continue;
    const steps = stage.up.filter((p) => bot.blockAt(pos(p))?.name !== temporary).length;
    if (steps) items[temporary] = (items[temporary] ?? 0) + steps;
    if (now) continue;
    // The stage at hand: enough to stock up for one spell of work.
    now = steps ? { [temporary]: steps } : {};
    plan.cells.forEach((c, i) => {
      const { secondary, item } = plan.meta[i];
      if (!secondary && stage.includes(c) && air(reader.read(c)?.name)) now![item] = (now![item] ?? 0) + 1;
    });
  }
  return { items, now: now ?? {}, placed: remaining.placed, total: plan.cells.length };
}

export async function buildPlannedHouse(house: PlannedHouse, options: BuildOptions, seconds: number) {
  const { bot, skills, land, halted } = options;
  const { design, layout, plan, reader } = openPlannedHouse(house, bot, land);
  const [x0, y0, z0, x1, y1, z1] = layout.bounds;
  const stand = (p: Vec3) =>
    p.x >= x0 - APRON - 1 && p.x <= x1 + APRON + 2 && p.z >= z0 - APRON - 1 && p.z <= z1 + APRON + 2 &&
    p.y >= y0 - 1 && p.y <= y1 + 2 && permitted(land, p.floored(), "home");
  const until = Date.now() + seconds * 1000;
  const check = () => checkBuilder(skills, halted);
  const journal = loadBuildJournal(plan, journalFile());

  // Work paths stay on the plot, so walk there first by an ordinary route.
  if (!stand(bot.entity.position)) {
    const here = bot.entity.position.floored();
    const x = Math.min(x1 + APRON, Math.max(x0 - APRON, here.x)), z = Math.min(z1 + APRON, Math.max(z0 - APRON, here.z));
    await skills.go(new pf.goals.GoalNear(x, y0, z, 1));
  }

  if (!journal.pending)
    for (const cell of plan.cells) {
      const block = bot.blockAt(pos(cell.at));
      if (!block || !weeds.test(block.name)) continue;
      check();
      await reachHouseBlock(skills, pos(cell.at), stand, halted, () => true, true, true);
      await bot.dig(block, true);
      await delay(100);
    }

  const step = stepBlock(house);
  let progress = 0;
  for (const stage of buildStages(design, layout)) {
    const allowed = (p: Vec3) => stand(p) && stage.stand(p);
    // Only blocks we recorded are dug.
    for (const at of stage.down.filter((p) => house.temporary.some((q) => q.join() === p.join()))) {
      if (Date.now() > until || halted()) return { status: "continue" as const, progress };
      const block = bot.blockAt(pos(at));
      if (!block) throw Error("house volume not loaded");
      if (block.name === step) {
        check();
        const tool = bot.inventory.items().find((i) => i.name.endsWith(house.brief.stone ? "_pickaxe" : "_axe"));
        if (!tool && house.brief.stone) return { status: "waiting" as const, error: "no pickaxe for the steps", item: "stone_pickaxe", progress };
        await reachHouseBlock(skills, pos(at), (p) => stand(p) && !p.floored().equals(pos(at).offset(0, 1, 0)), halted, stage.dig ?? stage.stand, true, true);
        if (tool) await bot.equip(tool, "hand");
        await bot.dig(block, true);
        await delay(150);
        if (!air(bot.blockAt(pos(at))?.name)) throw Error("step removal unconfirmed");
        progress++;
      }
      house.temporary = house.temporary.filter((p) => p.join() !== at.join());
      savePlannedHouse(house);
    }
    const open = () => plan.cells.some((c) => stage.includes(c) && air(reader.read(c)?.name));
    if (!open() && !journal.pending) continue;
    // After a restart the builder may still be on the roof: come down first.
    if (!allowed(bot.entity.position)) await walkHouse(skills, [pos(forecourt(design, layout))], stand, 30000, halted);
    if (!journal.pending)
      for (const at of stage.up) {
        if (Date.now() > until || halted()) return { status: "continue" as const, progress };
        if (bot.blockAt(pos(at))?.name === step) continue;
        if (!skills.count(step)) return { status: "waiting" as const, error: "house stock missing", item: step, progress };
        check();
        if (!house.temporary.some((p) => p.join() === at.join())) {
          house.temporary.push(at);
          savePlannedHouse(house);
        }
        await placeHouseCell(bot, skills, temporaryCell(layout, at, step), step, undefined, undefined, allowed, halted);
        progress++;
      }
    let missing: string | undefined, failure: string | undefined;
    const result = await runHouseBuildSlice({
      bot, skills, layout, plan, journalFile: journalFile(), journal, zones: land, halted, allowedStand: allowed,
      available: (item) => {
        if (skills.count(item) > 0) return true;
        missing ??= item;
        return false;
      },
      deferred: (cell) => !stage.includes(cell),
      priority: (cell) => {
        if (!eligibleFace(cell, reader.readAt)) return Infinity;
        const p = pos(cell.at), here = bot.entity.position;
        return (p.y - y0) * 4 + Math.hypot(p.x + 0.5 - here.x, p.z + 0.5 - here.z);
      },
      skipFailed: (cell, error) => {
        failure = cell.local.join() + " " + cell.name + ": " + String(error).slice(0, 160);
        return /no legal placement|Server refused|rollback/.test(String(error));
      },
      onSkipped: (cell, error) => console.log("DESIGN_SKIP", cell.local.join(), cell.name, String(error).slice(0, 160)),
    }, Math.max(1, (until - Date.now()) / 1000));
    progress += result.progress;
    if (open() || journal.pending)
      return { status: result.status, stage: stage.name, error: result.error, item: missing, failure, progress };
  }
  const verification = verifyHouse(layout, reader, plan);
  if (verification.complete) {
    house.status = "done";
    savePlannedHouse(house);
  }
  return { status: verification.complete ? "complete" as const : "waiting" as const, error: verification.firstIssue, progress, verification };
}
