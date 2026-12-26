import { test } from "node:test";
import assert from "node:assert/strict";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { setTimeout as delay } from "node:timers/promises";
import { Skills, withScopedLease } from "../src/skills.ts";
import { HomesteadBot } from "../src/homestead.ts";
import { eating } from "../src/meal.ts";
import {
  ControlStaleError,
  createControlSupervisor,
  type ControlLease,
  type ControlSupervisor,
} from "../src/supervisor.ts";

const zone = {
  build: [-10, 60, -10, 10, 80, 10] as [number, number, number, number, number, number],
  mine: [-10, 60, -10, 10, 80, 10] as [number, number, number, number, number, number],
  travel: [-10, 60, -10, 10, 80, 10] as [number, number, number, number, number, number],
  home: [0, 64, 0] as [number, number, number],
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

function fakeSkills(bot: Record<string, unknown>, supervisor?: ControlSupervisor) {
  const skills = Object.create(Skills.prototype) as Skills;
  Object.assign(skills, {
    b: bot as unknown as Bot,
    z: zone,
    guard: () => true,
    supervisor,
    radius: 12,
    wood: "oak",
    skipped: new Map<string, number>(),
    read: (p: Vec3) =>
      (bot.blockAt as ((p: Vec3, b?: boolean) => { name?: string } | null) | undefined)?.(
        p,
        false,
      )?.name,
    count: (name: string) =>
      (
        ((bot.inventory as { items?: () => { name: string; count: number }[] })
          ?.items?.() ?? []) as { name: string; count: number }[]
      )
        .filter((item) => item.name === name)
        .reduce((sum, item) => sum + item.count, 0),
  });
  return skills;
}

function clearLeavesFixture(supervisor?: ControlSupervisor) {
  const target = new Vec3(2, 64, 2);
  const block = {
    name: "oak_leaves",
    position: target,
    boundingBox: "block",
    getProperties: () => ({ persistent: false }),
  };
  const state = {
    manual: false,
    started: false,
    dug: 0,
    stopped: 0,
    cleared: 0,
    seenCategory: "",
    seenLeases: 0,
    resolveDig: undefined as (() => void) | undefined,
    rejectDig: undefined as ((error: Error) => void) | undefined,
  };
  const samePoint = (p: { x: number; y: number; z: number }) =>
    p.x === target.x && p.y === target.y && p.z === target.z;
  const bot: Record<string, any> = {
    entity: { position: new Vec3(2, 64, 2) },
    game: { dimension: "overworld" },
    registry: {
      blocksByName: {
        oak_leaves: { id: 1 },
        oak_log: { id: 2 },
      },
    },
    inventory: { items: () => [] },
    blockAt: (p: Vec3) =>
      samePoint(p) ? block : { name: "air", position: p, boundingBox: "empty" },
    canSeeBlock: () => {
      state.seenCategory = supervisor?.holder("bot")?.category ?? "";
      state.seenLeases = supervisor?.leases.length ?? 0;
      return true;
    },
    findBlocks: () => [target],
    canDigBlock: () => true,
    dig: (blk: { position: Vec3 }) => {
      state.started = true;
      state.dug++;
      bot.targetDigBlock = blk;
      if (state.manual) {
        return new Promise<void>((resolve, reject) => {
          state.resolveDig = resolve;
          state.rejectDig = reject;
        });
      }
      bot.targetDigBlock = undefined;
      return Promise.resolve();
    },
    stopDigging: () => {
      state.stopped++;
      bot.targetDigBlock = undefined;
      state.rejectDig?.(Error("digging stopped"));
    },
    clearControlStates: () => {
      state.cleared++;
    },
  };
  return { bot, state, skills: fakeSkills(bot, supervisor) };
}

function eatFixture(supervisor?: ControlSupervisor, options: { manual?: boolean } = {}) {
  const stacks = [{ name: "bread", count: 3, slot: 44, stackSize: 64 } ];
  const state = {
    equipCalls: 0,
    consumes: 0,
    deactivates: 0,
    cleared: 0,
    seenCategory: "",
    seenLeaseLabel: "",
    resolveConsume: undefined as (() => void) | undefined,
    consumeStarted: false,
  };
  const bot: Record<string, any> = {
    entity: { position: new Vec3(0, 64, 0) },
    game: { dimension: "overworld" },
    quickBarSlot: 0,
    food: 17,
    health: 20,
    heldItem: null,
    inventory: {
      items: () => stacks.map((s) => ({ ...s })),
      slots: [],
    },
    registry: {
      foodsByName: {
        bread: { name: "bread", foodPoints: 5, saturation: 6 },
      },
    },
    setQuickBarSlot(slot: number) {
      bot.quickBarSlot = slot;
    },
    equip: async (item: unknown) => {
      state.equipCalls++;
      state.seenCategory = supervisor?.holder("bot")?.category ?? "";
      state.seenLeaseLabel = supervisor?.holder("bot")?.label ?? "";
      bot.heldItem = item;
    },
    consume: () => {
      state.consumes++;
      state.consumeStarted = true;
      const finish = () => {
        stacks[0].count--;
        bot.food = Math.min(20, bot.food + 5);
      };
      if (options.manual)
        return new Promise<void>((resolve) => {
          state.resolveConsume = () => {
            finish();
            resolve();
          };
        });
      finish();
      return Promise.resolve();
    },
    deactivateItem: () => {
      state.deactivates++;
    },
    clearControlStates: () => {
      state.cleared++;
    },
  };
  return { bot, state, skills: fakeSkills(bot, supervisor) };
}

test("clearLeaves acquires a dig lease, reuses it for nested movement and stops on guard preemption", async () => {
  {
    const supervisor = createControlSupervisor();
    const { state, skills } = clearLeavesFixture(supervisor);
    assert.equal(await skills.clearLeaves("oak_log"), true);
    assert.equal(state.dug, 1);
    assert.equal(state.seenCategory, "dig");
    assert.equal(state.seenLeases, 1);
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);
    supervisor.close();
  }
  {
    const supervisor = createControlSupervisor();
    const { bot, state, skills } = clearLeavesFixture(supervisor);
    state.manual = true;
    const outcome = skills.clearLeaves("oak_log").then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await waitFor(
      () => state.started && supervisor.holder("bot")?.category === "dig",
    );
    const guard = supervisor.acquire({
      owner: "guard",
      category: "attack",
      label: "defense",
      preempt: true,
    });
    const result = await outcome;
    assert.equal(result.ok, false);
    assert.ok(result.error instanceof ControlStaleError);
    assert.equal(result.error.reason, "preempted");
    assert.match(result.error.message, /dig stopped/);
    assert.equal(state.stopped, 1);
    assert.equal(bot.targetDigBlock, undefined);
    assert.equal(supervisor.holder("bot"), guard);
    assert.equal(supervisor.leases.length, 1);
    guard.release();
    assert.equal(supervisor.leases.length, 0);
    state.resolveDig?.();
    supervisor.close();
  }
});

