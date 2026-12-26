import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";
import {
  StationError,
  inspectPotionItem,
  useBrewingStand,
  useSmithingTable,
  useStonecutter,
  type BrewingOptions,
  type StationItem,
  type StationWindow,
} from "../src/stations.ts";

type FakeItem = {
  name: string;
  count: number;
  stackSize: number;
  metadata: number;
  components?: { type: string; data: Record<string, unknown> }[];
  nbt?: unknown;
  slot?: number;
};

type StonecutterRecipe = {
  input: string;
  output: string;
  count: number;
  propertyIndex?: number;
};

type SmithingConfig = {
  template: string;
  base: string;
  addition: string;
  output: string;
  wrongOutput?: string;
};

type BrewConfig = {
  delayMs?: number;
  output?: string;
  wrongOutput?: string;
  transform?: (item: FakeItem, index: number) => FakeItem | null;
  consumeIngredient?: boolean;
  consumeFuel?: boolean;
  emitProgress?: boolean;
  neverComplete?: boolean;
};

type EnvOptions = {
  station: "stonecutter" | "smithing_table" | "brewing_stand";
  items: FakeItem[];
  windowType?: string;
  slotsLength?: number;
  legacySmithingLayout?: boolean;
  openWindow?: boolean;
  stonecutterRecipes?: Record<number, StonecutterRecipe>;
  smithing?: SmithingConfig;
  brew?: BrewConfig;
  throwOnce?: (click: {
    slot: number;
    button: number;
    mode: number;
    clicks: number;
    window: StationWindow;
  }) => boolean;
};

const POTION_NAMES = new Set(["potion", "splash_potion", "lingering_potion"]);
const STATION_POS = new Vec3(3, 64, 3);

function stackSizeFor(name: string): number {
  return POTION_NAMES.has(name) ? 1 : 64;
}

function makeItem(
  name: string,
  count = 1,
  extra: Partial<FakeItem> = {},
): FakeItem {
  return {
    name,
    count,
    stackSize: extra.stackSize ?? stackSizeFor(name),
    metadata: extra.metadata ?? 0,
    ...(extra.components ? { components: structuredClone(extra.components) } : {}),
    ...(extra.nbt !== undefined ? { nbt: structuredClone(extra.nbt) } : {}),
  };
}

function potion(name: string, potionId: number): FakeItem {
  return makeItem(name, 1, {
    stackSize: 1,
    components: [
      {
        type: "potion_contents",
        data: { potionId, customEffects: [] },
      },
    ],
  });
}

function cloneItem(item: FakeItem | null | undefined): FakeItem | null {
  if (!item) return null;
  return {
    ...item,
    ...(item.components ? { components: structuredClone(item.components) } : {}),
    ...(item.nbt !== undefined ? { nbt: structuredClone(item.nbt) } : {}),
  };
}

function sameType(a: FakeItem, b: FakeItem): boolean {
  return (
    a.name === b.name &&
    a.metadata === b.metadata &&
    JSON.stringify(a.components ?? []) === JSON.stringify(b.components ?? []) &&
    JSON.stringify(a.nbt ?? null) === JSON.stringify(b.nbt ?? null)
  );
}

function itemNameOf(item: FakeItem | null | undefined): string | undefined {
  return item?.name;
}

