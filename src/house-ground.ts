import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { air, inside, pos, type Box, type Point } from "./world.ts";
import { permitted, type Land } from "./land.ts";
import { checkBuilder, reachHouseBlock } from "./house-approach.ts";
import { APRON } from "./house-schedule.ts";
import {
  runControlAction,
  supervisorForBot,
  withControlLease,
  type Skills,
} from "./skills.ts";
import type { ControlSupervisor } from "./supervisor.ts";

type Read = (p: Vec3) => string | undefined;

/** Work that makes natural ground fit to build on: trees to fell, lowest log
 * first, leaves in the way, cells to dig, highest first, and holes to fill,
 * lowest first. */
export type Ground = { logs?: Point[]; leaves?: Point[]; cut: Point[]; fill: Point[] };
export const groundWork = (g: Ground) => g.cut.length + g.fill.length + (g.logs?.length ?? 0) + Math.ceil((g.leaves?.length ?? 0) / 4);

const footing = /^(grass_block|dirt|coarse_dirt|podzol|rooted_dirt|stone|andesite|diorite|granite|sandstone|(\w+_)?terracotta)$/;
export const weeds = /^(short_grass|tall_grass|fern|large_fern|dead_bush|dandelion|poppy|azure_bluet|oxeye_daisy|cornflower|allium|blue_orchid|lily_of_the_valley|\w+_tulip|sunflower|lilac|rose_bush|peony|wildflowers|pink_petals|leaf_litter|bush|firefly_bush|short_dry_grass|tall_dry_grass|brown_mushroom|red_mushroom|snow)$/;
/** Only plain earth and rock may be dug; ores and anything made stay. */
const earth = /^(grass_block|dirt|coarse_dirt|podzol|rooted_dirt|mycelium|moss_block|sand|red_sand|gravel)$/;
const stony = /^(stone|andesite|diorite|granite|sandstone|(\w+_)?terracotta)$/;
export const natural = { test: (name: string) => earth.test(name) || stony.test(name) };
const fluid = /^(water|lava|bubble_column|kelp\w*|\w*seagrass)$/;
const loose = /^(sand|red_sand|gravel)$/;
const log = /_log$/, leaf = /_leaves$/;
const sides = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]];
export const wet = (p: Vec3, read: Read) => sides.some(([x, y, z]) => fluid.test(read(p.offset(x, y, z)) ?? ""));

/** Leaves that grew. Those a player placed are marked and stay. */
export const grown = (bot: Bot, p: Vec3) => {
  const block = bot.blockAt(p, false);
  return !!block && leaf.test(block.name) && String(block.getProperties().persistent) !== "true";
};

const maxCut = 2, maxFill = 2;
/** The highest log that can be reached from the ground, above the floor. */
const maxTrunk = 5;
const maxLogs = 30;
/** More work than this is not worth it; another plot will do. */
export const maxWork = 150;

export type GroundOptions = {
  /** Free ground kept around the box. */
  apron?: number;
  limit?: number;
  /** Without a pickaxe only earth is dug. */
  rock?: boolean;
  use?: "estate" | "home";
  /** Without it no tree is touched. */
  grown?: (p: Vec3) => boolean;
};

/** Checks plots of one height. Columns are remembered, since neighbouring
 * plots share nearly all of them. */