test("halt, death, task replacement and close cancel in-flight dig leases without leaks", async () => {
  for (const [method, reason] of [
    ["halt", "halted"],
    ["death", "death"],
    ["replaceTask", "task-replaced"],
    ["close", "closed"],
  ] as const) {
    const supervisor = createControlSupervisor();
    const { state, skills } = clearLeavesFixture(supervisor);
    state.manual = true;
    const outcome = skills.clearLeaves("oak_log").then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await waitFor(() => state.started);
    supervisor[method](`test ${method}`);
    const result = await outcome;
    assert.equal(result.ok, false, method);
    assert.ok(result.error instanceof ControlStaleError, method);
    assert.equal(result.error.reason, reason, method);
    assert.equal(state.stopped, 1, method);
    assert.equal(supervisor.leases.length, 0, method);
    if (method !== "close") {
      assert.equal(supervisor.holder("bot"), undefined, method);
      supervisor.close();
    }
    state.resolveDig?.();
  }
});

test("Skills.eat acquires a use lease, releases on success and interrupts on preemption", async () => {
  {
    const supervisor = createControlSupervisor();
    const { state, skills } = eatFixture(supervisor);
    assert.equal(await skills.eat(), true);
    assert.equal(state.equipCalls, 1);
    assert.equal(state.consumes, 1);
    assert.equal(state.seenCategory, "use");
    assert.equal(state.seenLeaseLabel, "eat");
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);
    supervisor.close();
  }
  {
    const supervisor = createControlSupervisor();
    const { bot, state, skills } = eatFixture(supervisor, { manual: true });
    const outcome = skills.eat().then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await waitFor(
      () =>
        state.consumeStarted &&
        supervisor.holder("bot")?.category === "use" &&
        supervisor.holder("bot")?.label === "eat",
    );
    supervisor.death("test death");
    const result = await outcome;
    assert.equal(result.ok, false);
    assert.ok(result.error instanceof ControlStaleError);
    assert.equal(result.error.reason, "death");
    assert.match(result.error.message, /use stopped/);
    assert.ok(state.deactivates >= 1, "meal interrupt deactivates the held item");
    assert.equal(eating(bot as unknown as Bot), false);
    assert.equal(supervisor.leases.length, 0);
    assert.equal(supervisor.holder("bot"), undefined);
    state.resolveConsume?.();
    supervisor.close();
  }
});