function createEnv(options: EnvOptions) {
  const backing: (FakeItem | null)[] = new Array(36).fill(null);
  const blockName = options.station;
  const expectedWindowType =
    options.station === "stonecutter"
      ? "minecraft:stonecutter"
      : options.station === "smithing_table"
        ? "minecraft:smithing"
        : "minecraft:brewing_stand";

  const addBacking = (item: FakeItem) => {
    let left = item.count;
    const size = item.stackSize ?? stackSizeFor(item.name);
    let guard = 0;
    while (left > 0 && guard++ < 64) {
      let target = backing.find(
        (slot) =>
          slot &&
          sameType(slot, item) &&
          slot.count < (slot.stackSize ?? size),
      );
      if (!target) {
        const empty = backing.findIndex((slot) => !slot);
        if (empty < 0) throw new Error("fake inventory full");
        target = { ...cloneItem(item)!, count: 0, stackSize: size };
        backing[empty] = target;
      }
      const room = (target.stackSize ?? size) - target.count;
      const amount = Math.min(left, room);
      target.count += amount;
      left -= amount;
    }
  };
  for (const item of options.items) addBacking(item);

  function backingCount(name: string): number {
    return backing
      .filter((item) => item?.name === name)
      .reduce((sum, item) => sum + (item?.count ?? 0), 0);
  }

  function backingCounts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const item of backing) {
      if (!item) continue;
      out[item.name] = (out[item.name] ?? 0) + item.count;
    }
    return out;
  }

  const bot: any = new EventEmitter();
  bot._client = new EventEmitter();
  bot.entity = { position: new Vec3(0, 64, 0) };
  bot.currentWindow = null as any;
  bot.inventory = {
    slots: backing,
    selectedItem: null,
    items: () =>
      backing
        .map((item, index) => (item ? { ...cloneItem(item)!, slot: index + 9 } : null))
        .filter(Boolean),
    emptySlotCount: () => backing.filter((slot) => !slot).length,
  };

  const env = {
    bot,
    backing,
    backingCount,
    backingCounts,
    writes: [] as { name: string; params: Record<string, unknown> }[],
    clicks: [] as { slot: number; button: number; mode: number; type: string }[],
    approachCalls: 0,
    checkCalls: 0,
    activateCalls: 0,
    closeCalls: 0,
    closedTypes: [] as string[],
    brewCompleted: 0,
    brewStarted: 0,
    openWindow: options.openWindow !== false,
    window: null as any,
    brewTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    brewBottleCount: 0,
    brewFuelTime: 0,
    clickCount: 0,
    thrown: false,
    skills: {
      b: bot,
      check: () => {
        env.checkCalls++;
      },
      approach: async () => {
        env.approachCalls++;
      },
      read: (p: Vec3) => (p.equals(STATION_POS) ? blockName : "air"),
      count: (name: string) => backingCount(name),
    },
  };

  bot.blockAt = (p: Vec3) =>
    p.equals(STATION_POS)
      ? { name: blockName, boundingBox: "block" }
      : { name: "air", boundingBox: "empty" };

  function layoutFor(type: string) {
    if (type === "minecraft:stonecutter")
      return { slots: 38, start: 2, end: 38, craft: 1 };
    if (type === "minecraft:smithing" || type === "minecraft:smithing_table")
      return { slots: 40, start: 4, end: 40, craft: 3 };
    if (type === "minecraft:brewing_stand")
      return { slots: 41, start: 5, end: 41, craft: -1 };
    return { slots: 63, start: 27, end: 63, craft: -1 };
  }

  function createWindow(type: string): any {
    const layout = layoutFor(type);
    const slotsLen = options.slotsLength ?? layout.slots;
    const isStation = type === expectedWindowType;
    const w: any = {
      id: 7,
      type,
      slots: new Array(slotsLen).fill(null),
      selectedItem: null,
      inventoryStart: layout.start,
      inventoryEnd: layout.end,
      hotbarStart: layout.end - 9,
      craftingResultSlot: layout.craft,
      syncBacking: isStation && options.slotsLength === undefined,
    };
    if (w.syncBacking) {
      for (let i = 0; i < 36; i++)
        w.slots[layout.start + i] = cloneItem(backing[i]);
    }
    if (options.legacySmithingLayout && type === "minecraft:smithing") {
      w.inventoryStart = 3;
      w.inventoryEnd = 39;
      w.hotbarStart = 30;
      w.craftingResultSlot = 2;
    }
    return w;
  }

  function emitProgress(windowId: number, property: number, value: number) {
    bot._client.emit("craft_progress_bar", { windowId, property, value });
  }

  function maybeUpdateSmithing(window: any) {
    const cfg = options.smithing;
    if (!cfg || window.type !== "minecraft:smithing") return;
    const matches =
      itemNameOf(window.slots[0]) === cfg.template &&
      itemNameOf(window.slots[1]) === cfg.base &&
      itemNameOf(window.slots[2]) === cfg.addition;
    if (matches) {
      if (!window.slots[3])
        window.slots[3] = makeItem(cfg.wrongOutput ?? cfg.output, 1, {
          stackSize: 1,
        });
    } else if (window.slots[3]?.name === cfg.wrongOutput) {
      // A real combiner clears the result when inputs no longer match.
      window.slots[3] = null;
    } else if (!matches && window.slots[3] && window.slots[3].name !== cfg.output) {
      window.slots[3] = null;
    }
  }

  function completeBrew(window: any) {
    if (bot.currentWindow !== window) return;
    env.brewCompleted++;
    const cfg = options.brew ?? {};
    if (cfg.consumeIngredient !== false && window.slots[3]) {
      window.slots[3].count--;
      if (window.slots[3].count <= 0) window.slots[3] = null;
    }
    if (cfg.consumeFuel !== false && window.slots[4]) {
      window.slots[4].count--;
      if (window.slots[4].count <= 0) window.slots[4] = null;
    }
    for (let i = 0; i < env.brewBottleCount; i++) {
      const current = window.slots[i];
      if (!current) continue;
      let next: FakeItem | null;
      if (cfg.transform) next = cfg.transform(current, i);
      else if (cfg.wrongOutput)
        next = { ...cloneItem(current)!, name: cfg.wrongOutput };
      else if (cfg.output)
        next = { ...cloneItem(current)!, name: cfg.output };
      else next = cloneItem(current);
      window.slots[i] = next;
    }
    if (cfg.emitProgress !== false) {
      emitProgress(window.id, 0, 0);
      emitProgress(window.id, 1, 18);
    }
  }

  function maybeStartBrew(window: any) {
    if (window.type !== "minecraft:brewing_stand") return;
    if (env.brewStarted > 0 && (options.brew?.neverComplete || env.brewTimer))
      return;
    if (env.brewTimer) return;
    let count = 0;
    while (count < 3 && window.slots[count]) count++;
    if (count === 0) return;
    for (let i = 0; i < count; i++) if (!window.slots[i]) return;
    if (!window.slots[3]) return;
    if (!window.slots[4] && !(env.brewFuelTime > 0)) return;
    env.brewBottleCount = count;
    env.brewStarted++;
    const cfg = options.brew ?? {};
    if (cfg.emitProgress !== false) {
      emitProgress(window.id, 0, 400);
      emitProgress(window.id, 1, 20);
    }
    if (cfg.neverComplete) return;
    env.brewTimer = setTimeout(() => {
      env.brewTimer = undefined;
      completeBrew(window);
    }, cfg.delayMs ?? 5);
  }

  function applyMouseClick(window: any, slot: number, button: number, mode: number) {
    assert.equal(mode, 0, "fake only supports mode 0 clicks");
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
        if (sameType(item, cursor)) {
          const room = (item.stackSize ?? stackSizeFor(item.name)) - item.count;
          const moved = Math.min(room, cursor.count);
          item.count += moved;
          cursor.count -= moved;
          if (cursor.count <= 0) window.selectedItem = null;
        } else {
          window.slots[slot] = cursor;
          window.selectedItem = item;
        }
      }
    } else if (button === 1) {
      if (cursor) {
        if (!item) {
          const one = cloneItem(cursor)!;
          one.count = 1;
          window.slots[slot] = one;
          cursor.count--;
          if (cursor.count <= 0) window.selectedItem = null;
        } else if (
          sameType(item, cursor) &&
          item.count < (item.stackSize ?? stackSizeFor(item.name))
        ) {
          item.count++;
          cursor.count--;
          if (cursor.count <= 0) window.selectedItem = null;
        } else {
          window.slots[slot] = cursor;
          window.selectedItem = item;
        }
      }
    }
  }

  bot.activateBlock = (block: any) => {
    env.activateCalls++;
    if (!env.openWindow) return;
    assert.equal(block?.name, blockName);
    const w = createWindow(options.windowType ?? expectedWindowType);
    env.window = w;
    bot.currentWindow = w;
    maybeUpdateSmithing(w);
  };

  bot.clickWindow = (slot: number, button: number, mode: number) => {
    env.clickCount++;
    const w = bot.currentWindow;
    if (!w) throw new Error("no current window");
    if (
      options.throwOnce &&
      !env.thrown &&
      options.throwOnce({
        slot,
        button,
        mode,
        clicks: env.clickCount,
        window: w,
      })
    ) {
      env.thrown = true;
      throw new Error("simulated click failure");
    }
    const beforeItem = w.slots[slot] ?? null;
    const beforeCursor = w.selectedItem ?? null;
    applyMouseClick(w, slot, button, mode);
    env.clicks.push({ slot, button, mode, type: String(w.type) });

    if (w.type === "minecraft:smithing") {
      const tookResult =
        slot === 3 && button === 0 && mode === 0 && !!beforeItem && !beforeCursor;
      if (tookResult) {
        for (let i = 0; i < 3; i++) {
          const stack = w.slots[i];
          if (!stack) continue;
          stack.count--;
          if (stack.count <= 0) w.slots[i] = null;
        }
      }
      maybeUpdateSmithing(w);
    } else if (w.type === "minecraft:stonecutter") {
      const tookResult =
        slot === 1 && button === 0 && mode === 0 && !!beforeItem && !beforeCursor;
      if (tookResult) {
        const input = w.slots[0];
        if (input) {
          input.count--;
          if (input.count <= 0) w.slots[0] = null;
        }
        w.slots[1] = null;
      }
    } else if (w.type === "minecraft:brewing_stand") {
      maybeStartBrew(w);
    }
  };

  bot.closeWindow = (w: any) => {
    if (bot.currentWindow !== w)
      throw new Error("fake attempted to close a non-current window");
    env.closeCalls++;
    env.closedTypes.push(String(w.type));
    if (env.brewTimer) {
      clearTimeout(env.brewTimer);
      env.brewTimer = undefined;
    }
    if (w.syncBacking) {
      for (let i = 0; i < 36; i++)
        backing[i] = cloneItem(w.slots[w.inventoryStart + i]);
    }
    bot.currentWindow = null;
  };

  bot._client.write = (name: string, params: Record<string, unknown>) => {
    env.writes.push({ name, params });
    if (
      name === "enchant_item" &&
      options.stonecutterRecipes &&
      bot.currentWindow?.type === "minecraft:stonecutter"
    ) {
      const w = bot.currentWindow;
      const index = Number(params.enchantment);
      const recipe = options.stonecutterRecipes[index];
      if (recipe && w.slots[0]?.name === recipe.input) {
        w.slots[1] = makeItem(recipe.output, recipe.count, {
          stackSize: stackSizeFor(recipe.output),
        });
        emitProgress(
          w.id,
          0,
          recipe.propertyIndex === undefined ? index : recipe.propertyIndex,
        );
      }
    }
  };

  return env;
}

