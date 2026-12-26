import { test } from "node:test";
import assert from "node:assert/strict";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { setTimeout as delay } from "node:timers/promises";
import { offlineWorld } from "./offline-world.ts";
import {
  Skills,
  bindBotSupervisor,
  supervisorForBot,
} from "../src/skills.ts";
import {
  ControlStaleError,
  createControlSupervisor,
  type ControlLease,
  type ControlSupervisor,
} from "../src/supervisor.ts";
import { eatOnce, eating } from "../src/meal.ts";
import { collectOre } from "../src/ore-pickup.ts";
import { fetchWater } from "../src/irrigation.ts";
import { Survival, tendCrop, tendWheat } from "../src/survival.ts";
import { levelGround } from "../src/house-ground.ts";
import {
  finishHouseCell,
  placeHouseCell,
  rollbackPlaced,
  runHouseBuildSlice,
} from "../src/house-place.ts";
import {
  buildPlan,
  houseBuildStep,
  initialBuildJournal,
  type HouseBuildIO,
} from "../src/house-build.ts";
import { harvestHomeCrop, harvestHomeWheat } from "../src/house-farm.ts";
import { Store } from "../src/store.ts";

const zone = {
  build: [-20, 0, -20, 20, 80, 20] as [number, number, number, number, number, number],
  mine: [-20, 0, -20, 20, 80, 20] as [number, number, number, number, number, number],
  travel: [-30, 0, -30, 30, 90, 30] as [number, number, number, number, number, number],
  home: [0, 10, 0] as [number, number, number],
  dimension: "overworld",
};

async function waitFor(condition: () => boolean, ms = 1500) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (condition()) return;
    await delay(5);
  }
  assert.fail("condition was not met in time");
}

function outcome<T>(promise: Promise<T>) {
  return promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
}

class FakeMovements {
  canDig = true;
  allow1by1towers = true;
  allowParkour = true;
  canOpenDoors = true;
  scafoldingBlocks: number[] = [];
  exclusionAreasStep: unknown[] = [];
  exclusionAreasBreak: unknown[] = [];
  exclusionAreasPlace: unknown[] = [];
  maxDropDown = 3;
  infiniteLiquidDropdownDistance = true;
  constructor(_b: unknown) {}
  getBlock(p: unknown) {
    return { name: "air", position: p, boundingBox: "empty" };
  }
  getNeighbors() {
    return [];
  }
}

function mealRig(options: { manual?: boolean } = {}) {
  const stacks = [{ name: "bread", count: 3, slot: 44, stackSize: 64 }];
  const state = {
    equips: 0,
    consumes: 0,
    deactivates: 0,
    cleared: 0,
    started: false,
    resolveConsume: undefined as (() => void) | undefined,
  };
  const bot: Record<string, any> = {
    quickBarSlot: 2,
    food: 17,
    health: 20,
    heldItem: null as any,
    inventory: {
      items: () => stacks.map((stack) => ({ ...stack })),
      slots: [],
    },
    setQuickBarSlot(slot: number) {
      bot.quickBarSlot = slot;
    },
    equip: async (item: unknown) => {
      state.equips++;
      bot.heldItem = item;
      bot.quickBarSlot = 6;
    },
    consume: () => {
      state.consumes++;
      state.started = true;
      if (options.manual)
        return new Promise<void>((resolve) => {
          state.resolveConsume = () => {
            stacks[0].count--;
            bot.food = Math.min(20, bot.food + 5);
            resolve();
          };
        });
      stacks[0].count--;
      bot.food = Math.min(20, bot.food + 5);
      return Promise.resolve();
    },
    deactivateItem() {
      state.deactivates++;
    },
    clearControlStates() {
      state.cleared++;
    },
  };
  return {
    bot,
    state,
    food: { name: "bread", slot: 44, stackSize: 64 } as never,
  };
}

test("standalone eatOnce acquires a use lease, releases it, and preemption interrupts the meal", async () => {
  {
    const supervisor = createControlSupervisor();
    const { bot, food } = mealRig();
    let seen: ControlLease | undefined;
    const equip = bot.equip;
    bot.equip = async (item: unknown) => {
      seen = supervisor.holder("bot");
      await equip(item);
    };
    assert.equal(await eatOnce(bot as unknown as Bot, food, () => true, supervisor), true);
    assert.equal(seen?.category, "use");
    assert.equal(seen?.label, "eat");
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);
    supervisor.close();
  }
  {
    const supervisor = createControlSupervisor();
    const { bot, state, food } = mealRig({ manual: true });
    const result = outcome(eatOnce(bot as unknown as Bot, food, () => true, supervisor));
    await waitFor(
      () =>
        state.started &&
        supervisor.holder("bot")?.category === "use" &&
        supervisor.holder("bot")?.label === "eat",
    );
    const guard = supervisor.acquire({
      owner: "guard",
      category: "attack",
      label: "defense",
      preempt: true,
    });
    const settled = await result;
    assert.equal(settled.ok, false);
    assert.ok(settled.error instanceof ControlStaleError);
    assert.equal(settled.error.reason, "preempted");
    assert.match(settled.error.message, /use stopped/);
    assert.ok(state.deactivates >= 1, "preemption deactivates the held food");
    assert.equal(bot.quickBarSlot, 2, "previous hotbar slot is restored");
    assert.equal(eating(bot as unknown as Bot), false);
    assert.equal(supervisor.holder("bot"), guard);
    guard.release();
    assert.equal(supervisor.leases.length, 0);
    state.resolveConsume?.();
    supervisor.close();
  }
});