test("operation wrappers acquire the right category and release on errors", async () => {
  const wrapperCases = [
    { name: "collect", label: "collect", category: "dig", inner: "collectInner", call: (s: Skills) => s.collect("stone") },
    { name: "collectMany", label: "collect-many", category: "dig", inner: "collectManyInner", call: (s: Skills) => s.collectMany("stone", 1) },
    { name: "place", label: "place", category: "use", inner: "placeInner", call: (s: Skills) => s.place(new Vec3(1, 65, 1), "stone") },
    { name: "craft", label: "craft", category: "window", inner: "craftInner", call: (s: Skills) => s.craft("stick") },
    { name: "smelt", label: "smelt", category: "window", inner: "smeltInner", call: (s: Skills) => s.smelt("glass") },
    {
      name: "craftAtBench",
      label: "craft-at-bench",
      category: "window",
      inner: "craftAtBenchInner",
      call: (s: Skills) => s.craftAtBench({}, new Vec3(0, 64, 0), "stick"),
    },
    {
      name: "performCraftRecipe",
      label: "craft",
      category: "window",
      inner: "performCraftRecipeInner",
      call: (s: Skills) =>
        s.performCraftRecipe(
          {} as unknown as Bot,
          {},
          "stick",
          undefined,
          null,
        ),
    },
  ] as const;
  for (const entry of wrapperCases) {
    const supervisor = createControlSupervisor();
    const bot = {
      entity: { position: new Vec3(0, 64, 0) },
      game: { dimension: "overworld" },
      inventory: { items: () => [] },
      blockAt: () => ({ name: "air" }),
    };
    const skills = fakeSkills(bot, supervisor);
    let seen: ControlLease | undefined;
    let seenCategory: string | undefined;
    let seenLabel: string | undefined;
    (skills as unknown as Record<string, unknown>)[entry.inner] = async () => {
      seen = supervisor.holder("bot");
      seenCategory = seen?.category;
      seenLabel = seen?.label;
    };
    await entry.call(skills);
    assert.equal(seenCategory, entry.category, entry.name);
    assert.equal(seenLabel, entry.label, entry.name);
    assert.equal(seen?.ended, true, entry.name);
    assert.equal(seen?.endReason, "released", entry.name);
    assert.equal(supervisor.leases.length, 0, entry.name);

    (skills as unknown as Record<string, unknown>)[entry.inner] = async () => {
      throw Error(`${entry.name} boom`);
    };
    await assert.rejects(entry.call(skills), new RegExp(`${entry.name} boom`));
    assert.equal(supervisor.holder("bot"), undefined, entry.name);
    assert.equal(supervisor.leases.length, 0, entry.name);
    supervisor.close();
  }
});

test("window operations stop promptly when the lease is preempted", async () => {
  const supervisor = createControlSupervisor();
  const cursor = { name: "stick", count: 2, slot: 0, stackSize: 64 };
  const targetSlot = { name: "stick", count: 1, stackSize: 64, slot: 5 };
  const slots: Array<{ name: string; count: number; slot: number; stackSize: number } | null> =
    Array.from({ length: 46 }, (_, index) =>
      index === 0 ? cursor : index === 5 ? targetSlot : null,
    );
  const state = {
    clicks: 0,
    started: false,
    resolveClick: undefined as (() => void) | undefined,
  };
  const bot: Record<string, any> = {
    entity: { position: new Vec3(0, 64, 0) },
    game: { dimension: "overworld" },
    inventory: {
      selectedItem: cursor,
      slots,
      firstEmptyInventorySlot: () => 10,
    },
    blockAt: () => ({ name: "air" }),
    clickWindow: (_slot: number, _button: number, _mode: number) => {
      state.clicks++;
      state.started = true;
      return new Promise<void>((resolve) => {
        state.resolveClick = () => {
          bot.inventory.selectedItem = undefined;
          slots[5] = { name: "stick", count: 2, stackSize: 64, slot: 5 };
          resolve();
        };
      });
    },
    clearControlStates() {},
    deactivateItem() {},
  };
  const skills = fakeSkills(bot, supervisor);
  const outcome = skills.settleCursor().then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  await waitFor(
    () =>
      state.started &&
      supervisor.holder("bot")?.category === "window" &&
      supervisor.holder("bot")?.label === "settle-cursor",
  );
  const guard = supervisor.acquire({
    owner: "guard",
    category: "attack",
    preempt: true,
  });
  const result = await outcome;
  assert.equal(result.ok, false);
  assert.ok(result.error instanceof ControlStaleError);
  assert.equal(result.error.reason, "preempted");
  assert.match(result.error.message, /window stopped/);
  assert.equal(supervisor.holder("bot"), guard);
  guard.release();
  assert.equal(supervisor.leases.length, 0);
  state.resolveClick?.();
  supervisor.close();
});