function isStationError(code: string) {
  return (error: unknown) => {
    assert.ok(
      error instanceof StationError,
      `expected StationError, got ${String(error)}`,
    );
    assert.equal(error.code, code, error.message);
    return true;
  };
}

test("stonecutter selects the requested recipe, collects batch yield, verifies receipt, and closes the window", async () => {
  const env = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 3)],
    stonecutterRecipes: {
      2: { input: "stone", output: "stone_slab", count: 2 },
      3: { input: "stone", output: "stone_stairs", count: 1 },
    },
  });
  const receipt = await useStonecutter(
    env.skills,
    STATION_POS,
    "stone",
    "stone_slab",
    3,
    { recipeIndex: 2, pollMs: 1, actionTimeoutMs: 100 },
  );
  assert.equal(receipt.station, "stonecutter");
  assert.equal(receipt.producedCount, 4);
  assert.equal(receipt.runs, 2);
  assert.equal(receipt.batchOutput, 2);
  assert.equal(receipt.recipeIndex, 2);
  assert.deepEqual(receipt.inventoryDelta, { stone: -2, stone_slab: 4 });
  assert.equal(env.approachCalls, 1);
  assert.equal(env.activateCalls, 1);
  assert.equal(env.closeCalls, 1);
  assert.deepEqual(env.closedTypes, ["minecraft:stonecutter"]);
  assert.equal(env.backingCount("stone"), 1);
  assert.equal(env.backingCount("stone_slab"), 4);
  assert.deepEqual(
    env.writes.map((entry) => [entry.name, entry.params.enchantment]),
    [
      ["enchant_item", 2],
      ["enchant_item", 2],
    ],
  );
  assert.ok(env.clicks.every((click) => click.slot !== -999));
});

test("stonecutter supports a custom recipe selector callback", async () => {
  const env = createEnv({
    station: "stonecutter",
    items: [makeItem("cobblestone", 1)],
    stonecutterRecipes: {
      5: { input: "cobblestone", output: "cobblestone_stairs", count: 1 },
    },
  });
  let selected = 0;
  const receipt = await useStonecutter(
    env.skills,
    STATION_POS,
    "cobblestone",
    "cobblestone_stairs",
    1,
    {
      pollMs: 1,
      selectRecipe: async ({ sendButtonClick }) => {
        selected = 5;
        await sendButtonClick(5);
      },
    },
  );
  assert.equal(selected, 5);
  assert.equal(receipt.producedCount, 1);
  assert.equal(env.backingCount("cobblestone_stairs"), 1);
  assert.equal(env.closeCalls, 1);
});

test("stonecutter automatically discovers a matching recipe without taking output while scanning", async () => {
  const env = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 2)],
    stonecutterRecipes: {
      0: { input: "stone", output: "cobblestone", count: 1 },
      2: { input: "stone", output: "stone_bricks", count: 1 },
    },
  });
  const events: Array<[string, number]> = [];
  const originalClick = env.bot.clickWindow;
  env.bot.clickWindow = (slot: number, button: number, mode: number) => {
    events.push(["click", slot]);
    return originalClick(slot, button, mode);
  };
  const originalWrite = env.bot._client.write;
  env.bot._client.write = (name: string, params: Record<string, unknown>) => {
    if (name === "enchant_item")
      events.push(["write", Number(params.enchantment)]);
    return originalWrite(name, params);
  };
  const receipt = await useStonecutter(
    env.skills,
    STATION_POS,
    "stone",
    "stone_bricks",
    2,
    { pollMs: 1, actionTimeoutMs: 100, scanTimeoutMs: 5 },
  );
  assert.equal(receipt.recipeIndex, 2);
  assert.equal(receipt.producedCount, 2);
  assert.equal(receipt.runs, 2);
  assert.equal(receipt.batchOutput, 1);
  assert.deepEqual(receipt.inventoryDelta, { stone: -2, stone_bricks: 2 });
  assert.deepEqual(
    env.writes.map((entry) => entry.params.enchantment),
    [0, 1, 2, 2],
  );
  const firstMatchingWrite = events.findIndex(
    ([kind, value]) => kind === "write" && value === 2,
  );
  assert.ok(firstMatchingWrite >= 0);
  assert.ok(
    events
      .slice(0, firstMatchingWrite)
      .every(([kind, value]) => !(kind === "click" && value === 1)),
    "result slot was clicked while scanning",
  );
  assert.ok(
    events
      .slice(firstMatchingWrite + 1)
      .filter(([kind, value]) => kind === "click" && value === 1).length >= 2,
  );
  assert.equal(env.backingCount("stone"), 0);
  assert.equal(env.backingCount("stone_bricks"), 2);
  assert.equal(env.closeCalls, 1);
});

test("stonecutter auto scan fails bounded without matching recipe and ignores stale results", async () => {
  const noMatch = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 1)],
    stonecutterRecipes: {
      0: { input: "stone", output: "cobblestone", count: 1 },
      1: { input: "stone", output: "stone_stairs", count: 1 },
    },
  });
  await assert.rejects(
    useStonecutter(noMatch.skills, STATION_POS, "stone", "stone_slab", 1, {
      pollMs: 1,
      actionTimeoutMs: 50,
      scanTimeoutMs: 2,
      scanMaxIndex: 5,
    }),
    (error: unknown) => {
      assert.ok(error instanceof StationError);
      assert.equal(error.code, "output_unverified");
      assert.equal(error.details?.reason, "stonecutter_recipe_not_found");
      assert.equal(error.details?.inputItem, "stone");
      assert.equal(error.details?.outputItem, "stone_slab");
      assert.equal(error.details?.scanMaxIndex, 5);
      assert.ok(Number(error.details?.scannedCount) <= 6);
      assert.deepEqual(error.details?.observedOutputs, [
        "cobblestone",
        "stone_stairs",
      ]);
      return true;
    },
  );
  assert.equal(noMatch.closeCalls, 1);
  assert.equal(noMatch.backingCount("stone"), 1);
  assert.ok(!noMatch.clicks.some((click) => click.slot === 1));
  assert.ok(noMatch.writes.length >= 2 && noMatch.writes.length <= 6);

  const stale = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 1)],
    stonecutterRecipes: {},
  });
  const originalClick = stale.bot.clickWindow;
  stale.bot.clickWindow = (slot: number, button: number, mode: number) => {
    const result = originalClick(slot, button, mode);
    if (
      slot === 0 &&
      button === 1 &&
      mode === 0 &&
      stale.window?.slots[0]?.name === "stone"
    ) {
      stale.window.slots[1] = makeItem("stone_bricks", 1);
    }
    return result;
  };
  await assert.rejects(
    useStonecutter(stale.skills, STATION_POS, "stone", "stone_bricks", 1, {
      pollMs: 1,
      actionTimeoutMs: 50,
      scanTimeoutMs: 2,
      scanMaxIndex: 2,
    }),
    isStationError("output_unverified"),
  );
  assert.equal(stale.closeCalls, 1);
  assert.equal(stale.backingCount("stone"), 1);
  assert.ok(!stale.clicks.some((click) => click.slot === 1));
});

