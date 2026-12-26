import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";
import {
  SkillRegistry,
  verifySkillReceipt,
  type SkillDefinitionInput,
  type SkillParams,
} from "../src/skill-library.ts";
import { executeSkill } from "../src/skill-executor.ts";
import {
  HOMESTEAD_SKILL_CAPABILITIES,
  createHomesteadSkillAdapter,
  observeHomesteadSkillState,
  runHomesteadSkill,
  type HomesteadHomeLike,
  type HomesteadHomeStateLike,
  type HomesteadSkillsLike,
} from "../src/skill-adapter.ts";

function key(point: Vec3): string {
  return `${Math.floor(point.x)},${Math.floor(point.y)},${Math.floor(point.z)}`;
}

interface FakeBot {
  entity: { position: Vec3 };
  game: { dimension: string };
  health: number;
  food: number;
  time: { timeOfDay: number };
  inventory: { items: () => Array<{ name: string; count: number }> };
  registry: { blocksByName: Record<string, { id: number }> };
  entities: Record<string, unknown>;
  blockAt: (point: Vec3) => { name: string; boundingBox: string };
  findBlocks: (query: Record<string, unknown>) => Vec3[];
}

type Fixture = {
  bot: FakeBot;
  home: HomesteadHomeLike;
  skills: HomesteadSkillsLike;
  homeState: HomesteadHomeStateLike;
  counts: Record<string, number>;
  blocks: Map<string, string>;
  calls: {
    craft: string[];
    smelt: Array<{ output: string; input?: string }>;
    collect: string[];
    collectMany: Array<{ item: string; count: number }>;
    place: Array<{ position: Vec3; name: string }>;
    walkGoals: unknown[];
    reachable: number;
    check: number;
    collectDrops: Array<{ center: Vec3; radius?: number }>;
    runSeconds: number[];
    timber: string[];
    adapterClose: number;
  };
  add: (item: string, count?: number) => void;
  take: (item: string, count?: number) => void;
  setBlock: (point: Vec3, name: string) => void;
  read: (point: Vec3) => string;
  dropPickup?: { item: string; count: number };
};

function makeFixture(
  options: {
    inventory?: Record<string, number>;
    blocks?: Record<string, string>;
    workbench?: Vec3 | null;
    furnaceSite?: Vec3 | null;
    homeState?: HomesteadHomeStateLike;
    onRun?: (
      seconds: number,
      state: HomesteadHomeStateLike,
      fixture: Fixture,
    ) => void | Promise<void>;
    dropPickup?: { item: string; count: number };
  } = {},
): Fixture {
  const counts: Record<string, number> = { ...(options.inventory ?? {}) };
  const blocks = new Map<string, string>(
    Object.entries(options.blocks ?? {}),
  );
  const calls = {
    craft: [] as string[],
    smelt: [] as Array<{ output: string; input?: string }>,
    collect: [] as string[],
    collectMany: [] as Array<{ item: string; count: number }>,
    place: [] as Array<{ position: Vec3; name: string }>,
    walkGoals: [] as unknown[],
    reachable: 0,
    check: 0,
    collectDrops: [] as Array<{ center: Vec3; radius?: number }>,
    runSeconds: [] as number[],
    timber: [] as string[],
    adapterClose: 0,
  };
  const botPosition = new Vec3(0, 64, 0);
  const bot = {
    entity: { position: botPosition },
    game: { dimension: "overworld" },
    health: 20,
    food: 20,
    time: { timeOfDay: 6000 },
    inventory: {
      items: () =>
        Object.entries(counts)
          .filter(([, count]) => count > 0)
          .map(([name, count]) => ({ name, count })),
    },
    registry: {
      blocksByName: {
        oak_log: { id: 17 },
        crafting_table: { id: 58 },
        furnace: { id: 61 },
        stone: { id: 1 },
        grass_block: { id: 2 },
      },
    },
    entities: {} as Record<string, unknown>,
    blockAt: (point: Vec3) => {
      const name = blocks.get(key(point)) ?? "air";
      return {
        name,
        boundingBox: name === "air" || name === "cave_air" ? "empty" : "block",
      };
    },
    findBlocks: (query: Record<string, unknown>) => {
      const matching = Array.isArray(query.matching)
        ? (query.matching as number[])
        : [];
      const found: Vec3[] = [];
      for (const [blockKey, name] of blocks) {
        const positionId =
          name === "oak_log"
            ? 17
            : name === "crafting_table"
              ? 58
              : name === "furnace"
                ? 61
                : undefined;
        if (positionId === undefined || !matching.includes(positionId)) continue;
        const [x, y, z] = blockKey.split(",").map(Number);
        found.push(new Vec3(x, y!, z));
      }
      return found.slice(0, 32);
    },
  };

  const add = (item: string, count = 1) => {
    counts[item] = (counts[item] ?? 0) + count;
  };
  const take = (item: string, count = 1) => {
    const have = counts[item] ?? 0;
    if (have < count) throw new Error(`missing ${item} (${have}/${count})`);
    counts[item] = have - count;
  };
  const setBlock = (point: Vec3, name: string) => {
    blocks.set(key(point), name);
  };
  const read = (point: Vec3): string => blocks.get(key(point)) ?? "air";

  const fixture = {
    bot,
    counts,
    blocks,
    calls,
    add,
    take,
    setBlock,
    read,
    dropPickup: options.dropPickup,
  } as unknown as Fixture;

  const workbench =
    options.workbench === undefined ? new Vec3(3, 64, 3) : options.workbench;
  const furnaceSite =
    options.furnaceSite === undefined ? new Vec3(2, 64, 2) : options.furnaceSite;

  const skills: HomesteadSkillsLike = {
    b: bot,
    z: {
      build: [-20, 50, -20, 40, 85, 40],
      mine: [-20, 50, -20, 40, 85, 40],
      travel: [-30, 40, -30, 50, 100, 50],
      home: [0, 64, 0],
      dimension: "overworld",
    },
    wood: "oak",
    ...(workbench ? { workbench } : {}),
    ...(furnaceSite ? { furnaceSite } : {}),
    skipped: new Map<string, number>(),
    read,
    count: (item: string) => counts[item] ?? 0,
    check: () => {
      calls.check++;
    },
    async go(goal: unknown, timeoutMs?: number) {
      calls.walkGoals.push({ goal, timeoutMs });
      const target = goal as { x?: unknown; y?: unknown; z?: unknown };
      if (
        typeof target.x === "number" &&
        typeof target.y === "number" &&
        typeof target.z === "number"
      )
        bot.entity.position = new Vec3(target.x, target.y, target.z);
    },
    async reachable() {
      calls.reachable++;
      return true;
    },
    async collect(item: string) {
      calls.collect.push(item);
      add(item, 1);
      for (const [blockKey, name] of [...blocks])
        if (name === item) blocks.delete(blockKey);
    },
    async collectMany(item: string, count: number) {
      calls.collectMany.push({ item, count });
      add(item, count);
      return count;
    },
    async craft(name: string) {
      calls.craft.push(name);
      switch (name) {
        case "oak_planks":
          take("oak_log", 1);
          add("oak_planks", 4);
          break;
        case "stick":
          take("oak_planks", 2);
          add("stick", 4);
          break;
        case "crafting_table":
          take("oak_planks", 4);
          add("crafting_table", 1);
          break;
        case "bread":
          take("wheat", 3);
          add("bread", 1);
          break;
        default:
          throw new Error(`no recipe for ${name}`);
      }
    },
    async smelt(output: string, input?: string) {
      calls.smelt.push({ output, input });
      take(input ?? "raw_iron", 1);
      if ((counts.coal ?? 0) > 0) take("coal", 1);
      add(output, 1);
    },
    async place(point: Vec3, name: string, expected = name) {
      calls.place.push({ position: point.clone(), name });
      take(name, 1);
      setBlock(point, expected);
      bot.entity.position = point.clone().offset(1, 0, 0);
    },
  };

  const defaultHomeState: HomesteadHomeStateLike = options.homeState ?? {
    site: {
      base: [0, 64, 0],
      marker: [0, 64, 0],
      wood: "oak",
    },
    job: {
      plan: { width: 5, length: 7, wood: "oak", roof: "stepped" },
      status: "running",
      progress: "0/0",
    },
    claimed: true,
    respawn: false,
    timber: false,
  };

  const home: HomesteadHomeLike = {
    bot,
    ready: () => true,
    halted: false,
    read,
    load: () => defaultHomeState,
    async walk(sk, goal, timeoutMs) {
      calls.walkGoals.push({ goal, timeoutMs, via: "home.walk" });
      if (typeof sk.go === "function") await sk.go(goal, timeoutMs);
    },
    async collectDropsNear(center, radius) {
      calls.collectDrops.push({ center: center.clone(), radius });
      const pickup = fixture.dropPickup;
      if (pickup && pickup.count > 0) {
        add(pickup.item, pickup.count);
        pickup.count = 0;
        return { gained: 1, remaining: 0 };
      }
      return { gained: 0, remaining: 0 };
    },
    async run(seconds) {
      calls.runSeconds.push(seconds);
      if (options.onRun) await options.onRun(seconds, defaultHomeState, fixture);
    },
  };

  fixture.home = home;
  fixture.skills = skills;
  fixture.homeState = defaultHomeState;
  return fixture;
}