test("nested bot operations reuse the outer lease while separate operations acquire their category", async () => {
  const supervisor = createControlSupervisor();
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    game: { dimension: "overworld" },
    inventory: { items: () => [] },
    blockAt: () => ({ name: "air" }),
  };
  const skills = fakeSkills(bot, supervisor);
  let outerLease: ControlLease | undefined;
  await skills.withControl("dig", "outer", async (lease) => {
    outerLease = lease;
    assert.equal(supervisor.holder("bot"), lease);
    await skills.withControl("move", "nested-move", async (inner) => {
      assert.equal(inner, lease, "nested operation reuses the outer lease");
      assert.equal(supervisor.holder("bot")?.category, "dig");
      assert.equal(supervisor.leases.length, 1);
    });
    await skills.withControl("use", "nested-use", async (inner) => {
      assert.equal(inner, lease);
      assert.equal(supervisor.leases.length, 1);
    });
    assert.equal(supervisor.holder("bot"), lease);
  });
  assert.equal(supervisor.holder("bot"), undefined);
  let nextLease: ControlLease | undefined;
  await skills.withControl("use", "next-top-level", async (lease) => {
    nextLease = lease;
    assert.notEqual(lease, outerLease);
    assert.equal(lease?.category, "use");
    assert.equal(supervisor.holder("bot"), lease);
  });
  assert.equal(supervisor.holder("bot"), undefined);
  assert.equal(supervisor.leases.length, 0);
  supervisor.halt();
  await skills.withControl("dig", "after-halt", async (lease) => {
    assert.equal(lease?.category, "dig");
    assert.equal(supervisor.holder("bot"), lease);
  });
  assert.equal(supervisor.leases.length, 0);
  supervisor.close();
});

test("nested reuse propagates stale errors instead of reacquiring inside an invalidated outer operation", async () => {
  const supervisor = createControlSupervisor();
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
    game: { dimension: "overworld" },
    inventory: { items: () => [] },
    blockAt: () => ({ name: "air" }),
  };
  const skills = fakeSkills(bot, supervisor);
  await assert.rejects(
    skills.withControl("dig", "outer", async () => {
      supervisor.replaceTask("goal changed");
      await skills.withControl("move", "inner", async () => {});
    }),
    (error: unknown) => {
      assert.ok(error instanceof ControlStaleError);
      assert.equal(error.reason, "task-replaced");
      assert.match(error.message, /move stopped|dig stopped/);
      return true;
    },
  );
  assert.equal(supervisor.leases.length, 0);
  assert.equal(supervisor.holder("bot"), undefined);
  supervisor.close();
});

test("HomesteadBot digging uses a dig lease and stops on preemption", async () => {
  const supervisor = createControlSupervisor();
  const p = new Vec3(2, 64, 2);
  const block = { name: "short_grass", position: p, boundingBox: "empty" };
  const state = {
    dug: false,
    stopped: 0,
    resolveDig: undefined as (() => void) | undefined,
  };
  const bot: Record<string, any> = {
    entity: { position: new Vec3(1, 64, 2) },
    game: { dimension: "overworld" },
    inventory: { items: () => [], slots: [] },
    blockAt: (q: Vec3) =>
      q.x === p.x && q.y === p.y && q.z === p.z
        ? block
        : { name: "air", boundingBox: "empty" },
    canDigBlock: () => true,
    dig: () => {
      state.dug = true;
      bot.targetDigBlock = block;
      return new Promise<void>((resolve) => {
        state.resolveDig = resolve;
      });
    },
    stopDigging: () => {
      state.stopped++;
      bot.targetDigBlock = undefined;
    },
    clearControlStates() {},
  };
  const home = new HomesteadBot(bot as unknown as Bot, () => true, undefined, zone);
  home.supervisor = supervisor;
  const skills = fakeSkills(bot, supervisor);
  const outcome = home.removePlant(p, skills).then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  await waitFor(
    () => state.dug && supervisor.holder("bot")?.category === "dig",
  );
  supervisor.halt("homestead test");
  const result = await outcome;
  assert.equal(result.ok, false);
  assert.ok(result.error instanceof ControlStaleError);
  assert.equal(result.error.reason, "halted");
  assert.equal(state.stopped, 1);
  assert.equal(supervisor.leases.length, 0);
  state.resolveDig?.();
  supervisor.close();
});

