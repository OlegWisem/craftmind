import { groundSurvey, grown, levelGround, type Ground } from "./house-ground.ts";
import { designHouse } from "./house-design.ts";
import { choosePlotSlowly } from "./house-plot.ts";
import { placeHouseCell } from "./house-place.ts";
import { clearLeafPocket, climbDown } from "./climb-down.ts";
import { climbOut } from "./climb-out.ts";
import { quickFindBlocks } from "./find-blocks.ts";
import type { CompiledCell } from "./house.ts";
import { vanilla, type ServerAdapter } from "./servers/adapter.ts";
import { runtimePath } from "./runtime-state.ts";
import { nearHouse } from "./house-clearance.ts";
import { Life } from "./life.ts";
import { guard as defend } from "./defense.ts";
import { builtNear, land, permitted, clearArea, soil, unsafeStand } from "./land.ts";
import type { Bot } from "mineflayer";
import pf from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { localPlan } from "./brain.ts";
import { serverNotice } from "./chat-origin.ts";
import {
  refreshResources,
  surveySite,
  surveyWithRoutes,
  type SiteSurvey,
  type SurveyInput,
} from "./survey.ts";
import { pathProver } from "./site-routes.ts";
import type { Wish } from "./house-brief.ts";
import { depletedMarks, readSurvey, surveyDue, writeSurvey } from "./survey-store.ts";
import type { Decision, Recovery } from "./brain.ts";
import { tendWheat } from "./survival.ts";
import {
  Skills,
  inventory,
  stop,
  withMoveLease,
  withControlLease,
  runControlAction,
  runWithControlLease,
  currentControlLease,
} from "./skills.ts";
import { alignTo, farmSafeStep, groundStep, walkGoal, walkLegs } from "./walk.ts";
import { collectWaterDrops, type WaterDropAccounting } from "./water-pickup.ts";
import {
  ControlStaleError,
  type ControlLease,
  type ControlSupervisor,
} from "./supervisor.ts";
import { entityTexts, isOwnGrave } from "./graves.ts";
import type { Job } from "./store.ts";
import type { FarmPass, MineTrip } from "./work-plan.ts";
import type { NightPolicy } from "./night-policy.ts";
import type { Advisor } from "./advisor.ts";
import {
  air,
  buildStage,
  materials,
  diff,
  house,
  inside,
  pos,
  stairs,
  xyz,
  type Box,
  type Point,
  type Zone,
} from "./world.ts";

const badSiteFile = () => runtimePath("home-avoid.json");
/** Sites whose ground could not be made ready. */
const badSites = (): Point[] => existsSync(badSiteFile()) ? JSON.parse(readFileSync(badSiteFile(), "utf8")) : [];
/** Kept free of the permanent house: the cabin with its strips. */
export const homeArea = (base: Vec3): Box => [base.x - 6, base.y - 12, base.z - 6, base.x + 10, base.y + 12, base.z + 14];

/** All face/edge/corner-connected logs of the same species around a root.
 * Covers 2x2 trunks, lateral/diagonal branches and adjacent trees while
 * rejecting forbidden/outside pieces instead of cutting across a boundary. */
export function connectedLogs(
  root: Vec3,
  name: string,
  read: (p: Vec3) => string | undefined,
  can: (p: Vec3) => boolean,
  maxLogs = 96,
) {
  if (read(root) !== name || !can(root)) return [];
  const out: Vec3[] = [];
  const seen = new Set<string>([root.toString()]);
  const queue: Vec3[] = [root];
  while (queue.length) {
    const v = queue.shift()!;
    if (read(v) !== name || !can(v)) continue;
    out.push(v);
    if (out.length + queue.length > maxLogs) return [];
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          if (!dx && !dy && !dz) continue;
          const n = v.offset(dx, dy, dz);
          const key = n.toString();
          if (seen.has(key)) continue;
          if (
            Math.abs(n.x - root.x) > 6 ||
            Math.abs(n.z - root.z) > 6 ||
            n.y < root.y - 2 ||
            n.y > root.y + 32
          )
            continue;
          if (read(n) !== name) continue;
          seen.add(key);
          if (!can(n)) continue;
          queue.push(n);
        }
  }
  // A same-species log just outside the bounded component means the tree was
  // truncated (or a large structure is attached); reject it instead of
  // leaving floating logs behind.
  const chosen = new Set(out.map((v) => v.toString()));
  for (const v of out)
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          if (!dx && !dy && !dz) continue;
          const n = v.offset(dx, dy, dz);
          if (read(n) === name && !chosen.has(n.toString()) && can(n))
            return [];
        }
  return out;
}

/** Number of logs of `name` that can still fit in the current inventory. */
export function logRoom(b: Bot, name: string) {
  const items = b.inventory.items();
  const stackSize =
    b.registry?.itemsByName?.[name]?.stackSize ??
    items.find((i) => i.name === name)?.stackSize ??
    64;
  const partial = items
    .filter((i) => i.name === name)
    .reduce(
      (n, i) =>
        n + Math.max(0, (i.stackSize ?? stackSize) - i.count),
      0,
    );
  let empty = 0;
  if (typeof b.inventory.emptySlotCount === "function")
    empty = b.inventory.emptySlotCount();
  else {
    const slots = (
      b.inventory as unknown as { slots?: unknown[] }
    ).slots;
    empty = Math.max(
      0,
      36 - (slots ? slots.filter(Boolean).length : items.length),
    );
  }
  return partial + Math.max(0, empty) * stackSize;
}

/** Cut highest logs first, and among one layer the nearest to the player. */
export function fellingOrder(logs: Vec3[], from: Vec3) {
  return [...logs].sort(
    (a, c) =>
      c.y - a.y ||
      a.distanceTo(from) - c.distanceTo(from) ||
      a.x - c.x ||
      a.z - c.z,
  );
}

const stateFile = runtimePath("home.json");
const woods = ["oak", "jungle", "acacia", "birch", "spruce", "dark_oak"];
const { goals, Movements } = pf;
const groundNames =
  /^(grass_block|dirt|coarse_dirt|podzol|rooted_dirt|stone|andesite|diorite|granite|sand|red_sand|(\w+_)?terracotta)$/;
const plants = new Set([
  "snow", "leaf_litter", "wildflowers", "pink_petals", "bush", "firefly_bush", "short_dry_grass", "tall_dry_grass",
  "azure_bluet", "oxeye_daisy", "cornflower", "allium", "blue_orchid", "lily_of_the_valley", "brown_mushroom", "red_mushroom",
  "red_tulip", "orange_tulip", "white_tulip", "pink_tulip", "sunflower", "lilac", "rose_bush", "peony",
  "short_grass",
  "tall_grass",
  "large_fern",
  "fern",
  "dead_bush",
  "dandelion",
  "poppy",
]);
const width = 5,
  length = 7;
const up = new Vec3(0, 1, 0);

type Site = { base: Point; marker: Point; wood: string; score: number; /** Work before building; gone once done. */ ground?: Ground; failures?: number };
type Home = {
  site: Site;
  /** Active Minecraft dimension where this home was established. */
  dimension?: string;
  timber?: boolean;
  rebuilt?: boolean;
  rebuildWood?: string;
  diamondOre?: { ore: Point; stand: Point };

  claimed: boolean;
  bed?: Point;
  pendingBed?: { at: Point; name: string; before: number };
  retiredBed?: Point;
  respawn: boolean;
  job: Job;
  tasks?: Job[];
  farm?: Point[];
  farmPass?: FarmPass;
  pantryRetryAt?: number;
  mineTrip?: MineTrip;
  blockedMineAreas?: { at: Point; retryAt: number }[];
  farmExclusion?: import("./world.ts").Box;
  cabinCleared?: boolean;
  siteFill?: Point;
  workbenchAt?: Point;
  kilnAt?: Point;
  storage?: Point[];
  pendingWater?: Point;
  composter?: Point;
  mineTried?: string[];
  mineBridges?: Point[];
  /** Solid floors under finished staircase cells; never undermine them. */
  mineFloors?: Point[];
  freshMine?: { tier: "iron" | "diamond"; path: Point[]; lights?: Point[] };
};

// Both strips are west of the cabin. Reserve the marker, bed and rear access.
export function stationSites(
  marker: Vec3,
  read: (p: Vec3) => string | undefined,
) {
  const spots: Vec3[] = [];
  for (const dx of [0, 1, -1, -2]) {
    for (const dz of [2, 3, 4, 5, 6, 1]) {
      const base = marker.offset(dx, 0, dz);
      for (const dy of [0, 1, -1]) spots.push(base.offset(0, dy, 0));
    }
  }
  const available = spots.filter(
    (p) =>
      air(read(p)) &&
      air(read(p.offset(0, 1, 0))) &&
      groundNames.test(read(p.offset(0, -1, 0)) ?? ""),
  );
  const bench = spots.find((p) => read(p) === "crafting_table") ?? available[0];
  const furnace =
    spots.find((p) => read(p) === "furnace") ??
    available.find((p) => !p.equals(bench));
  return { bench, furnace };
}

export class HomeReturnError extends Error {
  readonly retryAt?: number;

  constructor(retryAt?: number) {
    super(retryAt
      ? "Home transfer unconfirmed; retry scheduled"
      : "Home transfer blocked after two unconfirmed attempts");
    this.retryAt = retryAt;
  }
}

/** Direct natural dye sources for a wool color. Every entry is one item ->
 * one dye of that color in the server's crafting recipes; craft failures fall
 * back to ordinary sheep gathering. White is handled by chooseBedColor/gather
 * because white_wool has a dedicated gathering shortcut. */
export const BED_DYE_SOURCES: Record<string, readonly string[]> = {
  brown: ["cocoa_beans"],
  blue: ["lapis_lazuli", "cornflower"],
  red: ["poppy", "beetroot", "red_tulip", "rose_bush"],
  yellow: ["dandelion", "sunflower"],
  black: ["ink_sac"],
  green: ["cactus"],
  magenta: ["allium", "lilac"],
  light_blue: ["blue_orchid"],
  pink: ["pink_petals", "peony"],
  orange: ["orange_tulip", "torchflower"],
  light_gray: ["azure_bluet", "oxeye_daisy"],
};

export function planBedDye(
  woolCounts: Record<string, number>,
  stock: Record<string, number>,
) {
  const entries = Object.entries(woolCounts)
    .filter(([name, count]) => name.endsWith("_wool") && count > 0)
    .map(([name, count]) => [name.slice(0, -5), count] as const)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const totalWool = entries.reduce((sum, [, count]) => sum + count, 0);
  const byColor = new Map(entries);
  const candidates = [
    ...entries.map(([color]) => color),
    ...Object.keys(BED_DYE_SOURCES).filter((color) => !byColor.has(color)),
  ];
  for (const color of candidates) {
    const count = byColor.get(color) ?? 0;
    if (color === "white" || count >= 3) continue;
    const conversions = 3 - count;
    if (totalWool - count < conversions) continue;
    const dye = `${color}_dye`;
    const haveDye = stock[dye] ?? 0;
    const dyeToCraft = Math.max(0, conversions - haveDye);
    const source = (BED_DYE_SOURCES[color] ?? []).find(
      (item) => (stock[item] ?? 0) >= dyeToCraft,
    );
    if (dyeToCraft > 0 && !source) continue;
    return {
      color,
      targetWool: `${color}_wool`,
      dye,
      conversions,
      dyeToCraft,
      source: source ?? dye,
    };
  }
  return undefined;
}

export function chooseBedColor(counts: Record<string, number>) {
  const options = Object.entries(counts)
    .filter(([name, count]) => name.endsWith("_wool") && count >= 3)
    .map(([name, count]) => [name.slice(0, -5), count] as const)
    .sort(
      (a, b) =>
        b[1] - a[1] ||
        (a[0] === "white" ? -1 : 0) - (b[0] === "white" ? -1 : 0) ||
        a[0].localeCompare(b[0]),
    );
  return options[0]?.[0];
}

export class HomesteadBot {
  bot: Bot;
  ready: () => boolean;
  halted = false;
  away = false;
  activity = "";
  life = new Life();
  greet?: () => Promise<void>;
  preferredWood?: string;
  houseWish?: Wish;
  ai?: Advisor;
  nightPolicy?: NightPolicy;
  supervisor?: ControlSupervisor;

  retryAfter = 0;
  recoveryNextAt = 0;
  recoveryPending = false;
  recoverySuggestion?: { goal: string; key: string; expires: number; advice: Recovery };
  recoveryHistory: Array<{
    at: number;
    failedAction: string;
    failure: string;
    action: string;
    outcome: string;
  }> = [];
  farmRetry = 0;
  skipped = new Map<string, number>();
  server: ServerAdapter;
  allowedZone?: Zone;
  goal = "";
  priorities: string[] = [];
  progression: "basic" | "iron" | "diamond" = "basic";
  private homeReturn?: Promise<void>;
  private homeReturnAttempts = 0;
  private homeReturnRetryAt = 0;
  constructor(
    bot: Bot,
    ready: () => boolean,
    server: ServerAdapter = vanilla,
    allowedZone?: Zone,
    supervisor?: ControlSupervisor,
  ) {
    this.server = server;
    this.allowedZone = allowedZone;
    this.bot = bot;
    this.ready = ready;
    this.supervisor = supervisor;
    quickFindBlocks(bot);
  }

  private withMove<T>(
    run: (lease: ControlLease | undefined) => Promise<T>,
    label = "move",
  ): Promise<T> {
    return withMoveLease(this.bot, this.supervisor, run, { label });
  }
  private withLease<T>(
    sk: Skills | undefined,
    category: string,
    label: string,
    run: (lease: ControlLease | undefined) => Promise<T>,
  ): Promise<T> {
    return withControlLease(
      this.bot,
      this.supervisor ?? sk?.supervisor,
      run,
      { category, label },
    );
  }
  private checkLease(lease: ControlLease | undefined) {
    lease?.check();
  }

  read = (p: Vec3) => this.bot.blockAt(p, false)?.name;
  free = (p: Vec3) => air(this.read(p)) || plants.has(this.read(p) ?? "");

  // Read-only look at the loaded terrain around the player.
  survey(): SiteSurvey {
    return surveySite(this.siteInput());
  }

  // The same, with routes to resources and sites checked by the pathfinder.
  surveyRoutes() {
    return surveyWithRoutes(this.siteInput(), pathProver(this.bot));
  }

  /** The search for a home: a wide look that follows the ground and also takes
   * spots that need a little digging, filling or felling first. */
  siteInput(): SurveyInput {
    const input = this.surveyInput(undefined, 72);
    const permissions = land(), { read } = input;
    const travel = this.allowedZone?.travel ?? ([input.center.x - 160, input.center.y - 64, input.center.z - 160, input.center.x + 160, input.center.y + 64, input.center.z + 160] as Box);
    const wild = (p: Vec3) => grown(this.bot, p);
    // By hand and with nothing in stock: no rock, and no more filling than was dug.
    const level = groundSurvey(read, permissions, travel, [], { apron: 0, limit: 40, rock: false, use: "home", grown: wild });
    const house = designHouse({ style: "cottage", width: 7, depth: 9, wood: "oak", stone: true, glass: false, bed: false });
    const fellable = new Map<string, boolean>();
    return {
      ...input,
      height: 48,
      fellable: (wood, root) => {
        const key = wood + ":" + root.toString();
        let ok = fellable.get(key);
        if (ok === undefined)
          fellable.set(
            key,
            (ok =
              this.treeColumn(
                root,
                wood + "_log",
                (p) =>
                  inside(travel, p) && permitted(permissions, p, "forest"),
              ).length > 0),
          );
        return ok;
      },
      prepare: ({ x, y, z }) => {
        const ground = level([x - 2, y, z - 2, x + width - 1, y + 5, z + length + 1]);
        return typeof ground === "string" || ground.fill.length > ground.cut.length * 0.7 ? undefined : ground;
      },
      spacious: async (base) => {
        try {
          await choosePlotSlowly(house, base, read, permissions, travel, [homeArea(base)], 0, wild);
          return true;
        } catch { return false; }
      },
    };
  }

