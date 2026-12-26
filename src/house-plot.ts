import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import { runtimePath } from "./runtime-state.ts";
import { air, inside, pos, xyz, type Box, type Point } from "./world.ts";
import { permitted, type Land } from "./land.ts";
import { compileHouse, type HouseLayout, type HouseProject } from "./house.ts";
import { buildPlan, loadBuildJournal, saveBuildJournal, settleJournal, verifyHouse } from "./house-build.ts";
import { designHouse, type Brief, type Design } from "./house-design.ts";
import { eligibleFace, houseRemainder } from "./house-site.ts";
import { placeHouseCell, runHouseBuildSlice, runtimeHouseReader } from "./house-place.ts";
import { checkBuilder, dryStand, reachHouseBlock, walkHouse } from "./house-approach.ts";
import { groundSurvey, groundWork, grown, levelGround, room, solid, weeds, type Ground } from "./house-ground.ts";
import { APRON, buildStages, forecourt, late, type BuildOrder } from "./house-schedule.ts";
import { temporaryCell } from "./house-scaffold.ts";
import { houseRecipes, productionBill } from "./house-production.ts";
import {
  runControlAction,
  supervisorForBot,
  withControlLease,
  type Skills,
} from "./skills.ts";
import type { ControlSupervisor } from "./supervisor.ts";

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
  /** Intent for a step that has not yet been confirmed in the world. */
  temporaryPending?: { at: Point; before: number };
  /** Earth to move before building; kept until the plot is level. */
  ground?: Ground;
  /** Attempts in a row that moved nothing on the plot. */
  stalled?: number;
  order?: BuildOrder;
  stats?: BuildStats;
};
export type BuildStats = {
  started: number;
  finished?: number;
  stage?: string;
  slices: number;
  /** Blocks laid and temporary blocks put up, including repeated ones. */
  placed: number;
  temporaryPlaced: number;
  temporaryPeak: number;
  moved: number;
  /** Blocks that had gone missing or were taken out to be laid again. */
  repaired: number;
  /** Times a block could not be laid and the work went on elsewhere. */
  replanned: number;
  dropsLeft: number;
};

const file = () => runtimePath("house-design.json");
const journalFile = () => runtimePath("house-design-build.json");
const avoidFile = () => runtimePath("house-avoid.json");
/** Plots whose ground could not be made ready. */
export const badPlots = (): Box[] => existsSync(avoidFile()) ? JSON.parse(readFileSync(avoidFile(), "utf8")) : [];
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

/** `dirt` is the filling at hand; with stone about, cobblestone makes up the rest. */
export function choosePlot(...input: Parameters<typeof plotSearch>) {
  const search = plotSearch(...input);
  for (;;) {
    const step = search.next();
    if (step.done) return step.value;
  }
}

/** The same choice in short pieces, so that the connection stays alive. */
export async function choosePlotSlowly(...input: Parameters<typeof plotSearch>) {
  const search = plotSearch(...input);
  let since = Date.now();
  for (;;) {
    const step = search.next();
    if (step.done) return step.value;
    if (Date.now() - since < 40) continue;
    await new Promise<void>((ok) => setImmediate(ok));
    since = Date.now();
  }
}