test("model and chat leases use their own resources, release on errors and cancel promptly", async () => {
  for (const category of ["model", "chat"] as const) {
    {
      const supervisor = createControlSupervisor();
      let seen: ControlLease | undefined;
      const result = await withScopedLease(
        supervisor,
        { category, label: `${category}-ok`, optional: false },
        async (lease) => {
          seen = lease;
          assert.equal(supervisor.holder(category), lease);
          assert.equal(supervisor.holder("bot"), undefined);
          const move = supervisor.acquire({ owner: "runner", category: "move" });
          assert.equal(supervisor.holder("bot"), move);
          move.release();
          return "ok";
        },
      );
      assert.equal(result, "ok", category);
      assert.equal(seen?.category, category);
      assert.equal(seen?.label, `${category}-ok`);
      assert.equal(supervisor.holder(category), undefined);
      assert.equal(supervisor.leases.length, 0);
      supervisor.close();
    }
    {
      const supervisor = createControlSupervisor();
      await assert.rejects(
        withScopedLease(
          supervisor,
          { category, label: `${category}-error`, optional: false },
          async () => {
            throw Error(`${category} boom`);
          },
        ),
        new RegExp(`${category} boom`),
      );
      assert.equal(supervisor.holder(category), undefined);
      assert.equal(supervisor.leases.length, 0);
      supervisor.close();
    }
    {
      const supervisor = createControlSupervisor();
      const holder = supervisor.acquire({ owner: "other", category });
      let called = 0;
      const result = await withScopedLease(
        supervisor,
        { category, label: `${category}-optional`, optional: true },
        async () => {
          called++;
          return "unexpected";
        },
      );
      assert.equal(result, undefined);
      assert.equal(called, 0);
      assert.equal(supervisor.holder(category), holder);
      holder.release();
      supervisor.close();
    }
    for (const [method, reason] of [
      ["halt", "halted"],
      ["death", "death"],
      ["replaceTask", "task-replaced"],
      ["close", "closed"],
    ] as const) {
      const supervisor = createControlSupervisor();
      let signalSeen: AbortSignal | undefined;
      const pending = withScopedLease(
        supervisor,
        { category, label: `${category}-${method}`, optional: false },
        async (lease, signal) => {
          signalSeen = signal;
          assert.equal(supervisor.holder(category), lease);
          return await new Promise<string>((_resolve, reject) => {
            const abort = () =>
              reject(
                signal.reason instanceof Error
                  ? signal.reason
                  : new ControlStaleError("aborted", { lease }),
              );
            if (signal.aborted) abort();
            else signal.addEventListener("abort", abort, { once: true });
          });
        },
      );
      await waitFor(() => signalSeen !== undefined);
      supervisor[method](`test ${method}`);
      const result = await pending;
      assert.equal(result, undefined, `${category}/${method}`);
      assert.equal(signalSeen?.aborted, true, `${category}/${method}`);
      assert.ok(signalSeen?.reason instanceof ControlStaleError);
      assert.equal(signalSeen?.reason.reason, reason, `${category}/${method}`);
      assert.equal(supervisor.leases.length, 0, `${category}/${method}`);
      if (method !== "close") {
        assert.equal(supervisor.holder(category), undefined);
        supervisor.close();
      }
    }
  }
});

test("withScopedLease respects an external abort signal and optional acquisition without a supervisor", async () => {
  const supervisor = createControlSupervisor();
  const controller = new AbortController();
  let sawAbort = false;
  const pending = withScopedLease(
    supervisor,
    {
      category: "model",
      label: "external",
      signal: controller.signal,
      optional: false,
    },
    async (_lease, signal) => {
      assert.equal(supervisor.holder("model") !== undefined, true);
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            sawAbort = true;
            reject(signal.reason);
          },
          { once: true },
        );
      });
      return "done";
    },
  );
  await waitFor(() => supervisor.holder("model") !== undefined);
  controller.abort("stop model");
  assert.equal(await pending, undefined);
  assert.equal(sawAbort, true);
  assert.equal(supervisor.holder("model"), undefined);
  assert.equal(supervisor.leases.length, 0);
  supervisor.close();

  let called = 0;
  const noSupervisor = await withScopedLease(
    undefined,
    { category: "model", label: "none", optional: true },
    async (lease, signal) => {
      assert.equal(lease, undefined);
      assert.equal(signal.aborted, false);
      called++;
      return "local";
    },
  );
  assert.equal(called, 1);
  assert.equal(noSupervisor, "local");
});
