import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { HomesteadBot, chooseBedColor, planBedDye } from "../src/homestead.ts";
import { Skills } from "../src/skills.ts";
import type { Zone } from "../src/world.ts";

const zone: Zone = {
  build: [-8, 60, -8, 8, 80, 8],
  mine: [-24, 60, -24, 24, 80, 24],
  travel: [-24, 60, -24, 24, 80, 24],
  home: [0, 64, 0],
  dimension: "overworld",
};

test("bed colour chooses a matching wool reserve and prefers white on ties", () => {
  assert.equal(chooseBedColor({ white_wool: 3 }), "white");
  assert.equal(chooseBedColor({ gray_wool: 4, white_wool: 3 }), "gray");
  assert.equal(chooseBedColor({ red_wool: 2, white_wool: 2 }), undefined);
});

test("gatherWool accepts a naturally coloured sheep drop and verifies the delta", async () => {
  const counts: Record<string, number> = {};
  const add = (name: string, count = 1) => {
    counts[name] = (counts[name] ?? 0) + count;
  };
  const sheep: Record<string, any> = {
    id: 1,
    name: "sheep",
    isValid: true,
    position: new Vec3(2, 64, 0),
  };
  const entities: Record<number, Record<string, any>> = { 1: sheep };
  const bot: Record<string, any> = {
    entity: { position: new Vec3(0, 64, 0) },
    health: 20,
    food: 20,
    time: { timeOfDay: 6000 },
    inventory: {
      items: () =>
        Object.entries(counts)
          .filter(([, count]) => count > 0)
          .map(([name, count]) => ({ name, count })),
      slots: [],
      emptySlotCount: () => 20,
    },
    entities,
    nearestEntity: (match: (entity: any) => boolean) =>
      Object.values(entities).sort(
        (a, b) =>
          a.position.distanceTo(bot.entity.position) -
          b.position.distanceTo(bot.entity.position),
      ).find(match),
    attack: (target: Record<string, any>) => {
      target.isValid = false;
      entities[2] = {
        id: 2,
        name: "item",
        isValid: true,
        position: target.position.clone(),
        getDroppedItem: () => ({ name: "gray_wool", count: 1 }),
      };
    },
    equip: async () => {},
    lookAt: async () => {},
  };
  const skill = Object.create(Skills.prototype) as Skills;
  Object.assign(skill, {
    b: bot as unknown as Bot,
    z: zone,
    guard: () => true,
    read: () => "air",
    count: (name: string) => counts[name] ?? 0,
    threat: () => false,
    check: () => {},
    skipped: new Map<string, number>(),
    radius: 12,
    wood: "oak",
    go: async () => {
      const drop = entities[2];
      if (drop?.isValid) {
        drop.isValid = false;
        add("gray_wool", 1);
        delete entities[2];
      }
    },
  });
  await skill.gatherWool();
  assert.equal(counts.gray_wool, 1, "actual coloured wool delta is required");
  assert.equal(counts.white_wool ?? 0, 0);
});