test("standalone collectOre uses the bot binding, checks cancellation and releases its lease", async () => {
  {
    const supervisor = createControlSupervisor();
    const bot = { entity: { position: new Vec3(0, 64, 0) }, clearControlStates() {} };
    bindBotSupervisor(bot as unknown as Bot, supervisor);
    assert.equal(supervisorForBot(bot as unknown as Bot), supervisor);
    let seen: ControlLease | undefined;
    const s = {
      b: bot,
      supervisor: undefined,
      check() {},
      count() {
        seen = supervisor.holder("bot");
        return 1;
      },
    } as unknown as Skills;
    assert.equal(
      await collectOre(s, new Vec3(2, 64, 2), "raw_iron", 0, () => true),
      1,
    );
    assert.equal(seen?.category, "move");
    assert.equal(seen?.label, "collect-ore");
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);
    supervisor.close();
  }
  {
    const supervisor = createControlSupervisor();
    let cleared = 0;
    const bot: Record<string, any> = {
      entity: { position: new Vec3(0, 64, 0) },
      clearControlStates() {
        cleared++;
      },
    };
    bindBotSupervisor(bot as unknown as Bot, supervisor);
    const s = {
      b: bot,
      check() {},
      count: () => 0,
    } as unknown as Skills;
    const result = outcome(
      collectOre(s, new Vec3(2, 64, 2), "raw_iron", 0, () => true),
    );
    await waitFor(
      () =>
        supervisor.holder("bot")?.category === "move" &&
        supervisor.holder("bot")?.label === "collect-ore",
    );
    const guard = supervisor.acquire({
      owner: "guard",
      category: "attack",
      label: "defense",
      preempt: true,
    });
    const settled = await result;
    assert.equal(settled.ok, false);
    assert.ok(settled.error instanceof ControlStaleError);
    assert.match(settled.error.message, /movement stopped/);
    assert.ok(cleared >= 1);
    assert.equal(supervisor.holder("bot"), guard);
    guard.release();
    assert.equal(supervisor.leases.length, 0);
    supervisor.close();
  }
});

function pondRig(options: { supervisor?: ControlSupervisor; bind?: boolean } = {}) {
  const { data, w, set } = offlineWorld();
  const p = new Vec3(5, 64, 5);
  const bank = p.offset(-1, 1, 0);
  for (let x = -2; x <= 2; x++)
    for (let z = -2; z <= 2; z++) {
      set(p.offset(x, -1, z), "dirt");
      set(p.offset(x, 0, z), "grass_block");
    }
  for (const q of [p, p.offset(0, 0, 1), p.offset(1, 0, 0)]) set(q, "water");
  const state = {
    clicks: 0,
    deactivates: 0,
    equips: 0,
    looks: 0,
    cleared: 0,
  };
  const bot: Record<string, any> = {
    world: w,
    registry: data,
    entity: { position: bank.offset(0.5, 0, 0.5), onGround: true },
    blockAt: (q: Vec3) => w.getBlock(q),
    findBlocks: () => [p.offset(0, 0, 1), p],
    inventory: { items: () => [{ name: "bucket" }] },
    heldItem: { name: "bucket" },
    equip: async () => {
      state.equips++;
    },
    lookAt: async () => {
      state.looks++;
    },
    activateItem: () => {
      state.clicks++;
    },
    deactivateItem: () => {
      state.deactivates++;
    },
    clearControlStates: () => {
      state.cleared++;
    },
  };
  if (options.supervisor && options.bind)
    bindBotSupervisor(bot as unknown as Bot, options.supervisor);
  const s: Record<string, any> = {
    b: bot,
    supervisor:
      options.supervisor && !options.bind ? options.supervisor : undefined,
    z: zone,
    read: (q: Vec3) => w.getBlock(q)?.name,
    check() {},
    threat: () => false,
    canChange: () => true,
    count: (n: string) => (n === "bucket" ? 1 - state.clicks : state.clicks),
    go: async () => {},
  };
  return { p, bank, s: s as unknown as Skills, bot, state };
}

test("fetchWater leases bucket use, deactivates on preemption and releases", async () => {
  {
    const supervisor = createControlSupervisor();
    const { p, s, state } = pondRig({ supervisor, bind: true });
    let seen: ControlLease | undefined;
    const bot: any = s.b;
    const equip = bot.equip;
    bot.equip = async () => {
      seen = supervisor.holder("bot");
      await equip();
    };
    assert.equal(await fetchWater(s, p), true);
    assert.equal(state.clicks, 1);
    assert.equal(state.deactivates, 1);
    assert.equal(seen?.category, "use");
    assert.equal(seen?.label, "fetch-water");
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);
    supervisor.close();
  }
  {
    const supervisor = createControlSupervisor();
    const { p, s, state } = pondRig({ supervisor, bind: false });
    const result = outcome(fetchWater(s, p));
    await waitFor(
      () =>
        state.clicks === 1 &&
        supervisor.holder("bot")?.category === "use" &&
        supervisor.holder("bot")?.label === "fetch-water",
    );
    const guard = supervisor.acquire({
      owner: "guard",
      category: "attack",
      label: "defense",
      preempt: true,
    });
    const settled = await result;
    assert.equal(settled.ok, false);
    assert.ok(settled.error instanceof ControlStaleError);
    assert.match(settled.error.message, /use stopped/);
    assert.ok(state.deactivates >= 1);
    assert.ok(state.cleared >= 1);
    assert.equal(supervisor.holder("bot"), guard);
    guard.release();
    assert.equal(supervisor.leases.length, 0);
    supervisor.close();
  }
});