function singleStepSkill(
  overrides: Partial<SkillDefinitionInput> & {
    capability?: string;
    params?: SkillParams;
    receipt?: string;
  } = {},
): SkillDefinitionInput {
  const { capability = "craft", params, receipt = "inventory_delta", ...rest } =
    overrides;
  return {
    id: "test_custom_skill",
    version: 1,
    title: "Test custom skill",
    description: "A deterministic custom adapter test skill.",
    goal: "test adapter skill",
    tags: ["test"],
    preconditions: [],
    steps: [
      {
        capability,
        ...(params ? { params } : {}),
        verify: "observed result",
        receipt,
      },
    ],
    effects: [],
    verification: "Receipt and observed delta verified.",
    dependsOn: [],
    ...rest,
  };
}

type FakeStationKind = "stonecutter" | "smithing_table" | "brewing_stand";

type FakeStationStack = {
  name: string;
  count: number;
  stackSize: number;
  metadata: number;
  components?: { type: string; data: Record<string, unknown> }[];
  nbt?: unknown;
  slot?: number;
};

type FakeStonecutterRecipe = {
  input: string;
  output: string;
  count: number;
  propertyIndex?: number;
};

type FakeSmithingConfig = {
  template: string;
  base: string;
  addition: string;
  output: string;
  wrongOutput?: string;
};

type FakeBrewConfig = {
  delayMs?: number;
  output?: string;
  wrongOutput?: string;
};

const FAKE_STATION_POS = new Vec3(3, 64, 3);
const POTION_ITEM_NAMES = new Set([
  "potion",
  "splash_potion",
  "lingering_potion",
]);

function fakeStationStack(
  name: string,
  count = 1,
  extra: Partial<FakeStationStack> = {},
): FakeStationStack {
  return {
    name,
    count,
    stackSize: extra.stackSize ?? (POTION_ITEM_NAMES.has(name) ? 1 : 64),
    metadata: extra.metadata ?? 0,
    ...(extra.components
      ? { components: structuredClone(extra.components) }
      : {}),
  };
}

function cloneStationStack(
  item: FakeStationStack | null | undefined,
): FakeStationStack | null {
  if (!item) return null;
  return {
    ...item,
    ...(item.components
      ? { components: structuredClone(item.components) }
      : {}),
  };
}

function sameStationStack(a: FakeStationStack, b: FakeStationStack): boolean {
  return (
    a.name === b.name &&
    a.metadata === b.metadata &&
    JSON.stringify(a.components ?? []) === JSON.stringify(b.components ?? []) &&
    JSON.stringify(a.nbt ?? null) === JSON.stringify(b.nbt ?? null)
  );
}