function bedHome(initial: Record<string, any> & { silentAck?: boolean }) {
  const bot = new EventEmitter() as EventEmitter & Record<string, any>;
  const blocks = new Map<string, any>();
  const counts: Record<string, number> = { ...(initial.inventory ?? {}) };
  const craftCalls: string[] = [];
  const dyeCalls: Array<[string, string, string]> = [];
  const gatherCalls: number[] = [];
  const placeCalls: string[] = [];
  let saveCount = 0;
  const state: Record<string, any> = {
    site: { base: [0, 64, 0], marker: [0, 64, 0], wood: "oak", score: 0 },
    dimension: "overworld",
    timber: true,
    claimed: true,
    respawn: false,
    job: {
      id: 1,
      goal: "Starter cabin",
      status: "done",
      progress: "143/143 blocks",
      failures: 0,
      base: [0, 64, 0],
      plan: {
        action: "build",
        item: "none",
        count: 1,
        wood: "oak",
        width: 5,
        length: 7,
        roof: "stepped",
        site: 0,
        radius: 28,
        reason: "Starter cabin",
        proposal: "",
        message: "",
      },
    },
    ...initial.home,
  };
  if (initial.blocks) for (const [key, value] of initial.blocks) blocks.set(key, value);
  const inventory = () =>
    Object.entries(counts)
      .filter(([, count]) => count > 0)
      .map(([name, count]) => ({ name, count }));
  const key = (p: Vec3) => p.floored().toArray().join(",");
  const skills: Record<string, any> = {
    z: zone,
    read: (p: Vec3) => blocks.get(key(p))?.name ?? "air",
    count: (name: string) => counts[name] ?? 0,
    check: () => {},
    craft: async (name: string) => {
      craftCalls.push(name);
      if (name === "brown_dye") {
        counts.cocoa_beans = (counts.cocoa_beans ?? 0) - 1;
        counts[name] = (counts[name] ?? 0) + 1;
        return;
      }
      counts[`${name.replace(/_bed$/, "")}_wool`] -= 3;
      counts.oak_planks = (counts.oak_planks ?? 0) - 3;
      counts[name] = (counts[name] ?? 0) + 1;
    },
    dyeWool: async (dye: string, source: string, target: string) => {
      dyeCalls.push([dye, source, target]);
      if ((counts[dye] ?? 0) < 1) throw Error("missing dye " + dye);
      if ((counts[source] ?? 0) < 1) throw Error("missing source wool");
      counts[dye] -= 1;
      counts[source] -= 1;
      counts[target] = (counts[target] ?? 0) + 1;
    },
    gatherWool: async () => {
      gatherCalls.push(Date.now());
      counts.gray_wool = (counts.gray_wool ?? 0) + 1;
    },
    place: async (target: Vec3, name: string) => {
      placeCalls.push(name);
      counts[name] -= 1;
      const props = { part: "foot", facing: "south" };
      blocks.set(key(target), {
        name,
        position: target.floored(),
        getProperties: () => props,
      });
      const head = target.offset(0, 0, 1);
      blocks.set(key(head), {
        name,
        position: head.floored(),
        getProperties: () => ({ part: "head", facing: "south" }),
      });
    },
    approach: async () => {},
  };
  Object.assign(bot, {
    entity: { position: initial.botPosition ?? new Vec3(1, 64, 2) },
    health: 20,
    food: 20,
    inventory: { items: inventory },
    blockAt: (p: Vec3) => {
      const block = blocks.get(key(p));
      if (!block)
        return { name: "air", position: p.floored(), getProperties: () => ({}) };
      if (!block._wrapped) {
        block.props = block.getProperties ? { ...block.getProperties() } : {};
        block.getProperties = () => ({
          ...block.props,
          ...(block.open ? { open: true } : {}),
        });
        block._wrapped = true;
      }
      return block;
    },
    activateBlock: async (block: any) => {
      if (block?.name?.endsWith("_door")) {
        block.open = true;
        return;
      }
      if (!initial.silentAck)
        bot.emit("messagestr", "Respawn point set", "system");
      else bot.emit("messagestr", "You can only sleep at night", "system");
    },
  });
  const home = new HomesteadBot(bot as unknown as Bot, () => true, undefined, zone);
  home.load = () => state as never;
  home.save = (next: any) => {
    saveCount++;
    Object.assign(state, next);
  };
  home.skills = () => skills as never;
  return { home, state, bot, counts, craftCalls, dyeCalls, gatherCalls, placeCalls, saves: () => saveCount };
}