export function groundSurvey(read: Read, land: Land, travel: Box, avoid: Box[], options: GroundOptions = {}) {
  const { apron = APRON, limit = maxWork, rock = true, use = "estate" } = options;
  const wild = options.grown ?? (() => false);
  type Column = { logs: Point[]; leaves: Point[]; cut: Point[]; fill: Point[] };
  const columns = new Map<string, Column | string>();
  const trees = new Map<string, Point[] | undefined>();
  /** All logs of a small tree growing here, or nothing if it may not be one. */
  const tree = (start: Vec3) => {
    const found = trees.get(String(start));
    if (found || trees.has(String(start))) return found;
    const name = read(start)!, seen = new Map([[String(start), start]]), queue = [start];
    let leafy = false;
    while (queue.length && seen.size <= 14) {
      const p = queue.pop()!;
      for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
        const q = p.offset(x, y, z);
        if (seen.has(String(q))) continue;
        if (read(q) === name) { seen.set(String(q), q); queue.push(q); }
        else if (leaf.test(read(q) ?? "") && wild(q)) leafy = true;
      }
    }
    const logs = [...seen.values()].sort((a, b) => a.y - b.y);
    const ok = seen.size <= 14 && leafy && earth.test(read(logs[0].offset(0, -1, 0)) ?? "") &&
      logs.every((p) => inside(travel, p) && permitted(land, p, "home") && !wet(p, read));
    const result = ok ? logs.map((p): Point => [p.x, p.y, p.z]) : undefined;
    for (const p of logs) trees.set(String(p), result);
    return result;
  };
  const column = (x: number, z: number, y0: number, y1: number, own: boolean): Column | string => {
    const out: Column = { logs: [], leaves: [], cut: [], fill: [] };
    const usable = (p: Vec3, change: boolean) => inside(travel, p) && permitted(land, p, "home") &&
      ((!own && !change) || permitted(land, p, use));
    const fell = (p: Vec3) => {
      const logs = tree(p);
      if (!logs || logs.at(-1)![1] > y0 + maxTrunk || logs[0][1] < y0 - maxFill) return false;
      out.logs.push(...logs);
      return true;
    };
    for (let d = 1; ; d++) {
      const p = new Vec3(x, y0 - d, z), name = read(p);
      if (!usable(p, false)) return "not permitted";
      if (name === undefined) return "unloaded";
      if (footing.test(name)) break;
      const trunk = log.test(name);
      if (d > maxFill || !(air(name) || weeds.test(name) || trunk)) return "uneven ground";
      if (!usable(p, true)) return "not permitted";
      if (wet(p, read)) return "water";
      if (trunk && !fell(p)) return "obstructed";
      out.fill.unshift([x, y0 - d, z]);
    }
    for (let y = own ? y1 : y0 + 2; y >= y0; y--) {
      const p = new Vec3(x, y, z), name = read(p);
      if (!usable(p, false)) return "not permitted";
      if (name === undefined) return "unloaded";
      if (air(name) || (y <= y0 + maxCut && weeds.test(name))) continue;
      if (leaf.test(name) && wild(p)) {
        out.leaves.push([x, y, z]);
        continue;
      }
      if (log.test(name)) {
        if (!usable(p, true) || !fell(p)) return "obstructed";
        continue;
      }
      if (y >= y0 + maxCut || !(earth.test(name) || (rock && stony.test(name)))) return "obstructed";
      if (!usable(p, true)) return "not permitted";
      if (wet(p, read)) return "water";
      out.cut.push([x, y, z]);
    }
    return out;
  };
  const at = (x: number, z: number, y0: number, y1: number, own: boolean) => {
    const key = [x, z, y0, y1, own].join();
    let found = columns.get(key);
    if (found === undefined) columns.set(key, found = column(x, z, y0, y1, own));
    return found;
  };
  return (box: Box): Ground | string => {
    const [x0, y0, z0, x1, y1, z1] = box;
    const wide: Box = [x0 - apron, y0, z0 - apron, x1 + apron, y1, z1 + apron];
    if (avoid.some((a) => [0, 1, 2].every((i) => wide[i] <= a[i + 3] && wide[i + 3] >= a[i]))) return "occupied";
    const logs = new Map<string, Point>(), leaves: Point[] = [], cut: Point[] = [], fill: Point[] = [];
    for (let x = wide[0]; x <= wide[3]; x++)
      for (let z = wide[2]; z <= wide[5]; z++) {
        const found = at(x, z, y0, y1, x >= x0 && x <= x1 && z >= z0 && z <= z1);
        if (typeof found === "string") return found;
        for (const p of found.logs) logs.set(p.join(), p);
        leaves.push(...found.leaves);
        cut.push(...found.cut);
        fill.push(...found.fill);
        if (logs.size > maxLogs) return "too many trees";
        if (cut.length + fill.length + logs.size + leaves.length / 4 > limit) return "too much earthwork";
      }
    // Loose ground beside the plot would slide in, and there must be a way in.
    let entrance = false;
    const beside = (x: number, z: number) => {
      const name = (dy: number) => read(new Vec3(x, y0 + dy, z)) ?? "";
      const clear = (dy: number) => air(name(dy)) || weeds.test(name(dy));
      for (const dy of [-1, 0, 1]) if (footing.test(name(dy - 1)) && clear(dy) && clear(dy + 1)) entrance = true;
      return cut.length > 0 && [0, 1].some((dy) => loose.test(name(dy)));
    };
    for (let x = wide[0]; x <= wide[3]; x++) if (beside(x, wide[2] - 1) || beside(x, wide[5] + 1)) return "loose ground";
    for (let z = wide[2]; z <= wide[5]; z++) if (beside(wide[0] - 1, z) || beside(wide[3] + 1, z)) return "loose ground";
    if (!entrance) return "no way in";
    return {
      ...(logs.size ? { logs: [...logs.values()].sort((a, b) => a[1] - b[1]) } : {}),
      ...(leaves.length ? { leaves: leaves.sort((a, b) => a[1] - b[1]) } : {}),
      cut: cut.sort((a, b) => b[1] - a[1]), fill: fill.sort((a, b) => a[1] - b[1]),
    };
  };
}