function makeStationEnv(options: {
  station: FakeStationKind;
  items: FakeStationStack[];
  stationPosition?: Vec3;
  blockPresent?: boolean;
  stonecutterRecipes?: Record<number, FakeStonecutterRecipe>;
  smithing?: FakeSmithingConfig;
  brew?: FakeBrewConfig;
}) {
  const stationPosition = options.stationPosition ?? FAKE_STATION_POS;
  const blockName = options.station;
  const blockPresent = options.blockPresent !== false;
  const windowType =
    options.station === "stonecutter"
      ? "minecraft:stonecutter"
      : options.station === "smithing_table"
        ? "minecraft:smithing"
        : "minecraft:brewing_stand";
  const backing: Array<FakeStationStack | null> = new Array(36).fill(null);
  const addBacking = (item: FakeStationStack) => {
    let left = item.count;
    let guard = 0;
    while (left > 0 && guard++ < 64) {
      let target = backing.find(
        (slot) =>
          slot &&
          sameStationStack(slot, item) &&
          slot.count < slot.stackSize,
      );
      if (!target) {
        const empty = backing.findIndex((slot) => !slot);
        if (empty < 0) throw new Error("station fake inventory full");
        target = { ...cloneStationStack(item)!, count: 0 };
        backing[empty] = target;
      }
      const room = target.stackSize - target.count;
      const amount = Math.min(left, room);
      target.count += amount;
      left -= amount;
    }
  };
  for (const item of options.items) addBacking(item);
  const backingCount = (name: string) =>
    backing
      .filter((item) => item?.name === name)
      .reduce((sum, item) => sum + (item?.count ?? 0), 0);
  const backingCounts = (): Record<string, number> => {
    const counts: Record<string, number> = {};
    for (const item of backing)
      if (item) counts[item.name] = (counts[item.name] ?? 0) + item.count;
    return counts;
  };

  const bot: any = new EventEmitter();
  bot._client = new EventEmitter();
  bot.entity = { position: new Vec3(0, 64, 0) };
  bot.currentWindow = null;
  bot.game = { dimension: "overworld" };
  bot.inventory = {
    slots: backing,
    selectedItem: null,
    items: () =>
      backing
        .map((item, index) =>
          item ? { ...cloneStationStack(item)!, slot: index + 9 } : null,
        )
        .filter(Boolean),
    emptySlotCount: () => backing.filter((slot) => !slot).length,
  };
  bot.blockAt = (point: Vec3) =>
    point.equals(stationPosition) && blockPresent
      ? { name: blockName, boundingBox: "block" }
      : { name: "air", boundingBox: "empty" };

  const env = {
    bot,
    home: null as unknown as HomesteadHomeLike,
    skills: null as unknown as HomesteadSkillsLike,
    stationPosition,
    backing,
    backingCount,
    backingCounts,
    writes: [] as Array<{ name: string; params: Record<string, unknown> }>,
    clicks: [] as Array<{ slot: number; button: number; mode: number }>,
    closeCalls: 0,
    activateCalls: 0,
    approachCalls: 0,
    checkCalls: 0,
    window: null as any,
    brewTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    brewBottleCount: 0,
    brewStarted: 0,
    blockName,
  };
  const skills: HomesteadSkillsLike = {
    b: bot,
    check: () => {
      env.checkCalls++;
    },
    approach: async () => {
      env.approachCalls++;
    },
    read: (point: Vec3) =>
      point.equals(stationPosition) && blockPresent ? blockName : "air",
    count: (item: string) => backingCount(item),
  };
  const home: HomesteadHomeLike = { bot, ready: () => true, halted: false };

  const layoutFor = (type: string) =>
    type === "minecraft:stonecutter"
      ? { slots: 38, start: 2, end: 38, craft: 1 }
      : type === "minecraft:smithing"
        ? { slots: 40, start: 4, end: 40, craft: 3 }
        : { slots: 41, start: 5, end: 41, craft: -1 };
  const createWindow = (type: string) => {
    const layout = layoutFor(type);
    const window: any = {
      id: 7,
      type,
      slots: new Array(layout.slots).fill(null),
      selectedItem: null,
      inventoryStart: layout.start,
      inventoryEnd: layout.end,
      hotbarStart: layout.end - 9,
      craftingResultSlot: layout.craft,
      syncBacking: true,
    };
    for (let i = 0; i < 36; i++)
      window.slots[layout.start + i] = cloneStationStack(backing[i]);
    return window;
  };
  const emitProgress = (windowId: number, property: number, value: number) => {
    bot._client.emit("craft_progress_bar", { windowId, property, value });
  };
  const maybeUpdateSmithing = (window: any) => {
    const config = options.smithing;
    if (!config || window.type !== "minecraft:smithing") return;
    const matches =
      window.slots[0]?.name === config.template &&
      window.slots[1]?.name === config.base &&
      window.slots[2]?.name === config.addition;
    if (matches) {
      if (!window.slots[3])
        window.slots[3] = fakeStationStack(
          config.wrongOutput ?? config.output,
          1,
          { stackSize: 1 },
        );
    } else if (window.slots[3] && window.slots[3].name !== config.output) {
      window.slots[3] = null;
    }
  };
  const completeBrew = (window: any) => {
    if (bot.currentWindow !== window) return;
    const config = options.brew ?? {};
    if (window.slots[3]) {
      window.slots[3].count--;
      if (window.slots[3].count <= 0) window.slots[3] = null;
    }
    if (window.slots[4]) {
      window.slots[4].count--;
      if (window.slots[4].count <= 0) window.slots[4] = null;
    }
    for (let i = 0; i < env.brewBottleCount; i++) {
      const current = window.slots[i];
      if (!current) continue;
      if (config.wrongOutput) current.name = config.wrongOutput;
      else if (config.output) current.name = config.output;
    }
    emitProgress(window.id, 0, 0);
    emitProgress(window.id, 1, 18);
  };
  const maybeStartBrew = (window: any) => {
    if (window.type !== "minecraft:brewing_stand") return;
    if (env.brewTimer || env.brewStarted > 0) return;
    let count = 0;
    while (count < 3 && window.slots[count]) count++;
    if (count === 0) return;
    for (let i = 0; i < count; i++) if (!window.slots[i]) return;
    if (!window.slots[3] || !window.slots[4]) return;
    env.brewBottleCount = count;
    env.brewStarted++;
    emitProgress(window.id, 0, 400);
    emitProgress(window.id, 1, 20);
    const config = options.brew ?? {};
    env.brewTimer = setTimeout(() => {
      env.brewTimer = undefined;
      completeBrew(window);
    }, config.delayMs ?? 5);
  };
  const clickSlot = (window: any, slot: number, button: number, mode: number) => {
    const item = window.slots[slot] ?? null;
    const cursor = window.selectedItem ?? null;
    if (button === 0) {
      if (!cursor && item) {
        window.slots[slot] = null;
        window.selectedItem = item;
      } else if (cursor && !item) {
        window.slots[slot] = cursor;
        window.selectedItem = null;
      } else if (cursor && item) {
        if (sameStationStack(item, cursor)) {
          const moved = Math.min(
            item.stackSize - item.count,
            cursor.count,
          );
          item.count += moved;
          cursor.count -= moved;
          if (cursor.count <= 0) window.selectedItem = null;
        } else {
          window.slots[slot] = cursor;
          window.selectedItem = item;
        }
      }
    } else if (button === 1 && cursor) {
      if (!item) {
        window.slots[slot] = { ...cloneStationStack(cursor)!, count: 1 };
        cursor.count--;
        if (cursor.count <= 0) window.selectedItem = null;
      } else if (
        sameStationStack(item, cursor) &&
        item.count < item.stackSize
      ) {
        item.count++;
        cursor.count--;
        if (cursor.count <= 0) window.selectedItem = null;
      } else {
        window.slots[slot] = cursor;
        window.selectedItem = item;
      }
    }
    env.clicks.push({ slot, button, mode });
  };
  bot.activateBlock = () => {
    env.activateCalls++;
    const window = createWindow(windowType);
    env.window = window;
    bot.currentWindow = window;
    maybeUpdateSmithing(window);
  };
  bot.clickWindow = (slot: number, button: number, mode: number) => {
    const window = bot.currentWindow;
    if (!window) throw new Error("no current window");
    const beforeItem = window.slots[slot] ?? null;
    const beforeCursor = window.selectedItem ?? null;
    clickSlot(window, slot, button, mode);
    if (window.type === "minecraft:smithing") {
      if (slot === 3 && button === 0 && mode === 0 && beforeItem && !beforeCursor) {
        for (let i = 0; i < 3; i++) {
          const stack = window.slots[i];
          if (!stack) continue;
          stack.count--;
          if (stack.count <= 0) window.slots[i] = null;
        }
      }
      maybeUpdateSmithing(window);
    } else if (window.type === "minecraft:stonecutter") {
      if (slot === 1 && button === 0 && mode === 0 && beforeItem && !beforeCursor) {
        const input = window.slots[0];
        if (input) {
          input.count--;
          if (input.count <= 0) window.slots[0] = null;
        }
        window.slots[1] = null;
      }
    } else if (window.type === "minecraft:brewing_stand") {
      maybeStartBrew(window);
    }
  };
  bot.closeWindow = (window: any) => {
    if (bot.currentWindow !== window)
      throw new Error("fake attempted to close a non-current window");
    env.closeCalls++;
    if (env.brewTimer) {
      clearTimeout(env.brewTimer);
      env.brewTimer = undefined;
    }
    for (let i = 0; i < 36; i++)
      backing[i] = cloneStationStack(
        window.slots[window.inventoryStart + i],
      );
    bot.currentWindow = null;
  };
  bot._client.write = (name: string, params: Record<string, unknown>) => {
    env.writes.push({ name, params });
    if (
      name === "enchant_item" &&
      options.stonecutterRecipes &&
      bot.currentWindow?.type === "minecraft:stonecutter"
    ) {
      const window = bot.currentWindow;
      const index = Number(params.enchantment);
      const recipe = options.stonecutterRecipes[index];
      if (recipe && window.slots[0]?.name === recipe.input) {
        window.slots[1] = fakeStationStack(recipe.output, recipe.count);
        emitProgress(
          window.id,
          0,
          recipe.propertyIndex === undefined
            ? index
            : recipe.propertyIndex,
        );
      }
    }
  };
  env.home = home;
  env.skills = skills;
  return env;
}