function levelRig(manual = false) {
  const target = new Vec3(2, 64, 2);
  const state = {
    dug: 0,
    stopped: 0,
    equips: 0,
    cleared: 0,
    started: false,
    resolveDig: undefined as (() => void) | undefined,
  };
  let present = true;
  const block = {
    name: "dirt",
    position: target,
    boundingBox: "block",
    getProperties: () => ({}),
  };
  const bot: Record<string, any> = {
    entity: {
      position: new Vec3(1.5, 64, 2.5),
      isInWater: false,
    },
    health: 20,
    food: 20,
    inventory: {
      items: () => [{ name: "iron_shovel", count: 1 }],
      emptySlotCount: () => 27,
    },
    blockAt: (q: Vec3) =>
      present && q.equals(target)
        ? block
        : { name: "air", position: q, boundingBox: "empty", getProperties: () => ({}) },
    equip: async () => {
      state.equips++;
    },
    dig: (blk: unknown) => {
      state.dug++;
      state.started = true;
      bot.targetDigBlock = blk;
      if (manual)
        return new Promise<void>((resolve) => {
          state.resolveDig = () => {
            present = false;
            bot.targetDigBlock = undefined;
            resolve();
          };
        });
      present = false;
      return Promise.resolve();
    },
    stopDigging: () => {
      state.stopped++;
      bot.targetDigBlock = undefined;
    },
    clearControlStates: () => {
      state.cleared++;
    },
  };
  return { target, state, bot, setPresent: (v: boolean) => (present = v) };
}

test("levelGround acquires a dig lease, uses cleanup actions and releases on success/error", async () => {
  {
    const supervisor = createControlSupervisor();
    const { target, state, bot } = levelRig();
    const skills = {
      b: bot,
      z: zone,
      supervisor,
      read: (p: Vec3) => bot.blockAt(p)?.name,
      check() {},
      threat: () => false,
      count: () => 0,
    } as unknown as Skills;
    let seen: ControlLease | undefined;
    const equip = bot.equip;
    bot.equip = async () => {
      seen = supervisor.holder("bot");
      await equip();
    };
    const result = await levelGround(
      { cut: [[2, 64, 2]], fill: [] },
      {
        bot: bot as unknown as Bot,
        skills,
        floor: 64,
        stand: () => true,
        halted: () => false,
        over: () => false,
        filling: () => "dirt",
        place: async () => {},
      },
    );
    assert.equal(result, undefined);
    assert.equal(state.dug, 1);
    assert.equal(state.stopped, 0);
    assert.equal(seen?.category, "dig");
    assert.equal(seen?.label, "level-ground");
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);
    supervisor.close();
  }
  {
    const supervisor = createControlSupervisor();
    const { state, bot } = levelRig(true);
    const skills = {
      b: bot,
      z: zone,
      read: (p: Vec3) => bot.blockAt(p)?.name,
      check() {},
      threat: () => false,
      count: () => 0,
    } as unknown as Skills;
    bindBotSupervisor(bot as unknown as Bot, supervisor);
    const result = outcome(
      levelGround(
        { cut: [[2, 64, 2]], fill: [] },
        {
          bot: bot as unknown as Bot,
          skills,
          floor: 64,
          stand: () => true,
          halted: () => false,
          over: () => false,
          filling: () => "dirt",
          place: async () => {},
        },
      ),
    );
    await waitFor(
      () =>
        state.started &&
        supervisor.holder("bot")?.category === "dig" &&
        supervisor.holder("bot")?.label === "level-ground",
    );
    const guard = supervisor.acquire({
      owner: "guard",
      category: "attack",
      label: "defense",
      preempt: true,
    });
    const settled = await result;
    assert.equal(settled.ok, false);
    assert.ok(settled.error instanceof ControlStaleError);
    assert.match(settled.error.message, /dig stopped/);
    assert.equal(state.stopped, 1);
    assert.equal(supervisor.holder("bot"), guard);
    guard.release();
    assert.equal(supervisor.leases.length, 0);
    state.resolveDig?.();
    supervisor.close();
  }
});

function housePlaceRig(options: { present?: boolean } = {}) {
  const target = new Vec3(2, 64, 2);
  const state = {
    stopped: 0,
    deactivates: 0,
    cleared: 0,
    activates: 0,
    resolves: [] as (() => void)[],
  };
  let present = options.present ?? true;
  let opened = false;
  const bot: Record<string, any> = {
    entity: { position: new Vec3(1.5, 64, 2.5) },
    health: 20,
    food: 20,
    inventory: {
      slots: Array.from({ length: 46 }, () => null),
      emptySlotCount: () => 36,
      items: () => [{ name: "poppy", count: 1 }],
    },
    blockAt: (q: Vec3) => {
      if (q.equals(target)) {
        if (opened)
          return {
            name: "potted_poppy",
            position: q,
            stateId: 2,
            getProperties: () => ({}),
          };
        return {
          name: present ? "oak_planks" : "flower_pot",
          position: q,
          stateId: 1,
          getProperties: () => ({ occupied: "false", open: "false" }),
        };
      }
      return {
        name: "air",
        position: q,
        boundingBox: "empty",
        getProperties: () => ({}),
      };
    },
    canSeeBlock: () => true,
    equip: async () => {},
    lookAt: async () => {},
    dig: () => {
      state.stopped = state.stopped;
      return new Promise<void>((resolve, reject) => {
        bot.targetDigBlock = {};
        (bot as any)._rejectDig = reject;
        (bot as any)._resolveDig = () => {
          present = false;
          bot.targetDigBlock = undefined;
          resolve();
        };
      });
    },
    stopDigging: () => {
      state.stopped++;
      bot.targetDigBlock = undefined;
      (bot as any)._rejectDig?.(Error("digging stopped"));
    },
    deactivateItem: () => {
      state.deactivates++;
    },
    clearControlStates: () => {
      state.cleared++;
    },
    activateBlock: () => {
      state.activates++;
      return new Promise<void>((resolve) => {
        state.resolves.push(() => {
          opened = true;
          resolve();
        });
      });
    },
    setQuickBarSlot: () => {},
    unequip: async () => {},
  };
  return { target, bot, state };
}