test("stonecutter auto scan stops on abort, lease check failure, timeout and closed window", async () => {
  const aborted = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 1)],
    stonecutterRecipes: {},
  });
  const controller = new AbortController();
  const pending = useStonecutter(
    aborted.skills,
    STATION_POS,
    "stone",
    "stone_bricks",
    1,
    {
      pollMs: 1,
      actionTimeoutMs: 100,
      scanTimeoutMs: 100,
      signal: controller.signal,
    },
  );
  setTimeout(() => controller.abort(new Error("cancelled during scan")), 5);
  await assert.rejects(pending, /cancelled during scan/);
  assert.equal(aborted.closeCalls, 1);
  assert.equal(aborted.bot.currentWindow, null);
  assert.ok(aborted.writes.length >= 1);
  assert.ok(!aborted.clicks.some((click) => click.slot === 1));

  const checked = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 1)],
    stonecutterRecipes: {},
  });
  await assert.rejects(
    useStonecutter(checked.skills, STATION_POS, "stone", "stone_bricks", 1, {
      pollMs: 1,
      actionTimeoutMs: 100,
      scanTimeoutMs: 100,
      check: () => {
        if (checked.writes.length >= 1)
          throw new Error("outside zone or stopped during scan");
      },
    }),
    /outside zone or stopped during scan/,
  );
  assert.equal(checked.closeCalls, 1);
  assert.equal(checked.bot.currentWindow, null);
  assert.ok(!checked.clicks.some((click) => click.slot === 1));

  const timed = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 1)],
    stonecutterRecipes: {},
  });
  await assert.rejects(
    useStonecutter(timed.skills, STATION_POS, "stone", "stone_bricks", 1, {
      pollMs: 1,
      actionTimeoutMs: 100,
      scanTimeoutMs: 100,
      timeoutMs: 10,
    }),
    isStationError("timeout"),
  );
  assert.equal(timed.closeCalls, 1);
  assert.equal(timed.backingCount("stone"), 1);

  const closed = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 1)],
    stonecutterRecipes: {
      0: { input: "stone", output: "cobblestone", count: 1 },
      1: { input: "stone", output: "stone_bricks", count: 1 },
    },
  });
  const originalWrite = closed.bot._client.write;
  closed.bot._client.write = (
    name: string,
    params: Record<string, unknown>,
  ) => {
    if (name === "enchant_item" && Number(params.enchantment) === 1) {
      closed.bot.currentWindow = null;
      return;
    }
    return originalWrite(name, params);
  };
  await assert.rejects(
    useStonecutter(closed.skills, STATION_POS, "stone", "stone_bricks", 1, {
      pollMs: 1,
      actionTimeoutMs: 50,
      scanTimeoutMs: 5,
    }),
    (error: unknown) => {
      assert.ok(error instanceof StationError);
      assert.equal(error.code, "window_unavailable");
      assert.equal(error.details?.reason, "window_closed_during_recipe_scan");
      assert.equal(error.details?.index, 1);
      return true;
    },
  );
  assert.equal(closed.writes.length, 1);
  assert.equal(closed.closeCalls, 0);
  assert.ok(!closed.clicks.some((click) => click.slot === 1));
});

test("stonecutter explicit recipeIndex takes precedence over automatic scanning", async () => {
  const env = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 1)],
    stonecutterRecipes: {
      0: { input: "stone", output: "stone_bricks", count: 1 },
      2: { input: "stone", output: "stone_slab", count: 2 },
    },
  });
  const receipt = await useStonecutter(
    env.skills,
    STATION_POS,
    "stone",
    "stone_slab",
    2,
    { recipeIndex: 2, pollMs: 1, actionTimeoutMs: 100 },
  );
  assert.equal(receipt.recipeIndex, 2);
  assert.equal(receipt.producedCount, 2);
  assert.deepEqual(
    env.writes.map((entry) => entry.params.enchantment),
    [2],
  );
});

test("stonecutter caches verified recipe indexes by version and rescans when stale", async () => {
  const version = "26.1-cache-test-stonecutter";
  const first = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 1)],
    stonecutterRecipes: {
      0: { input: "stone", output: "cobblestone", count: 1 },
      3: { input: "stone", output: "stone_bricks", count: 1 },
    },
  });
  first.bot.version = version;
  const r1 = await useStonecutter(
    first.skills,
    STATION_POS,
    "stone",
    "stone_bricks",
    1,
    { pollMs: 1, actionTimeoutMs: 100, scanTimeoutMs: 2 },
  );
  assert.equal(r1.recipeIndex, 3);
  assert.deepEqual(
    first.writes.map((entry) => entry.params.enchantment),
    [0, 1, 2, 3],
  );

  const second = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 1)],
    stonecutterRecipes: {
      3: { input: "stone", output: "stone_bricks", count: 1 },
    },
  });
  second.bot.version = version;
  const r2 = await useStonecutter(
    second.skills,
    STATION_POS,
    "stone",
    "stone_bricks",
    1,
    { pollMs: 1, actionTimeoutMs: 100, scanTimeoutMs: 2 },
  );
  assert.equal(r2.recipeIndex, 3);
  assert.deepEqual(
    second.writes.map((entry) => entry.params.enchantment),
    [3],
  );

  const moved = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 1)],
    stonecutterRecipes: {
      1: { input: "stone", output: "stone_bricks", count: 1 },
    },
  });
  moved.bot.version = version;
  const r3 = await useStonecutter(
    moved.skills,
    STATION_POS,
    "stone",
    "stone_bricks",
    1,
    { pollMs: 1, actionTimeoutMs: 100, scanTimeoutMs: 2 },
  );
  assert.equal(r3.recipeIndex, 1);
  assert.deepEqual(
    moved.writes.map((entry) => entry.params.enchantment),
    [3, 0, 1],
  );
});

test("stonecutter rejects a wrong result item without taking it", async () => {
  const env = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 1)],
    stonecutterRecipes: {
      0: { input: "stone", output: "cobblestone", count: 1 },
    },
  });
  await assert.rejects(
    useStonecutter(env.skills, STATION_POS, "stone", "stone_stairs", 1, {
      recipeIndex: 0,
      pollMs: 1,
      actionTimeoutMs: 50,
    }),
    isStationError("output_unverified"),
  );
  assert.equal(env.closeCalls, 1);
  // The wrong result was never clicked; only the placed stone was recovered.
  assert.ok(!env.clicks.some((click) => click.slot === 1));
  assert.equal(env.backingCount("stone"), 1);
});

test("stonecutter checks the selected recipe property and times out with bounded cleanup", async () => {
  const mismatchEnv = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 1)],
    stonecutterRecipes: {
      1: { input: "stone", output: "stone_stairs", count: 1, propertyIndex: 4 },
    },
  });
  await assert.rejects(
    useStonecutter(
      mismatchEnv.skills,
      STATION_POS,
      "stone",
      "stone_stairs",
      1,
      { recipeIndex: 1, pollMs: 1, actionTimeoutMs: 50 },
    ),
    isStationError("output_unverified"),
  );
  assert.equal(mismatchEnv.closeCalls, 1);
  assert.equal(mismatchEnv.backingCount("stone"), 1);

  const silentEnv = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 1)],
    stonecutterRecipes: {},
  });
  await assert.rejects(
    useStonecutter(
      silentEnv.skills,
      STATION_POS,
      "stone",
      "stone_stairs",
      1,
      { recipeIndex: 0, pollMs: 1, actionTimeoutMs: 15 },
    ),
    isStationError("timeout"),
  );
  assert.equal(silentEnv.closeCalls, 1);
  assert.equal(silentEnv.backingCount("stone"), 1);
});

test("missing or wrong station block returns missing_station before approach", async () => {
  const env = createEnv({
    station: "smithing_table",
    items: [makeItem("diamond_pickaxe", 1)],
  });
  env.skills.read = () => "air";
  await assert.rejects(
    useSmithingTable(
      env.skills,
      STATION_POS,
      "netherite_upgrade_smithing_template",
      "diamond_pickaxe",
      "netherite_ingot",
      "netherite_pickaxe",
    ),
    isStationError("missing_station"),
  );
  assert.equal(env.approachCalls, 0);
  assert.equal(env.activateCalls, 0);
});