test("adapter resolves supported handlers, rejects unsupported capabilities and closes idempotently", async () => {
  const fixture = makeFixture();
  let closeCalls = 0;
  const adapter = createHomesteadSkillAdapter({
    home: fixture.home,
    skills: fixture.skills,
    id: "fixture-adapter",
    onClose: async () => {
      closeCalls++;
    },
  });
  assert.equal(adapter.id, "fixture-adapter");
  assert.equal(adapter.closed, false);
  for (const capability of HOMESTEAD_SKILL_CAPABILITIES) {
    assert.equal(
      typeof adapter.resolve(capability),
      "function",
      `expected handler for ${capability}`,
    );
  }
  assert.equal(adapter.resolve("craft"), adapter.resolve("craft"));
  for (const unsupported of [
    "enchanting",
    "alchemy",
    "open_container",
    "withdraw",
    "eval",
  ])
    assert.equal(adapter.resolve(unsupported), undefined);

  const capturedCraft = adapter.resolve("craft")!;
  assert.equal(capturedCraft, adapter.resolve("craft"));

  await adapter.close();
  await adapter.close();
  assert.equal(closeCalls, 1);
  assert.equal(adapter.closed, true);
  assert.equal(adapter.resolve("craft"), undefined);

  fixture.add("oak_log", 1);
  const registry = new SkillRegistry({
    capabilities: { craft: "Craft an item" },
    skills: [
      singleStepSkill({
        id: "closed_adapter_skill",
        params: { recipe: "oak_planks" },
      }),
    ],
    builtins: false,
  });
  const outcome = await executeSkill(
    registry,
    "closed_adapter_skill",
    { inventory: { oak_log: 1 } },
    { craft: capturedCraft },
  );
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error?.code, "step_failed");
  assert.match(outcome.error?.message ?? "", /closed/i);
  assert.equal(outcome.receipt.ok, false);
  assert.deepEqual(fixture.calls.craft, []);
  assert.equal(fixture.counts.oak_planks ?? 0, 0);
});