test("house placement helpers lease their actions, evaluate cancellation and release", async () => {
  {
    const supervisor = createControlSupervisor();
    const placeBot: Record<string, any> = {
      entity: { position: new Vec3(1.5, 64, 2.5) },
      health: 20,
      food: 20,
      inventory: {
        items: () => [],
        slots: [],
        emptySlotCount: () => 36,
      },
      blockAt: (q: Vec3) => ({
        name: "air",
        position: q,
        boundingBox: "empty",
        getProperties: () => ({}),
      }),
      deactivateItem: () => {},
      clearControlStates: () => {},
    };
    const skills = {
      b: placeBot,
      z: zone,
      supervisor,
      read: (p: Vec3) => placeBot.blockAt(p)?.name,
      count: (name: string) => (name === "poppy" ? 1 : 0),
      check() {},
      threat: () => false,
    } as unknown as Skills;
    const cell = {
      at: [2, 64, 2],
      local: [2, 64, 2],
      name: "stone",
      state: {},
      phase: "temporary",
    } as never;
    let seen: ControlLease | undefined;
    const blockAt = placeBot.blockAt;
    placeBot.blockAt = (q: Vec3) => {
      if (!seen) seen = supervisor.holder("bot");
      return blockAt(q);
    };
    await assert.rejects(
      placeHouseCell(placeBot as unknown as Bot, skills, cell, "stone"),
      /no legal placement/,
    );
    assert.equal(seen?.category, "use");
    assert.equal(seen?.label, "place-house-cell");
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);

    // rollbackPlaced digs and releases its dig lease on preemption.
    const rb = housePlaceRig();
    rb.bot.blockAt = (q: Vec3) =>
      q.equals(rb.target)
        ? {
            name: "oak_planks",
            position: q,
            stateId: 9,
            getProperties: () => ({ occupied: "false" }),
          }
        : {
            name: "air",
            position: q,
            boundingBox: "empty",
            getProperties: () => ({}),
          };
    const rbSkills = {
      b: rb.bot,
      z: zone,
      supervisor,
      read: (p: Vec3) => rb.bot.blockAt(p)?.name,
      count: (name: string) => (name === "oak_planks" ? 1 : 0),
      check() {},
      threat: () => false,
    } as unknown as Skills;
    const rollbackCell = {
      at: [2, 64, 2],
      local: [2, 64, 2],
      name: "oak_planks",
      state: {},
      phase: "temporary",
    } as never;
    const rollbackResult = outcome(
      rollbackPlaced(
        rb.bot as unknown as Bot,
        rbSkills,
        rollbackCell,
        "oak_planks",
        2,
      ),
    );
    await waitFor(
      () =>
        rb.bot.targetDigBlock !== undefined &&
        supervisor.holder("bot")?.category === "dig" &&
        supervisor.holder("bot")?.label === "rollback-placed",
    );
    const guard = supervisor.acquire({
      owner: "guard",
      category: "attack",
      label: "defense",
      preempt: true,
    });
    const rbSettled = await rollbackResult;
    assert.equal(rbSettled.ok, false);
    assert.ok(rbSettled.error instanceof ControlStaleError);
    assert.match(rbSettled.error.message, /dig stopped/);
    assert.equal(rb.state.stopped, 1);
    assert.equal(supervisor.holder("bot"), guard);
    guard.release();
    assert.equal(supervisor.leases.length, 0);
    (rb.bot as any)._resolveDig?.();

    // finishHouseCell activates under a use lease and deactivates on preemption.
    const finish = housePlaceRig({ present: false });
    const finishSkills = {
      b: finish.bot,
      z: zone,
      supervisor,
      read: (p: Vec3) => finish.bot.blockAt(p)?.name,
      count: (name: string) =>
        name === "poppy" ? 1 : name === "oak_planks" ? 0 : 0,
      check() {},
      threat: () => false,
    } as unknown as Skills;
    const finishCell = {
      at: [2, 64, 2],
      local: [2, 64, 2],
      name: "potted_poppy",
      state: {},
      phase: "temporary",
    } as never;
    const finishOutcome = outcome(
      finishHouseCell(
        finish.bot as unknown as Bot,
        finishSkills,
        finishCell,
        "plant",
        "poppy",
      ),
    );
    await waitFor(() =>
      finish.bot.blockAt(finish.target).name === "flower_pot" &&
      finish.state.activates === 1 &&
      supervisor.holder("bot")?.label === "finish-house-cell",
    );
    const finishGuard = supervisor.acquire({
      owner: "guard",
      category: "attack",
      label: "defense",
      preempt: true,
    });
    const finishSettled = await finishOutcome;
    assert.equal(finishSettled.ok, false);
    assert.ok(finishSettled.error instanceof ControlStaleError);
    assert.match(finishSettled.error.message, /use stopped/);
    assert.ok(finish.state.deactivates >= 1);
    assert.equal(supervisor.holder("bot"), finishGuard);
    finishGuard.release();
    assert.equal(supervisor.leases.length, 0);
    finish.state.resolves.forEach((resolve) => resolve());
    supervisor.close();
  }
});