test("smithing table runs the upgrade, repairs prismarine-windows legacy metadata, and verifies the receipt", async () => {
  const env = createEnv({
    station: "smithing_table",
    legacySmithingLayout: true,
    items: [
      makeItem("netherite_upgrade_smithing_template", 1),
      makeItem("diamond_pickaxe", 1),
      makeItem("netherite_ingot", 1),
      makeItem("dirt", 5),
    ],
    smithing: {
      template: "netherite_upgrade_smithing_template",
      base: "diamond_pickaxe",
      addition: "netherite_ingot",
      output: "netherite_pickaxe",
    },
  });
  const receipt = await useSmithingTable(
    env.skills,
    STATION_POS,
    "netherite_upgrade_smithing_template",
    "diamond_pickaxe",
    "netherite_ingot",
    "netherite_pickaxe",
    { pollMs: 1, actionTimeoutMs: 100 },
  );
  assert.equal(receipt.station, "smithing_table");
  assert.equal(receipt.output, "netherite_pickaxe");
  assert.deepEqual(receipt.inventoryDelta, {
    diamond_pickaxe: -1,
    netherite_ingot: -1,
    netherite_pickaxe: 1,
    netherite_upgrade_smithing_template: -1,
  });
  assert.equal(env.window.inventoryStart, 4);
  assert.equal(env.window.inventoryEnd, 40);
  assert.equal(env.window.craftingResultSlot, 3);
  assert.equal(env.closeCalls, 1);
  assert.equal(env.backingCount("diamond_pickaxe"), 0);
  assert.equal(env.backingCount("netherite_pickaxe"), 1);
  assert.equal(env.backingCount("netherite_upgrade_smithing_template"), 0);
});

test("smithing table reports missing ingredients, slot mismatch, wrong output and timeout with cleanup", async () => {
  const missing = createEnv({
    station: "smithing_table",
    items: [makeItem("diamond_pickaxe", 1), makeItem("netherite_ingot", 1)],
    smithing: {
      template: "netherite_upgrade_smithing_template",
      base: "diamond_pickaxe",
      addition: "netherite_ingot",
      output: "netherite_pickaxe",
    },
  });
  await assert.rejects(
    useSmithingTable(
      missing.skills,
      STATION_POS,
      "netherite_upgrade_smithing_template",
      "diamond_pickaxe",
      "netherite_ingot",
      "netherite_pickaxe",
    ),
    isStationError("missing_ingredient"),
  );
  assert.equal(missing.activateCalls, 0);

  const mismatch = createEnv({
    station: "smithing_table",
    slotsLength: 39,
    items: [
      makeItem("netherite_upgrade_smithing_template", 1),
      makeItem("diamond_pickaxe", 1),
      makeItem("netherite_ingot", 1),
    ],
  });
  await assert.rejects(
    useSmithingTable(
      mismatch.skills,
      STATION_POS,
      "netherite_upgrade_smithing_template",
      "diamond_pickaxe",
      "netherite_ingot",
      "netherite_pickaxe",
    ),
    isStationError("unsupported_window"),
  );
  assert.equal(mismatch.closeCalls, 1);
  assert.equal(mismatch.clicks.length, 0);

  const wrong = createEnv({
    station: "smithing_table",
    items: [
      makeItem("netherite_upgrade_smithing_template", 1),
      makeItem("diamond_pickaxe", 1),
      makeItem("netherite_ingot", 1),
    ],
    smithing: {
      template: "netherite_upgrade_smithing_template",
      base: "diamond_pickaxe",
      addition: "netherite_ingot",
      output: "netherite_pickaxe",
      wrongOutput: "stone",
    },
  });
  await assert.rejects(
    useSmithingTable(
      wrong.skills,
      STATION_POS,
      "netherite_upgrade_smithing_template",
      "diamond_pickaxe",
      "netherite_ingot",
      "netherite_pickaxe",
      { pollMs: 1, actionTimeoutMs: 50 },
    ),
    isStationError("output_unverified"),
  );
  assert.equal(wrong.closeCalls, 1);
  assert.ok(!wrong.clicks.some((click) => click.slot === 3));
  assert.equal(wrong.backingCount("diamond_pickaxe"), 1);
  assert.equal(wrong.backingCount("netherite_ingot"), 1);

  const silent = createEnv({
    station: "smithing_table",
    items: [
      makeItem("netherite_upgrade_smithing_template", 1),
      makeItem("diamond_pickaxe", 1),
      makeItem("netherite_ingot", 1),
    ],
    smithing: {
      template: "something_else",
      base: "diamond_pickaxe",
      addition: "netherite_ingot",
      output: "netherite_pickaxe",
    },
  });
  await assert.rejects(
    useSmithingTable(
      silent.skills,
      STATION_POS,
      "netherite_upgrade_smithing_template",
      "diamond_pickaxe",
      "netherite_ingot",
      "netherite_pickaxe",
      { pollMs: 1, actionTimeoutMs: 15 },
    ),
    isStationError("timeout"),
  );
  assert.equal(silent.closeCalls, 1);
  assert.equal(silent.backingCount("diamond_pickaxe"), 1);
  assert.equal(silent.backingCount("netherite_upgrade_smithing_template"), 1);
  assert.equal(silent.backingCount("netherite_ingot"), 1);
});

test("missing window, foreign window and wrong window type are typed and never click foreign inventory", async () => {
  const missingWindow = createEnv({
    station: "smithing_table",
    openWindow: false,
    items: [
      makeItem("netherite_upgrade_smithing_template", 1),
      makeItem("diamond_pickaxe", 1),
      makeItem("netherite_ingot", 1),
    ],
  });
  await assert.rejects(
    useSmithingTable(
      missingWindow.skills,
      STATION_POS,
      "netherite_upgrade_smithing_template",
      "diamond_pickaxe",
      "netherite_ingot",
      "netherite_pickaxe",
      { openTimeoutMs: 10, pollMs: 1 },
    ),
    isStationError("window_unavailable"),
  );
  assert.equal(missingWindow.clicks.length, 0);

  const foreign = createEnv({
    station: "smithing_table",
    items: [
      makeItem("netherite_upgrade_smithing_template", 1),
      makeItem("diamond_pickaxe", 1),
      makeItem("netherite_ingot", 1),
    ],
  });
  const chestWindow = { id: 99, type: "minecraft:chest", slots: [] };
  foreign.bot.currentWindow = chestWindow;
  await assert.rejects(
    useSmithingTable(
      foreign.skills,
      STATION_POS,
      "netherite_upgrade_smithing_template",
      "diamond_pickaxe",
      "netherite_ingot",
      "netherite_pickaxe",
    ),
    isStationError("window_unavailable"),
  );
  assert.equal(foreign.activateCalls, 0);
  assert.equal(foreign.closeCalls, 0);
  assert.equal(foreign.bot.currentWindow, chestWindow);
  assert.equal(foreign.clicks.length, 0);

  const wrongType = createEnv({
    station: "smithing_table",
    windowType: "minecraft:chest",
    items: [
      makeItem("netherite_upgrade_smithing_template", 1),
      makeItem("diamond_pickaxe", 1),
      makeItem("netherite_ingot", 1),
    ],
  });
  await assert.rejects(
    useSmithingTable(
      wrongType.skills,
      STATION_POS,
      "netherite_upgrade_smithing_template",
      "diamond_pickaxe",
      "netherite_ingot",
      "netherite_pickaxe",
      { pollMs: 1 },
    ),
    isStationError("unsupported_window"),
  );
  assert.equal(wrongType.clicks.length, 0);
  assert.equal(wrongType.closeCalls, 1);
  assert.deepEqual(wrongType.closedTypes, ["minecraft:chest"]);
});

