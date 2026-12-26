import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vec3 } from "vec3";
import type { Bot } from "mineflayer";
import { offlineWorld } from "./offline-world.ts";
import { Skills } from "../src/skills.ts";
import {
  HomesteadBot,
  connectedLogs,
  fellingOrder,
  logRoom,
} from "../src/homestead.ts";

type Stack = {
  name: string;
  count: number;
  type: number;
  stackSize: number;
  maxDurability?: number;
  durabilityUsed?: number;
};

const zone = {
  build: [-8, 55, -8, 20, 85, 20],
  mine: [-8, 55, -8, 20, 85, 20],
  travel: [-8, 55, -8, 20, 85, 20],
  home: [0, 64, 0] as [number, number, number],
  dimension: "overworld",
};

function collectSkills(options: {
  block?: { at: Vec3; name: string };
  floor?: string;
  inventory?: Stack[];
  empty?: number;
  digDrop?: boolean;
  bestTool?: Stack | null;
  entities?: any[];
}) {
  const { data, w, set } = offlineWorld();
  const p = options.block?.at ?? new Vec3(2, 64, 2);
  const stacks = options.inventory ?? [];
  const equipped: string[] = [];
  const dug: string[] = [];
  const crafted: string[] = [];
  const goals: unknown[] = [];
  const entities = options.entities ?? [];
  const itemType = (name: string) =>
    data.itemsByName[name]?.id ?? 0;
  const add = (name: string, count = 1) => {
    const stack = stacks.find(
      (i) => i.name === name && i.count < i.stackSize,
    );
    if (stack) stack.count += count;
    else
      stacks.push({
        name,
        count,
        type: itemType(name),
        stackSize: 64,
      });
  };
  if (options.block) set(options.block.at, options.block.name);
  for (const dx of [-1, 0, 1])
    for (const dz of [-1, 0, 1])
      for (const dy of [-1, 1]) {
        const q = p.offset(dx, dy, dz);
        if (!q.equals(p)) set(q, "air");
      }
  if (options.floor && options.floor !== "air")
    for (let dx = -1; dx <= 1; dx++)
      for (let dz = -1; dz <= 1; dz++)
        set(p.offset(dx, -1, dz), options.floor);
  const bot = {
    entity: { position: p.offset(2, 0, 0) },
    game: { dimension: "overworld" },
    inventory: {
      items: () => stacks,
      emptySlotCount: () => options.empty ?? 20,
    },
    registry: data,
    world: w,
    blockAt: (q: Vec3) => w.getBlock(q),
    canDigBlock: () => true,
    pathfinder: {
      bestHarvestTool: () => options.bestTool ?? null,
    },
    equip: async (item: Stack) => {
      equipped.push(item.name);
      (bot as any).heldItem = item;
    },
    dig: async (block: { position: Vec3; name: string }) => {
      dug.push(block.name);
      set(block.position, "air");
      if (options.digDrop !== false) add(block.name);
    },
    lookAt: async () => {},
    nearestEntity: (ok: (e: any) => boolean) => {
      for (const e of entities) if (ok(e)) return e;
      return null;
    },
    findBlocks: ({
      matching,
      maxDistance,
      useExtraInfo,
    }: {
      matching: number | number[];
      maxDistance: number;
      count?: number;
      useExtraInfo?: (block: any) => boolean;
    }) => {
      const ids = Array.isArray(matching) ? matching : [matching];
      const origin = bot.entity.position.floored();
      const out: Vec3[] = [];
      for (let x = origin.x - 8; x <= origin.x + 8; x++)
        for (let y = origin.y - 4; y <= origin.y + 6; y++)
          for (let z = origin.z - 8; z <= origin.z + 8; z++) {
            const at = new Vec3(x, y, z);
            const block = w.getBlock(at);
            if (!block || !ids.includes(block.type)) continue;
            if (at.distanceTo(origin) > maxDistance) continue;
            if (useExtraInfo && !useExtraInfo(block)) continue;
            out.push(at);
          }
      return out;
    },
  };
  const skills = Object.create(Skills.prototype) as Skills;
  Object.assign(skills, {
    b: bot as unknown as Bot,
    z: zone,
    guard: () => true,
    radius: 12,
    skipped: new Map<string, number>(),
    read: (q: Vec3) => w.getBlock(q)?.name,
    count: (name: string) =>
      stacks
        .filter((i) => i.name === name)
        .reduce((n, i) => n + i.count, 0),
    reachable: async () => true,
    go: async (goal: unknown) => {
      goals.push(goal);
    },
    craft: async (name: string) => {
      crafted.push(name);
    },
  });
  return { skills, bot, set, dug, crafted, equipped, goals, stacks };
}