function* plotSearch(design: Design, base: Vec3, read: Read, land: Land, travel: Box, avoid: Box[], dirt = 0, wild?: (p: Vec3) => boolean) {
  const options: { origin: Point; rotation: number; box: Box; score: number }[] = [];
  const reach = 40;
  for (const rotation of [0, 90, 180, 270]) {
    const probe = designLayout(design, [0, 0, 0], rotation);
    const [w, h, d] = probe.size;
    const door = probe.mainDoorLower[0];
    for (const area of land.estate)
      for (let x = Math.max(area[0], base.x - reach); x <= Math.min(area[3] - w + 1, base.x + reach); x += 2)
        for (let z = Math.max(area[2], base.z - reach); z <= Math.min(area[5] - d + 1, base.z + reach); z += 2)
          for (let y = Math.max(area[1], base.y - 6); y <= Math.min(area[4] - h + 1, base.y + 6); y++) {
            const centre = new Vec3(x + w / 2, y, z + d / 2), entry = new Vec3(x + door[0], y, z + door[2]);
            // The entrance should look towards the existing home.
            const turned = centre.distanceTo(base) - entry.distanceTo(base);
            options.push({ origin: [x, y, z], rotation, box: [x, y, z, x + w - 1, y + h - 1, z + d - 1], score: turned - centre.distanceTo(base) - 2 * Math.abs(y - base.y) });
          }
  }
  options.sort((a, b) => b.score - a.score);
  const survey = groundSurvey(read, land, travel, avoid, { grown: wild });
  const rejected: Record<string, number> = {};
  let best: { origin: Point; rotation: number; ground: Ground; score: number } | undefined;
  for (const { origin, rotation, box, score } of options) {
    // Earthwork only lowers a score, so the rest cannot win any more.
    if (best && score <= best.score) break;
    yield;
    const ground = survey(box);
    const problem = typeof ground === "string" ? ground
      // Some of the dug earth is always lost.
      : !design.brief.stone && ground.fill.length > dirt + Math.floor(ground.cut.length * 0.7) ? "too little earth" : undefined;
    if (problem || typeof ground === "string") {
      rejected[problem!] = (rejected[problem!] ?? 0) + 1;
      continue;
    }
    const total = score - 0.15 * groundWork(ground);
    if (!best || total > best.score) best = { origin, rotation, ground, score: total };
  }
  if (best) return { origin: best.origin, rotation: best.rotation, ground: best.ground, rejected };
  throw Error("no level plot for the house: " + JSON.stringify(rejected));
}