test("exception in a mid-flow click closes the window and returns placed items", async () => {
  const env = createEnv({
    station: "smithing_table",
    items: [
      makeItem("netherite_upgrade_smithing_template", 1),
      makeItem("diamond_pickaxe", 1),
      makeItem("netherite_ingot", 1),
    ],
    smithing: {
      template: "netherite_upgrade_smithing_template",
      base: "diamond_pickaxe",
      addition: "netherite_ingot",
      output: "netherite_pickaxe",
    },
    throwOnce: ({ slot, button, mode, window }) =>
      mode === 0 &&
      button === 1 &&
      slot === 1 &&
      window.slots[0]?.name === "netherite_upgrade_smithing_template",
  });
  await assert.rejects(
    useSmithingTable(
      env.skills,
      STATION_POS,
      "netherite_upgrade_smithing_template",
      "diamond_pickaxe",
      "netherite_ingot",
      "netherite_pickaxe",
      { pollMs: 1 },
    ),
    isStationError("placement_failed"),
  );
  assert.equal(env.closeCalls, 1);
  assert.equal(env.bot.currentWindow, null);
  assert.equal(env.backingCount("netherite_upgrade_smithing_template"), 1);
  assert.equal(env.backingCount("diamond_pickaxe"), 1);
  assert.equal(env.backingCount("netherite_ingot"), 1);
  assert.equal(env.backingCount("netherite_pickaxe"), 0);
});

test("brewing stand transforms potions, loads fuel when needed, consumes ingredient, and verifies receipt", async () => {
  const env = createEnv({
    station: "brewing_stand",
    items: [
      makeItem("potion", 1),
      makeItem("potion", 1),
      makeItem("gunpowder", 1),
      makeItem("blaze_powder", 1),
    ],
    brew: { delayMs: 5, output: "splash_potion" },
  });
  const receipt = await useBrewingStand(
    env.skills,
    STATION_POS,
    "gunpowder",
    ["potion", "potion"],
    "splash_potion",
    { pollMs: 1, brewTimeoutMs: 300, settleMs: 5 },
  );
  assert.equal(receipt.station, "brewing_stand");
  assert.equal(receipt.bottles, 2);
  assert.deepEqual(receipt.inputBottles, ["potion", "potion"]);
  assert.deepEqual(receipt.outputItems, ["splash_potion", "splash_potion"]);
  assert.equal(receipt.outputItem, "splash_potion");
  assert.equal(receipt.outputVerified, true);
  assert.equal(receipt.fuelLoaded, true);
  assert.equal(receipt.fuelConsumed, true);
  assert.deepEqual(receipt.inventoryDelta, {
    blaze_powder: -1,
    gunpowder: -1,
    potion: -2,
    splash_potion: 2,
  });
  assert.equal(env.backingCount("splash_potion"), 2);
  assert.equal(env.backingCount("gunpowder"), 0);
  assert.equal(env.backingCount("blaze_powder"), 0);
  assert.equal(env.closeCalls, 1);
  assert.equal(env.brewCompleted, 1);
});

test("brewing stand reuses existing fuel and supports output omitted with explicit settlement", async () => {
  const env = createEnv({
    station: "brewing_stand",
    items: [
      potion("potion", 7),
      makeItem("nether_wart", 1),
      makeItem("blaze_powder", 1),
    ],
    brew: {
      delayMs: 5,
      transform: (item) =>
        item.name === "potion" ? potion("potion", 8) : item,
    },
  });
  // Put fuel directly in the station slot before opening to simulate an
  // already-fuelled stand; inventory needs no blaze powder for this path.
  const originalActivate = env.bot.activateBlock;
  env.bot.activateBlock = (block: any) => {
    originalActivate(block);
    if (env.bot.currentWindow) env.bot.currentWindow.slots[4] = makeItem("blaze_powder", 1);
  };
  const receipt = await useBrewingStand(
    env.skills,
    STATION_POS,
    "nether_wart",
    ["potion"],
    undefined,
    { pollMs: 1, brewTimeoutMs: 300, settleMs: 5 },
  );
  assert.equal(receipt.fuelLoaded, false);
  assert.equal(receipt.fuelConsumed, false);
  assert.equal(receipt.outputVerified, false);
  assert.deepEqual(receipt.outputItems, ["potion"]);
  assert.deepEqual(receipt.inventoryDelta, {
    nether_wart: -1,
  });
  assert.equal(env.backingCount("nether_wart"), 0);
  assert.equal(env.backingCount("potion"), 1);
  assert.equal(env.closeCalls, 1);
});

test("brewing stand verifies potion variants with a resolver and rejects opaque numeric components honestly", async () => {
  const resolver = (item: StationItem, info: { rawPotionId?: string | number }) =>
    info.rawPotionId === 7
      ? "water"
      : info.rawPotionId === 8
        ? "awkward"
        : undefined;

  const okEnv = createEnv({
    station: "brewing_stand",
    items: [
      potion("potion", 7),
      makeItem("nether_wart", 1),
      makeItem("blaze_powder", 1),
    ],
    brew: {
      delayMs: 5,
      transform: (item) =>
        item.name === "potion" ? potion("potion", 8) : item,
    },
  });
  const receipt = await useBrewingStand(
    okEnv.skills,
    STATION_POS,
    "nether_wart",
    ["water_bottle"],
    "awkward_potion",
    {
      pollMs: 1,
      brewTimeoutMs: 300,
      settleMs: 5,
      resolvePotionVariant: resolver,
    },
  );
  assert.equal(receipt.outputVerified, true);
  assert.equal(receipt.variantVerified, true);
  assert.deepEqual(receipt.outputItems, ["potion"]);
  assert.deepEqual(receipt.inventoryDelta, {
    blaze_powder: -1,
    nether_wart: -1,
  });

  const opaqueEnv = createEnv({
    station: "brewing_stand",
    items: [
      potion("potion", 7),
      makeItem("nether_wart", 1),
      makeItem("blaze_powder", 1),
    ],
    brew: {
      delayMs: 5,
      transform: (item) =>
        item.name === "potion" ? potion("potion", 8) : item,
    },
  });
  await assert.rejects(
    useBrewingStand(
      opaqueEnv.skills,
      STATION_POS,
      "nether_wart",
      ["water_bottle"],
      "awkward_potion",
      { pollMs: 1, actionTimeoutMs: 20, brewTimeoutMs: 100, settleMs: 5 },
    ),
    (error: unknown) => {
      assert.ok(error instanceof StationError);
      assert.equal(error.code, "output_unverified");
      assert.equal(error.details?.reason, "potion_variant_unverified");
      assert.equal(error.details?.phase, "input");
      return true;
    },
  );
  assert.equal(opaqueEnv.closeCalls, 1);
  assert.equal(opaqueEnv.backingCount("potion"), 1);
  assert.equal(opaqueEnv.backingCount("nether_wart"), 1);
  assert.equal(opaqueEnv.backingCount("blaze_powder"), 1);
  assert.equal(opaqueEnv.brewStarted, 0);

  const info = inspectPotionItem(potion("potion", 7));
  assert.equal(info.hasPotionContents, true);
  assert.equal(info.readable, false);
  assert.equal(info.rawPotionId, 7);
});