const pick = (
  data: ReturnType<typeof offlineWorld>["data"],
  name: string,
  extra: Partial<Stack> = {},
): Stack => ({
  name,
  count: 1,
  type: data.itemsByName[name].id,
  stackSize: 1,
  ...extra,
});

test("collect crafts a replacement instead of trusting a nearly broken pick", async () => {
  const { data } = offlineWorld();
  const damaged = pick(data, "stone_pickaxe", {
    maxDurability: 131,
    durabilityUsed: 125,
  });
  const setup = collectSkills({
    block: { at: new Vec3(2, 64, 2), name: "iron_ore" },
    inventory: [damaged],
  });
  await setup.skills.collect("raw_iron");
  assert.deepEqual(setup.crafted, ["stone_pickaxe"]);
  assert.deepEqual(setup.dug, []);
});

test("collect does not equip a nearly broken axe when no durable tool exists", async () => {
  const { data } = offlineWorld();
  const damaged = pick(data, "wooden_axe", {
    maxDurability: 59,
    durabilityUsed: 55,
  });
  const setup = collectSkills({
    block: { at: new Vec3(2, 64, 2), name: "oak_log" },
    inventory: [damaged],
    floor: "stone",
    bestTool: damaged,
  });
  await setup.skills.collect("oak_log");
  assert.deepEqual(setup.equipped, []);
  assert.deepEqual(setup.dug, ["oak_log"]);
  assert.equal(setup.skills.count("oak_log"), 1);
});

test("collect refuses to path onto a hazardous drop stand", async () => {
  const p = new Vec3(2, 64, 2);
  const drop = {
    name: "item",
    id: 7,
    isValid: true,
    position: new Vec3(2.5, 61.5, 2.5),
    getDroppedItem: () => ({ name: "cobblestone" }),
  };
  const { data } = offlineWorld();
  const pickaxe = pick(data, "wooden_pickaxe", {
    maxDurability: 59,
    durabilityUsed: 0,
  });
  const setup = collectSkills({
    block: { at: p, name: "stone" },
    inventory: [pickaxe],
    floor: "stone",
    digDrop: false,
    entities: [drop],
  });
  for (let dx = -1; dx <= 1; dx++)
    for (let dz = -1; dz <= 1; dz++)
      setup.set(new Vec3(2 + dx, 60, 2 + dz), "lava");
  await assert.rejects(
    setup.skills.collect("cobblestone"),
    /drop not picked up/,
  );
  assert.equal(setup.goals.length, 1, "only the initial look goal may run");
  assert.equal(setup.skills.count("cobblestone"), 0);
});

test("collectMany loops until the requested amount or reports a partial haul", async () => {
  const s = Object.create(Skills.prototype) as Skills;
  let count = 0;
  Object.assign(s, {
    count: () => count,
    check: () => {},
    collect: async () => {
      count++;
    },
  });
  assert.equal(await s.collectMany("raw_iron", 3), 3);
  assert.equal(count, 3);

  count = 0;
  Object.assign(s, {
    collect: async () => {
      if (count < 2) count++;
    },
  });
  await assert.rejects(s.collectMany("raw_iron", 3), /collected 2\/3/);
});