export type BuildOptions = {
  bot: Bot;
  skills: Skills;
  land: Land;
  halted: () => boolean;
  supervisor?: ControlSupervisor;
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

/** Reconcile a saved placement intent without claiming an unconfirmed block.
 * Once the server confirmed the placement, the count no longer matters: a
 * dropped block may have been picked up on the way. */
export function reconcileTemporaryPlacement(house: PlannedHouse, actual: string | undefined, count: number, confirmed = false) {
  const pending = house.temporaryPending;
  if (!pending) return false;
  if (!actual) throw Error("pending house step not loaded");
  const placed = actual === stepBlock(house);
  if (placed) {
    if (!confirmed && count !== pending.before - 1) throw Error("house step inventory needs reconciliation");
    if (!house.temporary.some(p=>p.join()===pending.at.join())) house.temporary.push(pending.at);
  } else if (!air(actual)) throw Error("house step placement conflict");
  delete house.temporaryPending;
  return placed;
}

/** Items still to be placed, including steps that are not up yet. */
export function plannedNeeds(
  house: PlannedHouse,
  bot: Bot,
  land: Land,
  opened = openPlannedHouse(house, bot, land),
) {
  const { design, layout, plan, reader } = opened;
  const remaining = houseRemainder(plan, reader);
  if (remaining.unknown) throw Error("house volume not loaded");
  const items = { ...remaining.items };
  const temporary = stepBlock(house);
  let now: Record<string, number> | undefined;
  if (house.ground) {
    // Dug earth goes into the holes; stone makes up what is still short.
    const cut = house.ground.cut.filter((p) => !air(bot.blockAt(pos(p))?.name)).length;
    const holes = house.ground.fill.filter((p) => !solid(bot, p)).length;
    const dirt = bot.inventory.items().reduce((n, i) => n + (i.name === "dirt" ? i.count : 0), 0);
    // Bring it along at the start: the plot may be hard to leave half dug.
    const short = holes - dirt - Math.floor(cut * 0.6);
    now = short > 0 ? { [house.brief.stone ? "cobblestone" : "dirt"]: short } : {};
  }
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

export function plannedHouseEvidence(house: PlannedHouse, bot: Bot, land: Land, stock?: Record<string, number>) {
  const opened = openPlannedHouse(house, bot, land);
  let placed: number | undefined;
  try {
    placed = loadBuildJournal(opened.plan, journalFile()).verified.length;
  } catch {
    // A journal for another layout cannot serve as a placement receipt.
  }
  const saved = {
    placed,
    total: opened.plan.cells.length,
    phase: house.stats?.stage,
    procurementTargets: undefined,
  };
  if (!stock || house.status === "done") return saved;
  const { reader, plan } = opened;
  if (plan.cells.some((cell) => !reader.allowed(cell) || !reader.read(cell))) return saved;
  const needs = plannedNeeds(house, bot, land, opened);
  return {
    ...saved,
    placed: needs.placed,
    procurementTargets: productionBill(needs.now, stock,
      houseRecipes(house.brief.wood, house.brief.accent)).raw,
  };
}

/** One spell of work. The record is saved however it ends. */
export async function buildPlannedHouse(house: PlannedHouse, options: BuildOptions, seconds: number) {
  const before = house.stats?.moved ?? 0;
  let given = false;
  // Ground that cannot be made ready is given up for another plot.
  const stalled = (error?: string) => {
    if (!house.ground || !error || (house.stats?.moved ?? 0) > before || /unsafe|stopped|water$|no pickaxe|no filling|inventory full/.test(error)) return;
    house.stalled = (house.stalled ?? 0) + 1;
    if (house.stalled < 5) return;
    const { size } = designLayout(designHouse(house.brief), house.origin, house.rotation), [x, y, z] = house.origin;
    writeFileSync(avoidFile(), JSON.stringify([...badPlots(), [x, y - 4, z, x + size[0] - 1, y + size[1], z + size[2] - 1]]) + "\n", { mode: 0o600 });
    rmSync(file(), { force: true });
    given = true;
    console.log("HOUSE_PLOT_GIVEN_UP", house.origin.join(), error);
  };
  try {
    const result = await buildSlice(house, options, seconds);
    if (result.status === "waiting") stalled(result.error);
    return result;
  } catch (error) {
    stalled(String(error));
    throw error;
  } finally {
    if (!given) savePlannedHouse(house);
  }
}

async function buildSlice(house: PlannedHouse, options: BuildOptions, seconds: number) {
  const { bot, skills, land, halted } = options;
  return await withControlLease(
    bot,
    options.supervisor ?? skills.supervisor ?? supervisorForBot(bot),
    async (lease) => {
  const { design, layout, plan, reader } = openPlannedHouse(house, bot, land);
  const [x0, y0, z0, x1, y1, z1] = layout.bounds;
  const around = (p: Vec3) => p.x >= x0 - APRON - 1 && p.x <= x1 + APRON + 2 && p.z >= z0 - APRON - 1 && p.z <= z1 + APRON + 2;
  const stand = (p: Vec3) => around(p) && p.y >= y0 - 1 && p.y <= y1 + 2 && permitted(land, p.floored(), "home");
  const mayEdit = (at: Point) => inside(skills.z.travel, pos(at)) && permitted(land, pos(at), "home");
  const stages = buildStages(design, layout);
  if ([...plan.cells.map(c=>c.at), ...stages.flatMap(stage=>stage.up),
      ...house.temporary, ...(house.ground?.cut ?? []), ...(house.ground?.fill ?? []),
      ...(house.ground?.logs ?? []), ...(house.ground?.leaves ?? [])].some(at=>!mayEdit(at))) {
    throw Error("house plot permissions changed");
  }
  const until = Date.now() + seconds * 1000;
  const check = () => checkBuilder(skills, halted);
  const over = () => Date.now() > until || halted();
  const stats = house.stats ??= { started: Date.now(), slices: 0, placed: 0, temporaryPlaced: 0, temporaryPeak: 0, moved: 0, repaired: 0, replanned: 0, dropsLeft: 0 };
  stats.slices++;
  let progress = 0;
  const tool = (kind: string) => bot.inventory.items().find((i) => i.name.endsWith(kind));

  /** Pick up what our own digging left on the plot. */
  const gather = async (allowed: (p: Vec3) => boolean, limit = until) => {
    const drops = () => Object.values(bot.entities).filter((e) => e.name === "item" && e.isValid && around(e.position) && e.position.y > y0 - 4 && e.position.y < y1 + 3);
    const tried = new Set<number>();
    for (let i = 0; i < 40 && Date.now() < limit && !halted(); i++) {
      const drop = drops().filter((e) => !tried.has(e.id) && room(bot, e.getDroppedItem()?.name ?? ""))
        .sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position))[0];
      if (!drop) break;
      tried.add(drop.id);
      const at = drop.position.floored(), stands: Vec3[] = [];
      for (const y of [0, 1, -1]) for (const x of [0, 1, -1]) for (const z of [0, 1, -1]) {
        const feet = at.offset(x, y, z);
        if (Math.hypot(feet.x + 0.5 - drop.position.x, feet.z + 0.5 - drop.position.z) <= 1.2 && allowed(feet) && dryStand(bot, feet)) stands.push(feet);
      }
      if (!stands.length) continue;
      try { await walkHouse(skills, stands, allowed, 6000, halted); } catch {
        check();
        lease?.check();
      }
      for (let n = 0; n < 6 && drop.isValid; n++)
        await runControlAction(bot, () => delay(100), { cleanup: "control" });
    }
    stats.dropsLeft = drops().length;
  };

  /** Clear plants, snow and the leaves of a neighbouring tree from a cell. One that cannot be reached now is left for later. */
  const weed = async (at: Point) => {
    const p = pos(at), block = bot.blockAt(p);
    if (!mayEdit(at) || !block || !(weeds.test(block.name) || grown(bot, p))) return false;
    check();
    try {
      await reachHouseBlock(skills, p, stand, halted, () => true, true, true);
      const current = bot.blockAt(p);
      if (!current || current.name !== block.name || !(weeds.test(current.name) || grown(bot,p))) return false;
      check();
      await runControlAction(bot, () => bot.dig(current, true), {
        cleanup: "dig",
      });
      await runControlAction(bot, () => delay(100), { cleanup: "dig" });
    } catch (error) {
      if (error instanceof Error && error.name === "ControlStaleError")
        throw error;
      lease?.check();
      check();
      console.log("HOUSE_WEED_SKIP", at.join(), block.name, String(error).slice(0, 120));
    }
    return air(bot.blockAt(p)?.name);
  };

  // Work paths stay on the plot, so walk there first by an ordinary route.
  if (!around(bot.entity.position) || (!house.ground && !stand(bot.entity.position))) {
    const here = bot.entity.position.floored();
    const x = Math.min(x1 + APRON, Math.max(x0 - APRON, here.x)), z = Math.min(z1 + APRON, Math.max(z0 - APRON, here.z));
    await runControlAction(
      bot,
      () => skills.go(house.ground ? new pf.goals.GoalNearXZ(x, z, 1) : new pf.goals.GoalNear(x, y0, z, 1)),
      { cleanup: "control" },
    );
  }

  if (house.ground) {
    stats.stage = "ground";
    const result = await levelGround(house.ground, {
      bot, skills, floor: y0, halted, over, gather,
      stand: (p) => around(p) && permitted(land, p.floored(), "home"),
      filling: () => skills.count("dirt") || !house.brief.stone ? "dirt" : "cobblestone",
      place: (at, item, from) => placeHouseCell(bot, skills, temporaryCell(layout, at, item), item, undefined, undefined, from, halted),
      done: () => { progress++; stats.moved++; delete house.stalled; },
    });
    if (result) return { ...result, stage: "ground", progress };
    // From here on the same cells may hold the house and are never dug again.
    delete house.ground;
    savePlannedHouse(house);
  }

  const journal = loadBuildJournal(plan, journalFile());
  const step = stepBlock(house);
  const reconcileStep = (confirmed = false) => {
    const pending = house.temporaryPending;
    if (!pending) return;
    const at = pending.at, key = at.join();
    if (!mayEdit(at) || !stages.some(stage=>stage.up.some(p=>p.join()===key)))
      throw Error("unapproved pending house step");
    if (reconcileTemporaryPlacement(house,bot.blockAt(pos(at),false)?.name,skills.count(step),confirmed)) {
      stats.temporaryPeak = Math.max(stats.temporaryPeak, house.temporary.length);
      stats.temporaryPlaced++;
    }
    savePlannedHouse(house);
  };
  reconcileStep();
  const temporary = new Set(house.temporary.map(String));
  // The platform stands where furniture will go. That is neither a conflict nor furniture.
  const now = settleJournal(plan, journal, {
    ...reader, count: (item) => skills.count(item),
    read: (c) => {
      const seen = reader.read(c);
      return seen?.name === step && c.name !== step && temporary.has(c.at.join()) ? { name: "air", state: {} } : seen;
    },
  });
  const foreign = new Set<string>();
  for (const i of now.conflicts) {
    const cell = plan.cells[i];
    if (!await weed(cell.at)) for (const n of [i, plan.pairPrimary.get(i) ?? i]) foreign.add(plan.cells[n].at.join());
  }
  for (const i of now.redo) {
    const half = [i, plan.pairPrimary.get(i) ?? i].map((n) => bot.blockAt(pos(plan.cells[n].at))).find((b) => b && !air(b.name));
    if (!half) continue;
    await reachHouseBlock(skills, half.position, stand, halted, (feet) => !feet.floored().equals(half.position.offset(0, 1, 0)), true, true);
    const dig = tool("_axe");
    if (dig)
      await runControlAction(bot, () => bot.equip(dig, "hand"), {
        cleanup: "use",
      });
    await runControlAction(bot, () => bot.dig(half, true), {
      cleanup: "dig",
    });
    await runControlAction(bot, () => delay(150), { cleanup: "dig" });
    await gather(stand);
  }
  if (now.changed) {
    stats.repaired += now.lost.length + now.redo.length;
    console.log("HOUSE_SETTLED", JSON.stringify({ lost: now.lost.length, retry: now.retry, redo: now.redo.length, conflicts: foreign.size }));
    saveBuildJournal(journalFile(), journal);
  }

  const furnished = !house.temporary.length && plan.cells.some((c) => late(c.name) && reader.read(c)?.name === c.name);
  for (const stage of stages) {
    const allowed = (p: Vec3) => stand(p) && stage.stand(p);
    let taken = 0;
    // Only blocks we recorded are dug.
    for (const at of stage.down.filter((p) => house.temporary.some((q) => q.join() === p.join()))) {
      if (over()) return { status: "continue" as const, stage: stage.name, progress };
      stats.stage = stage.name;
      const block = bot.blockAt(pos(at));
      if (!block) throw Error("house volume not loaded");
      if (block.name === step) {
        check();
        const dig = tool(house.brief.stone ? "_pickaxe" : "_axe");
        if (!dig && house.brief.stone) return { status: "waiting" as const, stage: stage.name, error: "no pickaxe for the steps", item: "stone_pickaxe", progress };
        if (!room(bot, step)) return { status: "waiting" as const, stage: stage.name, error: "inventory full", full: true, progress };
        await reachHouseBlock(skills, pos(at), (p) => stand(p) && !p.floored().equals(pos(at).offset(0, 1, 0)), halted, stage.dig ?? stage.stand, true, true);
        if (dig)
          await runControlAction(bot, () => bot.equip(dig, "hand"), {
            cleanup: "use",
          });
        check();
        const current = bot.blockAt(pos(at),false);
        if (!current || current.name!==step) throw Error("house step changed before removal");
        await runControlAction(bot, () => bot.dig(current, true), {
          cleanup: "dig",
        });
        await runControlAction(bot, () => delay(150), { cleanup: "dig" });
        if (!air(bot.blockAt(pos(at))?.name)) throw Error("step removal unconfirmed");
        progress++;
        taken++;
      }
      house.temporary = house.temporary.filter((p) => p.join() !== at.join());
      savePlannedHouse(house);
    }
    if (taken) await gather(allowed);
    const open = () => plan.cells.some((c) => stage.includes(c) && air(reader.read(c)?.name));
    // An unfinished operation belongs to one stage; the others must not wait on it.
    const pending = () => !!journal.pending && stage.includes(plan.cells[journal.pending.index]);
    if (!open() && !pending()) continue;
    stats.stage = stage.name;
    // After a restart the builder may still be on the roof: come down first.
    if (!allowed(bot.entity.position)) await walkHouse(skills, [pos(forecourt(design, layout))], stand, 30000, halted);
    let missing: string | undefined, failure: string | undefined;
    const work = () => runHouseBuildSlice({
      bot, skills, layout, plan, journalFile: journalFile(), journal, zones: land, halted, allowedStand: allowed,
      available: (item) => {
        if (skills.count(item) > 0) return true;
        missing ??= item;
        return false;
      },
      deferred: (cell) => !stage.includes(cell) || foreign.has(cell.at.join()),
      priority: (cell) => {
        if (!eligibleFace(cell, reader.readAt)) return Infinity;
        const p = pos(cell.at), here = bot.entity.position;
        return (p.y - y0) * (house.order === "layers" ? 1000 : 4) + Math.hypot(p.x + 0.5 - here.x, p.z + 0.5 - here.z);
      },
      skipFailed: (cell, error) => {
        failure = cell.local.join() + " " + cell.name + ": " + String(error).slice(0, 160);
        return /no legal placement|Server refused|rollback/.test(String(error));
      },
      onSkipped: (cell, error) => {
        stats.replanned++;
        console.log("DESIGN_SKIP", cell.local.join(), cell.name, String(error).slice(0, 160));
      },
    }, Math.max(1, (until - Date.now()) / 1000));
    let result: Awaited<ReturnType<typeof work>> | undefined;
    // A block lost from a furnished house can often be put back from the floor.
    if (furnished && stage.up.length) {
      result = await work();
      progress += result.progress;
      stats.placed += result.progress;
    }
    if (open() || pending()) {
      if (!journal.pending)
        for (const at of stage.up) {
          if (over()) return { status: "continue" as const, stage: stage.name, progress };
          await weed(at);
          // Furniture or a stranger's block may already be there.
          if (!air(bot.blockAt(pos(at))?.name)) continue;
          if (!skills.count(step)) return { status: "waiting" as const, stage: stage.name, error: "house stock missing", item: step, progress };
          check();
          house.temporaryPending = { at, before: skills.count(step) };
          savePlannedHouse(house);
          let confirmed = false;
          try {
            await placeHouseCell(bot, skills, temporaryCell(layout, at, step), step, undefined, undefined, allowed, halted);
            confirmed = true;
          } finally {
            reconcileStep(confirmed);
          }
          progress++;
        }
      missing = failure = undefined;
      result = await work();
      progress += result.progress;
      stats.placed += result.progress;
    }
    if (open() || pending())
      return { status: result!.status, stage: stage.name, error: result!.error, item: missing, failure, progress };
  }
  // The last pieces are worth a few seconds more.
  await gather(stand, Math.max(until, Date.now() + 20000));
  const verification = verifyHouse(layout, reader, plan);
  const complete = verification.complete && !house.temporary.length && !house.temporaryPending;
  if (complete) {
    house.status = "done";
    stats.finished = Date.now();
    delete stats.stage;
  }
  return { status: complete ? "complete" as const : "waiting" as const,
    error: verification.firstIssue ?? (complete ? undefined : "temporary house steps remain"), conflicts: [...foreign], progress, verification };
    },
    { category: "use", label: "house-plot" },
  );
}