test("houseBuildStep and runHouseBuildSlice acquire leases and cancel placement cleanly", async () => {
  const layout: any = {
    project: { id: "mini" },
    blueprint: {},
    origin: [2, 64, 2],
    rotation: 0,
    size: [1, 1, 1],
    bounds: [2, 64, 2, 2, 64, 2],
    cells: [
      {
        at: [2, 64, 2],
        local: [0, 0, 0],
        name: "stone",
        state: {},
        phase: "lower",
      },
    ],
    mainDoorLower: [],
    palette: { wood: "oak", wall: "stone", roof: "stone" },
  };
  const plan = buildPlan(layout);
  {
    const supervisor = createControlSupervisor();
    const state = {
      placed: false,
      deactivates: 0,
      cleared: 0,
      resolvePlace: undefined as (() => void) | undefined,
    };
    const bot: Record<string, any> = {
      deactivateItem: () => {
        state.deactivates++;
      },
      clearControlStates: () => {
        state.cleared++;
      },
    };
    const patch = {
      allowed: () => true,
      read: (cell: any) => ({
        name: state.placed ? cell.name : "air",
        state: {},
      }),
      readAt: (p: number[]) =>
        p[1] < 64 ? { name: "stone", state: {} } : { name: "air", state: {} },
      count: () => (state.placed ? 0 : 1),
      place: async () => {
        state.placed = true;
      },
      finish: async () => {},
      save: () => {},
    };
    const io = {
      ...patch,
      bot,
      supervisor,
    } as unknown as HouseBuildIO;
    // record lease while place runs via count? use read hook on scan after place
    let seen: ControlLease | undefined;
    const originalPlace = io.place;
    io.place = async (cell, item) => {
      seen = supervisor.holder("bot");
      await originalPlace(cell, item);
    };
    const journal = initialBuildJournal(plan);
    const result = await houseBuildStep(layout, journal, io, plan);
    assert.equal(result.status, "progress");
    assert.equal(seen?.category, "use");
    assert.equal(seen?.label, "house-build-step");
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);

    state.placed = false;
    const manualBot: Record<string, any> = {
      deactivateItem: () => {
        state.deactivates++;
      },
      clearControlStates: () => {
        state.cleared++;
      },
    };
    const manualIo = {
      ...patch,
      bot: manualBot,
      supervisor,
      place: () => {
        state.resolvePlace = undefined;
        return new Promise<void>((resolve) => {
          state.resolvePlace = () => {
            state.placed = true;
            resolve();
          };
        });
      },
    } as unknown as HouseBuildIO;
    const manualJournal = initialBuildJournal(plan);
    const manualOutcome = outcome(
      houseBuildStep(layout, manualJournal, manualIo, plan),
    );
    await waitFor(
      () =>
        state.resolvePlace !== undefined &&
        supervisor.holder("bot")?.category === "use" &&
        supervisor.holder("bot")?.label === "house-build-step",
    );
    const guard = supervisor.acquire({
      owner: "guard",
      category: "attack",
      label: "defense",
      preempt: true,
    });
    const settled = await manualOutcome;
    assert.equal(settled.ok, false);
    assert.ok(settled.error instanceof ControlStaleError);
    assert.match(settled.error.message, /use stopped/);
    assert.ok(state.deactivates >= 1);
    assert.equal(supervisor.holder("bot"), guard);
    guard.release();
    assert.equal(supervisor.leases.length, 0);
    state.resolvePlace?.();
  }
  {
    const supervisor = createControlSupervisor();
    let seen: ControlLease | undefined;
    const bot = {} as unknown as Bot;
    const skills = { supervisor } as unknown as Skills;
    const result = await runHouseBuildSlice(
      {
        bot,
        skills,
        layout,
        plan,
        journalFile: "/tmp/opencode/helper-leases-unused.json",
        journal: { hash: plan.hash, verified: [] },
        zones: {} as any,
        halted: () => {
          seen = supervisor.holder("bot");
          return true;
        },
      },
      1,
    );
    assert.equal(result.status, "continue");
    assert.equal(seen?.category, "use");
    assert.equal(seen?.label, "house-build");
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);
    supervisor.close();
  }
});