test("connected tree logs cover 2x2 trunks, branches and adjacent logs but respect can()", () => {
  const logs = new Set<string>();
  const add = (x: number, y: number, z: number) =>
    logs.add(new Vec3(x, y, z).toString());
  for (let y = 0; y <= 2; y++)
    for (let x = 0; x <= 1; x++)
      for (let z = 0; z <= 1; z++) add(x, y, z);
  add(2, 2, 0); // lateral branch
  add(2, 3, 0); // diagonal continuation
  add(3, 2, 0); // adjacent tree log touching the branch
  add(2, 2, 1); // another adjacent trunk column
  const read = (p: Vec3) =>
    logs.has(p.toString())
      ? "oak_log"
      : p.y === -1
        ? "grass_block"
        : "air";
  const root = new Vec3(0, 0, 0);
  const all = connectedLogs(root, "oak_log", read, () => true);
  assert.equal(all.length, logs.size);
  assert.ok(all.some((p) => p.equals(new Vec3(3, 2, 0))));
  const ordered = fellingOrder(all, new Vec3(0, 0, 2));
  assert.equal(ordered[0].y, 3);
  assert.ok(
    ordered.every((p, i) => i === 0 || ordered[i - 1].y >= p.y),
  );
  assert.ok(fellingOrder(all, root).length === all.length);

  const partial = connectedLogs(
    root,
    "oak_log",
    read,
    (p) => p.x === 0,
  );
  assert.equal(partial.length, 6);
  assert.ok(partial.every((p) => p.x === 0));
  assert.deepEqual(
    connectedLogs(root, "oak_log", read, () => true, 5),
    [],
  );

  // A neighbouring log of another species is left alone.
  const mixed = (p: Vec3) =>
    p.equals(new Vec3(0, 3, 0)) ? "spruce_log" : read(p);
  assert.equal(connectedLogs(root, "oak_log", mixed, () => true).length, logs.size);
});

test("logRoom accounts for stack space and partial stacks", () => {
  const room = (items: Partial<Stack>[], empty: number) =>
    logRoom(
      {
        registry: { itemsByName: { oak_log: { stackSize: 64 } } },
        inventory: {
          items: () => items,
          emptySlotCount: () => empty,
        },
      } as unknown as Bot,
      "oak_log",
    );
  assert.equal(room([], 0), 0);
  assert.equal(room([{ name: "oak_log", count: 60, stackSize: 64 }], 0), 4);
  assert.equal(room([], 2), 128);
  assert.equal(
    room([{ name: "oak_log", count: 60, stackSize: 64 }], 1),
    68,
  );
});