  surveyInput(center = this.bot.entity.position.floored(), radius = 26): SurveyInput {
    const b = this.bot,
      cap = 256;
    const memo = new Map<string, string | undefined>();
    const read = (p: Vec3) => {
      const key = p.toString();
      if (!memo.has(key)) memo.set(key, this.read(p));
      return memo.get(key);
    };
    const find = (
      match: RegExp,
      useExtraInfo?: (block: { position: Vec3 }) => boolean,
      maxDistance = 52,
      count = cap,
    ) => {
      const matching = Object.values(b.registry.blocksByName)
        .filter((block) => match.test(block.name))
        .map((block) => block.id);
      return b.findBlocks({ point: center, matching, maxDistance, count, useExtraInfo });
    };
    // Buried blocks are not promised: only those touching air count.
    const exposed = (block: { position: Vec3 }) =>
      [
        [1, 0, 0],
        [-1, 0, 0],
        [0, 1, 0],
        [0, -1, 0],
        [0, 0, 1],
        [0, 0, -1],
      ].some(([x, y, z]) => air(read(block.position.offset(x, y, z))));
    const trees = woods.map((wood) => ({
      wood,
      positions: find(new RegExp("^" + wood + "_log$"), (block) =>
        soil.test(read(block.position.offset(0, -1, 0)) ?? ""),
        // Sites far out need the trees around them too.
        Math.max(52, radius + 24),
        radius > 26 ? 4 * cap : cap,
      ),
    }));
    const animals = Object.values(b.entities)
      .filter(
        (e) =>
          /^(cow|pig|sheep|chicken)$/.test(e.name ?? "") &&
          e.position.distanceTo(center) <= 52,
      )
      .map((e) => e.position);
    const permissions = land();
    return {
      center,
      radius,
      read,
      rules: { width, length, ground: groundNames, plants },
      allowed: (p) => permitted(permissions, p, "home"),
      zone: this.allowedZone,
      trees,
      finds: {
        // Only these drop cobblestone; the variants are separate materials.
        stone: find(/^(stone|cobblestone)$/, exposed),
        rock: find(/^(andesite|diorite|granite|deepslate|tuff)$/, exposed),
        sand: find(/^sand$/, exposed),
        clay: find(/^clay$/, exposed),
        water: find(/^water$/, exposed),
        crops: find(/^(wheat|carrots|potatoes|beetroots|sugar_cane|pumpkin|melon)$/),
        animals,
        structures: find(
          /(_planks|_door|_bed|_fence|_wall_sign|glass|glass_pane)$|^(crafting_table|chest|furnace|farmland)$/,
        ),
      },
      cap,
      preferredWood: this.preferredWood,
      now: Date.now(),
    };
  }

  // Recount resources around an established home when the saved survey is old
  // or a trip has since found something depleted. The home is never moved.
  refreshSurvey(force = false) {
    try {
      if (!existsSync(stateFile)) return false;
      const saved = readSurvey();
      const center = new Vec3(...(saved?.center ?? this.load().site.base));
      const here = this.bot.entity.position;
      const away = Math.hypot(here.x - center.x, here.z - center.z);
      // From far off, unloaded terrain would look like missing resources.
      if (away > 40 || (!force && !surveyDue(saved, depletedMarks()))) return false;
      for (const x of [-26, 0, 26])
        for (const z of [-26, 0, 26])
          if (this.read(center.offset(x, 0, z)) === undefined) return false;
      const input = this.surveyInput(center);
      // Animals are only visible from nearby.
      if (away > 16) delete input.finds.animals;
      const empty: SiteSurvey = {
        version: 1,
        at: input.now,
        center: xyz(center),
        radius: input.radius,
        coverage: { sampled: 0, unknown: 0 },
        resources: {},
        candidates: [],
        rejected: {},
        palette: { sand: false, clay: false, missing: [] },
      };
      writeSurvey(refreshResources(saved ?? empty, input));
      return true;
    } catch (error) {
      console.log("SURVEY_REFRESH_SKIP", String(error).slice(0, 100));
      return false;
    }
  }

  sites(): Site[] {
    return this.survey().candidates.map(({ base, marker, wood, score }) => ({
      base,
      marker,
      wood,
      score,
    }));
  }

  load(): Home {
    if (!existsSync(stateFile)) throw Error("choose a home site first");
    return JSON.parse(readFileSync(stateFile, "utf8")) as Home;
  }

  save(home: Home) {
    const temporary = stateFile + ".tmp";
    writeFileSync(temporary, JSON.stringify(home, null, 2) + "\n", {
      mode: 0o600,
    });
    renameSync(temporary, stateFile);
  }

  /** Survey from here and, if nothing fits, from a few places farther on. */
  async findSite(index: number) {
    const b = this.bot;
    const permissions = land();
    await this.withMove(async (lease) => {
      const readyDown = () => {
        lease?.check();
        return this.ready() && !this.halted;
      };
      const allowedDown = (p: Vec3) =>
        permitted(permissions, p, "home") &&
        (!this.allowedZone || inside(this.allowedZone.build, p));
      await climbDown(b, readyDown, allowedDown);
      await clearLeafPocket(b, readyDown, allowedDown);
    }, "climb-down");
    // Soon after joining, part of the surroundings is still on its way.
    if (b.waitForChunksToLoad) await Promise.race([b.waitForChunksToLoad(), delay(15000)]);
    const start = b.entity.position.clone();
    const skipped = badSites();
    const look = async () => {
      const found = await this.surveyRoutes();
      found.candidates = found.candidates.filter((c) => !skipped.some((p) => pos(p).distanceTo(pos(c.base)) < 8));
      return found;
    };
    // One lonely tree does not make a cabin; look farther before taking that.
    const good = (s: SiteSurvey) => s.candidates[index]?.reachable===true &&
      (s.candidates[index]?.parts.trunks ?? 0) >= 4;
    let survey = await look(), died = false;
    if (good(survey) || !this.allowedZone) return survey;
    const fell = () => { died = true; };
    b.once("death", fell);
    try {
      return await this.scoutSites(start, survey, look, good, () => died);
    } finally {
      b.off("death", fell);
    }
  }

  /** Walk some way in a direction. In steep country every way can pass a
   * drop; then those that a healthy player survives are accepted. */
  private async scoutTo(x: number, z: number, range: number, check: () => void, floor = -Infinity) {
    const b = this.bot;
    for (const [drop, near] of [[4, range], [9, range + 14]]) {
      const step = groundStep(b, drop);
      try {
        return await this.withMove(async (lease) => {
          const guarded = () => {
            check();
            lease?.check();
          };
          guarded();
          return walkGoal(b, new goals.GoalNearXZ(x, z, near), guarded, {
            timeoutMs: 60000, searchMs: 8000,
            canStep: (from, to) => to.y >= floor && step(from, to),
            lease,
          });
        }, "scout");
      } catch (error) {
        if (drop === 9 || b.health < 18 || !/path (noPath|timeout)/.test(String(error))) throw error;
      }
    }
  }

  private async scoutSites(start: Vec3, survey: SiteSurvey, look: () => Promise<SiteSurvey>, good: (s: SiteSurvey) => boolean, died: () => boolean) {
    const b = this.bot;
    const zone = this.allowedZone!;
    for (const [dx, dz] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
      if (died()) throw Error("died while looking for a home site");
      if (!this.ready() || this.halted || b.health < 14 || b.time.timeOfDay > 11000) break;
      const goal = start.offset(dx * 56, 0, dz * 56);
      if (!inside(zone.travel, new Vec3(goal.x, start.y, goal.z)) || !inside(zone.build, new Vec3(goal.x, start.y, goal.z))) continue;
      try {
        await this.scoutTo(goal.x, goal.z, 6, () => {
          if (!this.ready() || this.halted || died()) throw Error("site search stopped");
        });
      } catch (error) {
        console.log("SITE_SCOUT_SKIP", dx, dz, String(error).slice(0, 120));
      }
      if (b.entity.position.distanceTo(start) < 24) continue;
      await b.waitForChunksToLoad();
      const next = await look();
      console.log("SITE_SCOUT", dx, dz, next.candidates.length);
      if (good(next)) return next;
      if (next.chosen?.reachable===true && survey.chosen?.reachable!==true) { survey=next; continue; }
      if (next.candidates.length && !survey.candidates.length) { survey = next; continue; }
      if (!survey.candidates.length && next.coverage.unknown < survey.coverage.unknown) survey = next;
    }
    return survey;
  }

  /** Make the chosen spot fit before anything is claimed or built on it. */
  async prepareSite(home: Home, sk: Skills) {
    const { ground, base } = home.site;
    if (!ground) return;
    const b = this.bot, [x, y, z] = base, area: Box = [x - 4, y - 4, z - 4, x + width + 2, y + 8, z + length + 4];
    if (!inside(area, b.entity.position.floored())) await sk.go(new goals.GoalNear(x + 2, y, z + 4, 4));
    if (b.waitForChunksToLoad) await Promise.race([b.waitForChunksToLoad(), delay(15000)]);
    const until = Date.now() + 240000, stopped = () => !this.ready() || this.halted;
    const cell = (at: Point, name: string): CompiledCell => ({ at, local: at, name, state: {}, phase: "temporary" });
    const level = () => levelGround(ground, {
      bot: b, skills: sk, floor: y, halted: stopped, over: () => Date.now() > until,
      stand: (p) => inside(area, p.floored()) && sk.canChange?.(p.floored()) !== false,
      filling: () => "dirt",
      place: (at, item, from) => placeHouseCell(b, sk, cell(at, item), item, undefined, undefined, from, stopped),
      gather: async () => { await this.collectDropsNear(new Vec3(x + 1, y, z + 3), 8, () => !stopped()); },
    });
    let result = await level();
    // Some of the dug earth is always lost; a little more is found nearby.
    for (let i = 0; i < 8 && result?.error === "no filling" && !stopped(); i++) {
      await sk.collect("dirt");
      if (sk.count("dirt")) result = await level();
    }
    if (result) throw Error("home site not ready: " + (result.error ?? "more to do"));
    delete home.site.ground;
    this.save(home);
    console.log("SITE_READY", base);
  }

  async choose(index: number) {
    if (existsSync(stateFile)) throw Error("a home plan already exists");
    const survey = await this.findSite(index);
    if (existsSync(stateFile)) throw Error("a home plan already exists");
    const picked = survey.candidates[index];
    // Kept even when nothing fits, so the owner can see why.
    survey.chosen = picked;
    survey.palette.wood = picked?.wood;
    writeSurvey(survey);
    console.log(
      "SITE_SURVEY",
      JSON.stringify({
        chosen: picked?.base,
        palette: survey.palette,
        rejected: survey.rejected,
        coverage: survey.coverage,
      }),
    );
    if (!picked)
      throw Error(
        "No suitable authorized home site in loaded terrain: " +
          (Object.entries(survey.rejected)
            .map(([reason, r]) => reason + " " + r.count)
            .join(", ") || "nothing surveyed"),
      );
    const { base, marker, wood, score, ground } = picked;
    const site = { base, marker, wood, score, ...(ground ? { ground } : {}) };
    const plan: Decision = {
      action: "build",
      item: "none",
      count: 1,
      wood: site.wood,
      width,
      length,
      roof: "stepped",
      site: 0,
      radius: 28,
      reason: "Starter cabin",
      proposal: "",
      message: "",
    };
    const home: Home = {
      site,
      dimension: this.bot.game.dimension,
      timber: true,
      claimed: false,
      respawn: false,
      job: {
        id: 1,
        goal: "Starter cabin",
        status: "queued",
        plan,
        base: site.base,
        failures: 0,
      },
    };
    this.save(home);
    console.log("HOME_PLAN", site);
    return home;
  }

  skills(home: Home) {
    const [x, y, z] = home.site.marker;
    const zone: Zone = {
      build: [x - 8, y - 4, z - 8, x + 8, y + 12, z + 8],
      mine: [x - 42, y - 10, z - 42, x + 42, y + 9, z + 42],
      // The owner allowed longer resource trips away from the base. Building
      // and tunnelling permissions stay local (build/mine above); only
      // surface travel and checked natural harvesting use this wider box.
      travel: [x - 160, y - 25, z - 160, x + 160, y + 45, z + 160],
      home: [x + 4, y, z - 4],
      dimension: this.bot.game.dimension,
    };
    if (this.allowedZone) {
      const allowed = this.allowedZone;
      zone.travel = [...allowed.travel];
      zone.mine[1] = allowed.mine[1];
      for (const key of ["build", "mine"] as const) {
        zone[key] = zone[key].map((n, i) => i < 3 ? Math.max(n, allowed[key][i]) : Math.min(n, allowed[key][i])) as typeof allowed[typeof key];
      }
      zone.dimension = allowed.dimension;
    }
    const sk = new Skills(
      this.bot,
      zone,
      () => this.ready() && !this.halted,
      this.supervisor,
    );
    sk.timberCabin = !!home.timber;
    sk.skipped = this.skipped;

    sk.go = (goal, timeoutMs, searchMs) => this.walk(sk, goal, timeoutMs, searchMs);
    const zones = land();
    sk.canHarvestAt = (p) =>
      !inside(zone.build, p) &&
      permitted(zones, p, "quarry") &&
      clearArea(this.read, p, zones, true) &&
      !/(log|leaves|cobblestone)$/.test(this.read(p) ?? "");
    // Animals off the plot and away from buildings; flowers do not matter.
    sk.canHuntAt = (p) =>
      !inside(homeArea(pos(home.site.base)), p) &&
      permitted(zones, p, "tunnel") &&
      !builtNear(this.read, p.floored(), 1);
    const collect = sk.collect.bind(sk);
    sk.collect = async (item) => {
      if (item.endsWith("_log")) {
        const species = item.slice(0, -4);
        if (
          !["oak", "jungle", "acacia", "birch", "spruce", "dark_oak"].includes(
            species,
          )
        )
          throw Error("unsupported tree");
        return this.timber(sk, home, species);
      }
      return collect(item);
    };
    sk.canChange = (p) => permitted(zones, p, "home");
    sk.relocateFor = async (item) => {
      throw Error("no accessible " + item + " in mining zone");
    };
    this.bot.pathfinder.tickTimeout = 80;
    this.bot.pathfinder.movements.allowSprinting = false;
    this.bot.pathfinder.movements.blocksToAvoid.add(
      this.bot.registry.blocksByName.water.id,
    );
    sk.wood = home.site.wood;
    const stations = stationSites(pos(home.site.marker), this.read);
    sk.workbench = stations.bench;
    sk.furnaceSite = stations.furnace;
    return sk;
  }

  naturalTrunk(p: Vec3, name: string) {
    let top = p;
    for (let i = 0; i < 32 && this.read(top.offset(0, 1, 0)) === name; i++)
      top = top.offset(0, 1, 0);
    const leaf = (x: number, y: number, z: number) => {
      const at = top.offset(x, y, z);
      const block = this.read(at) ?? "";
      return block.endsWith("_leaves") && grown(this.bot, at);
    };
    // Natural 26.1 worlds can place a mixed-species leaf canopy over a log
    // species. Any non-persistent leaf canopy counts; player-placed leaves do
    // not. Its own crown, not a bare log pillar.
    return leaf(0, 1, 0) &&
      [leaf(1, 0, 0), leaf(-1, 0, 0), leaf(0, 0, 1), leaf(0, 0, -1)].filter(Boolean).length >= 2;
  }