test("runHomesteadSkill executes built-in craft_planks with observed inventory deltas and cleanup", async () => {
  const fixture = makeFixture({ inventory: { oak_log: 1 } });
  let closed = 0;
  const outcome = await runHomesteadSkill({
    home: fixture.home,
    skills: fixture.skills,
    skillId: "craft_planks",
    adapterOptions: {
      onClose() {
        closed++;
      },
    },
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.skillId, "craft_planks");
  assert.equal(outcome.version, 1);
  assert.equal(outcome.receipt.ok, true);
  assert.deepEqual(
    verifySkillReceipt(new SkillRegistry().describe("craft_planks"), outcome.receipt),
    { ok: true, issues: [] },
  );
  assert.deepEqual(outcome.steps.map((step) => [step.capability, step.ok, step.verified]), [
    ["craft", true, "inventory_delta"],
  ]);
  assert.deepEqual(outcome.steps[0]?.evidence, {
    operation: "craft",
    recipe: "oak_planks",
    station: "inventory",
    input: "oak_log",
    gained: 4,
    changed: ["oak_log:-1", "oak_planks:+4"],
  });
  assert.equal(outcome.state.inventory?.oak_log, 0);
  assert.equal(outcome.state.inventory?.oak_planks, 4);
  assert.deepEqual(fixture.calls.craft, ["oak_planks"]);
  assert.equal(closed, 1);
  assert.equal(fixture.counts.oak_log, 0);
  assert.equal(fixture.counts.oak_planks, 4);
});

test("runHomesteadSkill executes built-in make_bread and collect_wood with real observation", async () => {
  const bread = makeFixture({ inventory: { wheat: 3 } });
  bread.setBlock(new Vec3(3, 64, 3), "crafting_table");
  const breadOutcome = await runHomesteadSkill({
    home: bread.home,
    skills: bread.skills,
    skillId: "make_bread",
  });
  assert.equal(breadOutcome.ok, true);
  assert.equal(breadOutcome.steps[0]?.verified, "inventory_delta");
  assert.equal(breadOutcome.state.inventory?.wheat, 0);
  assert.equal(breadOutcome.state.inventory?.bread, 1);
  assert.deepEqual(bread.calls.craft, ["bread"]);

  const wood = makeFixture({ inventory: {} });
  wood.setBlock(new Vec3(2, 64, 2), "oak_log");
  const woodOutcome = await runHomesteadSkill({
    home: wood.home,
    skills: wood.skills,
    skillId: "collect_wood",
  });
  assert.equal(woodOutcome.ok, true);
  assert.deepEqual(
    woodOutcome.steps.map((step) => [step.capability, step.ok, step.verified]),
    [
      ["walk", true, "position_verified"],
      ["dig", true, "block_removed"],
      ["pickup", true, "inventory_delta"],
    ],
  );
  assert.equal(woodOutcome.state.inventory?.oak_log, 1);
  assert.deepEqual(wood.calls.collect, ["oak_log"]);
  assert.ok(wood.calls.walkGoals.length >= 1);
  assert.equal(wood.calls.collectDrops.length, 1);
  assert.equal(woodOutcome.steps[2]?.evidence?.already_collected, true);
  assert.equal(woodOutcome.steps[2]?.evidence?.net_gain, 1);
});

test("built-in place_crafting_table, smelt_batch and recover_drops run through verified handlers", async () => {
  const place = makeFixture({ inventory: { oak_planks: 4 } });
  const placeOutcome = await runHomesteadSkill({
    home: place.home,
    skills: place.skills,
    skillId: "place_crafting_table",
  });
  assert.equal(placeOutcome.ok, true);
  assert.deepEqual(
    placeOutcome.steps.map((step) => [step.capability, step.verified]),
    [
      ["craft", "inventory_delta"],
      ["place", "block_placed"],
      ["inspect", "block_verified"],
    ],
  );
  assert.equal(place.read(new Vec3(3, 64, 3)), "crafting_table");
  assert.equal(placeOutcome.state.inventory?.oak_planks, 0);
  assert.equal(placeOutcome.state.inventory?.crafting_table, 0);

  const smelt = makeFixture({ inventory: { raw_iron: 1, coal: 1 } });
  smelt.setBlock(new Vec3(2, 64, 2), "furnace");
  const smeltOutcome = await runHomesteadSkill({
    home: smelt.home,
    skills: smelt.skills,
    skillId: "smelt_batch",
  });
  assert.equal(smeltOutcome.ok, true);
  assert.deepEqual(
    smeltOutcome.steps.map((step) => [step.capability, step.verified]),
    [
      ["walk", "position_verified"],
      ["open_station", "station_open"],
      ["smelt", "furnace_output"],
      ["pickup", "inventory_delta"],
    ],
  );
  assert.equal(smeltOutcome.state.inventory?.raw_iron, 0);
  assert.equal(smeltOutcome.state.inventory?.iron_ingot, 1);
  assert.equal(smeltOutcome.steps[3]?.evidence?.already_collected, true);

  const recover = makeFixture({
    inventory: {},
    dropPickup: { item: "apple", count: 1 },
  });
  recover.bot.entities["1"] = {
    id: 1,
    name: "item",
    isValid: true,
    position: new Vec3(1, 64, 0),
    itemName: "apple",
  };
  const recoverOutcome = await runHomesteadSkill({
    home: recover.home,
    skills: recover.skills,
    skillId: "recover_drops",
  });
  assert.equal(recoverOutcome.ok, true);
  assert.deepEqual(
    recoverOutcome.steps.map((step) => [step.capability, step.verified]),
    [
      ["survey", "drops_surveyed"],
      ["walk", "position_verified"],
      ["pickup", "inventory_delta"],
      ["inspect", "inventory_reconciled"],
    ],
  );
  assert.equal(recoverOutcome.state.inventory?.apple, 1);
  assert.equal(recover.calls.collectDrops.length, 1);
});

test("built-in build_starter_step verifies blueprint cell placement through observed blocks", async () => {
  const fixture = makeFixture({
    inventory: { cobblestone: 2 },
    homeState: {
      site: {
        base: [10, 64, 10],
        marker: [10, 64, 10],
        wood: "oak",
      },
      job: {
        plan: { width: 5, length: 7, wood: "oak", roof: "stepped" },
        status: "running",
        progress: "0/143",
      },
      claimed: true,
      timber: false,
    },
  });
  fixture.setBlock(new Vec3(10, 63, 10), "stone");
  const outcome = await runHomesteadSkill({
    home: fixture.home,
    skills: fixture.skills,
    skillId: "build_starter_step",
  });
  assert.equal(outcome.ok, true);
  assert.deepEqual(
    outcome.steps.map((step) => [step.capability, step.verified]),
    [
      ["walk", "position_verified"],
      ["inspect", "site_verified"],
      ["place", "block_placed"],
      ["inspect", "block_verified"],
    ],
  );
  assert.equal(fixture.read(new Vec3(10, 64, 10)), "cobblestone");
  assert.equal(outcome.state.inventory?.cobblestone, 1);
  assert.deepEqual(fixture.calls.place, [
    { position: new Vec3(10, 64, 10), name: "cobblestone" },
  ]);
});

test("unsupported capabilities and stations fail typed without invoking handlers", async () => {
  const fixture = makeFixture({ inventory: { oak_log: 1 } });
  const missingRegistry = new SkillRegistry({
    capabilities: { enchanting: "Enchant an item at an enchanting table" },
    skills: [
      singleStepSkill({
        id: "enchant_item",
        capability: "enchanting",
        params: { item: "diamond_pickaxe", level: 30 },
        receipt: "enchantment_applied",
      }),
    ],
    builtins: false,
  });
  const missing = await runHomesteadSkill({
    home: fixture.home,
    skills: fixture.skills,
    registry: missingRegistry,
    skillId: "enchant_item",
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.error?.code, "missing_capability");
  assert.equal(missing.error?.capability, "enchanting");
  assert.equal(missing.error?.stepIndex, 0);
  assert.equal(missing.steps.length, 0);
  assert.equal(missing.receipt.ok, false);
  assert.deepEqual(fixture.calls.craft, []);

  const stationRegistry = new SkillRegistry({
    capabilities: { craft: "Craft an item" },
    skills: [
      singleStepSkill({
        id: "stonecutter_craft",
        params: { recipe: "stone_bricks", station: "stonecutter" },
      }),
    ],
    builtins: false,
  });
  const station = await runHomesteadSkill({
    home: fixture.home,
    skills: fixture.skills,
    registry: stationRegistry,
    skillId: "stonecutter_craft",
  });
  assert.equal(station.ok, false);
  assert.equal(station.error?.code, "step_failed");
  assert.match(station.error?.message ?? "", /unsupported crafting station/i);
  assert.equal(station.receipt.ok, false);
  assert.deepEqual(fixture.calls.craft, []);
  assert.equal(fixture.counts.oak_planks ?? 0, 0);
});

test("handler exceptions and silent no-ops fail without fake success", async () => {
  const throwing = makeFixture({ inventory: { oak_log: 1 } });
  throwing.skills.craft = async (name) => {
    throwing.calls.craft.push(name);
    throw new Error("no recipe for oak_planks");
  };
  const throwOutcome = await runHomesteadSkill({
    home: throwing.home,
    skills: throwing.skills,
    skillId: "craft_planks",
  });
  assert.equal(throwOutcome.ok, false);
  assert.equal(throwOutcome.error?.code, "step_failed");
  assert.match(throwOutcome.error?.message ?? "", /no recipe for oak_planks/);
  assert.equal(throwOutcome.steps.length, 1);
  assert.equal(throwOutcome.steps[0]?.ok, false);
  assert.equal(throwOutcome.receipt.ok, false);
  assert.equal(throwOutcome.state.inventory?.oak_planks, undefined);
  assert.deepEqual(throwing.calls.craft, ["oak_planks"]);

  const noop = makeFixture({ inventory: { oak_log: 1 } });
  noop.skills.craft = async (name) => {
    noop.calls.craft.push(name);
  };
  const noopOutcome = await runHomesteadSkill({
    home: noop.home,
    skills: noop.skills,
    skillId: "craft_planks",
  });
  assert.equal(noopOutcome.ok, false);
  assert.equal(noopOutcome.error?.code, "step_failed");
  assert.match(noopOutcome.error?.message ?? "", /no verified oak_planks increase/i);
  assert.equal(noopOutcome.receipt.ok, false);
  assert.equal(noopOutcome.steps[0]?.ok, false);
  assert.equal(noopOutcome.state.inventory?.oak_log, 1);
  assert.equal(noopOutcome.state.inventory?.oak_planks, undefined);
  assert.deepEqual(noop.calls.craft, ["oak_planks"]);

  const missingMethod = makeFixture({ inventory: { oak_log: 1 } });
  delete missingMethod.skills.craft;
  const missingOutcome = await runHomesteadSkill({
    home: missingMethod.home,
    skills: missingMethod.skills,
    skillId: "craft_planks",
  });
  assert.equal(missingOutcome.ok, false);
  assert.equal(missingOutcome.error?.code, "step_failed");
  assert.match(missingOutcome.error?.message ?? "", /Skills\.craft is unavailable/);
  assert.equal(missingOutcome.receipt.ok, false);
});

test("cancelled and in-flight aborted runs stop typed and close the adapter", async () => {
  const preAborted = makeFixture({ inventory: { oak_log: 1 } });
  const controller = new AbortController();
  controller.abort();
  let closed = 0;
  const cancelled = await runHomesteadSkill({
    home: preAborted.home,
    skills: preAborted.skills,
    skillId: "craft_planks",
    options: { signal: controller.signal },
    adapterOptions: {
      onClose() {
        closed++;
      },
    },
  });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.error?.code, "cancelled");
  assert.equal(cancelled.steps.length, 0);
  assert.equal(cancelled.receipt.ok, false);
  assert.deepEqual(preAborted.calls.craft, []);
  assert.equal(closed, 1);

  const pending = makeFixture({ inventory: { oak_log: 1 } });
  let started = 0;
  pending.skills.craft = async () => {
    started++;
    await new Promise(() => {});
  };
  const pendingController = new AbortController();
  let pendingClosed = 0;
  const run = runHomesteadSkill({
    home: pending.home,
    skills: pending.skills,
    skillId: "craft_planks",
    options: { signal: pendingController.signal },
    adapterOptions: {
      onClose() {
        pendingClosed++;
      },
    },
  });
  setTimeout(() => pendingController.abort(), 10);
  const aborted = await run;
  assert.equal(started, 1);
  assert.equal(aborted.ok, false);
  assert.equal(aborted.cancelled, true);
  assert.equal(aborted.error?.code, "cancelled");
  assert.equal(aborted.receipt.ok, false);
  assert.equal(aborted.steps.length, 1);
  assert.equal(aborted.steps[0]?.ok, false);
  assert.equal(pendingClosed, 1);
});

test("receipt mismatches are rejected even after the real operation changed inventory", async () => {
  const fixture = makeFixture({ inventory: { oak_log: 1 } });
  const registry = new SkillRegistry({
    capabilities: { craft: "Craft an item" },
    skills: [
      singleStepSkill({
        id: "wrong_receipt_skill",
        params: { recipe: "oak_planks" },
        receipt: "furnace_output",
      }),
    ],
    builtins: false,
  });
  const outcome = await runHomesteadSkill({
    home: fixture.home,
    skills: fixture.skills,
    registry,
    skillId: "wrong_receipt_skill",
    state: { inventory: { oak_log: 1 } },
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error?.code, "invalid_receipt");
  assert.equal(outcome.error?.capability, "craft");
  assert.equal(outcome.steps.length, 1);
  assert.equal(outcome.steps[0]?.ok, false);
  assert.equal(outcome.receipt.ok, false);
  assert.equal(
    verifySkillReceipt(registry.describe("wrong_receipt_skill"), outcome.receipt).ok,
    false,
  );
  // The handler's deltas are not applied when the receipt check fails.
  assert.equal(outcome.state.inventory?.oak_log, 1);
  assert.equal(outcome.state.inventory?.oak_planks, undefined);
  assert.deepEqual(fixture.calls.craft, ["oak_planks"]);
});

test("bounded build_starter_step capability uses a clamped home.run slice and verifies progress", async () => {
  const fixture = makeFixture({
    inventory: {},
    homeState: {
      site: { base: [10, 64, 10], marker: [10, 64, 10], wood: "oak" },
      job: {
        plan: { width: 5, length: 7, wood: "oak", roof: "stepped" },
        status: "running",
        progress: "2/143",
      },
      claimed: true,
      timber: false,
    },
    onRun(seconds, state, env) {
      state.job!.progress = "3/143";
      env.setBlock(new Vec3(10, 64, 10), "cobblestone");
    },
  });
  fixture.setBlock(new Vec3(10, 63, 10), "stone");
  const registry = new SkillRegistry({
    capabilities: { build_starter_step: "Bounded home build slice" },
    skills: [
      singleStepSkill({
        id: "starter_slice",
        capability: "build_starter_step",
        params: { seconds: 999 },
        receipt: "block_placed",
      }),
    ],
    builtins: false,
  });
  const outcome = await runHomesteadSkill({
    home: fixture.home,
    skills: fixture.skills,
    registry,
    skillId: "starter_slice",
    adapterOptions: { maxBuildSeconds: 7 },
  });
  assert.equal(outcome.ok, true);
  assert.deepEqual(fixture.calls.runSeconds, [7]);
  assert.equal(outcome.steps[0]?.verified, "block_placed");
  assert.equal(outcome.steps[0]?.evidence?.seconds, 7);
  assert.equal(outcome.steps[0]?.evidence?.progress_after, "3/143");
  assert.equal(outcome.steps[0]?.evidence?.block_placed, true);

  const stalled = makeFixture({
    inventory: {},
    homeState: {
      site: { base: [10, 64, 10], marker: [10, 64, 10], wood: "oak" },
      job: {
        plan: { width: 5, length: 7, wood: "oak", roof: "stepped" },
        status: "running",
        progress: "2/143",
      },
      claimed: true,
      timber: false,
    },
  });
  const stalledOutcome = await runHomesteadSkill({
    home: stalled.home,
    skills: stalled.skills,
    registry,
    skillId: "starter_slice",
    adapterOptions: { maxBuildSeconds: 4 },
  });
  assert.equal(stalledOutcome.ok, false);
  assert.equal(stalledOutcome.error?.code, "step_failed");
  assert.match(stalledOutcome.error?.message ?? "", /no verified build progress/i);
  assert.deepEqual(stalled.calls.runSeconds, [4]);
  assert.equal(stalledOutcome.receipt.ok, false);
});

test("station capabilities run built-in cut_stone, upgrade_netherite and brew_potion with returned receipts", async () => {
  const stonecutter = makeStationEnv({
    station: "stonecutter",
    items: [fakeStationStack("stone", 2)],
    stonecutterRecipes: {
      0: { input: "stone", output: "stone_slab", count: 2 },
    },
  });
  const cut = await runHomesteadSkill({
    home: stonecutter.home,
    skills: stonecutter.skills,
    skillId: "cut_stone",
    state: {
      inventory: { stone: 2 },
      stations: ["stonecutter"],
    },
    adapterOptions: {
      stationOptions: { pollMs: 1, actionTimeoutMs: 100 },
    },
  });
  assert.equal(cut.ok, true);
  assert.deepEqual(
    cut.steps.map((step) => [step.capability, step.ok, step.verified]),
    [["stonecutter", true, "stonecutter_output"]],
  );
  assert.equal(cut.steps[0]?.evidence?.station, "stonecutter");
  assert.equal(cut.steps[0]?.evidence?.input_item, "stone");
  assert.equal(cut.steps[0]?.evidence?.output_item, "stone_slab");
  assert.equal(cut.steps[0]?.evidence?.produced_count, 2);
  assert.equal(cut.state.inventory?.stone, 1);
  assert.equal(cut.state.inventory?.stone_slab, 2);
  assert.equal(stonecutter.backingCount("stone"), 1);
  assert.equal(stonecutter.backingCount("stone_slab"), 2);
  assert.equal(stonecutter.activateCalls, 1);
  assert.equal(stonecutter.closeCalls, 1);
  assert.ok(stonecutter.checkCalls > 0);
  assert.ok(stonecutter.approachCalls >= 1);
  assert.equal(
    verifySkillReceipt(
      new SkillRegistry().describe("cut_stone"),
      cut.receipt,
    ).ok,
    true,
  );

  const smithing = makeStationEnv({
    station: "smithing_table",
    items: [
      fakeStationStack("netherite_upgrade_smithing_template"),
      fakeStationStack("diamond_pickaxe"),
      fakeStationStack("netherite_ingot"),
    ],
    smithing: {
      template: "netherite_upgrade_smithing_template",
      base: "diamond_pickaxe",
      addition: "netherite_ingot",
      output: "netherite_pickaxe",
    },
  });
  const upgraded = await runHomesteadSkill({
    home: smithing.home,
    skills: smithing.skills,
    skillId: "upgrade_netherite",
    state: {
      inventory: {
        netherite_upgrade_smithing_template: 1,
        diamond_pickaxe: 1,
        netherite_ingot: 1,
      },
      stations: ["smithing_table"],
    },
    adapterOptions: {
      stationOptions: { pollMs: 1, actionTimeoutMs: 100 },
    },
  });
  assert.equal(upgraded.ok, true);
  assert.deepEqual(
    upgraded.steps.map((step) => [step.capability, step.ok, step.verified]),
    [["smithing", true, "smithing_output"]],
  );
  assert.equal(upgraded.steps[0]?.evidence?.template, "netherite_upgrade_smithing_template");
  assert.equal(upgraded.steps[0]?.evidence?.base, "diamond_pickaxe");
  assert.equal(upgraded.steps[0]?.evidence?.addition, "netherite_ingot");
  assert.equal(upgraded.steps[0]?.evidence?.output, "netherite_pickaxe");
  assert.equal(upgraded.state.inventory?.diamond_pickaxe, 0);
  assert.equal(upgraded.state.inventory?.netherite_pickaxe, 1);
  assert.equal(smithing.backingCount("netherite_pickaxe"), 1);
  assert.equal(smithing.closeCalls, 1);

  const brewing = makeStationEnv({
    station: "brewing_stand",
    items: [
      fakeStationStack("potion"),
      fakeStationStack("gunpowder"),
      fakeStationStack("blaze_powder"),
    ],
    brew: { delayMs: 5, output: "splash_potion" },
  });
  const brewed = await runHomesteadSkill({
    home: brewing.home,
    skills: brewing.skills,
    skillId: "brew_potion",
    state: {
      inventory: { potion: 1, gunpowder: 1, blaze_powder: 1 },
      stations: ["brewing_stand"],
    },
    adapterOptions: {
      stationOptions: { pollMs: 1, brewTimeoutMs: 300, settleMs: 5 },
    },
  });
  assert.equal(brewed.ok, true);
  assert.deepEqual(
    brewed.steps.map((step) => [step.capability, step.ok, step.verified]),
    [["brewing", true, "brewing_output"]],
  );
  assert.equal(brewed.steps[0]?.evidence?.station, "brewing_stand");
  assert.equal(brewed.steps[0]?.evidence?.ingredient, "gunpowder");
  assert.equal(brewed.steps[0]?.evidence?.output_item, "splash_potion");
  assert.equal(brewed.steps[0]?.evidence?.output_verified, true);
  assert.equal(brewed.steps[0]?.evidence?.fuel_item, "blaze_powder");
  assert.equal(brewed.steps[0]?.evidence?.fuel_loaded, true);
  assert.equal(brewed.steps[0]?.evidence?.fuel_consumed, true);
  assert.deepEqual(brewed.steps[0]?.evidence?.input_bottles, ["potion"]);
  assert.deepEqual(brewed.steps[0]?.evidence?.output_items, ["splash_potion"]);
  assert.equal(brewed.state.inventory?.potion, 0);
  assert.equal(brewed.state.inventory?.splash_potion, 1);
  assert.equal(brewed.state.inventory?.gunpowder, 0);
  assert.equal(brewing.backingCount("splash_potion"), 1);
  assert.equal(brewing.closeCalls, 1);
});

test("station handlers accept explicit coordinates/options and honor cancellation", async () => {
  const env = makeStationEnv({
    station: "stonecutter",
    items: [fakeStationStack("stone", 1)],
    stonecutterRecipes: {
      2: { input: "stone", output: "stone_slab", count: 2 },
    },
  });
  const registry = new SkillRegistry({
    capabilities: { stonecutter: "Cut stone at a stonecutter" },
    skills: [
      singleStepSkill({
        id: "explicit_cut",
        capability: "stonecutter",
        params: {
          station: [3, 64, 3],
          input: "stone",
          output: "stone_slab",
          count: 2,
          recipeIndex: 2,
          pollMs: 1,
          actionTimeoutMs: 100,
        },
        receipt: "stonecutter_output",
      }),
    ],
    builtins: false,
  });
  const outcome = await runHomesteadSkill({
    home: env.home,
    skills: env.skills,
    registry,
    skillId: "explicit_cut",
    state: { inventory: { stone: 1 } },
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.steps[0]?.verified, "stonecutter_output");
  assert.equal(outcome.state.inventory?.stone, 0);
  assert.equal(outcome.state.inventory?.stone_slab, 2);
  assert.deepEqual(env.writes[0]?.params, {
    windowId: 7,
    enchantment: 2,
  });
  assert.equal(env.closeCalls, 1);

  const aborted = makeStationEnv({
    station: "stonecutter",
    items: [fakeStationStack("stone", 1)],
    stonecutterRecipes: {
      0: { input: "stone", output: "stone_slab", count: 2 },
    },
  });
  const controller = new AbortController();
  controller.abort();
  const cancelled = await runHomesteadSkill({
    home: aborted.home,
    skills: aborted.skills,
    skillId: "cut_stone",
    state: { inventory: { stone: 1 }, stations: ["stonecutter"] },
    options: { signal: controller.signal },
  });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.error?.code, "cancelled");
  assert.equal(aborted.activateCalls, 0);
  assert.equal(aborted.closeCalls, 0);
  assert.equal(aborted.backingCount("stone"), 1);
});

test("station missing blocks, missing params, unsupported selection and wrong output fail typed", async () => {
  const missingStation = makeStationEnv({
    station: "stonecutter",
    blockPresent: false,
    items: [fakeStationStack("stone", 1)],
    stonecutterRecipes: {
      0: { input: "stone", output: "stone_slab", count: 2 },
    },
  });
  const missing = await runHomesteadSkill({
    home: missingStation.home,
    skills: missingStation.skills,
    skillId: "cut_stone",
    state: { inventory: { stone: 1 }, stations: ["stonecutter"] },
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.error?.code, "step_failed");
  assert.equal(missing.error?.details?.stationError, "missing_station");
  assert.match(missing.error?.message ?? "", /missing_station/);
  assert.equal(missing.receipt.ok, false);
  assert.equal(missingStation.activateCalls, 0);
  assert.equal(missingStation.backingCount("stone"), 1);

  const missingParamsEnv = makeStationEnv({
    station: "stonecutter",
    items: [fakeStationStack("stone", 1)],
  });
  const paramsRegistry = new SkillRegistry({
    capabilities: { stonecutter: "Cut stone at a stonecutter" },
    skills: [
      singleStepSkill({
        id: "bad_stonecutter_params",
        capability: "stonecutter",
        params: {
          station: [3, 64, 3],
          input: "stone",
          recipeIndex: 0,
        },
        receipt: "stonecutter_output",
      }),
    ],
    builtins: false,
  });
  const badParams = await runHomesteadSkill({
    home: missingParamsEnv.home,
    skills: missingParamsEnv.skills,
    registry: paramsRegistry,
    skillId: "bad_stonecutter_params",
    state: { inventory: { stone: 1 } },
  });
  assert.equal(badParams.ok, false);
  assert.equal(badParams.error?.code, "step_failed");
  assert.equal(badParams.error?.details?.stationError, "invalid_request");
  assert.match(badParams.error?.message ?? "", /invalid_request/);
  assert.match(badParams.error?.message ?? "", /stonecutter output/);
  assert.equal(missingParamsEnv.activateCalls, 0);

  const autoEnv = makeStationEnv({
    station: "stonecutter",
    items: [fakeStationStack("stone", 1)],
    stonecutterRecipes: {
      2: { input: "stone", output: "stone_slab", count: 2 },
    },
  });
  const autoRegistry = new SkillRegistry({
    capabilities: { stonecutter: "Cut stone at a stonecutter" },
    skills: [
      singleStepSkill({
        id: "auto_recipe_selector",
        capability: "stonecutter",
        params: {
          station: [3, 64, 3],
          input: "stone",
          output: "stone_slab",
          count: 1,
          pollMs: 1,
          actionTimeoutMs: 100,
          scanTimeoutMs: 1,
        },
        receipt: "stonecutter_output",
      }),
    ],
    builtins: false,
  });
  const auto = await runHomesteadSkill({
    home: autoEnv.home,
    skills: autoEnv.skills,
    registry: autoRegistry,
    skillId: "auto_recipe_selector",
    state: { inventory: { stone: 1 } },
  });
  assert.equal(auto.ok, true);
  assert.equal(auto.steps[0]?.verified, "stonecutter_output");
  assert.equal(auto.steps[0]?.evidence?.recipe_index, 2);
  assert.equal(auto.state.inventory?.stone, 0);
  assert.equal(auto.state.inventory?.stone_slab, 2);
  assert.equal(autoEnv.backingCount("stone"), 0);
  assert.equal(autoEnv.backingCount("stone_slab"), 2);
  assert.equal(autoEnv.closeCalls, 1);

  const noRecipeEnv = makeStationEnv({
    station: "stonecutter",
    items: [fakeStationStack("stone", 1)],
  });
  const noRecipeRegistry = new SkillRegistry({
    capabilities: { stonecutter: "Cut stone at a stonecutter" },
    skills: [
      singleStepSkill({
        id: "no_recipe_selector",
        capability: "stonecutter",
        params: {
          station: [3, 64, 3],
          input: "stone",
          output: "stone_slab",
          count: 1,
          pollMs: 1,
          actionTimeoutMs: 50,
          scanTimeoutMs: 1,
          scanMaxIndex: 1,
        },
        receipt: "stonecutter_output",
      }),
    ],
    builtins: false,
  });
  const noRecipe = await runHomesteadSkill({
    home: noRecipeEnv.home,
    skills: noRecipeEnv.skills,
    registry: noRecipeRegistry,
    skillId: "no_recipe_selector",
    state: { inventory: { stone: 1 } },
  });
  assert.equal(noRecipe.ok, false);
  assert.equal(noRecipe.error?.code, "step_failed");
  assert.equal(noRecipe.error?.details?.stationError, "output_unverified");
  assert.equal(
    noRecipe.error?.details?.stationReason,
    "stonecutter_recipe_not_found",
  );
  assert.match(noRecipe.error?.message ?? "", /output_unverified/);
  assert.equal(noRecipeEnv.activateCalls, 1);
  assert.equal(noRecipeEnv.closeCalls, 1);
  assert.equal(noRecipeEnv.backingCount("stone"), 1);
  assert.equal(noRecipeEnv.backingCount("stone_slab"), 0);

  const wrongOutputEnv = makeStationEnv({
    station: "stonecutter",
    items: [fakeStationStack("stone", 1)],
    stonecutterRecipes: {
      0: { input: "stone", output: "cobblestone", count: 1 },
    },
  });
  const wrongOutput = await runHomesteadSkill({
    home: wrongOutputEnv.home,
    skills: wrongOutputEnv.skills,
    skillId: "cut_stone",
    state: { inventory: { stone: 1 }, stations: ["stonecutter"] },
    adapterOptions: {
      stationOptions: { pollMs: 1, actionTimeoutMs: 50 },
    },
  });
  assert.equal(wrongOutput.ok, false);
  assert.equal(wrongOutput.error?.code, "step_failed");
  assert.equal(wrongOutput.error?.details?.stationError, "output_unverified");
  assert.match(wrongOutput.error?.message ?? "", /output_unverified/);
  assert.equal(wrongOutput.receipt.ok, false);
  assert.equal(wrongOutput.state.inventory?.stone, 1);
  assert.equal(wrongOutput.state.inventory?.stone_slab, undefined);
  assert.equal(wrongOutputEnv.closeCalls, 1);
  assert.equal(wrongOutputEnv.backingCount("stone"), 1);
  assert.equal(wrongOutputEnv.backingCount("stone_slab"), 0);
});

test("observed state discovers station blocks for omitted-state runs", async () => {
  const env = makeStationEnv({
    station: "stonecutter",
    items: [fakeStationStack("stone", 1)],
    stonecutterRecipes: {
      0: { input: "stone", output: "stone_slab", count: 2 },
    },
  });
  const state = observeHomesteadSkillState(env.home, env.skills);
  assert.ok(state.stations?.includes("stonecutter"));
  assert.equal(state.inventory?.stone, 1);
  const outcome = await runHomesteadSkill({
    home: env.home,
    skills: env.skills,
    skillId: "cut_stone",
    adapterOptions: {
      stationOptions: { pollMs: 1, actionTimeoutMs: 100 },
    },
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.steps[0]?.verified, "stonecutter_output");
  assert.equal(outcome.state.inventory?.stone_slab, 2);
});

test("observed state includes inventory, zones, stations and survival fields", () => {
  const fixture = makeFixture({ inventory: { oak_log: 2 } });
  fixture.setBlock(new Vec3(3, 64, 3), "crafting_table");
  fixture.setBlock(new Vec3(2, 64, 2), "furnace");
  fixture.bot.health = 17;
  fixture.bot.food = 15;
  fixture.bot.time = { timeOfDay: 13000 };
  const state = observeHomesteadSkillState(fixture.home, fixture.skills);
  assert.deepEqual(state.inventory, { oak_log: 2 });
  assert.deepEqual(state.zones, ["build", "home", "mine"]);
  assert.deepEqual(state.stations, ["crafting_table", "furnace"]);
  assert.equal(state.health, 17);
  assert.equal(state.food, 15);
  assert.equal(state.timeOfDay, 13000);
});

test("built-in water_recovery runs through water_pickup with a verified delta", async () => {
  const fixture = makeFixture({ inventory: { stone: 20 } });
  for (let x = 0; x <= 3; x++) fixture.setBlock(new Vec3(x, 63, 0), "stone");
  const dropPosition = new Vec3(2.4, 64.2, 0.5);
  const drop = {
    id: 41,
    name: "item",
    isValid: true,
    position: dropPosition,
    getDroppedItem: () => ({ name: "raw_iron", count: 1 }),
  };
  fixture.bot.entities = { 41: drop };
  fixture.skills.go = async (goal: unknown) => {
    fixture.calls.walkGoals.push(goal);
    const target = goal as { x?: number; y?: number; z?: number };
    if (typeof target.x !== "number" || typeof target.y !== "number" || typeof target.z !== "number")
      return;
    fixture.bot.entity.position = new Vec3(target.x, target.y, target.z);
    const center = fixture.bot.entity.position.offset(0.5, 0.5, 0.5);
    if (drop.isValid && center.distanceTo(drop.position) <= 2.85) {
      fixture.add("raw_iron", 1);
      drop.isValid = false;
    }
  };
  const outcome = await runHomesteadSkill({
    home: fixture.home,
    skills: fixture.skills,
    skillId: "water_recovery",
    state: observeHomesteadSkillState(fixture.home, fixture.skills),
    adapterOptions: { waterOptions: { pickupWaitMs: 30, pollMs: 5 } },
  });
  assert.equal(outcome.ok, true, JSON.stringify(outcome.error));
  assert.equal(outcome.receipt?.skillId, "water_recovery");
  const step = outcome.steps.find((s) => s.capability === "water_pickup");
  assert.equal(step?.ok, true);
  assert.equal(step?.verified, "inventory_delta");
  assert.equal(step?.evidence?.strategy, "dry-shore");
  assert.equal(fixture.counts.raw_iron, 1);
});

test("water_pickup fails honestly when no inventory gain is observed", async () => {
  const fixture = makeFixture({ inventory: {} });
  for (let x = 0; x <= 3; x++) fixture.setBlock(new Vec3(x, 63, 0), "stone");
  const drop = {
    id: 42,
    name: "item",
    isValid: true,
    position: new Vec3(2.4, 64.2, 0.5),
    getDroppedItem: () => ({ name: "raw_iron", count: 1 }),
  };
  fixture.bot.entities = { 42: drop };
  fixture.skills.go = async (goal: unknown) => {
    const target = goal as { x?: number; y?: number; z?: number };
    if (typeof target.x === "number" && typeof target.y === "number" && typeof target.z === "number")
      fixture.bot.entity.position = new Vec3(target.x, target.y, target.z);
  };
  const outcome = await runHomesteadSkill({
    home: fixture.home,
    skills: fixture.skills,
    skillId: "water_recovery",
    state: observeHomesteadSkillState(fixture.home, fixture.skills),
    adapterOptions: { waterOptions: { pickupWaitMs: 20, pollMs: 5, maxAttempts: 1 } },
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error?.code, "step_failed");
  assert.match(outcome.error?.message ?? "", /did not collect|no verified inventory gain/);
  assert.equal(fixture.counts.raw_iron ?? 0, 0);
});

test("farming capabilities expose typed failures and the farm planner receipt", async () => {
  const fixture = makeFixture({ inventory: { stone: 4 } });
  fixture.skills.z = {
    build: [-20, 50, -20, 40, 85, 40],
    mine: [-20, 50, -20, 40, 85, 40],
    travel: [-30, 40, -30, 50, 100, 50],
    home: [0, 64, 0],
    dimension: "overworld",
  };
  const planOutcome = await runHomesteadSkill({
    home: fixture.home,
    skills: fixture.skills,
    skillId: "assess_farms",
    state: observeHomesteadSkillState(fixture.home, fixture.skills),
  });
  assert.equal(planOutcome.ok, true, JSON.stringify(planOutcome.error));
  const planStep = planOutcome.steps.find((s) => s.capability === "farm_plan");
  assert.equal(planStep?.verified, "farm_plan_ready");
  assert.equal(planStep?.evidence?.operation, "plan_renewable_farms");
  assert.equal(typeof planStep?.evidence?.feasible_count, "number");

  const registry = new SkillRegistry({
    capabilities: { fish: "Fish from safe shore" },
    skills: [
      singleStepSkill({
        id: "test_fish",
        capability: "fish",
        params: { count: 1 },
        receipt: "inventory_delta",
      }),
    ],
    builtins: false,
  });
  const fishOutcome = await runHomesteadSkill({
    home: fixture.home,
    skills: fixture.skills,
    registry,
    skillId: "test_fish",
    state: observeHomesteadSkillState(fixture.home, fixture.skills),
  });
  assert.equal(fishOutcome.ok, false);
  assert.equal(fishOutcome.error?.code, "step_failed");
  assert.match(fishOutcome.error?.message ?? "", /missing_rod/);
  assert.equal(fishOutcome.error?.details?.farmingError, "missing_rod");
});