function timberRig(options: {
  logs: Vec3[];
  lava?: Vec3[];
  empty?: number;
  initialLogs?: number;
  dropLoot?: string;
}) {
  const dir = mkdtempSync(join(tmpdir(), "craftmind-timber-"));
  writeFileSync(
    join(dir, "land.json"),
    JSON.stringify({
      protected: [],
      forest: [[-10, 55, -10, 30, 85, 30]],
      estate: [],
      quarry: [],
    }),
  );
  const previous = process.env.CRAFTMIND_STATE_DIR;
  process.env.CRAFTMIND_STATE_DIR = dir;
  const blocks = new Map<string, string>();
  const lava = new Set((options.lava ?? []).map((p) => p.toString()));
  for (const p of options.logs) blocks.set(p.toString(), "oak_log");
  for (const key of lava) blocks.set(key, "lava");
  const nameAt = (p: Vec3) =>
    blocks.get(p.toString()) ??
    (p.y === 63 ? "grass_block" : p.y < 63 ? "stone" : "air");
  const blockAt = (p: Vec3) => {
    const name = nameAt(p);
    return {
      name,
      position: p,
      boundingBox: name === "air" ? "empty" : "block",
      getProperties: () => ({ persistent: false }),
      canHarvest: () => true,
    };
  };
  let nextId = 1;
  const entities: any[] = [];
  const stacks: Stack[] = [];
  if (options.initialLogs)
    stacks.push({
      name: "oak_log",
      count: options.initialLogs,
      type: 1,
      stackSize: 64,
    });
  const add = (name: string, amount = 1) => {
    const stack = stacks.find(
      (i) => i.name === name && i.count < i.stackSize,
    );
    if (stack) stack.count += amount;
    else
      stacks.push({
        name,
        count: amount,
        type: 1,
        stackSize: 64,
      });
  };
  const count = (name: string) => {
    // Simulate vanilla pickup for entities near the player.
    for (const e of entities) {
      if (
        e.isValid &&
        e.name === "item" &&
        e.getDroppedItem()?.name === name &&
        e.position.distanceTo(bot.entity.position) <= 1.5
      ) {
        add(name);
        e.isValid = false;
      }
    }
    return stacks
      .filter((i) => i.name === name)
      .reduce((n, i) => n + i.count, 0);
  };
  const dug: Vec3[] = [];
  let lastLook = new Vec3(0, 64, 0);
  const ids = new Map<number, string>([
    [1, "oak_log"],
    [2, "oak_leaves"],
  ]);
  const bot = {
    entity: { position: new Vec3(0.5, 64, 3.5) },
    inventory: {
      items: () => stacks,
      emptySlotCount: () => options.empty ?? 20,
    },
    registry: {
      blocksByName: {
        oak_log: { id: 1 },
        oak_leaves: { id: 2 },
      },
      itemsByName: {
        oak_log: { stackSize: 64 },
        oak_planks: { stackSize: 64 },
      },
    },
    blockAt,
    findBlocks: ({
      point,
      matching,
      maxDistance,
      count: cap = 64,
      useExtraInfo,
    }: {
      point: Vec3;
      matching: number | number[];
      maxDistance: number;
      count?: number;
      useExtraInfo?: (block: any) => boolean;
    }) => {
      const wanted = Array.isArray(matching) ? matching : [matching];
      const out: Vec3[] = [];
      for (let x = -6; x <= 14; x++)
        for (let y = 58; y <= 80; y++)
          for (let z = -6; z <= 14; z++) {
            const at = new Vec3(x, y, z);
            const name = nameAt(at);
            const id = [...ids.entries()].find(([, n]) => n === name)?.[0];
            if (id == null || !wanted.includes(id)) continue;
            if (at.distanceTo(point) > maxDistance) continue;
            const block = blockAt(at);
            if (useExtraInfo && !useExtraInfo(block)) continue;
            out.push(at);
            if (out.length >= cap) return out;
          }
      return out;
    },
    canDigBlock: () => true,
    lookAt: async (target: Vec3) => {
      lastLook = target.floored();
    },
    blockAtCursor: () => blockAt(lastLook),
    equip: async () => {},
    dig: async (block: { position: Vec3; name: string }) => {
      dug.push(block.position);
      blocks.set(block.position.toString(), "air");
      entities.push({
        name: "item",
        id: nextId++,
        isValid: true,
        position: new Vec3(
          block.position.x + 0.5,
          64.1,
          block.position.z + 0.5,
        ),
        getDroppedItem: () => ({ name: options.dropLoot ?? "oak_log" }),
      });
    },
    pathfinder: { bestHarvestTool: () => null },
    nearestEntity: (ok: (e: any) => boolean) => {
      for (const e of entities) if (e.isValid && ok(e)) return e;
      return null;
    },
  };
  const skills = Object.create(Skills.prototype) as Skills;
  const skipped = new Map<string, number>();
  Object.assign(skills, {
    b: bot as unknown as Bot,
    z: zone,
    guard: () => true,
    skipped,
    read: (p: Vec3) => blockAt(p).name,
    count,
    check: () => {},
    reachable: async () => true,
    go: async (goal: any) => {
      bot.entity.position = new Vec3(
        (goal.x ?? 0) + 0.5,
        goal.y ?? 64,
        (goal.z ?? 0) + 0.5,
      );
      for (const e of entities) {
        if (
          e.isValid &&
          e.name === "item" &&
          e.getDroppedItem()?.name === "oak_log" &&
          e.position.distanceTo(bot.entity.position) <= 1.5
        ) {
          add("oak_log");
          e.isValid = false;
        }
      }
    },
  });
  const home = new HomesteadBot(bot as unknown as Bot, () => true);
  home.naturalTrunk = () => true;
  const h = {
    site: {
      base: [20, 64, 20],
      marker: [20, 64, 20],
      wood: "oak",
      score: 0,
    },
    timber: true,
    claimed: true,
    respawn: false,
    job: {
      id: 1,
      goal: "Starter cabin",
      status: "queued",
      failures: 0,
    },
  };
  const cleanup = () => {
    if (previous === undefined) delete process.env.CRAFTMIND_STATE_DIR;
    else process.env.CRAFTMIND_STATE_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  };
  return { home, skills, h, bot, dug, stacks, count, skipped, cleanup };
}