function cropRig(options: { manual?: boolean } = {}) {
  const plot = new Vec3(0, 10, 0);
  const ground = new Vec3(0, 9, 0);
  const standFloor = new Vec3(1, 9, 0);
  const blocks = new Map<string, string>([
    [ground.toString(), "farmland"],
    [plot.toString(), "wheat"],
    [standFloor.toString(), "stone"],
  ]);
  const counts: Record<string, number> = { wheat: 0, wheat_seeds: 0 };
  const state = {
    dug: 0,
    stopped: 0,
    equips: 0,
    starts: false,
    cleared: 0,
    deactivates: 0,
    resolveDig: undefined as (() => void) | undefined,
  };
  const bot: Record<string, any> = {
    entity: {
      position: new Vec3(1.5, 10, 0.5),
      isInWater: false,
      onGround: true,
    },
    health: 20,
    food: 20,
    inventory: {
      items: () =>
        Object.entries(counts)
          .filter(([, count]) => count > 0)
          .map(([name, count]) => ({ name, count })),
      emptySlotCount: () => 27,
    },
    blockAt: (q: Vec3) => {
      const name = blocks.get(q.toString()) ?? "air";
      return {
        name,
        position: q,
        boundingBox: name === "air" ? "empty" : "block",
        getProperties: () => ({ age: name === "wheat" ? "7" : "0" }),
      };
    },
    canDigBlock: () => true,
    equip: async () => {
      state.equips++;
    },
    dig: (block: any) => {
      state.dug++;
      state.starts = true;
      bot.targetDigBlock = block;
      const finish = () => {
        blocks.set(block.position.toString(), "air");
        counts.wheat++;
        counts.wheat_seeds++;
        bot.targetDigBlock = undefined;
      };
      if (options.manual)
        return new Promise<void>((resolve) => {
          state.resolveDig = () => {
            finish();
            resolve();
          };
        });
      finish();
      return Promise.resolve();
    },
    stopDigging: () => {
      state.stopped++;
      bot.targetDigBlock = undefined;
    },
    clearControlStates: () => {
      state.cleared++;
    },
    deactivateItem: () => {
      state.deactivates++;
    },
    activateBlock: async (block: any) => {
      if (counts.wheat_seeds > 0) counts.wheat_seeds--;
      blocks.set(block.position.offset(0, 1, 0).toString(), "wheat");
    },
    placeBlock: async (block: any, face: Vec3) => {
      if (counts.wheat_seeds > 0) counts.wheat_seeds--;
      blocks.set(block.position.plus(face).toString(), "wheat");
    },
  };
  const skills: Record<string, any> = {
    b: bot,
    z: zone,
    read: (p: Vec3) => blocks.get(p.toString()) ?? "air",
    count: (name: string) => counts[name] ?? 0,
    check() {},
    threat: () => false,
    approach: async () => {},
    supervisor: undefined,
  };
  return { plot, ground, blocks, counts, state, bot, skills: skills as unknown as Skills };
}

test("harvest and crop field helpers lease digging/use and clean up on preemption", async () => {
  {
    const supervisor = createControlSupervisor();
    const rig = cropRig();
    bindBotSupervisor(rig.bot as unknown as Bot, supervisor);
    let seen: ControlLease | undefined;
    const dig = rig.bot.dig;
    rig.bot.dig = (block: unknown) => {
      seen = supervisor.holder("bot");
      return dig(block);
    };
    const result = await harvestHomeCrop({
      skills: rig.skills,
      plots: [[0, 10, 0]],
      allowed: () => true,
      cooldowns: new Map(),
      deadline: Date.now() + 5000,
      halted: () => false,
      origin: rig.plot,
      radius: 8,
    });
    assert.equal(result.harvested, 1);
    assert.equal(seen?.category, "dig");
    assert.equal(seen?.label, "harvest-home-crop");
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);

    const wheat = cropRig();
    wheat.counts.wheat_seeds = 1;
    bindBotSupervisor(wheat.bot as unknown as Bot, supervisor);
    let wheatSeen: ControlLease | undefined;
    const wheatDig = wheat.bot.dig;
    wheat.bot.dig = (block: unknown) => {
      wheatSeen = supervisor.holder("bot");
      return wheatDig(block);
    };
    const legacy = await harvestHomeWheat({
      skills: wheat.skills,
      plots: [[0, 10, 0]],
      allowed: () => true,
      cooldowns: new Map(),
      deadline: Date.now() + 5000,
      halted: () => false,
      origin: wheat.plot,
      radius: 8,
    });
    assert.equal(legacy.harvested, 1);
    assert.equal(wheatSeen?.category, "dig");
    assert.equal(wheatSeen?.label, "harvest-home-wheat");
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);

    // tendCrop and tendWheat share the same protected entry behavior.
    const field = cropRig();
    field.skills.supervisor = supervisor;
    let fieldSeen: ControlLease | undefined;
    const fieldDig = field.bot.dig;
    field.bot.dig = (block: unknown) => {
      fieldSeen = supervisor.holder("bot");
      return fieldDig(block);
    };
    const tended = await tendCrop(field.skills, [field.plot], "wheat", {
      reserve: 1,
    });
    assert.equal(tended.harvested, 1);
    assert.equal(fieldSeen?.category, "dig");
    assert.equal(fieldSeen?.label, "tend-crop");
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);

    const legacyField = cropRig();
    legacyField.skills.supervisor = supervisor;
    let legacySeen: ControlLease | undefined;
    const legacyDig = legacyField.bot.dig;
    legacyField.bot.dig = (block: unknown) => {
      legacySeen = supervisor.holder("bot");
      return legacyDig(block);
    };
    assert.equal(
      await tendWheat(
        legacyField.skills,
        [legacyField.plot],
        0,
        async () => {},
        () => {},
      ),
      true,
    );
    assert.equal(legacySeen?.category, "dig");
    assert.equal(legacySeen?.label, "tend-wheat");
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);
    supervisor.close();
  }
  {
    const supervisor = createControlSupervisor();
    const rig = cropRig({ manual: true });
    bindBotSupervisor(rig.bot as unknown as Bot, supervisor);
    const result = outcome(
      harvestHomeCrop({
        skills: rig.skills,
        plots: [[0, 10, 0]],
        allowed: () => true,
        cooldowns: new Map(),
        deadline: Date.now() + 5000,
        halted: () => false,
        origin: rig.plot,
        radius: 8,
      }),
    );
    await waitFor(
      () =>
        rig.state.starts &&
        supervisor.holder("bot")?.category === "dig" &&
        supervisor.holder("bot")?.label === "harvest-home-crop",
    );
    const guard = supervisor.acquire({
      owner: "guard",
      category: "attack",
      label: "defense",
      preempt: true,
    });
    const settled = await result;
    assert.equal(settled.ok, false);
    assert.ok(settled.error instanceof ControlStaleError);
    assert.match(settled.error.message, /dig stopped/);
    assert.equal(rig.state.stopped, 1);
    assert.equal(supervisor.holder("bot"), guard);
    guard.release();
    assert.equal(supervisor.leases.length, 0);
    rig.state.resolveDig?.();
    supervisor.close();
  }
});