  /** The logs of a tree that may be felled from this root, crown first: a
   * natural one with nobody's building or second trunk beside it. */
  treeColumn(
    root: Vec3,
    name: string,
    can: (p: Vec3) => boolean,
    own: (p: Vec3) => boolean = () => false,
    read = this.read,
  ) {
    if (!soil.test(read(root.offset(0, -1, 0)) ?? "")) return [];
    if (read(root) !== name || !can(root)) return [];
    let component = connectedLogs(root, name, read, can);
    if (!component.length) {
      // Dense natural forests can join many same-species trunks into one
      // component larger than the felling cap. Harvest a bounded connected
      // branch from this root instead of rejecting every tree in the area.
      const limit = Math.max(1, Math.min(24, logRoom(this.bot, name)));
      const partial: Vec3[] = [root];
      const seen = new Set<string>([root.toString()]);
      const queue: Vec3[] = [root];
      while (queue.length && partial.length < limit) {
        const v = queue.shift()!;
        for (let dx = -1; dx <= 1; dx++)
          for (let dy = -1; dy <= 1; dy++)
            for (let dz = -1; dz <= 1; dz++) {
              if (!dx && !dy && !dz) continue;
              const n = v.offset(dx, dy, dz);
              const key = n.toString();
              if (seen.has(key)) continue;
              if (
                Math.abs(n.x - root.x) > 6 ||
                Math.abs(n.z - root.z) > 6 ||
                n.y < root.y - 2 || n.y > root.y + 32
              ) continue;
              if (read(n) !== name || !can(n)) continue;
              seen.add(key);
              partial.push(n);
              queue.push(n);
              if (partial.length >= limit) break;
            }
      }
      component = partial;
    }
    if (!component.length) return [];
    const tops = component
      .filter((v) => !component.some((u) => u.equals(v.offset(0, 1, 0))))
      .sort((a, c) => c.y - a.y)
      .slice(0, 4);
    const natural =
      this.naturalTrunk(root, name) ||
      tops.some((v) => !v.equals(root) && this.naturalTrunk(v, name));
    if (!natural) return [];
    if (builtNear(read, root, component.length, own)) return [];
    return component;
  }