test("bed uses actual matching wool and crafts a coloured bed instead of demanding white wool", async () => {
  const env = bedHome({ inventory: { gray_wool: 1, oak_planks: 6 } });
  await env.home.bed();
  await env.home.bed();
  assert.equal(env.gatherCalls.length, 2);
  await env.home.bed();
  assert.deepEqual(env.craftCalls, ["gray_bed"]);
  assert.equal(env.state.respawn, false, "crafting alone never sets respawn");
  await env.home.bed();
  assert.deepEqual(env.placeCalls, ["gray_bed"]);
  assert.deepEqual(env.state.bed, [2, 65, 4]);
  assert.equal(env.state.respawn, true);
  assert.ok(env.state.respawn);
});

test("bed journal reconciles a pair already placed after interruption without placing twice", async () => {
  const target = [2, 65, 4];
  const blocks: [string, any][] = [
    [
      "2,65,4",
      {
        name: "red_bed",
        position: new Vec3(2, 65, 4),
        getProperties: () => ({ part: "foot", facing: "south" }),
      },
    ],
    [
      "2,65,5",
      {
        name: "red_bed",
        position: new Vec3(2, 65, 5),
        getProperties: () => ({ part: "head", facing: "south" }),
      },
    ],
  ];
  const env = bedHome({
    home: {
      pendingBed: { at: target, name: "red_bed", before: 1 },
      respawn: false,
    },
    blocks,
    inventory: {},
  });
  await env.home.bed();
  assert.deepEqual(env.placeCalls, [], "no second physical placement");
  assert.deepEqual(env.state.bed, target);
  assert.equal(env.state.pendingBed, undefined);
  assert.equal(env.state.respawn, true);
});

test("a successful bed pair without a server acknowledgment keeps respawn false", async () => {
  const env = bedHome({
    silentAck: true,
    inventory: { white_wool: 3, oak_planks: 3 },
  });
  await env.home.bed();
  await env.home.bed();
  assert.deepEqual(env.placeCalls, ["white_bed"]);
  assert.deepEqual(env.state.bed, [2, 65, 4]);
  assert.equal(env.state.respawn, false);
});

test("a completed sealed cabin opens the verified starter door before placing and binding inside", async () => {
  const doorProps = { half: "lower", facing: "north", open: false };
  const door = {
    name: "oak_door",
    position: new Vec3(2, 65, 0),
    open: false,
    getProperties: () => doorProps,
  };
  const env = bedHome({
    botPosition: new Vec3(2.5, 64, -1.5),
    blocks: [["2,65,0", door]],
    inventory: { white_wool: 3, oak_planks: 3 },
  });
  await env.home.bed(); // crafts the bed
  await env.home.bed(); // opens the closed door, places and binds
  assert.equal(door.open, true, "starter door was opened through a valid stand");
  assert.deepEqual(env.state.bed, [2, 65, 4]);
  assert.equal(env.state.respawn, true);
});

test("mixed natural wool is dyed with gathered cocoa beans before seeking another sheep", () => {
  assert.deepEqual(
    planBedDye(
      { white_wool: 2, brown_wool: 2 },
      { cocoa_beans: 10, brown_dye: 0 },
    ),
    {
      color: "brown",
      targetWool: "brown_wool",
      dye: "brown_dye",
      conversions: 1,
      dyeToCraft: 1,
      source: "cocoa_beans",
    },
  );
  assert.equal(
    planBedDye({ white_wool: 2, brown_wool: 1 }, { cocoa_beans: 0 }),
    undefined,
    "one white + one brown cannot both be dyed without two dyes",
  );
  assert.deepEqual(
    planBedDye({ white_wool: 1, brown_wool: 1, black_wool: 1 }, { ink_sac: 2 }),
    {
      color: "black",
      targetWool: "black_wool",
      dye: "black_dye",
      conversions: 2,
      dyeToCraft: 2,
      source: "ink_sac",
    },
  );
});