test("Survival window operations close windows on preemption; clearPlant leases digging", async () => {
  const supervisor = createControlSupervisor();
  const chest = new Vec3(2, 64, 2);
  const plant = new Vec3(3, 64, 2);
  const state = {
    depositStarted: false,
    closedWindow: 0,
    windowClosed: 0,
    resolveDeposit: undefined as (() => void) | undefined,
    digs: 0,
    stopped: 0,
  };
  const bot: Record<string, any> = {
    inventory: {
      items: () => [{ name: "gravel", count: 1, type: 10, metadata: 0 }],
      emptySlotCount: () => 0,
    },
    pathfinder: { movements: {} },
    registry: { itemsByName: {} },
    blockAt: (p: Vec3) =>
      p.equals(plant)
        ? { name: "short_grass", position: p, boundingBox: "empty" }
        : { name: "air", position: p, boundingBox: "empty" },
    canDigBlock: () => true,
    dig: () => {
      state.digs++;
      return Promise.resolve();
    },
    stopDigging: () => {
      state.stopped++;
    },
    clearControlStates: () => {},
    closeWindow: () => {
      state.closedWindow++;
      bot.currentWindow = null;
    },
    currentWindow: null as any,
  };
  bot.openContainer = () => {
    const window = {
      type: "minecraft:chest",
      deposit: () => {
        state.depositStarted = true;
        return new Promise<void>((resolve) => {
          state.resolveDeposit = resolve;
        });
      },
      close: () => {
        state.windowClosed++;
      },
    };
    bot.currentWindow = window;
    return Promise.resolve(window);
  };
  bindBotSupervisor(bot as unknown as Bot, supervisor);
  const skills: Record<string, any> = {
    b: bot,
    z: zone,
    read: (p: Vec3) => (p.equals(chest) ? "chest" : bot.blockAt(p).name),
    count: () => 0,
    check() {},
    threat: () => false,
    approach: async () => {},
    go: async () => {},
    supervisor: undefined,
  };
  const db = new Store(":memory:");
  const life = new Survival(
    skills as unknown as Skills,
    {
      shelter: [0, 64, 0],
      farm: [],
      bench: [0, 64, 0],
      chest: [2, 64, 2],
      furnace: [0, 64, 0],
      quarry: [0, 63, 0],
    },
    db,
  );
  try {
    const result = outcome(life.stash(new Set()));
    await waitFor(
      () =>
        state.depositStarted &&
        supervisor.holder("bot")?.category === "window" &&
        supervisor.holder("bot")?.label === "stash",
    );
    const guard = supervisor.acquire({
      owner: "guard",
      category: "attack",
      label: "defense",
      preempt: true,
    });
    const settled = await result;
    assert.equal(settled.ok, false);
    assert.ok(settled.error instanceof ControlStaleError);
    assert.match(settled.error.message, /window stopped/);
    assert.ok(state.closedWindow >= 1, "preemption closes the active window");
    assert.ok(state.windowClosed >= 1);
    assert.equal(supervisor.holder("bot"), guard);
    guard.release();
    assert.equal(supervisor.leases.length, 0);

    let seen: ControlLease | undefined;
    const dig = bot.dig;
    bot.dig = () => {
      seen = supervisor.holder("bot");
      return dig();
    };
    await life.clearPlant(plant);
    assert.equal(seen?.category, "dig");
    assert.equal(seen?.label, "clear-plant");
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);
    state.resolveDeposit?.();
  } finally {
    db.db.close();
    supervisor.close();
  }
});

test("nested helper calls reuse an outer Skills lease without conflicting", async () => {
  const supervisor = createControlSupervisor();
  const bot: Record<string, any> = {
    entity: { position: new Vec3(0, 64, 0) },
    clearControlStates: () => {},
  };
  bindBotSupervisor(bot as unknown as Bot, supervisor);
  let countLease: ControlLease | undefined;
  const skills = Object.create(Skills.prototype) as Skills;
  Object.assign(skills, {
    b: bot as unknown as Bot,
    z: zone,
    guard: () => true,
    supervisor: undefined,
    read: () => undefined,
    check() {},
    count: () => {
      countLease = supervisor.holder("bot");
      return 1;
    },
  });
  let outerLease: ControlLease | undefined;
  await (skills as any).withControl("dig", "outer", async (lease: ControlLease) => {
    outerLease = lease;
    assert.equal(supervisor.holder("bot"), lease);
    await collectOre(skills, new Vec3(2, 64, 2), "raw_iron", 0, () => true);
    assert.equal(countLease, lease);
    assert.equal(supervisor.holder("bot"), lease);
    assert.equal(supervisor.leases.length, 1);
  });
  assert.equal(countLease, outerLease);
  assert.equal(outerLease?.category, "dig");
  assert.equal(outerLease?.label, "outer");
  assert.equal(supervisor.holder("bot"), undefined);
  assert.equal(supervisor.leases.length, 0);
  supervisor.close();
});