test("timber harvests a connected 2x2/branch cluster and checks inventory room", async () => {
  const logs: Vec3[] = [];
  for (let y = 64; y <= 65; y++)
    for (let x = 0; x <= 1; x++)
      for (let z = 0; z <= 1; z++)
        logs.push(new Vec3(x, y, z));
  logs.push(new Vec3(2, 65, 0));
  const rig = timberRig({ logs });
  try {
    await rig.home.timber(rig.skills, rig.h as any, "oak");
    assert.equal(rig.dug.length, logs.length);
    assert.equal(rig.count("oak_log"), logs.length);
    assert.equal(
      logs.filter((p) => rig.bot.blockAt(p).name !== "air").length,
      0,
    );
  } finally {
    rig.cleanup();
  }

  const full = timberRig({
    logs: [new Vec3(0, 64, 0)],
    empty: 0,
  });
  try {
    await assert.rejects(
      full.home.timber(full.skills, full.h as any, "oak"),
      /inventory full/,
    );
    assert.equal(full.dug.length, 0);
    assert.equal(full.skipped.size, 0);
  } finally {
    full.cleanup();
  }
});

test("timber skips an unreachable log drop but does not report partial success", async () => {
  const logs = [
    new Vec3(0, 64, 4),
    new Vec3(0, 65, 4),
    new Vec3(1, 65, 4),
    new Vec3(2, 65, 4),
  ];
  const lava: Vec3[] = [];
  for (let x = 1; x <= 3; x++)
    for (let z = 3; z <= 5; z++)
      lava.push(new Vec3(x, 63, z));
  const rig = timberRig({ logs, lava });
  try {
    await assert.rejects(
      rig.home.timber(rig.skills, rig.h as any, "oak"),
      /wood drop missed or incomplete/,
    );
    assert.equal(rig.dug.length, logs.length);
    assert.equal(rig.count("oak_log"), 3);
  } finally {
    rig.cleanup();
  }
});

test("naturalTrunk accepts a grown mixed-species canopy but not placed leaves", () => {
  const blocks = new Map<string, { name: string; persistent: string }>();
  const put = (x: number, y: number, z: number, name: string, persistent = "false") =>
    blocks.set([x, y, z].join(), { name, persistent });
  for (let y = 64; y <= 66; y++) put(0, y, 0, "jungle_log");
  put(0, 67, 0, "oak_leaves");
  put(1, 66, 0, "oak_leaves");
  put(-1, 66, 0, "oak_leaves");
  const bot = {
    blockAt: (p: Vec3) => {
      const entry = blocks.get(p.floored().toArray().join(","));
      if (!entry) return null;
      return {
        name: entry.name,
        position: p,
        getProperties: () => ({ persistent: entry.persistent }),
      };
    },
  } as unknown as Bot;
  const home = new HomesteadBot(bot, () => true);
  home.read = (p: Vec3) => blocks.get(p.floored().toArray().join(","))?.name;
  assert.equal(home.naturalTrunk(new Vec3(0, 64, 0), "jungle_log"), true);
  put(0, 67, 0, "oak_leaves", "true");
  assert.equal(home.naturalTrunk(new Vec3(0, 64, 0), "jungle_log"), false);
});