test("26.1 numeric potion registry ids resolve only with the verified version while string/NBT variants stay readable", () => {
  const water = inspectPotionItem(potion("potion", 0), "26.1");
  assert.equal(water.hasPotionContents, true);
  assert.equal(water.rawPotionId, 0);
  assert.equal(water.variant, "water");
  assert.equal(water.readable, true);
  assert.equal(water.source, "registry");
  assert.equal(inspectPotionItem(potion("potion", 3), "26.1").variant, "awkward");
  assert.equal(inspectPotionItem(potion("potion", 24), "26.1").variant, "healing");
  assert.equal(inspectPotionItem(potion("potion", 45), "26.1").variant, "infested");
  assert.equal(inspectPotionItem(potion("potion", 0)).readable, false);
  assert.equal(inspectPotionItem(potion("potion", 3), "1.21.11").readable, false);
  const unknown = inspectPotionItem(potion("potion", 999), "26.1");
  assert.equal(unknown.readable, false);
  assert.equal(unknown.rawPotionId, 999);

  const stringComponent = makeItem("potion", 1, {
    stackSize: 1,
    components: [
      { type: "potion_contents", data: { potion: "minecraft:healing" } },
    ],
  });
  const fromComponent = inspectPotionItem(stringComponent);
  assert.equal(fromComponent.readable, true);
  assert.equal(fromComponent.variant, "healing");
  assert.equal(fromComponent.source, "component");

  const legacy = makeItem("potion", 1, {
    stackSize: 1,
    nbt: { Potion: "minecraft:awkward" },
  });
  const fromNbt = inspectPotionItem(legacy);
  assert.equal(fromNbt.readable, true);
  assert.equal(fromNbt.variant, "awkward");
  assert.equal(fromNbt.source, "nbt");
});

test("brewing verifies 26.1 numeric potion variants without a custom resolver", async () => {
  const env = createEnv({
    station: "brewing_stand",
    items: [
      potion("potion", 0),
      makeItem("nether_wart", 1),
      makeItem("blaze_powder", 1),
    ],
    brew: {
      delayMs: 5,
      transform: (item) =>
        item.name === "potion" ? potion("potion", 3) : item,
    },
  });
  env.bot.version = "26.1";
  const receipt = await useBrewingStand(
    env.skills,
    STATION_POS,
    "nether_wart",
    ["water_bottle"],
    "awkward_potion",
    { pollMs: 1, actionTimeoutMs: 100, brewTimeoutMs: 300, settleMs: 5 },
  );
  assert.equal(receipt.outputVerified, true);
  assert.equal(receipt.variantVerified, true);
  assert.deepEqual(receipt.outputItems, ["potion"]);
  assert.deepEqual(receipt.inventoryDelta, {
    blaze_powder: -1,
    nether_wart: -1,
  });
  assert.equal(env.closeCalls, 1);
});

test("brewing stand reports wrong output, missing fuel, timeout and closes with cleanup", async () => {
  const wrong = createEnv({
    station: "brewing_stand",
    items: [
      makeItem("potion", 1),
      makeItem("gunpowder", 1),
      makeItem("blaze_powder", 1),
    ],
    brew: { delayMs: 5, wrongOutput: "lingering_potion" },
  });
  await assert.rejects(
    useBrewingStand(
      wrong.skills,
      STATION_POS,
      "gunpowder",
      ["potion"],
      "splash_potion",
      { pollMs: 1, brewTimeoutMs: 200, settleMs: 5 },
    ),
    isStationError("output_unverified"),
  );
  assert.equal(wrong.closeCalls, 1);
  assert.equal(wrong.backingCount("gunpowder"), 0);
  assert.equal(wrong.backingCount("blaze_powder"), 0);
  assert.equal(wrong.backingCount("lingering_potion"), 1);

  const noFuel = createEnv({
    station: "brewing_stand",
    items: [makeItem("potion", 1), makeItem("gunpowder", 1)],
    brew: { delayMs: 5, output: "splash_potion" },
  });
  await assert.rejects(
    useBrewingStand(
      noFuel.skills,
      STATION_POS,
      "gunpowder",
      ["potion"],
      "splash_potion",
      { pollMs: 1, brewTimeoutMs: 100, settleMs: 5 },
    ),
    isStationError("missing_ingredient"),
  );
  assert.equal(noFuel.closeCalls, 1);
  assert.equal(noFuel.backingCount("potion"), 1);
  assert.equal(noFuel.backingCount("gunpowder"), 1);

  const timeout = createEnv({
    station: "brewing_stand",
    items: [
      makeItem("potion", 1),
      makeItem("gunpowder", 1),
      makeItem("blaze_powder", 1),
    ],
    brew: { delayMs: 5, wrongOutput: "lingering_potion", neverComplete: true },
  });
  await assert.rejects(
    useBrewingStand(
      timeout.skills,
      STATION_POS,
      "gunpowder",
      ["potion"],
      "splash_potion",
      { pollMs: 1, brewTimeoutMs: 15, settleMs: 5 },
    ),
    isStationError("timeout"),
  );
  assert.equal(timeout.closeCalls, 1);
  assert.equal(timeout.backingCount("potion"), 1);
  assert.equal(timeout.backingCount("gunpowder"), 1);
  assert.equal(timeout.backingCount("blaze_powder"), 1);
});

test("brewing stand rejects occupied bottle slots without touching existing contents", async () => {
  const env = createEnv({
    station: "brewing_stand",
    items: [makeItem("potion", 1), makeItem("gunpowder", 1), makeItem("blaze_powder", 1)],
    brew: { delayMs: 5, output: "splash_potion" },
  });
  const originalActivate = env.bot.activateBlock;
  env.bot.activateBlock = (block: any) => {
    originalActivate(block);
    if (env.bot.currentWindow)
      env.bot.currentWindow.slots[0] = makeItem("potion", 1);
  };
  await assert.rejects(
    useBrewingStand(
      env.skills,
      STATION_POS,
      "gunpowder",
      ["potion"],
      "splash_potion",
      { pollMs: 1 },
    ),
    isStationError("placement_failed"),
  );
  assert.equal(env.closeCalls, 1);
  assert.equal(env.clicks.length, 0);
  assert.equal(env.backingCount("potion"), 1);
});

test("check, lease and abort hooks stop interactions and still close the window", async () => {
  const env = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 1)],
    stonecutterRecipes: {
      0: { input: "stone", output: "stone_stairs", count: 1 },
    },
  });
  let calls = 0;
  await assert.rejects(
    useStonecutter(env.skills, STATION_POS, "stone", "stone_stairs", 1, {
      recipeIndex: 0,
      pollMs: 1,
      check: () => {
        calls++;
        if (calls > 4) throw new Error("outside zone or stopped");
      },
    }),
    /outside zone or stopped/,
  );
  assert.equal(env.closeCalls, 1);
  assert.equal(env.bot.currentWindow, null);

  const aborted = createEnv({
    station: "brewing_stand",
    items: [
      makeItem("potion", 1),
      makeItem("gunpowder", 1),
      makeItem("blaze_powder", 1),
    ],
    brew: { delayMs: 100, output: "splash_potion" },
  });
  const controller = new AbortController();
  const pending = useBrewingStand(
    aborted.skills,
    STATION_POS,
    "gunpowder",
    ["potion"],
    "splash_potion",
    { pollMs: 1, brewTimeoutMs: 1000, signal: controller.signal },
  );
  setTimeout(() => controller.abort(new Error("cancelled by test")), 5);
  await assert.rejects(pending, /cancelled by test/);
  assert.equal(aborted.closeCalls, 1);
  assert.equal(aborted.brewCompleted, 0);

  const lease = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 1)],
    stonecutterRecipes: {
      0: { input: "stone", output: "stone_stairs", count: 1 },
    },
  });
  await assert.rejects(
    useStonecutter(lease.skills, STATION_POS, "stone", "stone_stairs", 1, {
      recipeIndex: 0,
      pollMs: 1,
      lease: {
        check: () => {
          throw new Error("control lease is stale");
        },
      },
    }),
    /control lease is stale/,
  );
  assert.equal(lease.activateCalls, 0);
  assert.equal(lease.closeCalls, 0);
});