test("separate bots keep separate bindings and explicit supervisors override them", async () => {
  const supA = createControlSupervisor();
  const supB = createControlSupervisor();
  const supOverride = createControlSupervisor();
  try {
    const aBot: Record<string, any> = {};
    const bBot: Record<string, any> = {};
    bindBotSupervisor(aBot as unknown as Bot, supA);
    bindBotSupervisor(bBot as unknown as Bot, supB);
    assert.equal(supervisorForBot(aBot as unknown as Bot), supA);
    assert.equal(supervisorForBot(bBot as unknown as Bot), supB);
    let seenA: ControlLease | undefined,
      seenB: ControlLease | undefined;
    const a = {
      b: aBot,
      check() {},
      count: () => {
        seenA = supA.holder("bot");
        return 1;
      },
    } as unknown as Skills;
    const b = {
      b: bBot,
      check() {},
      count: () => {
        seenB = supB.holder("bot");
        return 1;
      },
    } as unknown as Skills;
    await Promise.all([
      collectOre(a, new Vec3(1, 64, 1), "raw_iron", 0, () => true),
      collectOre(b, new Vec3(1, 64, 1), "raw_iron", 0, () => true),
    ]);
    assert.ok(seenA);
    assert.ok(seenB);
    assert.notEqual(seenA, seenB);
    assert.equal(supA.holder("bot"), undefined);
    assert.equal(supB.holder("bot"), undefined);
    assert.equal(supA.leases.length, 0);
    assert.equal(supB.leases.length, 0);

    // An explicit Skills.supervisor field wins over the bot binding.
    const overrideBot: Record<string, any> = {};
    bindBotSupervisor(overrideBot as unknown as Bot, supA);
    let overrideSeen: ControlLease | undefined;
    const overrideSkills = {
      b: overrideBot,
      supervisor: supOverride,
      check() {},
      count: () => {
        overrideSeen = supOverride.holder("bot");
        return 1;
      },
    } as unknown as Skills;
    await collectOre(
      overrideSkills,
      new Vec3(1, 64, 1),
      "raw_iron",
      0,
      () => true,
    );
    assert.equal(overrideSeen?.category, "move");
    assert.equal(supOverride.holder("bot"), undefined);
    assert.equal(supOverride.leases.length, 0);
    assert.equal(supA.leases.length, 0);

    // Skills constructor binds the bot; an explicit constructor supervisor
    // overrides and rebinds it.
    const ctorBot: Record<string, any> = {
      entity: { position: new Vec3(0, 10, 0) },
      game: { dimension: "overworld" },
      health: 20,
      food: 20,
      inventory: { items: () => [] },
      blockAt: () => ({ name: "air" }),
      pathfinder: {
        movements: new FakeMovements(null),
        setMovements(m: FakeMovements) {
          this.movements = m;
        },
      },
    };
    const supCtor = createControlSupervisor();
    const ctorSkills = new Skills(
      ctorBot as unknown as Bot,
      zone,
      () => true,
      supCtor,
    );
    assert.equal(supervisorForBot(ctorBot as unknown as Bot), supCtor);
    assert.equal(ctorSkills.supervisor, supCtor);
    const supReplacement = createControlSupervisor();
    const replaced = new Skills(
      ctorBot as unknown as Bot,
      zone,
      () => true,
      supReplacement,
    );
    assert.equal(supervisorForBot(ctorBot as unknown as Bot), supReplacement);
    assert.equal(replaced.supervisor, supReplacement);
    bindBotSupervisor(aBot as unknown as Bot, undefined);
    assert.equal(supervisorForBot(aBot as unknown as Bot), undefined);
    supCtor.close();
    supReplacement.close();
  } finally {
    supA.close();
    supB.close();
    supOverride.close();
  }
});

test("helper calls without a supervisor preserve ordinary behavior", async () => {
  {
    const sup = createControlSupervisor();
    const bot = { entity: { position: new Vec3(0, 64, 0) }, clearControlStates() {} };
    assert.equal(supervisorForBot(bot as unknown as Bot), undefined);
    const s = {
      b: bot,
      check() {},
      count: () => 1,
    } as unknown as Skills;
    assert.equal(
      await collectOre(s, new Vec3(1, 64, 1), "raw_iron", 0, () => true),
      1,
    );
    assert.equal(sup.leases.length, 0);
    sup.close();
  }
  {
    const rig = cropRig();
    assert.equal(supervisorForBot(rig.bot as unknown as Bot), undefined);
    const result = await harvestHomeCrop({
      skills: rig.skills,
      plots: [[0, 10, 0]],
      allowed: () => true,
      cooldowns: new Map(),
      deadline: Date.now() + 5000,
      halted: () => false,
      origin: rig.plot,
      radius: 8,
    });
    assert.equal(result.harvested, 1);
  }
  {
    const { bot, food } = mealRig();
    assert.equal(await eatOnce(bot as unknown as Bot, food), true);
  }
});