  async openTreeStand(sk: Skills, root: Vec3, name: string) {
    return this.withLease(sk, "dig", "tree-stand", (lease) =>
      this.openTreeStandInner(sk, root, name, lease),
    );
  }
  private async openTreeStandInner(
    sk: Skills,
    root: Vec3,
    name: string,
    lease?: ControlLease,
  ) {
    const b = this.bot;
    const zones = land();
    // Leaves that a player placed are part of a building.
    const leaf = (p: Vec3) => grown(b, p) && inside(sk.z.travel, p) && permitted(zones, p, "forest");
    const stages: Vec3[] = [];
    for (let dx = -5; dx <= 5; dx++)
      for (let dz = -5; dz <= 5; dz++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dz));
        if (ring < 3 || ring > 5) continue;
        const feet = root.offset(dx, 0, dz);
        const head = feet.offset(0, 1, 0);
        if (feet.distanceTo(root) > 5.9) continue;
        const ground = b.blockAt(feet.offset(0, -1, 0));
        if (!ground || ground.boundingBox !== "block") continue;
        if (["water", "lava", "fire", "magma_block"].includes(ground.name))
          continue;
        const fn = this.read(feet);
        const hn = this.read(head);
        if (
          fn === undefined ||
          hn === undefined ||
          !air(fn) ||
          !air(hn)
        )
          continue;
        stages.push(feet);
      }
    stages.sort(
      (a, c) =>
        a.distanceTo(root) - c.distanceTo(root) ||
        a.distanceTo(b.entity.position) - c.distanceTo(b.entity.position),
    );
    let reached = false;
    for (const stage of stages.slice(0, 8)) {
      try {
        await this.withMove(async (lease) => {
          const guarded = () => {
            sk.check();
            lease?.check();
          };
          guarded();
          await walkGoal(
            b,
            new goals.GoalNear(stage.x + 0.5, stage.y, stage.z + 0.5, 0.6),
            guarded,
            {
              timeoutMs: 30000,
              searchMs: 8000,
              canStep: groundStep(b),
              lease,
            },
          );
        }, "tree-stand");
        reached = true;
        break;
      } catch (error) {
        console.log("TREE_STAGE_SKIP", xyz(stage), String(error).slice(0, 80));
      }
    }
    if (!reached) return false;
    const goal = new goals.GoalNear(
      root.x + 0.5,
      root.y,
      root.z + 0.5,
      1.1,
    );
    for (let round = 0; round < 8; round++) {
      sk.check();
      if (
        round > 0 &&
        (await sk.reachable(goal, true, 1500))
      )
        return true;
      let target: Vec3 | undefined;
      let best = Infinity;
      const eye = b.entity.position.offset(0, 1.62, 0);
      for (let dx = -2; dx <= 2; dx++)
        for (let dz = -2; dz <= 2; dz++)
          for (let dy = 0; dy <= 3; dy++) {
            const p = root.offset(dx, dy, dz);
            if (!leaf(p)) continue;
            const distance = eye.distanceTo(p.offset(0.5, 0.5, 0.5));
            if (distance <= 4.4 && distance < best) {
              best = distance;
              target = p;
            }
          }
      if (!target) break;
      try {
        await runWithControlLease(
          this.bot,
          lease,
          () => b.lookAt(target.offset(0.5, 0.5, 0.5), true),
          { cleanup: "control" },
        );
        await delay(150);
        let hit = b.blockAtCursor(4.5);
        if (!hit || !leaf(hit.position) || !b.canDigBlock(hit))
          hit = b.blockAt(target);
        if (!hit || !leaf(hit.position) || !b.canDigBlock(hit)) break;
        await runWithControlLease(
          this.bot,
          lease,
          () => b.dig(hit, true, "raycast"),
          { cleanup: "dig" },
        );
        await delay(250);
        console.log("TREE_CLEAR", xyz(hit.position));
      } catch (error) {
        console.log("TREE_CLEAR_SKIP", xyz(target), String(error).slice(0, 80));
        break;
      }
    }
    try {
      return await sk.reachable(goal, true, 2500);
    } catch {
      return false;
    }
  }

  async timber(sk: Skills, h: Home, species = h.site.wood, scout = 0): Promise<void> {
    return this.withLease(sk, "dig", "timber", (lease) =>
      this.timberInner(sk, h, species, scout, lease),
    );
  }
  private async timberInner(
    sk: Skills,
    h: Home,
    species = h.site.wood,
    scout = 0,
    lease?: ControlLease,
  ): Promise<void> {
    const b = this.bot;
    const name = species + "_log";
    const planks = species + "_planks";
    const origin = pos(h.site.marker);
    const zones = land();
    const basePoint = h.site.base;
    const design: Decision = h.job.plan ?? {
      action: "build",
      item: "none",
      count: 1,
      wood: species,
      width: 5,
      length: 7,
      roof: "stepped",
      site: 0,
      radius: 28,
      reason: "Starter cabin",
      proposal: "",
      message: "",
    };
    const cabin = new Set(
      [
        ...house(basePoint, design, !!h.timber),
        ...stairs(basePoint, design, !!h.timber),
      ].map((c) => pos(c.at).toString()),
    );
    const logId = b.registry.blocksByName[name]?.id;
    if (logId == null) throw Error("unsupported tree " + species);
    const room = logRoom(b, name);
    if (room <= 0) throw Error("inventory full");
    const canLog = (v: Vec3) =>
      inside(sk.z.travel, v) &&
      !cabin.has(v.toString()) &&
      permitted(zones, v, "forest");
    const plan = (root: Vec3) => {
      const component = this.treeColumn(
        root,
        name,
        canLog,
        (v) => inside(homeArea(pos(basePoint)), v),
      );
      if (!component.length) return [];
      return fellingOrder(component, b.entity.position);
    };
    const logs = b.findBlocks({
      point: b.entity.position,
      matching: logId,
      maxDistance: 256,
      count: 512,
      useExtraInfo: (block) => {
        const p = block.position;
        return (
          p.y >= h.site.base[1] - 25 &&
          inside(sk.z.travel, p) &&
          permitted(zones, p, "forest") &&
          !cabin.has(p.toString()) &&
          soil.test(this.read(p.offset(0, -1, 0)) ?? "") &&
          (sk.skipped.get(p.toString()) ?? 0) <= Date.now()
        );
      },
    });
    // The way back counts too, or each tree leads farther from home.
    const trip = (p: Vec3) => p.distanceTo(b.entity.position) + p.distanceTo(origin);
    logs.sort((a, c) => trip(a) - trip(c));
    console.log("TREES", logs.length);
    let p: Vec3 | undefined;
    let column: Vec3[] = [];
    let paths = 0;
    let considered = 0;
    let roomBlocked = false;
    const maxCandidates = 24;
    for (const root of logs) {
      sk.check();
      if (considered >= maxCandidates || paths >= 8) break;
      if ((sk.skipped.get(root.toString()) ?? 0) > Date.now()) continue;
      considered++;
      const planned = plan(root);
      if (!planned.length) {
        console.log("TREE_SKIP", xyz(root), "plan");
        continue;
      }
      if (planned.length > room) {
        roomBlocked = true;
        console.log("TREE_SKIP", xyz(root), "inventory");
        continue;
      }
      const goal = new goals.GoalNear(
        root.x + 0.5,
        root.y,
        root.z + 0.5,
        1.1,
      );
      paths++;
      if (!(await sk.reachable(goal, true, 3500))) {
        let opened = false;
        if (paths <= 6)
          opened = await this.openTreeStand(sk, root, name);
        if (!opened || !(await sk.reachable(goal, true, 3500))) {
          console.log("TREE_SKIP", xyz(root), "path");
          sk.skipped.set(root.toString(), Date.now() + 120000);
          continue;
        }
      }
      try {
        await sk.go(goal, 15000, 2500);
        sk.check();
        const fresh = plan(root);
        if (!fresh.length) throw Error("tree changed");
        if (fresh.length > logRoom(b, name))
          throw Error("inventory full");
        if (
          fresh.some((v) => {
            const block = b.blockAt(v);
            return !block || block.name !== name || !canLog(v);
          })
        )
          throw Error("whole tree not reachable");
        p = root;
        column = fresh;
        break;
      } catch (error) {
        sk.check();
        const reason = String(error);
        if (/outside zone|stopped/.test(reason)) throw error;
        console.log("TREE_SKIP", xyz(root), reason.slice(0, 60));
        if (!/inventory full/.test(reason))
          sk.skipped.set(root.toString(), Date.now() + 120000);
        continue;
      }
    }
    if (!p && roomBlocked) throw Error("inventory full");
    if (!p && scout < 4) {
      const dirs = [
        [1, 0],
        [0, 1],
        [1, 1],
        [1, -1],
        [0, -1],
        [-1, 0],
        [-1, -1],
        [-1, 1],
      ];
      const tried = new Set<string>();
      for (let attempt = 0; attempt < 4; attempt++) {
        const [dx, dz] = dirs[this.woodScout++ % dirs.length];
        const target = origin.offset(dx * 64, 0, dz * 64);
        if (!inside(sk.z.travel, target)) continue;
        const key = [Math.floor(target.x / 32), Math.floor(target.z / 32)].join();
        if (tried.has(key)) continue;
        tried.add(key);
        console.log("WOOD_SCOUT", xyz(target));
        try {
          await this.scoutTo(target.x, target.z, 8, () => sk.check(), origin.y - 8);
          await delay(500);
          return this.timber(sk, h, species, scout + 1);
        } catch (error) {
          sk.check();
          console.log("WOOD_SCOUT_SKIP", String(error).slice(0, 120));
        }
      }
    }
    if (!p) throw Error("no isolated reachable tree in reviewed forest");
    const root = p;
    const dropStandSafe = (feet: Vec3) => {
      if (!inside(sk.z.travel, feet)) return false;
      if (!permitted(zones, feet, "forest")) return false;
      if (!air(this.read(feet)) || !air(this.read(feet.offset(0, 1, 0))))
        return false;
      const floor = b.blockAt(feet.minus(up));
      return (
        !!floor &&
        floor.boundingBox === "block" &&
        !unsafeStand.test(floor.name)
      );
    };
    const standsForDrop = (drop: Vec3, from: Vec3) => {
      const q = drop.floored();
      const seen = new Set<string>();
      const out: Vec3[] = [];
      for (const dy of [0, -1, 1])
        for (let dx = -1; dx <= 1; dx++)
          for (let dz = -1; dz <= 1; dz++) {
            const stand = q.offset(dx, dy, dz);
            const key = stand.toString();
            if (seen.has(key)) continue;
            seen.add(key);
            if (
              !dropStandSafe(stand) ||
              Math.abs(stand.x + 0.5 - drop.x) > 1.4 ||
              Math.abs(stand.z + 0.5 - drop.z) > 1.4 ||
              Math.abs(stand.y + 0.5 - drop.y) > 1.8 ||
              stand.offset(0.5, 0.5, 0.5).distanceTo(drop) > 2.8
            )
              continue;
            out.push(stand);
          }
      out.sort(
        (a, c) =>
          a.offset(0.5, 0.5, 0.5).distanceTo(drop) -
            c.offset(0.5, 0.5, 0.5).distanceTo(drop) ||
          a.distanceTo(from) - c.distanceTo(from),
      );
      return out;
    };
    const before = sk.count(name);
    let dug = 0;
    let cutDone = false;
    const pickupDrops = async (expected: number, positions: Vec3[]) => {
      await delay(250);
      type Drop = NonNullable<ReturnType<Bot["nearestEntity"]>>;
      const failed = new Map<string, { pos: string; tries: number }>();
      const keyOf = (e: Drop) =>
        String(e.id ?? e.position.toString());
      const isDrop = (e: Drop) =>
        e.name === "item" &&
        e.isValid !== false &&
        e.getDroppedItem()?.name === name &&
        inside(sk.z.travel, e.position) &&
        (positions.some((v) => e.position.distanceTo(v) <= 8) ||
          e.position.distanceTo(root) <= 10);
      const retryable = (e: Drop) => {
        const fail = failed.get(keyOf(e));
        return (
          !fail ||
          (fail.tries < 2 && fail.pos !== e.position.toString())
        );
      };
      let idle = 0;
      const deadline = Date.now() + Math.min(12000, 2500 + expected * 650);
      const maxAttempts = Math.min(32, expected * 3 + 4);
      for (
        let attempt = 0;
        attempt < maxAttempts &&
        Date.now() < deadline &&
        sk.count(name) - before < expected;
        attempt++
      ) {
        sk.check();
        const drop = b.nearestEntity(
          (e) => isDrop(e) && retryable(e),
        );
        if (!drop) {
          if (++idle >= 4) break;
          await delay(110);
          continue;
        }
        idle = 0;
        const posKey = drop.position.toString();
        const fail = (why: string) => {
          const old = failed.get(keyOf(drop));
          const tries = (old?.tries ?? 0) + 1;
          failed.set(keyOf(drop), { pos: posKey, tries });
          console.log("TREE_DROP_SKIP", xyz(drop.position), why);
        };
        const stands = standsForDrop(drop.position, b.entity.position);
        if (!stands.length) {
          fail("no safe stand");
          await delay(80);
          continue;
        }
        const had = sk.count(name) - before;
        let walked = false;
        for (const stand of stands.slice(0, 3)) {
          if (b.entity.position.floored().equals(stand)) {
            walked = true;
            break;
          }
          try {
            await sk.go(
              new goals.GoalBlock(...xyz(stand)),
              4000,
              800,
            );
            walked = true;
            break;
          } catch (error) {
            if (/outside zone|stopped/.test(String(error))) throw error;
            sk.check();
          }
        }
        if (!walked) {
          fail("path");
          continue;
        }
        for (let wait = 0; wait < 6; wait++) {
          if (sk.count(name) - before > had) break;
          if (drop.isValid === false) break;
          await delay(100);
          sk.check();
        }
        if (sk.count(name) - before <= had) fail("not picked up");
      }
      const gained = sk.count(name) - before;
      if (gained < expected)
        throw Error(
          "wood drop missed or incomplete: " +
            gained +
            "/" +
            expected +
            " " +
            name,
        );
      console.log("WOOD", sk.count(name), sk.count(planks));
    };
    // Walk to a safe nearby stand whose eye can actually reach this log.
    // A tall jungle branch may be several blocks above the original trunk
    // stand; asking for a goal at the player's current y can never reach it.
    const repositionFor = async (v: Vec3) => {
      const center = v.offset(0.5, 0.5, 0.5);
      const stands: { at: Vec3; eye: number }[] = [];
      for (let dx = -2; dx <= 2; dx++)
        for (let dz = -2; dz <= 2; dz++)
          for (let dy = -3; dy <= 2; dy++) {
            const feet = v.offset(dx, dy, dz);
            if (feet.equals(v) || !inside(sk.z.travel, feet)) continue;
            if (!permitted(zones, feet, "forest")) continue;
            if (!air(this.read(feet)) || !air(this.read(feet.offset(0, 1, 0))))
              continue;
            const floor = b.blockAt(feet.offset(0, -1, 0));
            if (!floor || floor.boundingBox !== "block" || unsafeStand.test(floor.name))
              continue;
            const eye = feet.offset(0.5, 1.62, 0.5).distanceTo(center);
            if (eye <= 4.35) stands.push({ at: feet, eye });
          }
      stands.sort(
        (a, c) =>
          a.eye - c.eye ||
          a.at.distanceTo(b.entity.position) - c.at.distanceTo(b.entity.position),
      );
      for (const stand of stands.slice(0, 12)) {
        try {
          await sk.go(
            new goals.GoalNear(stand.at.x + 0.5, stand.at.y, stand.at.z + 0.5, 0.35),
            5000,
            1200,
          );
          sk.check();
          if (
            b.entity.position.offset(0, 1.62, 0).distanceTo(center) <= 4.35
          )
            return true;
        } catch (error) {
          if (/outside zone|stopped/.test(String(error))) throw error;
          sk.check();
        }
      }
      return false;
    };
    try {
      const first = b.blockAt(root);
      const tool = first && b.pathfinder?.bestHarvestTool?.(first);
      if (tool)
        await runWithControlLease(
          this.bot,
          lease,
          () => b.equip(tool, "hand"),
          { cleanup: "use" },
        );
      const cut: Vec3[] = [];
      let partial = false;
      for (const v of column) {
        sk.check();
        if (v.y > root.y + 5) {
          partial = true;
          console.log("TREE_LOG_SKIP", xyz(v), "too high");
          continue;
        }
        try {
          sk.check();
          const log = b.blockAt(v);
          if ((!log || log.name !== name) && cut.some((q) => q.equals(v)))
            continue;
          if (!log || log.name !== name || !canLog(v))
            throw Error("tree changed");
          const above = this.read(v.offset(0, 1, 0));
          if (
            !air(above) &&
            !above?.endsWith("_leaves") &&
            above !== "vine" &&
            v.y !== column[0].y &&
            !(partial && above === name)
          )
            throw Error("tree changed");
          const center = v.offset(0.5, 0.5, 0.5);
          let eye = b.entity.position.offset(0, 1.62, 0);
          if (eye.distanceTo(center) > 4.4) {
            try {
              await sk.go(
                new goals.GoalNear(
                  v.x + 0.5,
                  b.entity.position.y,
                  v.z + 0.5,
                  1.2,
                ),
                6000,
                1000,
              );
              sk.check();
            } catch (error) {
              if (/outside zone|stopped/.test(String(error))) throw error;
              sk.check();
            }
            eye = b.entity.position.offset(0, 1.62, 0);
          }
          if (eye.distanceTo(center) > 4.4 && !(await repositionFor(v)))
            throw Error("trunk too far");
          const aim = (targetPos: Vec3) => {
            const eyeNow = b.entity.position.offset(0, 1.62, 0);
            const centerNow = targetPos.offset(0.5, 0.5, 0.5);
            const dx = eyeNow.x - centerNow.x,
              dz = eyeNow.z - centerNow.z;
            return Math.abs(dx) > Math.abs(dz)
              ? centerNow.offset(Math.sign(dx) * 0.49, 0, 0)
              : centerNow.offset(0, 0, Math.sign(dz) * 0.49);
          };
          let target = log;
          let aimed = false;
          for (let attempt = 0; attempt < 6; attempt++) {
            sk.check();
            if (
              b.entity.position
                .offset(0, 1.62, 0)
                .distanceTo(center) > 4.4 &&
              !(await repositionFor(v))
            )
              throw Error("trunk too far");
            await b.lookAt(aim(v), true);
            await delay(120);
            sk.check();
            const hit = b.blockAtCursor(4.5);
            if (hit?.position.equals(v)) {
              aimed = true;
              break;
            }
            if (
              hit &&
              (hit.name.endsWith("_leaves") || hit.name === "vine") &&
              canLog(hit.position) &&
              b.canDigBlock(hit)
            ) {
              await runWithControlLease(
                this.bot,
                lease,
                () => b.dig(hit, true, "raycast"),
                { cleanup: "dig" },
              );
              await delay(180);
              sk.check();
              target = b.blockAt(v) ?? target;
              continue;
            }
            if (
              hit && /_log$/.test(hit.name) &&
              canLog(hit.position) && b.canDigBlock(hit)
            ) {
              // Dense canopies can cross the line of sight with a branch log.
              // Cut the obstructing log (still part of the authorized tree)
              // and keep aiming for the planned trunk block.
              if (!cut.some((q) => q.equals(hit.position))) cut.push(hit.position.clone());
              await runWithControlLease(
                this.bot,
                lease,
                () => b.dig(hit, true, "raycast"),
                { cleanup: "dig" },
              );
              await delay(180);
              sk.check();
              if (!air(this.read(hit.position))) throw Error("trunk obscured");
              dug++;
              target = b.blockAt(v) ?? target;
              continue;
            }
            if (hit) throw Error("trunk obscured");
            await delay(80);
          }
          if (!aimed) throw Error("trunk obscured");
          const current = b.blockAt(v) ?? target;
          if (!current || current.name !== name || !b.canDigBlock(current))
            throw Error("whole tree not reachable");
          sk.check();
          try {
            await runWithControlLease(
              this.bot,
              lease,
              () => b.dig(current, true, "raycast"),
              { cleanup: "dig" },
            );
          } catch (error) {
            if (
              error instanceof ControlStaleError ||
              !/Block not in view/.test(String(error)) ||
              this.read(v) !== name
            )
              throw error;
            await runWithControlLease(
              this.bot,
              lease,
              () => b.lookAt(center, true),
              { cleanup: "control" },
            );
            await delay(120);
            sk.check();
            await runWithControlLease(
              this.bot,
              lease,
              () => b.dig(current, true),
              { cleanup: "dig" },
            );
          }
          for (let wait = 0; wait < 6 && this.read(v) === name; wait++)
            await delay(50);
          if (!air(this.read(v))) throw Error("tree cut rejected " + xyz(v));
          if (!cut.some((q) => q.equals(v))) cut.push(v.clone());
          dug++;
        } catch (error) {
          if (/trunk too far/.test(String(error))) {
            partial = true;
            console.log("TREE_LOG_SKIP", xyz(v), "trunk too far");
            continue;
          }
          throw error;
        }
      }
      if (!dug) throw Error("trunk too far");
      cutDone = true;
      if (dug === column.length)
        console.log("TREE_COMPLETE", xyz(root), column.length);
      else
        console.log("TREE_PARTIAL", xyz(root), dug, column.length);
      await pickupDrops(dug, cut);
    } catch (e) {
      sk.check();
      if (dug > 0 && !cutDone) {
        try {
          await pickupDrops(
            dug,
            column.filter((v) => air(this.read(v))),
          );
        } catch (pickupError) {
          console.log("TREE_DROP_PARTIAL", String(pickupError));
        }
      }
      if (dug === 0 && !/inventory full|outside zone|stopped/.test(String(e))) {
        const until = Date.now() + 120000;
        for (const v of column) sk.skipped.set(v.toString(), until);
      }
      throw e;
    }
  }

  async sleep(home: Home) {
    const b = this.bot;
    if (!home.bed || !home.respawn || !this.ready() || this.halted)
      return false;
    if (this.nightPolicy) {
      this.nightPolicy.observe(b.time.timeOfDay);
      if (this.nightPolicy.hold()) {
        if (Date.now() - this.sleepHoldNotice > 60000) {
          this.sleepHoldNotice = Date.now();
          console.log("SLEEP_HELD", JSON.stringify(this.nightPolicy.status()));
        }
        return false;
      }
    }
    const bed = pos(home.bed);
    const block = b.blockAt(bed);
    if (!block?.name.endsWith("_bed")) return false;
    if (b.entity.position.distanceTo(bed) > 3.5) {
      const sk = this.skills(home);
      try {
        if (home.job.status === "done")
          await this.ensureBedAccess(home, sk, bed);
        if (b.entity.position.distanceTo(bed) > 3.5)
          await sk.approach(bed, 3.4);
      } catch (error) {
        if (!this.ready() || this.halted) throw error;
        console.log("SLEEP_ACCESS_FAILED", String(error).slice(0, 120));
        return false;
      }
      await delay(250);
    }
    if (
      Math.hypot(b.entity.position.x - bed.x, b.entity.position.z - bed.z) >
      3.5
    )
      return false;
    if (
      b.nearestEntity(
        (e) =>
          /^(zombie|zombie_villager|husk|skeleton|stray|drowned|creeper|spider|cave_spider|witch|pillager|vindicator)$/.test(
            e.name ?? "",
          ) &&
          e.isValid &&
          e.position.distanceTo(b.entity.position) < 8,
      )
    )
      return false;
    return this.withLease(undefined, "use", "sleep", async (lease) => {
      try {
        await runWithControlLease(
          this.bot,
          lease,
          () => b.activateBlock(block),
          { cleanup: "use" },
        );
        for (let i = 0; i < 30 && !b.currentWindow; i++) {
          this.checkLease(lease);
          await runWithControlLease(this.bot, lease, () => delay(100));
        }
        const w = b.currentWindow;
        if (!w) {
          // Vanilla beds put the player to sleep directly without a menu.
          for (let i = 0; i < 60; i++) {
            this.checkLease(lease);
            if (!this.ready() || this.halted) return false;
            if (b.time.timeOfDay < 12000) return true;
            await runWithControlLease(this.bot, lease, () => delay(250));
          }
          return false;
        }
        try {
          if (w.inventoryStart !== 9) return false;
          const slot = w.slots.findIndex(
            (item) => item?.name === "white_bed" || item?.name === "red_bed",
          );
          if (slot < 0) return false;
          await runWithControlLease(
            this.bot,
            lease,
            () => b.clickWindow(slot, 0, 0),
            { cleanup: "window" },
          );
          await delay(500);
          for (let i = 0; i < 80; i++) {
            this.checkLease(lease);
            if (!this.ready() || this.halted) return false;
            if (b.time.timeOfDay < 12000) {
              if (b.isSleeping) await b.wake().catch(() => {});
              console.log("SLEEP_OK", b.time.timeOfDay);
              return true;
            }
            await runWithControlLease(this.bot, lease, () => delay(250));
          }
          if (b.isSleeping) await b.wake().catch(() => {});
          return false;
        } finally {
          if (b.currentWindow === w) b.closeWindow(w);
        }
      } catch (error) {
        if (error instanceof ControlStaleError) throw error;
        console.log("SLEEP_SKIP", String(error).slice(0, 120));
        return false;
      }
    });
  }

  async walk(sk: Skills, goal: pf.goals.Goal, timeoutMs = 30000, searchMs?: number) {
    sk.check();
    await withMoveLease(
      this.bot,
      this.supervisor ?? sk.supervisor,
      async (lease) => {
        const check = () => {
          sk.check();
          lease?.check();
        };
        check();
        for (let recover = 0; ; recover++) {
          try {
            await walkLegs(this.bot, goal, check);
            await walkGoal(this.bot, goal, check, {
              timeoutMs,
              searchMs,
              lease,
              sprint: true,
              log: (...args) => console.log("WALK", ...args),
            });
            break;
          } catch (error) {
            const message = String(error);
            if (
              recover >= 2 ||
              !/path (noPath|timeout)|walk stuck|walk stalled/.test(message)
            )
              throw error;
            const zones = land();
            const walkFree = (p: Vec3) =>
              inside(sk.z.travel, p) &&
              !zones.protected.some((box) => inside(box, p)) &&
              (permitted(zones, p, "home") ||
                permitted(zones, p, "forest"));
            let changed = false;
            try {
              changed = await climbDown(
                this.bot,
                () => {
                  check();
                  return true;
                },
                walkFree,
              );
            } catch (canopyError) {
              check();
              console.log("WALK_CANOPY_SKIP", String(canopyError).slice(0, 120));
            }
            try {
              changed =
                (await clearLeafPocket(
                  this.bot,
                  () => {
                    check();
                    return true;
                  },
                  walkFree,
                )) > 0 || changed;
            } catch (pocketError) {
              check();
              console.log("WALK_LEAF_SKIP", String(pocketError).slice(0, 120));
            }
            if (changed) continue;
            // Two blocks down is a walk, two blocks up is not.
            if (recover >= 1 || !/path noPath/.test(message)) throw error;
            const free = (p: Vec3) =>
              inside(sk.z.travel, p) &&
              permitted(zones, p, "tunnel") &&
              !builtNear(this.read, p, 2);
            if (!await climbOut(this.bot, check, free)) throw error;
          }
        }
        check();
      },
      { label: "walk" },
    );
  }

  emergencyRetreat() {
    if (this.server.retreatCommand) this.bot.chat(this.server.retreatCommand);
    else stop(this.bot);
  }

  halt() {
    this.halted = true;
    if (this.supervisor?.leases.length)
      this.supervisor.halt("homestead halted");
    stop(this.bot);
  }

  async removePlant(p: Vec3, skills: Skills) {
    return this.withLease(skills, "dig", "remove-plant", async () => {
      const plant = this.bot.blockAt(p);
      if (!plant || !plants.has(plant.name)) return;
      if (!inside(skills.z.build, p)) throw Error("plant outside the plot");
      console.log("CLEAR", xyz(p), xyz(this.bot.entity.position));
      if (!this.bot.canDigBlock(plant))
        await skills.go(new goals.GoalNear(...xyz(p), 2));
      skills.check();
      if (skills.canChange?.(p) === false) throw Error("protected land");
      if (this.read(p) === plant.name)
        await runControlAction(this.bot, () => this.bot.dig(plant, true), {
          cleanup: "dig",
        });
    });
  }

  async claim() {
    this.halted = false;
    const home = this.load();
    if (home.claimed) {
      if (!home.dimension) {
        home.dimension = this.bot.game.dimension;
        this.save(home);
      }
      console.log("CLAIM_ALREADY_CONFIRMED");
      return;
    }
    const b = this.bot,
      sk = this.skills(home),
      marker = pos(home.site.marker);
    try {
      // The site may have been seen from far off, beyond what is loaded here.
      if (b.entity.position.distanceTo(marker) > 24 || this.read(marker) === undefined)
        await this.walk(sk, new goals.GoalNear(...xyz(marker), 6), 90000, 6000);
      await this.prepareSite(home, sk);
    } catch (error) {
      // Nothing is claimed or built yet, so another site costs little.
      // A walk that failed far from the site says little about the site.
      const near = this.bot.entity.position.distanceTo(pos(home.site.base)) < 24;
      home.site.failures = (home.site.failures ?? 0) + (near ? 1 : 0.5);
      if (home.site.failures < 3 || !this.ready() || this.halted) {
        this.save(home);
        throw error;
      }
      writeFileSync(badSiteFile(), JSON.stringify([...badSites(), home.site.base]) + "\n", { mode: 0o600 });
      rmSync(stateFile, { force: true });
      console.log("SITE_GIVEN_UP", home.site.base, String(error).slice(0, 200));
      throw Error("home site given up, choose another: " + String(error).slice(0, 200));
    }
    if (plants.has(this.read(marker) ?? "")) await this.removePlant(marker, sk);
    if (!air(this.read(marker)))
      throw Error("reserved claim position is occupied");
    if (!this.server.claimBlock) {
      if (!this.allowedZone || !inside(this.allowedZone.build, marker)) throw Error("Owner-authorized build zone required");
      home.claimed = true;
      this.save(home);
      return;
    }
    if (!b.inventory.items().some((i) => i.name === this.server.claimBlock))
      throw Error("claim block absent");
    let feedback = "";
    const seen = (message: string, origin: string) => {
      if (serverNotice(message, origin) && this.server.claimFeedback?.(message, b.username)) feedback = message;
    };
    b.on("messagestr", seen);
    try {
      await sk.place(marker, this.server.claimBlock);
      await delay(1200);
      if (!feedback) throw Error("claim acknowledgement not received");
      home.claimed = true;
      this.save(home);
      console.log("CLAIM_CONFIRMED", home.site.marker);
    } finally {
      b.off("messagestr", seen);
    }
  }

  field(home: Home, sk: Skills, target = 64) {
    const marker = pos(home.site.marker), base = pos(home.site.base);
    const excluded = (p: Vec3) => !!home.farmExclusion && nearHouse(p,home.farmExclusion);
    const reserved = (p: Vec3) =>
      excluded(p) || (p.x >= base.x - 1 && p.x <= base.x + 5 &&
        p.z >= base.z - 2 && p.z <= base.z + 7) ||
      (home.freshMine?.path ?? []).some((v) => v[1] >= base.y - 5 && v[0] === p.x && v[2] === p.z) ||
      [marker, ...(home.bed ? [pos(home.bed)] : []),
        ...(home.storage ?? []).map(pos)].some((v) =>
          v.x === p.x && v.z === p.z);
    const safe = (p: Vec3) =>
      !reserved(p) && [p, p.offset(0, -1, 0), p.offset(0, 1, 0)].every(
        (v) => inside(sk.z.build, v) && sk.canChange?.(v) !== false,
      ) && ["grass_block", "dirt", "farmland"].includes(
        this.read(p.offset(0, -1, 0)) ?? "",
      ) && (air(this.read(p)) || plants.has(this.read(p) ?? "") ||
        this.read(p) === "wheat") && air(this.read(p.offset(0, 1, 0)));
    const field = new Map<string, Vec3>();
    const candidates: { p: Vec3; wet: boolean }[] = [];
    for (const p of (home.farm ?? []).map(pos))
      if (safe(p) || (!excluded(p) && this.read(p) === "wheat" && inside(sk.z.build, p) && sk.canChange?.(p) !== false))
        field.set(p.toString(), p);
    const [x0,,z0,x1,,z1] = sk.z.build;
    const reach=home.farmExclusion?32:7;
    for (let x = Math.max(-reach,x0-marker.x); x <= Math.min(reach,x1-marker.x); x++)
      for (let z = Math.max(-reach,z0-marker.z); z <= Math.min(reach,z1-marker.z); z++)
        for (let y = -2; y <= 2; y++) {
          const p = marker.offset(x, y, z);
          if (!safe(p) || field.has(p.toString())) continue;
          if (this.read(p) === "wheat") {
            field.set(p.toString(), p);
            continue;
          }
          // Hydration reaches four blocks horizontally, including diagonals,
          // with water at farmland height or one block above it.
          let wet = false;
          for (let dx = -4; dx <= 4 && !wet; dx++)
            for (let dz = -4; dz <= 4 && !wet; dz++)
              for (const dy of [-1, 0])
                if (this.read(p.offset(dx, dy, dz)) === "water") wet = true;
          candidates.push({ p, wet });
        }
    candidates.sort((a, b) => Number(b.wet) - Number(a.wet) ||
      a.p.distanceTo(marker) - b.p.distanceTo(marker));
    for (const { p } of candidates) {
      if (field.size >= target) break;
      field.set(p.toString(), p);
    }
    return [...field.values()];
  }

  enqueue(goal: string, plan?: Decision) {
    const home = this.load();
    plan ??= localPlan(goal);
    if (
      !plan ||
      !["collect", "craft", "build", "home", "explore", "survive"].includes(
        plan.action,
      )
    )
      throw Error("expected a direct mining or crafting goal");
    const tasks = (home.tasks ??= []);
    if (
      tasks.filter((j) => j.status === "queued" || j.status === "running")
        .length >= 16
    )
      throw Error("task queue full");
    plan.wood = home.site.wood;
    const job: Job = {
      goal,
      id: (tasks.at(-1)?.id ?? home.job.id) + 1,
      status: "queued",
      plan,
      failures: 0,
    };
    tasks.push(job);
    this.save(home);
    console.log("QUEUED", job.id, goal);
  }

  /** Place the starter front door with its broad face across the wall.
   * A generic placement pose can stand beside the doorway, which leaves the
   * door turned 90 degrees and its leaf blocking the one-block passage. */
  async placeStarterDoor(door: Vec3, name: string, sk: Skills) {
    return this.withLease(sk, "use", "starter-door", (lease) =>
      this.placeStarterDoorInner(door, name, sk, lease),
    );
  }
  private async placeStarterDoorInner(
    door: Vec3,
    name: string,
    sk: Skills,
    lease?: ControlLease,
  ) {
    const b = this.bot;
    let lastError: unknown;
    const approaches = [
      { feet: door.offset(0, -1, -1), yaw: Math.PI }, // north side, face south
      { feet: door.offset(0, -1, 1), yaw: 0 }, // south side, face north
    ];
    for (const approach of approaches) {
      if (this.read(door) === name) return;
      if (
        !air(this.read(door)) ||
        !air(this.read(door.offset(0, 1, 0)))
      )
        throw Error("doorway obstructed");
      const item = b.inventory.items().find((i) => i.name === name);
      if (!item) throw Error("missing " + name);
      try {
        await sk.go(
          new goals.GoalNear(
            approach.feet.x + 0.5,
            approach.feet.y,
            approach.feet.z + 0.5,
            0.12,
          ),
          15000,
          1800,
        );
        const support = b.blockAt(door.offset(0, -1, 0));
        if (!support || support.boundingBox !== "block")
          throw Error("door support missing");
        await runWithControlLease(
          this.bot,
          lease,
          () => b.equip(item, "hand"),
          { cleanup: "use" },
        );
        await delay(140);
        // Looking at the top face of the floor block sets both the click face
        // and the horizontal facing used by the server for the door block.
        await runWithControlLease(
          this.bot,
          lease,
          () => b.lookAt(new Vec3(door.x + 0.5, door.y, door.z + 0.5), true),
          { cleanup: "control" },
        );
        await delay(120);
        sk.check();
        if (
          this.read(door) !== "air" ||
          this.read(door.offset(0, 1, 0)) !== "air" ||
          b.heldItem?.name !== name
        )
          throw Error("door site changed");
        await runWithControlLease(
          this.bot,
          lease,
          () => b.placeBlock(support, new Vec3(0, 1, 0)),
          { cleanup: "use" },
        );
        await delay(350);
        const placed = b.blockAt(door);
        const facing = String(placed?.getProperties?.().facing ?? "");
        if (
          placed?.name === name &&
          (facing === "north" || facing === "south") &&
          this.read(door.offset(0, 1, 0)) === name
        )
          return;
        // Wrong orientation: recover the item before trying the other side.
        if (placed?.name === name) {
          await runWithControlLease(
            this.bot,
            lease,
            () => b.dig(placed, true),
            { cleanup: "dig" },
          );
          await delay(450);
          const drop = b.nearestEntity(
            (e) =>
              e.name === "item" &&
              e.getDroppedItem?.()?.name === name &&
              e.position.distanceTo(b.entity.position) < 6,
          );
          if (drop) {
            await sk
              .go(
                new goals.GoalNear(
                  drop.position.x,
                  drop.position.y,
                  drop.position.z,
                  0.4,
                ),
                8000,
                1000,
              )
              .catch(() => {});
            await delay(350);
          }
        }
      } catch (error) {
        if (error instanceof ControlStaleError) throw error;
        lastError = error;
      }
    }
    if (this.read(door) !== name)
      throw lastError ?? Error("door placement failed");
  }

  resetHomeReturn() {
    this.homeReturnAttempts = 0;
    this.homeReturnRetryAt = 0;
  }

  async returnHome(home: Home, reason = this.activity, ready = this.ready) {
    const b = this.bot;
    if (!home.respawn || !ready() || this.halted)
      throw Error("no verified return point");
    const marker = pos(home.site.marker);
    const bed = home.bed ? pos(home.bed) : undefined;
    const zone = this.allowedZone;
    const arrived = () => b.entity.position.distanceTo(marker) <= 12 &&
      (!zone || b.game.dimension === zone.dimension && inside(zone.travel, b.entity.position));
    // Many routines call returnHome defensively after a blocked build step.
    // If the bot already stands at its confirmed bed, another /home packet
    // only produces a needless teleport and a visible "Ты дома" message.
    if (
      bed &&
      b.entity.position.distanceTo(bed) <= 1.2 &&
      arrived()
    ) {
      this.resetHomeReturn();
      this.away = false;
      return;
    }
    const command = this.server.homeCommand;
    if (command) {
      if (this.homeReturn) return this.homeReturn;
      if (this.homeReturnAttempts && arrived()) this.resetHomeReturn();
      if (this.homeReturnAttempts >= 2) throw new HomeReturnError();
      if (Date.now() < this.homeReturnRetryAt)
        throw new HomeReturnError(this.homeReturnRetryAt);
      this.homeReturn = (async () => {
        console.log("HOME_TELEPORT", xyz(b.entity.position), reason || "return to base");
        const from = b.entity.position.clone();
        const dimension = b.game.dimension;
        const deadline = Date.now() + 5000;
        b.chat(command);
        do {
          await delay(200);
          if (!ready() || this.halted) throw Error("Home transfer interrupted");
          if (arrived() && (b.entity.position.distanceTo(from) > 0.25 ||
              b.game.dimension !== dimension)) {
            this.resetHomeReturn();
            this.away = false;
            return;
          }
        } while (Date.now() < deadline);
        // A server can keep a player who is already beside the marker in place.
        if (arrived()) {
          this.resetHomeReturn();
          this.away = false;
          return;
        }
        this.homeReturnAttempts++;
        this.homeReturnRetryAt = Date.now() + 15000;
        throw new HomeReturnError(this.homeReturnAttempts < 2 ? this.homeReturnRetryAt : undefined);
      })();
      try {
        return await this.homeReturn;
      } finally {
        this.homeReturn = undefined;
      }
    } else {
      const skills = this.skills(home);
      const [x,y,z]=home.site.base;
      const here=b.entity.position;
      if(here.x>=x && here.x<x+5 && here.z>=z && here.z<z+7 && here.y>=y && here.y<y+4){
        const door=b.blockAt(new Vec3(x+2,y+1,z));
        if(door?.name===home.site.wood+"_door" && !door.getProperties().open){
          await skills.approach(door.position,3); skills.check();
          await this.withLease(skills, "use", "door", (lease) =>
            runWithControlLease(this.bot, lease, () => b.activateBlock(door), {
              cleanup: "use",
            }),
          );
          await delay(250);
        }
      }
      await this.walk(skills, new goals.GoalNear(...xyz(marker), 2), 90000, 12000);
    }
    if (!arrived())
      throw Error("home transfer failed");
    this.away = false;
  }

  // A shift stays on one connection. Breaks and blocked tasks never trigger a relog.
  async shift(minutes: number) {
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 480)
      throw Error("shift duration 1–480 minutes");
    const end = Date.now() + minutes * 60000;
    this.halted = false;
    const initial = this.load();
    if (!initial.claimed || !initial.respawn)
      throw Error("verified plot and bed required");
    let stalls = 0;
    const zone = this.skills(initial).z.travel;
    while (!this.halted && this.ready() && Date.now() < end - 1000) {
      const b = this.bot;
      if (this.retryAfter > Date.now()) {
        await delay(1000);
        continue;
      }
      if (this.away || !inside(zone, b.entity.position))
        await this.returnHome(initial);
      if (this.halted || !this.ready()) break;
      try {
        await this.run(
          Math.min(180, Math.max(1, Math.floor((end - Date.now()) / 1000))),
          true,
        );
        const h = this.load();
        if (
          h.job.status === "done" &&
          !h.tasks?.some((t) => t.status === "queued" || t.status === "running")
        )
          break;
        stalls = 0;
      } catch (error) {
        if (this.halted || !this.ready()) break;
        if (this.load().job.status === "blocked" || ++stalls >= 3 || b.food < 9)
          throw error;
        this.retryAfter = Date.now() + 60000;
        console.log("BREAK", String(error));
      }
    }
  }

  async run(seconds: number, continuous = false) {
    if (!Number.isFinite(seconds) || seconds < 1 || seconds > 540)
      throw Error("home work duration must be 1–540 seconds");
    this.halted = false;
    const home = this.load();
    if (!home.claimed) throw Error("claim is not confirmed");
    if (
      home.respawn && !(home.timber && home.job.status !== "done") &&
      this.ready() &&
      !this.halted &&
      this.bot.entity.position.distanceTo(pos(home.site.marker)) > 16
    )
      await this.returnHome(home);
    const b = this.bot,
      sk = this.skills(home),
      plan = home.job.plan!;
    home.job.base = home.site.base;
    plan.radius = 32;
    const cells = house(home.site.base, plan, home.timber);
    const scaffold = stairs(home.site.base, plan, home.timber);
    const frontDoor = pos(home.site.base).offset(Math.floor(plan.width / 2), 1, 0);
    const frontDoorName = (plan.wood ?? home.site.wood) + "_door";
    const insideShelter = (p: Vec3) =>
      p.x >= home.site.base[0] + 1 && p.x <= home.site.base[0] + 3 &&
      p.z >= home.site.base[2] + 1 && p.z <= home.site.base[2] + 5 &&
      p.y >= home.site.base[1] + 1 && p.y <= home.site.base[1] + 3;
    if ([...cells, ...scaffold].some((c) => !inside(sk.z.build, pos(c.at))))
      throw Error("blueprint exceeds claimed plot");
    const deadline = Date.now() + seconds * 1000;
    let failures = 0;
    b.on("death", this.onDeath);
    const watch = defend(
      b,
      () => !this.halted && this.ready(),
      () => {
        this.away = true;
        this.emergencyRetreat();
      },
      (p) => inside(sk.z.travel, p),
      () => this.life.danger(),
      undefined,
      { supervisor: this.supervisor },
    );
    const guard = sk.guard;
    sk.guard = () => guard() && watch.ok();
    const waitGuard = async () => {
      if (watch.ok()) return true;
      await watch.resolve();
      if (!watch.ok()) await delay(250);
      return watch.ok();
    };
    let resets = 0;
    const corrected = () => {
      resets++;
    };
    b.on("forcedMove", corrected);
    const monitor = setInterval(() => {
      console.log("WATCH", xyz(b.entity.position), resets, b.food, b.health);
      resets = 0;
    }, 15000);
    try {
      while (Date.now() < deadline && !this.halted) {
        if (!this.ready() || b.health <= 6) throw Error("survival stop");
        if (!watch.ok()) {
          await waitGuard();
          continue;
        }
        if (b.currentWindow) throw Error("close open menu before work");
        if (
          b.game.difficulty !== "peaceful" &&
          !this.hasMeleeWeapon() &&
          !sk.threat() &&
          b.time.timeOfDay < 12000 &&
          Date.now() >= this.weaponRetry
        ) {
          this.weaponRetry = Date.now() + 15000;
          try {
            const weapon = await this.ensureStarterWeapon(sk);
            if (weapon) {
              console.log("STARTER_WEAPON", weapon, xyz(b.entity.position), b.time.timeOfDay);
              this.weaponRetry = 0;
            }
          } catch (error) {
            console.log("STARTER_WEAPON_SKIP", String(error).slice(0, 140));
          }
        }
        if (((b.health < 18 && b.food < 20) || b.food < 20) && (await sk.eat()))
          continue;
        this.activity = "build";
        if (!sk.threat()) await this.greet?.();
        sk.check();
        if (b.food < 9) throw Error("food reserve depleted");
        const allHouseBuilt = cells.every(
          (c) => this.read(pos(c.at)) === c.name,
        );
        const inShelterNight =
          b.time.timeOfDay >= 12500 && b.time.timeOfDay < 23000;
        if (
          !inShelterNight &&
          insideShelter(b.entity.position.floored()) &&
          this.read(frontDoor) === frontDoorName
        ) {
          try {
            const doorOpen = () =>
              String(b.blockAt(frontDoor)?.getProperties?.().open) === "true";
            if (!doorOpen()) {
              await sk.approach(frontDoor, 3.2);
              await this.withLease(sk, "use", "leave-shelter", (lease) =>
                runWithControlLease(this.bot, lease, () =>
                  b.activateBlock(b.blockAt(frontDoor)!), { cleanup: "use" }),
              );
              await delay(280);
            }
            if (!doorOpen()) throw Error("shelter door did not open");
            const outside = frontDoor.offset(0, -1, -1);
            await sk.go(
              new goals.GoalNear(
                outside.x + 0.5,
                outside.y,
                outside.z + 0.5,
                0.8,
              ),
              15000,
              3000,
            );
            await delay(200);
            if (insideShelter(b.entity.position.floored()))
              throw Error("shelter exit unfinished");
            console.log("NIGHT_LEAVE", xyz(b.entity.position));
            if (doorOpen()) {
              try {
                await this.withLease(sk, "use", "close-shelter", (lease) =>
                  runWithControlLease(this.bot, lease, () =>
                    b.activateBlock(b.blockAt(frontDoor)!), { cleanup: "use" }),
                );
                await delay(200);
              } catch {}
            }
          } catch (leaveError) {
            console.log("NIGHT_LEAVE_FAILED", String(leaveError).slice(0, 140));
            await delay(600);
            continue;
          }
        }
        if (
          allHouseBuilt &&
          this.read(frontDoor) !== frontDoorName
        ) {
          try {
            if (!sk.count(frontDoorName)) await sk.craft(frontDoorName);
            if (sk.count(frontDoorName))
              await this.placeStarterDoor(frontDoor, frontDoorName, sk);
            if (this.read(frontDoor) === frontDoorName) {
              this.save(home);
              await delay(150);
              continue;
            }
          } catch (doorError) {
            console.log("HOUSE_DOOR_FAILED", String(doorError).slice(0, 140));
          }
        }
        if (
          b.time.timeOfDay >= 12500 &&
          b.time.timeOfDay < 23000 &&
          !home.respawn &&
          allHouseBuilt &&
          this.read(frontDoor) === frontDoorName
        ) {
          try {
            const doorOpen = () =>
              String(b.blockAt(frontDoor)?.getProperties?.().open) === "true";
            if (!insideShelter(b.entity.position.floored())) {
              if (doorOpen()) {
                await sk.go(
                  new goals.GoalNear(
                    frontDoor.x + 0.5,
                    frontDoor.y - 1,
                    frontDoor.z - 0.5,
                    0.8,
                  ),
                  20000,
                  4000,
                );
              }
              if (!doorOpen()) {
                await sk.approach(frontDoor, 3);
                await this.withLease(sk, "use", "night-door", (lease) =>
                  runWithControlLease(this.bot, lease, () =>
                    b.activateBlock(b.blockAt(frontDoor)!), { cleanup: "use" }),
                );
                await delay(300);
              }
              if (!doorOpen()) throw Error("night door did not open");
              const stand = new Vec3(
                home.site.base[0] + 2,
                home.site.base[1] + 1,
                home.site.base[2] + 2,
              );
              await sk.go(new goals.GoalBlock(...xyz(stand)), 15000, 3000);
              await delay(200);
              if (!insideShelter(b.entity.position.floored()))
                throw Error("night entry unfinished");
              if (doorOpen()) {
                await this.withLease(sk, "use", "night-door-close", (lease) =>
                  runWithControlLease(this.bot, lease, () =>
                    b.activateBlock(b.blockAt(frontDoor)!), { cleanup: "use" }),
                );
                await delay(300);
              }
              console.log("NIGHT_SHELTER", xyz(b.entity.position));
            } else if (doorOpen()) {
              await this.withLease(sk, "use", "night-door-close", (lease) =>
                runWithControlLease(this.bot, lease, () =>
                  b.activateBlock(b.blockAt(frontDoor)!), { cleanup: "use" }),
              );
              await delay(200);
            }
          } catch (shelterError) {
            console.log("NIGHT_SHELTER_FAILED", String(shelterError).slice(0, 140));
          }
          await delay(900);
          continue;
        }
        if (home.job.status === "done" && !home.respawn) {
          // The cabin and door are complete; finish verified bed binding
          // without spinning the runner or starving the game connection.
          if (Date.now() >= this.bedRetry) {
            const latest = this.load();
            this.save(latest);
            try {
              await this.bed();
            } catch (error) {
              if (
                !watch.ok() ||
                /control lease.*stale|use stopped|movement stopped/.test(String(error))
              ) {
                await waitGuard();
                continue;
              }
              if (!(await this.retryBedSource(error, home, sk))) throw error;
            } finally {
              this.syncHomeAfterBed(home);
            }
          }
          const latest = this.load();
          if (latest.respawn) {
            home.respawn = true;
            this.syncHomeAfterBed(home);
          } else {
            await delay(Math.min(5000, Math.max(500, this.bedRetry - Date.now())));
            continue;
          }
        }
        if (
          b.time.timeOfDay >= 12500 &&
          b.time.timeOfDay < 23000 &&
          home.respawn &&
          !sk.threat()
        ) {
          if (await this.sleep(home)) continue;
          if (
            b.entity.position.distanceTo(pos(home.site.marker)) > 16
          ) {
            await this.returnHome(home);
            continue;
          }
          console.log("NIGHT_WAIT", b.time.timeOfDay);
          await delay(2000);
          continue;
        }
        try {
          sk.wood = plan.wood;
          if (
            continuous &&
            Date.now() > this.farmRetry &&
            b.entity.position.distanceTo(pos(home.site.marker)) < 12
          ) {
            this.farmRetry = Date.now() + 30000;
            try {
              const plots = this.field(home, sk);
              if (!home.farm && plots.length) {
                home.farm = plots.map(xyz);
                this.save(home);
              }
              if (
                plots.length &&
                (await tendWheat(
                  sk,
                  plots,
                  sk.count("bread"),
                  (p) => this.removePlant(p, sk),
                  (k, v) => console.log("FARM", k, v),
                ))
              ) {
                this.farmRetry = Date.now() + 1000;
                continue;
              }
            } catch (error) {
              if (this.halted) break;
              if (!watch.ok()) {
                await waitGuard();
                continue;
              }
              this.farmRetry = Date.now() + 120000;
              console.log("FARM_DELAY", String(error));
            }
          }
          const task = home.tasks?.find(
            (t) => t.status === "queued" || t.status === "running",
          );
          if (task) {
            task.status = "running";
            try {
              const before = JSON.stringify(inventory(b));
              const done = await sk.step(task, () => this.save(home));
              task.unchanged =
                done || before !== JSON.stringify(inventory(b))
                  ? 0
                  : (task.unchanged ?? 0) + 1;
              if (task.unchanged >= 8) throw Error("no task progress");
              if (this.halted) break;
              if (!watch.ok()) {
                await waitGuard();
                continue;
              }
              if (done) task.status = "done";
              task.failures = 0;
              delete task.error;
              console.log("TASK", task.id, task.progress, task.status);
            } catch (error) {
              if (this.halted) break;
              if (!watch.ok()) {
                await waitGuard();
                continue;
              }
              task.error = String(error);
              if (++task.failures >= 4) task.status = "blocked";
              console.log("TASK_ERROR", task.id, task.error);
              await delay(1500);
            }
            this.save(home);
            continue;
          }
          const occupied = [...cells, ...scaffold]
            .sort(
              (a, c) =>
                pos(a.at).distanceTo(b.entity.position) -
                pos(c.at).distanceTo(b.entity.position),
            )
            .find((c) => plants.has(this.read(pos(c.at)) ?? ""));
          if (occupied) {
            await this.removePlant(pos(occupied.at), sk);
            continue;
          }
          if (
            !home.respawn &&
            Date.now() > this.bedRetry &&
            cells
              .filter((c) => c.at[1] === home.site.base[1])
              .every((c) => this.read(pos(c.at)) === c.name)
          ) {
            this.save(home);
            try {
              await this.bed();
            } catch (error) {
              if (!watch.ok()) throw error;
              if (
                this.halted ||
                !(await this.retryBedSource(error, home, sk, false))
              )
                throw error;
              // The walls need not wait for a sheep or wool trip.
              continue;
            } finally {
              this.syncHomeAfterBed(home);
            }
            if (home.respawn) return;
            if (diff(cells, this.read).todo.length) continue;
            await delay(500);
            return;
          }
          if (home.timber) {
            const remaining = diff(cells, this.read);
            const access = diff(scaffold, this.read);
            if (remaining.conflict.length || access.conflict.length)
              throw Error("site obstructed");
            const need = materials(
              buildStage(remaining.todo, access.todo, home.site.base[1], true),
            );
            const required = need[plan.wood + "_planks"] ?? 0;
            const reserve = need[plan.wood + "_log"] ?? 0;
            if (
              sk.count(plan.wood + "_log") <
              reserve +
                Math.ceil(
                  Math.max(0, required - sk.count(plan.wood + "_planks")) / 4,
                )
            ) {
              await this.timber(sk, home);
              failures = 0;
              continue;
            }
            if (
              b.entity.position.distanceTo(pos(home.site.marker)) > 16 &&
              home.respawn
            ) {
              await this.returnHome(home);
              if (b.entity.position.distanceTo(pos(home.site.marker)) > 16)
                throw Error("home transfer failed");
            }
          }
          let finished = await sk.step(home.job, () => this.save(home));
          if (finished && home.timber) {
            const door = pos(home.site.base).offset(
              Math.floor(plan.width / 2),
              1,
              0,
            );
            const name = plan.wood + "_door";
            if (this.read(door) !== name) {
              if (
                !air(this.read(door)) ||
                !air(this.read(door.offset(0, 1, 0)))
              )
                throw Error("doorway obstructed");
              if (sk.count(name)) {
                await this.placeStarterDoor(door, name, sk);
              } else await sk.craft(name);
              finished = false;
            } else if (this.read(door.offset(0, 1, 0)) !== name)
              throw Error("door incomplete");
          }
          home.job.progress =
            cells.filter((c) => this.read(pos(c.at)) === c.name).length +
            "/" +
            cells.length +
            " blocks";
          home.job.failures = 0;
          delete home.job.error;
          console.log(
            "STEP",
            home.job.progress,
            xyz(b.entity.position),
            b.health,
            b.food,
            sk.count(plan.wood + "_log"),
            sk.count(plan.wood + "_planks"),
          );
          const wasDone = home.job.status === "done";
          home.job.status = finished ? "done" : "running";
          this.save(home);
          failures = 0;
          if (finished) {
            if (!wasDone) console.log("HOUSE_COMPLETE", cells.length);
            if (!home.respawn) {
              await delay(100);
              continue;
            }
            return;
          }
        } catch (e) {
          if (this.halted) break;
          if (!watch.ok()) {
            await waitGuard();
            continue;
          }
          console.log("HOME_STEP_FAILED", String(e));
          const failureMessage = String(e);
          if (
            /path (noPath|timeout)|walk stuck|walk stalled/.test(failureMessage) &&
            !this.halted &&
            watch.ok()
          ) {
            try {
              const zones = land();
              const descended = await climbDown(
                b,
                () => this.ready() && !this.halted && watch.ok(),
                (p) =>
                  inside(sk.z.travel, p) &&
                  !zones.protected.some((box) => inside(box, p)) &&
                  sk.canChange?.(p) !== false,
              );
              if (descended) {
                console.log(
                  "BUILD_STAND_RECOVERED",
                  xyz(b.entity.position),
                  this.read(b.entity.position.offset(0, -0.5, 0)) ?? "",
                );
                failures = 0;
                home.job.failures = 0;
                delete home.job.error;
                this.save(home);
                await delay(250);
                continue;
              }
              const pocketCuts = await clearLeafPocket(
                b,
                () => this.ready() && !this.halted && watch.ok(),
                (p) =>
                  inside(sk.z.travel, p) &&
                  !zones.protected.some((box) => inside(box, p)) &&
                  sk.canChange?.(p) !== false,
              );
              if (pocketCuts > 0) {
                console.log("BUILD_LEAF_RECOVERED", pocketCuts, xyz(b.entity.position));
                failures = 0;
                home.job.failures = 0;
                delete home.job.error;
                this.save(home);
                await delay(250);
                continue;
              }
            } catch (recoverError) {
              if (!this.ready() || this.halted) break;
              if (!watch.ok()) {
                await waitGuard();
                continue;
              }
              console.log(
                "BUILD_STAND_RECOVERY_FAILED",
                String(recoverError).slice(0, 140),
              );
            }
          }
          home.job.error = String(e);
          home.job.failures = ++failures;
          this.save(home);
          if (
            /no free (workbench|furnace) site|site obstructed|doorway obstructed/.test(
              String(e),
            )
          ) {
            home.job.status = "blocked";
            this.save(home);
            throw e;
          }
          if (
            home.respawn &&
            this.ready() &&
            !this.halted &&
            b.entity.position.distanceTo(pos(home.site.marker)) > 16
          ) {
            try {
              await this.returnHome(home);
            } catch (returnError) {
              console.log("HOME_RETURN_FAILED", String(returnError).slice(0, 120));
            }
          }
          if (failures >= 6) throw Error("house progress stalled");
          await delay(1300);
        }
        await delay(100);
      }
    } finally {
      clearInterval(monitor);
      b.off("forcedMove", corrected);
      b.off("death", this.onDeath);
      try {
        if (!watch.ok() && !this.halted && this.ready()) await watch.resolve();
      } finally {
        watch.close();
      }
      console.log(
        "HOME_PROGRESS",
        home.job.progress,
        JSON.stringify(inventory(b)),
      );
    }
  }

  bedRetry = 0;
  private sleepHoldNotice = 0;
  weaponRetry = 0;
  woodScout = 0;
  private hasMeleeWeapon() {
    return this.bot.inventory
      .items()
      .some((item) => /_(?:sword|axe)$/.test(item.name));
  }
  private async ensureStarterWeapon(sk: Skills) {
    if (this.hasMeleeWeapon()) return "carried";
    const species = ["oak", "jungle", "spruce", "birch", "acacia", "dark_oak"]
      .find((wood) => sk.count(wood + "_log") > 0 || sk.count(wood + "_planks") > 0);
    if (!species) return;
    sk.wood = species;
    const planks = species + "_planks";
    const ensurePlanks = async (quantity: number) => {
      while (sk.count(planks) < quantity) {
        if (sk.count(species + "_log") < 1) throw Error("no logs for " + planks);
        await sk.craft(planks);
      }
    };
    if (sk.count("stick") < 1) {
      await ensurePlanks(2);
      await sk.craft("stick");
    }
    const sword = sk.count("cobblestone") >= 2 ? "stone_sword" : "wooden_sword";
    if (sword === "wooden_sword") await ensurePlanks(2);
    for (let attempt = 0; attempt < 4 && !this.hasMeleeWeapon(); attempt++)
      await sk.craft(sword);
    return this.bot.inventory
      .items()
      .find((item) => /_(?:sword|axe)$/.test(item.name))?.name;
  }
  private isBedSourceError(error: unknown) {
    return /Bed wool source:|No sheep found|No (?:white )?wool collected|Sheep moved beyond reach|Unsafe wool gathering/.test(
      error instanceof Error ? error.message : String(error),
    );
  }
  private async retryBedSource(
    error: unknown,
    home: Home,
    sk: Skills,
    allowSearch = true,
  ) {
    if (!this.isBedSourceError(error)) return false;
    const message = String(error);
    console.log("BED_SOURCE_RETRY", message.slice(0, 160));
    if (/Unsafe wool gathering conditions/.test(message)) {
      const b = this.bot;
      if (
        /night/.test(message) ||
        (b.time.timeOfDay >= 12000 && b.health >= 14 && b.food >= 10 && !sk.threat())
      ) {
        const ticks = Math.max(1, 24000 - b.time.timeOfDay);
        const waitMs = Math.max(1000, Math.min(60000, Math.ceil(ticks * 50) + 1500));
        this.bedRetry = Date.now() + waitMs;
        console.log("BED_NIGHT_WAIT", Math.round(b.time.timeOfDay), Math.ceil(waitMs / 1000));
      } else {
        this.bedRetry = Date.now() + 5000;
      }
      return true;
    }
    if (allowSearch && /No sheep found/.test(message)) {
      try { await this.seekSheep(home, sk); } catch (seekError) {
        console.log("BED_SHEEP_SEARCH_FAILED", String(seekError).slice(0, 140));
      }
    }
    // During building do not starve construction; after the cabin is
    // complete retry quickly so a wandering sheep does not cost 15s each.
    const noSheep = /No sheep found/.test(String(error));
    this.bedRetry = Date.now() + (
      allowSearch
        ? noSheep
          ? home.job.status === "done" ? 2500 : 8000
          : 1200
        : 45000
    );
    return true;
  }
  sheepSearch = 0;
  /** Approach a visible sheep, or scout one direction if none is in range. */
  async seekSheep(home: Home, sk: Skills) {
    const b = this.bot, [x, , z] = home.site.marker;
    if (b.time.timeOfDay >= 12000 || sk.threat())
      throw Error("sheep search unsafe");
    const stopSearch = (stop?: () => boolean) => () => {
      if (b.time.timeOfDay >= 12000 || sk.threat())
        throw Error("sheep search unsafe");
      return stop?.() ?? false;
    };
    const current = sk.woolSheep();
    if (current) {
      try {
        await this.withMove(async (lease) => {
          const check = () => {
            sk.check();
            lease?.check();
          };
          check();
          await walkGoal(b, new goals.GoalNear(...xyz(current.position), 2), check, {
            timeoutMs: 20000,
            searchMs: 4000,
            canStep: groundStep(b),
            stop: stopSearch(),
            lease,
          });
        }, "sheep-approach");
        console.log(
          "SHEEP_APPROACH",
          xyz(b.entity.position),
          xyz(current.position),
        );
        return;
      } catch (error) {
        if (!this.ready() || this.halted) throw error;
        console.log(
          "SHEEP_APPROACH_FAILED",
          String(error).slice(0, 100),
        );
      }
    }
    const dirs: [number, number][] = [
      [1, 0],
      [1, 1],
      [0, 1],
      [-1, 1],
      [-1, 0],
      [-1, -1],
      [0, -1],
      [1, -1],
    ];
    const index = this.sheepSearch++;
    const [dx, dz] = dirs[index % dirs.length];
    const rings = [48, 80, 112, 160, 220];
    const radius = rings[Math.floor(index / dirs.length) % rings.length];
    const near = () => {
      const sheep = sk.woolSheep();
      return !!sheep && sheep.position.distanceTo(b.entity.position) < 30;
    };
    const goal = new goals.GoalNearXZ(x + dx * radius, z + dz * radius, 5);
    try {
      await this.withMove(async (lease) => {
        const check = () => {
          sk.check();
          lease?.check();
        };
        check();
        await walkGoal(b, goal, check,
          { timeoutMs: 45000, searchMs: 6000, canStep: groundStep(b), stop: stopSearch(near), lease });
      }, "sheep");
    } catch (error) {
      if (!this.ready() || this.halted) throw error;
      console.log(
        "SHEEP_SEARCH",
        dx,
        dz,
        radius,
        !!sk.woolSheep(),
        String(error).slice(0, 100),
      );
    }
  }

  onDeath = () => this.halt();

  async recover(target: Vec3) {
    this.halted = false;
    const b = this.bot,
      h = this.load(),
      sk = this.skills(h);
    if (!h.claimed || !inside(sk.z.build, target) || b.currentWindow)
      throw Error("expected own grave on plot");
    if (b.entity.position.distanceTo(target) > 4.4)
      await sk.go(new goals.GoalNear(...xyz(target), 2));
    sk.check();
    const chest = b.blockAt(target);
    if (chest?.name !== "chest") {
      for (let i = 0; i < 16; i++) {
        sk.check();
        const drop = b.nearestEntity(
          (e) =>
            e.name === "item" &&
            inside(sk.z.build, e.position) &&
            e.position.distanceTo(target) < 9,
        );
        if (!drop) break;
        await sk.go(new goals.GoalBlock(...xyz(drop.position)));
        await delay(350);
      }
      console.log("RECOVERED", inventory(b));
      return;
    }
    await this.withLease(sk, "window", "recover", async (lease) => {
      const slot = b.inventory.slots.slice(36, 45).findIndex((i) => !i);
      if (slot >= 0) b.setQuickBarSlot(slot);
      const container = await runWithControlLease(
        this.bot,
        lease,
        () => b.openChest(chest),
        {
          cleanup: "window",
          onLate: (late) => {
            try {
              late?.close?.();
            } catch {}
          },
        },
      );
      try {
        for (const item of container.containerItems()) {
          this.checkLease(lease);
          if (b.currentWindow !== container) throw Error("chest closed");
          await runWithControlLease(
            this.bot,
            lease,
            () => b.clickWindow(item.slot, 0, 1),
            { cleanup: "window" },
          );
          await delay(160);
        }
        await delay(400);
        console.log("REMAINING", container.containerItems().length);
      } finally {
        container.close();
      }
    });
    console.log("RECOVERED", inventory(b));
  }

  ownGraves(radius = 64) {
    const b = this.bot;
    if (!b.entity)
      return [] as Array<{
        sign: Vec3;
        chest?: Vec3;
        distance: number;
      }>;
    const here = b.entity.position;
    const found: Array<{ sign: Vec3; chest?: Vec3; distance: number }> = [];
    const seen = new Set<string>();
    for (const e of Object.values(b.entities)) {
      if (e.name !== "text_display" || !e.isValid) continue;
      const distance = e.position.distanceTo(here);
      if (distance > radius) continue;
      if (!entityTexts(e).some((text) => isOwnGrave(text, b.username)))
        continue;
      // Amata places the display 1.7 blocks above its chest. Never substitute
      // a neighbouring storage chest if this display outlives its grave.
      const below = e.position.floored().offset(0, -1, 0);
      const chest = this.read(below) === "chest" ? below : undefined;
      const key = chest ? xyz(chest).join(",") : xyz(e.position).join(",");
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ sign: e.position.clone(), chest, distance });
    }
    return found.sort((a, c) => a.distance - c.distance);
  }

  async approachRecovery(target: Vec3, radius: number, safe: () => boolean, timeoutMs = 60000) {
    const b = this.bot;
    const check = () => {
      if (!b.entity || this.halted || !this.ready() || !safe())
        throw Error("grave walk stopped");
    };
    check();
    if (b.entity.position.distanceTo(target) <= radius) return;
    const home = existsSync(stateFile) ? this.load() : undefined;
    const sk = home ? this.skills(home) : this.allowedZone ? new Skills(b, structuredClone(this.allowedZone), this.ready, this.supervisor) : undefined;
    if (!sk) throw Error("No recovery zone");
    // Use the profile-approved depths and travel bounds for recovery.
    if (!this.allowedZone) { sk.z.mine[1] = 1; sk.z.travel[1] = 1; }
    if (inside(sk.z.travel, target) && inside(sk.z.travel, b.entity.position)) {
      const go = async () =>
        this.withMove(async (lease) => {
          const guarded = () => {
            check();
            sk.check();
            lease?.check();
          };
          guarded();
          await walkGoal(
            b,
            new goals.GoalNear(...xyz(target), radius),
            guarded,
            { timeoutMs, log: (...args) => console.log("WALK", ...args), lease },
          );
        }, "recovery");
      try {
        await go();
      } catch (error) {
        check();
        if (!home) throw error;
        const [x, y, z] = home.site.base;
        const door = b.blockAt(new Vec3(x + 2, y + 1, z));
        if (door?.name !== home.site.wood + "_door" || door.getProperties().open ||
            b.entity.position.distanceTo(door.position) > 4) throw error;
        await b.activateBlock(door);
        await delay(250);
        check();
        await go();
      }
      sk.check();
      return;
    }
    if (this.allowedZone) throw Error("Recovery target outside authorized travel bounds");
    const start = b.entity.position;
    const box: [number, number, number, number, number, number] = [
      Math.min(start.x, target.x) - 16,
      Math.min(start.y, target.y) - 8,
      Math.min(start.z, target.z) - 16,
      Math.max(start.x, target.x) + 16,
      Math.max(start.y, target.y) + 12,
      Math.max(start.z, target.z) + 16,
    ];
    const MovementClass = b.pathfinder.movements
      .constructor as typeof Movements;
    const moves = new MovementClass(b);
    moves.canDig = false;
    moves.allow1by1towers = false;
    moves.allowParkour = false;
    moves.canOpenDoors = false;
    moves.scafoldingBlocks = [];
    moves.maxDropDown = 3;
    moves.infiniteLiquidDropdownDistance = false;
    const water = b.registry.blocksByName.water?.id;
    if (water != null) moves.blocksToAvoid.add(water);
    const lava = b.registry.blocksByName.lava?.id;
    if (lava != null) moves.blocksToAvoid.add(lava);
    moves.exclusionAreasStep = [
      (block) => (block.position && inside(box, block.position) ? 0 : 100),
    ];
    moves.exclusionAreasBreak = [() => 100];
    moves.exclusionAreasPlace = [() => 100];
    const rawNeighbors = moves.getNeighbors.bind(moves);
    moves.getNeighbors = (node) =>
      rawNeighbors(node).filter((n) => farmSafeStep(b, node, n));
    const previous = b.pathfinder.movements;
    b.pathfinder.setMovements(moves);
    try {
      await this.withMove(async (lease) => {
        const guarded = () => {
          check();
          lease?.check();
        };
        guarded();
        await walkGoal(b, new goals.GoalNear(...xyz(target), radius), guarded, {
          timeoutMs: Math.min(timeoutMs, 45000),
          lease,
          log: (...args) => console.log("WALK", ...args),
        });
      }, "recovery");
    } finally {
      try {
        b.pathfinder.setMovements(previous);
      } catch {}
    }
  }

  async breakExperienceBottles() {
    return this.withLease(undefined, "use", "xp-bottles", async (lease) => {
      const b = this.bot;
      const count = () =>
      b.inventory
        .items()
        .filter((i) => i.name === "experience_bottle")
        .reduce((sum, i) => sum + i.count, 0);
    const xp = () => ({
      level: b.experience?.level ?? 0,
      points: b.experience?.points ?? 0,
      progress: Math.round((b.experience?.progress ?? 0) * 100) / 100,
    });
    for (let guard = 0; guard < 12; guard++) {
      const item = b.inventory
        .items()
        .find((i) => i.name === "experience_bottle");
      if (!item) break;
      const feet = b.entity.position;
      const safeThrow = () =>
        this.ready() &&
        !this.halted &&
        b.entity.onGround &&
        !this.life.risk.recentAttack(b.entity.position) &&
        feet.distanceTo(b.entity.position) < 0.1 &&
        !["water", "lava", "bubble_column"].includes(this.read(feet) ?? "") &&
        b.blockAt(feet.offset(0, -0.1, 0))?.boundingBox === "block";
      if (!safeThrow()) {
        console.log("XP_BOTTLE_DEFERRED");
        break;
      }
      const before = { ...xp(), count: count() };
      try {
        await runWithControlLease(
          this.bot,
          lease,
          () => b.equip(item, "hand"),
          { cleanup: "use" },
        );
        // Break the bottle against the floor at our feet. Throwing it into
        // nearby water or over a ledge wastes it without granting experience.
        await b.look(b.entity.yaw, -Math.PI / 2, true);
        await delay(250);
        this.checkLease(lease);
        if (
          !safeThrow() ||
          b.entity.pitch > -1.5 ||
          b.heldItem?.name !== "experience_bottle"
        )
          break;
        b.activateItem();
        await runWithControlLease(this.bot, lease, () => delay(1200), {
          cleanup: "use",
        });
        const after = { ...xp(), count: count() };
        console.log("XP_BOTTLE", JSON.stringify({ before, after }));
        if (after.count >= before.count) {
          try {
            await b.deactivateItem();
          } catch {}
          await delay(200);
          if (guard >= 3) break;
        }
      } catch (error) {
        if (error instanceof ControlStaleError) throw error;
        console.log("XP_BOTTLE_SKIP", String(error).slice(0, 120));
        break;
      }
    }
    try {
      await b.deactivateItem();
    } catch {}
    });
  }

  async recoverGrave(chest: Vec3, sign?: Vec3, safe = () => true) {
    return this.withLease(undefined, "window", "grave", (lease) =>
      this.recoverGraveInner(chest, sign, safe, lease),
    );
  }
  private async recoverGraveInner(
    chest: Vec3,
    sign?: Vec3,
    safe = () => true,
    lease?: ControlLease,
  ) {
    const b = this.bot;
    if (b.currentWindow) throw Error("close the open window first");
    if (this.read(chest) !== "chest") {
      console.log("GRAVE_GONE", xyz(chest));
      return { taken: 0, remaining: 0 };
    }
    await this.approachRecovery(chest, 2, safe);
    if (!this.ready() || this.halted || !safe())
      throw Error("grave recovery stopped");
    if (b.currentWindow) throw Error("close the open window first");
    if (this.read(chest) !== "chest") {
      console.log("GRAVE_GONE", xyz(chest));
      return { taken: 0, remaining: 0 };
    }
    const slot = b.inventory.slots.slice(36, 45).findIndex((i) => !i);
    if (slot >= 0) b.setQuickBarSlot(slot);
    await b.lookAt(chest.offset(0.5, 0.5, 0.5), true);
    if (this.halted || !this.ready() || !safe())
      throw Error("grave recovery stopped");
    if (
      sign &&
      !this.ownGraves(8).some(
        (g) => g.chest?.equals(chest) && g.sign.equals(sign),
      )
    )
      throw Error("grave label changed");
    const container = await runWithControlLease(
      this.bot,
      lease,
      () => b.openChest(b.blockAt(chest)!),
      {
        cleanup: "window",
        onLate: (late) => {
          try {
            late?.close?.();
          } catch {}
        },
      },
    );
    let taken = 0,
      remaining = 0;
    const takenNames: Record<string, number> = {};
    try {
      for (let guard = 0; guard < 120; guard++) {
        this.checkLease(lease);
        if (!this.ready() || this.halted || !safe())
          throw Error("grave recovery stopped");
        const items = container.containerItems();
        if (!items.length) break;
        const item = items[0];
        const itemName = item.name;
        const beforeCount = items.length;
        const beforeStack = container.slots[item.slot]?.count ?? 0;
        await runWithControlLease(
          this.bot,
          lease,
          () => b.clickWindow(item.slot, 0, 1),
          { cleanup: "window" },
        );
        await delay(200);
        const after = container.containerItems();
        const afterStack = after.find((i) => i.slot === item.slot)?.count ?? 0;
        if (after.length >= beforeCount && afterStack >= beforeStack) {
          console.log("GRAVE_STUCK", itemName, item.slot);
          break;
        }
        taken++;
        takenNames[itemName] =
          (takenNames[itemName] ?? 0) + (beforeStack - afterStack);
      }
      remaining = container.containerItems().length;
      console.log(
        "GRAVE_TAKEN",
        xyz(chest),
        sign ? xyz(sign) : "",
        taken,
        JSON.stringify(takenNames),
        "REMAINING",
        container.containerItems().length,
      );
    } finally {
      try {
        container.close();
      } catch {}
    }
    await delay(700);
    console.log("GRAVE_BLOCK", xyz(chest), this.read(chest) ?? "unknown");
    if (safe()) await this.breakExperienceBottles();
    console.log("GRAVE_RECOVERED", JSON.stringify(inventory(b)));
    return { taken, remaining };
  }

  async collectDropsNear(center: Vec3, radius = 10, safe = () => true, allowed = (_p: Vec3) => true) {
    const b = this.bot;
    const before = inventory(b);
    const active = () => this.ready() && !this.halted && safe() && allowed(b.entity.position);
    const nearby = (e: typeof b.entity) => e.name === "item" && e.isValid &&
      allowed(e.position) && e.position.distanceTo(center) <= radius;
    const tried = new Set<number>();
    const deadline = Date.now() + 25000;
    for (let i = 0; i < 36 && active() && Date.now() < deadline; i++) {
      const drop = b.nearestEntity((e) => nearby(e) && !tried.has(e.id));
      if (!drop) break;
      tried.add(drop.id);
      try {
        const cell = drop.position.floored();
        await this.approachRecovery(cell, 0, active, 4500);
        // A path goal can finish upon entering the corner of a voxel.
        // Walk to the actual item when still outside pickup range.
        if (drop.isValid && active() && b.entity.position.floored().equals(cell)) {
          await this.withMove(async (lease) => {
            const check = () => {
              if (!active()) throw Error("drop collection stopped");
              lease?.check();
            };
            check();
            await alignTo(b, drop.position.x, drop.position.z, check, 0.18, 2200);
          }, "drop-align");
        }
      } catch (error) {
        console.log("GRAVE_DROP_WALK", String(error).slice(0, 140));
      }
      await delay(400);
    }
    let waterAccounting: WaterDropAccounting | undefined;
    if (active() && Object.values(b.entities).some(nearby)) {
      const state = this.load();
      const sk = this.skills(state);
      try {
        const receipt = await this.withLease(sk, "use", "water-drops", (lease) =>
          collectWaterDrops(
            {
              b: this.bot as any,
              z: sk.z,
              ...(this.supervisor ? { supervisor: this.supervisor } : {}),
              check: () => {
                if (!active()) throw Error("water drop recovery stopped");
                sk.check();
              },
              read: (point) => this.read(point),
              count: (item) => sk.count(item),
              go: async (goal, timeoutMs) => {
                if (!active()) throw Error("water drop recovery stopped");
                // HomesteadBot.walk avoids water for ordinary land routes.
                // Water pickup uses the base bounded path adapter so shallow
                // wading/swimming waypoints are actually reachable.
                await Skills.prototype.go.call(sk, goal as any, timeoutMs);
              },
              ...(typeof sk.place === "function"
                ? {
                    place: async (point: Vec3, name: string) => {
                      if (!active()) throw Error("water drop recovery stopped");
                      await sk.place!(point, name);
                    },
                  }
                : {}),
              ...(typeof sk.canChange === "function"
                ? { canChange: sk.canChange }
                : {}),
            },
            center,
            {
              radius,
              allowed,
              canPlace: (point) =>
                allowed(point) &&
                this.ready() &&
                !this.halted &&
                safe(),
              pickupWaitMs: 2400,
              maxAttempts: 3,
              check: () => {
                if (!active()) throw Error("water drop recovery stopped");
              },
              lease: lease ? { check: () => lease.check(), signal: lease.signal } : undefined,
            },
          ),
        );
        waterAccounting = receipt.accounting;
        console.log(
          "WATER_DROPS",
          JSON.stringify({
            strategy: receipt.strategy,
            collected: receipt.collectedCount,
            gained: receipt.gained,
            accounting: receipt.accounting,
            reason: receipt.reason,
            outcomes: receipt.outcomes.map((entry) => ({
              item: entry.item,
              collected: entry.collected,
              partial: entry.partial,
              reason: entry.reason,
              strategy: entry.strategy,
              attempts: entry.attempts,
            })),
            waterEntries: receipt.waterEntries,
            maxDepth: receipt.maxDepth,
            bridgeLeftover: receipt.bridgeLeftover.length,
          }),
        );
      } catch (error) {
        if (active())
          console.log("WATER_DROPS_FAILED", String(error).slice(0, 260));
        else throw error;
      }
    }
    const after = inventory(b);
    const gained = Object.entries(after).reduce((sum, [name, count]) =>
      sum + Math.max(0, count - (before[name] ?? 0)), 0);
    const remaining = Object.values(b.entities).filter(nearby).length;
    console.log(
      "GRAVE_DROPS",
      JSON.stringify({ gained, remaining, waterAccounting }),
    );
    return { gained, remaining };
  }

  private syncHomeAfterBed(home: Home) {
    try {
      const latest = this.load();
      if (latest.bed) home.bed = latest.bed;
      if (latest.pendingBed) home.pendingBed = latest.pendingBed;
      else delete home.pendingBed;
      if (latest.respawn) home.respawn = true;
    } catch {}
  }

  private async ensureBedAccess(home: Home, sk: Skills, target: Vec3) {
    if (home.job?.status !== "done") return;
    const b = this.bot;
    const marker = pos(home.site.marker);
    if (b.entity.position.distanceTo(marker) > 16) {
      try {
        await this.walk(sk, new goals.GoalNear(...xyz(marker), 4), 90000, 12000);
        console.log("BED_RETURN", xyz(b.entity.position), xyz(marker));
      } catch (error) {
        if (!this.ready() || this.halted) throw error;
        console.log("BED_RETURN_FAILED", String(error).slice(0, 140));
      }
    }
    const plan = home.job?.plan;
    const base = home.site?.base;
    if (!plan || !base) return;
    const [bx, by, bz] = base;
    const width = Number(plan.width);
    const length = Number(plan.length);
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(length)) return;
    const insideHouse = (p: Vec3) =>
      p.x >= bx && p.x < bx + width &&
      p.z >= bz && p.z < bz + length &&
      p.y >= by && p.y < by + 5;
    if (insideHouse(b.entity.position)) return;
    const doorPos = pos(base).offset(Math.floor(width / 2), 1, 0);
    const doorName = (plan.wood ?? home.site.wood) + "_door";
    const door = b.blockAt(doorPos);
    if (!door || door.name !== doorName) return;
    if (String(door.getProperties?.().open) === "true") return;
    const outside = doorPos.offset(0, -1, -1);
    if (b.entity.position.distanceTo(outside) > 1.6) {
      try {
        await sk.go(
          new goals.GoalNear(outside.x + 0.5, outside.y, outside.z + 0.5, 0.8),
          60000,
          8000,
        );
      } catch (error) {
        if (!this.ready() || this.halted) throw error;
        console.log("BED_DOOR_WALK_FAILED", String(error).slice(0, 140));
      }
    }
    const current = b.blockAt(doorPos);
    if (!current || current.name !== doorName) return;
    if (String(current.getProperties?.().open) === "true") return;
    try {
      await sk.approach(doorPos, 3);
      await this.withLease(sk, "use", "bed-door", (lease) =>
        runWithControlLease(
          this.bot,
          lease,
          () => b.activateBlock(current),
          { cleanup: "use" },
        ),
      );
      await delay(350);
      console.log(
        "BED_DOOR_OPEN",
        xyz(doorPos),
        String(b.blockAt(doorPos)?.getProperties?.().open),
      );
    } catch (error) {
      if (!this.ready() || this.halted) throw error;
      console.log("BED_DOOR_OPEN_FAILED", String(error).slice(0, 140));
    }
    void target;
  }

  async bed() {
    this.halted = false;
    const h = this.load(),
      sk = this.skills(h),
      b = this.bot;
    if (!h.claimed) throw Error("claim is not confirmed");
    const [x, y, z] = h.site.base;
    const target = pos(h.bed ?? [x + 2, y + 1, z + 4]);
    const around = [
      target,
      target.offset(0, 0, 1),
      target.offset(0, 0, -1),
      target.offset(1, 0, 0),
      target.offset(-1, 0, 0),
    ];
    if (around.some((p) => !inside(sk.z.build, p)))
      throw Error("bed outside the plot");
    if (!h.bed) {
      const pair = (name:string) => {
        const pieces=around.map(p=>b.blockAt(p)).filter(block=>block?.name===name);
        if(pieces.length!==2 || !pieces.some(block=>block!.position.equals(target))) return false;
        const props=pieces.map(block=>block!.getProperties());
        return new Set(props.map(p=>p.part)).size===2 && props[0].facing===props[1].facing;
      };
      if (!h.pendingBed) {
        const bedItem = b.inventory.items().find(i => i.name.endsWith("_bed"));
        if (!bedItem) {
          if (around.some(p=>!air(this.read(p)))) throw Error("bed needs two clear blocks");
          const wool: Record<string, number> = {};
          for (const item of b.inventory.items())
            if (item.name.endsWith("_wool"))
              wool[item.name] = (wool[item.name] ?? 0) + item.count;
          const color = chooseBedColor(wool);
          if (!color) {
            const dyePlan = planBedDye(wool, inventory(b));
            if (dyePlan) {
              console.log("BED_DYE_PLAN", JSON.stringify(dyePlan));
              try {
                for (let step = 0; step < dyePlan.conversions; step++) {
                  if (sk.count(dyePlan.dye) <= 0) {
                    await sk.craft(dyePlan.dye);
                    if (sk.count(dyePlan.dye) <= 0)
                      throw Error("dye craft unconfirmed");
                  }
                  const source = b.inventory
                    .items()
                    .filter(
                      (item) =>
                        item?.name?.endsWith("_wool") &&
                        item.name !== dyePlan.targetWool &&
                        (item.count ?? 0) > 0,
                    )
                    .sort(
                      (a, c) =>
                        (c.count ?? 0) - (a.count ?? 0) ||
                        a.name.localeCompare(c.name),
                    )[0]?.name;
                  if (!source || !sk.dyeWool)
                    throw Error("no source wool for dye");
                  const before = sk.count(dyePlan.targetWool);
                  await sk.dyeWool(dyePlan.dye, source, dyePlan.targetWool);
                  if (sk.count(dyePlan.targetWool) <= before)
                    throw Error("dyed wool unconfirmed");
                }
                const after: Record<string, number> = {};
                for (const item of b.inventory.items())
                  if (item.name.endsWith("_wool"))
                    after[item.name] = (after[item.name] ?? 0) + item.count;
                if (chooseBedColor(after)) return;
                throw Error("dyed wool reserve incomplete");
              } catch (error) {
                console.log("BED_DYE_FAILED", String(error).slice(0, 140));
              }
            }
            console.log("BED_WOOL_NEEDED", JSON.stringify(wool));
            try {
              await sk.gatherWool();
            } catch (error) {
              throw new Error(
                "Bed wool source: " +
                  (error instanceof Error ? error.message : String(error)),
              );
            }
            return;
          }
          const bedName = color + "_bed";
          console.log("BED_CRAFT", bedName, JSON.stringify(wool));
          try {
            await sk.craft(bedName);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (/wool|sheep|Bed wool/i.test(message))
              throw new Error("Bed wool source: " + message);
            throw error;
          }
          return;
        }
        await this.ensureBedAccess(h, sk, target);
        if (around.some(p=>!air(this.read(p)))) throw Error("bed needs two clear blocks");
        h.pendingBed={at:xyz(target),name:bedItem.name,before:sk.count(bedItem.name)};
        this.save(h);
      } else {
        await this.ensureBedAccess(h, sk, target);
      }
      const pending=h.pendingBed;
      if (pending.at.join()!==xyz(target).join()) throw Error("Bed placement site changed");
      if (around.every(p=>air(this.read(p))) && sk.count(pending.name)===pending.before) {
        await sk.place(target,pending.name);
      }
      for(let i=0;i<20 && !pair(pending.name);i++) { sk.check(); await delay(150); }
      if (!pair(pending.name) || sk.count(pending.name)>=pending.before) throw Error("Bed placement needs reconciliation");
      h.bed=xyz(target);
      delete h.pendingBed;
      this.save(h);
      console.log("BED_PLACED",h.bed);
    } else {
      await this.ensureBedAccess(h, sk, target);
    }
    await sk.approach(target, 3);
    const bed = b.blockAt(target);
    if (!bed?.name.endsWith("_bed")) throw Error("saved bed missing");
    let message = "";
    const observed: { origin: string; text: string }[] = [];
    const listener = (text: string, origin: string) => {
      if (serverNotice(text, origin) && observed.length < 6)
        observed.push({ origin, text: text.slice(0, 180) });
      if (
        serverNotice(text, origin) &&
        /теперь это твой дом|точка возрождения|точка появления|respawn point set|(?:дом|кровать).{0,35}(?:установлен|сохранен|привязан)/i.test(
          text,
        )
      )
        message = text;
    };
    b.on("messagestr", listener);
    try {
      await this.withLease(sk, "use", "bed", async (lease) => {
        await runWithControlLease(
          this.bot,
          lease,
          () => b.activateBlock(bed),
          { cleanup: "use" },
        );
        await runWithControlLease(this.bot, lease, () => delay(750));
        const menu = b.currentWindow;
        if (
          this.server.bedMenu && menu?.inventoryStart === 9 &&
          menu.slots[1]?.name === "white_bed" &&
          menu.slots[3]?.name === "oak_door" &&
          menu.slots[5]?.name === "compass" &&
          menu.slots[7]?.name === "barrier"
        ) {
          sk.check();
          await runWithControlLease(
            this.bot,
            lease,
            () => b.clickWindow(3, 0, 0),
            { cleanup: "window" },
          );
        }
        await runWithControlLease(this.bot, lease, () => delay(1200));
        if (message) {
          h.respawn = true;
          this.save(h);
          console.log("RESPAWN_CONFIRMED", message);
        } else {
          console.log(
            "BED_INTERACTED",
            h.bed,
            JSON.stringify({ feedback: observed }),
          );
        }
      });
    } finally {
      b.off("messagestr", listener);
    }
  }

  workStatus() {
    if (!existsSync(stateFile)) return;
    const { farmPass, mineTrip, pantryRetryAt, blockedMineAreas } = this.load();
    const now = Date.now();
    return {
      pantryRetryAt: pantryRetryAt && pantryRetryAt > now ? pantryRetryAt : undefined,
      blockedMineAreas: blockedMineAreas?.filter(({ retryAt }) => retryAt > now).length,
      farm: farmPass && {
        phase: farmPass.phase,
        pendingPlots: farmPass.pending.length,
        harvested: farmPass.harvested,
        replanted: farmPass.replanted,
        baked: farmPass.baked,
      },
      mine: mineTrip && {
        item: mineTrip.item,
        target: mineTrip.target,
        best: mineTrip.best,
        startedAt: mineTrip.startedAt,
        lastYieldAt: mineTrip.lastYieldAt,
      },
    };
  }

  status() {
    const h = this.load(),
      blocks = house(h.site.base, h.job.plan!, h.timber);
    const pending = diff(blocks, this.read);
    console.log(
      "HOME_STATUS",
      JSON.stringify({
        tasks: h.tasks?.slice(-10),
        site: h.site,
        claimed: h.claimed,
        bed: h.bed,
        respawn: h.respawn,
        rebuilt: !!h.rebuilt,
        progress: h.job.progress,
        complete:
          blocks.length -
          pending.todo.length -
          pending.conflict.length -
          pending.unknown.length,
        expected: blocks.length,
        unknown: pending.unknown.length,
        conflicts: pending.conflict.length,
      }),
    );
  }
}