test("invalid counts and bottle lists fail typed before touching the station", async () => {
  const env = createEnv({
    station: "brewing_stand",
    items: [makeItem("potion", 4), makeItem("gunpowder", 1)],
  });
  await assert.rejects(
    useStonecutter(env.skills, STATION_POS, "stone", "stone_stairs", 0, {
      recipeIndex: 0,
    }),
    isStationError("invalid_request"),
  );
  await assert.rejects(
    useBrewingStand(
      env.skills,
      STATION_POS,
      "gunpowder",
      ["potion", "potion", "potion", "potion"],
      "splash_potion",
    ),
    isStationError("invalid_request"),
  );
  await assert.rejects(
    useBrewingStand(
      env.skills,
      STATION_POS,
      "gunpowder",
      ["stone"],
      "splash_potion",
    ),
    isStationError("invalid_request"),
  );
  assert.equal(env.activateCalls, 0);
});

test("stonecutter detects an input shortage before taking the first result", async () => {
  const env = createEnv({
    station: "stonecutter",
    items: [makeItem("stone", 1)],
    stonecutterRecipes: {
      0: { input: "stone", output: "stone_stairs", count: 1 },
    },
  });
  await assert.rejects(
    useStonecutter(env.skills, STATION_POS, "stone", "stone_stairs", 2, {
      recipeIndex: 0,
      pollMs: 1,
      actionTimeoutMs: 50,
    }),
    (error: unknown) => {
      assert.ok(error instanceof StationError);
      assert.equal(error.code, "missing_ingredient");
      assert.equal(error.details?.need, 2);
      return true;
    },
  );
  assert.equal(env.closeCalls, 1);
  assert.equal(env.backingCount("stone"), 1);
  assert.equal(env.backingCount("stone_stairs"), 0);
  assert.ok(!env.clicks.some((click) => click.slot === 1));
});

test("receipt verification rejects an unexpected inventory item change", async () => {
  const env = createEnv({
    station: "smithing_table",
    items: [
      makeItem("netherite_upgrade_smithing_template", 1),
      makeItem("diamond_pickaxe", 1),
      makeItem("netherite_ingot", 1),
    ],
    smithing: {
      template: "netherite_upgrade_smithing_template",
      base: "diamond_pickaxe",
      addition: "netherite_ingot",
      output: "netherite_pickaxe",
    },
  });
  let injected = false;
  const originalClick = env.bot.clickWindow;
  env.bot.clickWindow = (...args: any[]) => {
    const result = originalClick(...args);
    if (!injected && env.window) {
      injected = true;
      env.window.slots[39] = makeItem("diamond", 1);
    }
    return result;
  };
  await assert.rejects(
    useSmithingTable(
      env.skills,
      STATION_POS,
      "netherite_upgrade_smithing_template",
      "diamond_pickaxe",
      "netherite_ingot",
      "netherite_pickaxe",
      { pollMs: 1, actionTimeoutMs: 50 },
    ),
    (error: unknown) => {
      assert.ok(error instanceof StationError);
      assert.equal(error.code, "output_unverified");
      assert.match(error.message, /inventory receipt mismatch/);
      return true;
    },
  );
  assert.equal(env.closeCalls, 1);
});

test("brewing without an expected output refuses to claim an unobservable transformation", async () => {
  const env = createEnv({
    station: "brewing_stand",
    items: [
      makeItem("potion", 1),
      makeItem("gunpowder", 1),
      makeItem("blaze_powder", 1),
    ],
    brew: {
      delayMs: 5,
      // Same item name, no components change, and no progress properties.
      consumeIngredient: true,
      consumeFuel: false,
      emitProgress: false,
    },
  });
  await assert.rejects(
    useBrewingStand(
      env.skills,
      STATION_POS,
      "gunpowder",
      ["potion"],
      undefined,
      { pollMs: 1, brewTimeoutMs: 100, settleMs: 5 },
    ),
    isStationError("output_unverified"),
  );
  assert.equal(env.closeCalls, 1);
});

test("brewing waits for the server slot sync instead of trusting Mineflayer's component-less placement prediction", async () => {
  const env = createEnv({
    station: "brewing_stand",
    items: [
      potion("potion", 7),
      makeItem("nether_wart", 1),
      makeItem("blaze_powder", 1),
    ],
    brew: {
      delayMs: 5,
      transform: (item) =>
        item.name === "potion" ? potion("potion", 8) : item,
    },
  });
  const originalClick = env.bot.clickWindow;
  env.bot.clickWindow = (slot: number, button: number, mode: number) => {
    const result = originalClick(slot, button, mode);
    if (
      slot === 0 &&
      button === 1 &&
      mode === 0 &&
      env.bot.currentWindow?.type === "minecraft:brewing_stand" &&
      env.bot.currentWindow.slots[0]?.name === "potion"
    ) {
      // prismarine-windows' right-click prediction copies type/count/nbt but
      // drops data components; the server's set_slot restores them later.
      env.bot.currentWindow.slots[0] = { ...env.bot.currentWindow.slots[0], components: [] };
      setTimeout(() => {
        if (env.bot.currentWindow?.slots[0]?.name === "potion")
          env.bot.currentWindow.slots[0] = potion("potion", 7);
      }, 10);
    }
    return result;
  };
  const receipt = await useBrewingStand(
    env.skills,
    STATION_POS,
    "nether_wart",
    ["water_bottle"],
    "awkward_potion",
    {
      pollMs: 1,
      actionTimeoutMs: 200,
      brewTimeoutMs: 300,
      settleMs: 5,
      resolvePotionVariant: (_item, info) =>
        info.rawPotionId === 7 ? "water" : info.rawPotionId === 8 ? "awkward" : undefined,
    },
  );
  assert.equal(receipt.variantVerified, true);
  assert.equal(env.closeCalls, 1);
  assert.deepEqual(receipt.inventoryDelta, {
    blaze_powder: -1,
    nether_wart: -1,
  });
});

test("brewing accepts a numeric bottle count and options in the optional output position", async () => {
  const env = createEnv({
    station: "brewing_stand",
    items: [
      makeItem("potion", 1),
      makeItem("gunpowder", 1),
      makeItem("blaze_powder", 1),
    ],
    brew: { delayMs: 5, output: "splash_potion" },
  });
  const receipt = await useBrewingStand(
    env.skills,
    STATION_POS,
    "gunpowder",
    1,
    { pollMs: 1, brewTimeoutMs: 200, settleMs: 5 },
  );
  assert.equal(receipt.bottles, 1);
  assert.deepEqual(receipt.inputBottles, ["potion"]);
  assert.deepEqual(receipt.outputItems, ["splash_potion"]);
  assert.equal(receipt.outputVerified, false);
  assert.equal(env.closeCalls, 1);
});