export type GroundJob = {
  bot: Bot;
  skills: Skills;
  /** Floor height of the plot. */
  floor: number;
  stand: (feet: Vec3) => boolean;
  halted: () => boolean;
  over: () => boolean;
  /** Filling to use now, or the item that is missing. */
  filling: () => string;
  place: (at: Point, item: string, stand: (feet: Vec3) => boolean) => Promise<void>;
  gather?: (stand: (feet: Vec3) => boolean) => Promise<void>;
  done?: () => void;
  /** Explicit supervisor override for standalone calls. */
  supervisor?: ControlSupervisor;
};
export type GroundResult = { status: "continue" | "waiting"; error?: string; item?: string; full?: boolean };

export const solid = (bot: Bot, p: Point) => bot.blockAt(pos(p))?.boundingBox === "block";
/** A dug block needs somewhere to go, or it stays behind as litter. */
export const room = (bot: Bot, item: string) => bot.inventory.emptySlotCount() > 0 ||
  bot.inventory.items().some((i) => i.name === item && i.count < i.stackSize);

/** Carry out a ground plan. The world itself shows what is still to do, so the
 * work can stop anywhere. Returns nothing once the plot is ready. */
export async function levelGround(ground: Ground, job: GroundJob): Promise<GroundResult | undefined> {
  const { bot, skills, halted, over, floor } = job;
  return await withControlLease(
    bot,
    job.supervisor ?? skills.supervisor ?? supervisorForBot(bot),
    async (lease) => {
      const check = () => {
        checkBuilder(skills, halted);
        lease?.check();
      };
      const rough = (p: Vec3) => job.stand(p) && p.y >= floor - 3 && p.y <= floor + 4;
      const near = (a: Point, b: Point) => pos(a).distanceTo(bot.entity.position) - pos(b).distanceTo(bot.entity.position);
      const tool = (kind: string) => bot.inventory.items().find((i) => i.name.endsWith(kind));
      const read = (q: Vec3) => bot.blockAt(q, false)?.name;
      const gather = async () => {
        if (!job.gather) return;
        await runControlAction(bot, () => job.gather!(rough), { cleanup: "control" });
      };
      const dig = async (at: Point, kind?: string) => {
        const p = pos(at), block = bot.blockAt(p)!;
        check();
        await runControlAction(
          bot,
          () => reachHouseBlock(skills, p, rough, halted, (feet) => !feet.floored().equals(p.offset(0, 1, 0)), true, true),
          { cleanup: "control" },
        );
        check();
        const held = kind && tool(kind);
        if (held)
          await runControlAction(bot, () => bot.equip(held, "hand"), {
            cleanup: "use",
          });
        await runControlAction(bot, () => bot.dig(block, true), {
          cleanup: "dig",
        });
        await runControlAction(bot, () => delay(100), { cleanup: "dig" });
        if (!air(read(p))) throw Error("digging unconfirmed at " + at);
        job.done?.();
      };
      let dug = 0;
      const pause = async () => { if (++dug % 12 === 0) await gather(); };

      // Nearest first, low logs before high ones. A log behind leaves or higher
      // logs comes within reach once those are gone, so go round again.
      const trunks = () => (ground.logs ?? []).filter((p) => {
        const name = read(pos(p));
        if (name === undefined) throw Error("plot not loaded");
        return log.test(name);
      }).sort((a, b) => a[1] - b[1] || near(a, b));
      let failure = "";
      for (let round = 0; ; round++) {
        let felled = 0;
        for (const at of trunks()) {
          if (over()) return { status: "continue" };
          if (!room(bot, read(pos(at)) ?? "")) return { status: "waiting", error: "inventory full", full: true };
          try {
            await dig(at, "_axe");
            felled++;
          } catch (error) {
            check();
            failure = at + " " + String(error).slice(0, 120);
            continue;
          }
          await pause();
        }
        // Leaves out of reach decay without their tree, or are cut from the roof later.
        for (const at of ground.leaves ?? []) {
          if (at[1] > floor + 5) continue;
          const p = pos(at), name = read(p);
          if (name === undefined) return { status: "waiting", error: "plot not loaded" };
          if (!grown(bot, p)) continue;
          if (over()) return { status: "continue" };
          try { await dig(at); felled++; } catch { check(); }
        }
        const remaining = (ground.leaves ?? []).find((at) => {
          if (at[1] > floor + 5) return false;
          const p = pos(at), name = read(p);
          return name === undefined || (leaf.test(name) && grown(bot, p));
        });
        if (remaining) {
          const name = read(pos(remaining));
          return { status: "waiting", error: name === undefined ?
            "plot not loaded" : "leaves remain at " + remaining.join(",") };
        }
        if (!trunks().length) break;
        if (!felled || round >= 4) return { status: "waiting", error: "tree out of reach " + failure };
      }
      for (;;) {
        const open = ground.cut.filter((p) => !air(read(pos(p))));
        if (!open.length) break;
        if (over()) return { status: "continue" };
        const top = Math.max(...open.map((q) => q[1])), at = open.filter((p) => p[1] === top).sort(near)[0], p = pos(at), name = read(p);
        if (name === undefined) throw Error("plot not loaded");
        // The plan was made from what grew there then; anything else is not ours to dig.
        if (!natural.test(name) && !weeds.test(name)) return { status: "waiting", error: "plot changed at " + at + ": " + name };
        if (wet(p, read)) return { status: "waiting", error: "water beside the plot at " + at };
        const rocky = stony.test(name);
        if (rocky && !tool("_pickaxe")) return { status: "waiting", error: "no pickaxe for the plot", item: "stone_pickaxe" };
        if (!room(bot, rocky ? "cobblestone" : "dirt")) return { status: "waiting", error: "inventory full", full: true };
        await dig(at, rocky ? "_pickaxe" : "_shovel");
        await pause();
      }
      if (dug) await gather();
      for (;;) {
        const at = ground.fill.filter((p) => !solid(bot, p)).sort((a, b) => a[1] - b[1] || near(a, b))[0];
        if (!at) return;
        if (over()) return { status: "continue" };
        const name = read(pos(at));
        if (name === undefined) throw Error("plot not loaded");
        if (weeds.test(name)) await dig(at);
        const item = job.filling();
        if (!skills.count(item)) return { status: "waiting", error: "no filling", item };
        check();
        await runControlAction(
          bot,
          () => job.place(at, item, rough),
          { cleanup: "use" },
        );
        job.done?.();
      }
    },
    { category: "dig", label: "level-ground" },
  );
}