test("bed dyes a mixed wool reserve with harvested cocoa beans before seeking sheep", async () => {
  const env = bedHome({
    inventory: {
      white_wool: 2,
      brown_wool: 2,
      cocoa_beans: 10,
      oak_planks: 6,
    },
  });
  await env.home.bed();
  assert.deepEqual(env.craftCalls, ["brown_dye"]);
  assert.deepEqual(env.dyeCalls, [["brown_dye", "white_wool", "brown_wool"]]);
  assert.equal(env.counts.brown_wool, 3);
  assert.equal(env.counts.white_wool, 1);
  assert.equal(env.counts.cocoa_beans, 9);
  assert.equal(env.gatherCalls.length, 0);
  await env.home.bed();
  assert.equal(env.craftCalls.at(-1), "brown_bed");
  await env.home.bed();
  assert.deepEqual(env.placeCalls, ["brown_bed"]);
  assert.deepEqual(env.state.bed, [2, 65, 4]);
});

test("mixed wool with no matching sheep can all be dyed to a gathered dye color", () => {
  assert.deepEqual(
    planBedDye({ white_wool: 2, gray_wool: 1 }, { cocoa_beans: 10 }),
    {
      color: "brown",
      targetWool: "brown_wool",
      dye: "brown_dye",
      conversions: 3,
      dyeToCraft: 3,
      source: "cocoa_beans",
    },
  );
});

function woolRequestFixture(dropName: string) {
  const counts: Record<string, number> = {};
  const add = (name: string, count = 1) => {
    counts[name] = (counts[name] ?? 0) + count;
  };
  const sheep: Record<string, any> = {
    id: 1,
    name: "sheep",
    isValid: true,
    position: new Vec3(2, 64, 0),
  };
  const entities: Record<number, Record<string, any>> = { 1: sheep };
  const bot: Record<string, any> = {
    entity: { position: new Vec3(0, 64, 0) },
    health: 20,
    food: 20,
    time: { timeOfDay: 6000 },
    inventory: {
      items: () =>
        Object.entries(counts)
          .filter(([, count]) => count > 0)
          .map(([name, count]) => ({ name, count })),
      slots: [],
      emptySlotCount: () => 20,
    },
    entities,
    nearestEntity: (match: (entity: any) => boolean) =>
      Object.values(entities).sort(
        (a, b) =>
          a.position.distanceTo(bot.entity.position) -
          b.position.distanceTo(bot.entity.position),
      ).find(match),
    attack: (target: Record<string, any>) => {
      target.isValid = false;
      entities[2] = {
        id: 2,
        name: "item",
        isValid: true,
        position: target.position.clone(),
        getDroppedItem: () => ({ name: dropName, count: 1 }),
      };
    },
    equip: async () => {},
    lookAt: async () => {},
  };
  const skill = Object.create(Skills.prototype) as Skills;
  Object.assign(skill, {
    b: bot as unknown as Bot,
    z: zone,
    guard: () => true,
    read: () => "air",
    count: (name: string) => counts[name] ?? 0,
    threat: () => false,
    check: () => {},
    skipped: new Map<string, number>(),
    radius: 12,
    wood: "oak",
    go: async () => {
      const drop = entities[2];
      if (drop?.isValid) {
        drop.isValid = false;
        add(dropName, 1);
        delete entities[2];
      }
    },
  });
  return { counts, skill };
}

test("explicit white_wool request rejects colored wool while bed gathering still accepts it", async () => {
  const gray = woolRequestFixture("gray_wool");
  await assert.rejects(
    () => gray.skill.collect("white_wool"),
    /No white wool collected/,
  );
  assert.equal(gray.counts.white_wool ?? 0, 0);
  assert.equal(gray.counts.gray_wool, 1);
  const bedGray = woolRequestFixture("gray_wool");
  await bedGray.skill.gatherWool();
  assert.equal(bedGray.counts.gray_wool, 1);
  const white = woolRequestFixture("white_wool");
  await white.skill.collect("white_wool");
  assert.equal(white.counts.white_wool, 1);
});
