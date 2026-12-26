import { test } from "node:test";
import assert from "node:assert/strict";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { setTimeout as delay } from "node:timers/promises";
import {
  SkillRegistry,
  type SkillDefinitionInput,
} from "../src/skill-library.ts";
import {
  SkillRequestQueue,
  executeSkillRequest,
  parseSkillCommand,
  parseSkillParams,
  resolveHomesteadSkillContext,
  type HomesteadSkillHomeLike,
} from "../src/skill-runner.ts";
import type {
  HomesteadHomeStateLike,
  HomesteadSkillsLike,
} from "../src/skill-adapter.ts";
import {
  createControlSupervisor,
  type ControlLease,
  type ControlSupervisor,
} from "../src/supervisor.ts";

function key(point: Vec3): string {
  return `${Math.floor(point.x)},${Math.floor(point.y)},${Math.floor(point.z)}`;
}

type Fixture = {
  bot: Bot;
  home: HomesteadSkillHomeLike;
  skills: HomesteadSkillsLike;
  counts: Record<string, number>;
  blocks: Map<string, string>;
  calls: {
    load: number;
    skills: number;
    craft: string[];
    check: number;
    stateSeen?: HomesteadHomeStateLike;
  };
  read: (point: Vec3) => string;
};

function makeFixture(
  options: {
    inventory?: Record<string, number>;
    onCraft?: () => void;
    craft?: (name: string) => Promise<void>;
    loadFails?: boolean;
  } = {},
): Fixture {
  const counts: Record<string, number> = { ...(options.inventory ?? {}) };
  const blocks = new Map<string, string>([
    [key(new Vec3(3, 64, 3)), "crafting_table"],
    [key(new Vec3(2, 64, 2)), "furnace"],
  ]);
  const calls: Fixture["calls"] = {
    load: 0,
    skills: 0,
    craft: [],
    check: 0,
    stateSeen: undefined,
  };
  const read = (point: Vec3): string => blocks.get(key(point)) ?? "air";
  const bot = {
    entity: { position: new Vec3(0, 64, 0) },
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
        crafting_table: { id: 58 },
        furnace: { id: 61 },
      },
    },
    entities: {},
    blockAt: (point: Vec3) => {
      const name = read(point);
      return {
        name,
        boundingBox: name === "air" ? "empty" : "block",
      };
    },
    findBlocks: () => [],
  } as unknown as Bot;

  const skills = {
    b: bot,
    z: {
      build: [-20, 50, -20, 40, 85, 40],
      mine: [-20, 50, -20, 40, 85, 40],
      travel: [-30, 40, -30, 50, 100, 50],
      home: [0, 64, 0],
      dimension: "overworld",
    },
    wood: "oak",
    workbench: new Vec3(3, 64, 3),
    furnaceSite: new Vec3(2, 64, 2),
    stations: {
      stonecutter: new Vec3(1, 64, 1),
      smithing_table: new Vec3(1, 64, 2),
      brewing_stand: new Vec3(1, 64, 3),
    },
    read,
    count: (item: string) => counts[item] ?? 0,
    check: () => {
      calls.check++;
    },
    async craft(name: string) {
      calls.craft.push(name);
      options.onCraft?.();
      if (options.craft) {
        await options.craft(name);
        return;
      }
      if (name === "oak_planks") {
        if ((counts.oak_log ?? 0) < 1) throw Error("missing oak_log");
        counts.oak_log = (counts.oak_log ?? 0) - 1;
        counts.oak_planks = (counts.oak_planks ?? 0) + 4;
        return;
      }
      if (name === "bread") {
        if ((counts.wheat ?? 0) < 3) throw Error("missing wheat");
        counts.wheat = (counts.wheat ?? 0) - 3;
        counts.bread = (counts.bread ?? 0) + 1;
        return;
      }
      throw Error(`no recipe for ${name}`);
    },
  } as unknown as HomesteadSkillsLike;

  const homeState: HomesteadHomeStateLike = {
    site: { base: [0, 64, 0], marker: [0, 64, 0], wood: "oak" },
    job: {
      plan: { width: 5, length: 7, wood: "oak", roof: "stepped" },
      status: "running",
      progress: "0/0",
    },
    claimed: true,
    respawn: false,
    timber: false,
  };
  const home = {
    bot,
    ready: () => true,
    halted: false,
    read,
    load: () => {
      calls.load++;
      if (options.loadFails) throw Error("choose a home site first");
      return homeState;
    },
    skills: (state: HomesteadHomeStateLike) => {
      calls.skills++;
      calls.stateSeen = state;
      return skills;
    },
    async collectDropsNear() {
      return { gained: 0, remaining: 0 };
    },
    async run() {},
  } as unknown as HomesteadSkillHomeLike;

  return { bot, home, skills, counts, blocks, calls, read };
}

function customSkill(
  overrides: Partial<SkillDefinitionInput> & {
    capability?: string;
    receipt?: string;
  } = {},
): SkillDefinitionInput {
  const {
    capability = "craft",
    receipt = "inventory_delta",
    ...rest
  } = overrides;
  return {
    id: "custom_skill",
    version: 1,
    title: "Custom skill",
    description: "Custom skill for runner wrapper tests.",
    goal: "test custom skill",
    tags: ["test"],
    preconditions: [],
    steps: [
      {
        capability,
        params: { recipe: "oak_planks" },
        verify: "observed result",
        receipt,
      },
    ],
    effects: [],
    verification: "Receipt verified.",
    dependsOn: [],
    ...rest,
  };
}

async function waitFor(condition: () => boolean, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await delay(5);
  }
  assert.fail("condition was not met in time");
}

test("live skill command parsing is strict and keeps parameters plain and bounded", () => {
  assert.deepEqual(parseSkillCommand("skill craft_planks"), {
    skillId: "craft_planks",
  });
  assert.deepEqual(
    parseSkillCommand(
      '  skill craft_planks {"input":"oak_log","count":2,"dry":true,"tags":["a",1,null]}  ',
    ),
    {
      skillId: "craft_planks",
      params: {
        input: "oak_log",
        count: 2,
        dry: true,
        tags: ["a", 1, null],
      },
    },
  );
  assert.deepEqual(parseSkillCommand("skill make_bread {}"), {
    skillId: "make_bread",
    params: {},
  });
  for (const command of [
    "skill",
    "skill ",
    "craft_planks",
    "skill ../escape",
    "skill Craft_Planks",
    "skill a",
    "skill craft_planks {bad json}",
    "skill craft_planks []",
    "skill craft_planks null",
    'skill craft_planks {"nested":{"x":1}}',
    'skill craft_planks {"list":[{"x":1}]}',
    'skill craft_planks {"script":"run()"}',
    'skill craft_planks {"__proto__":{"x":1}}',
    'skill craft_planks {"bad-key":1}',
    `skill craft_planks {"text":"${"x".repeat(201)}"}`,
    `skill craft_planks {"list":[${Array.from({ length: 17 }, (_, i) => i).join(",")}]}`,
    `skill craft_planks {"text":"${"x".repeat(2050)}"}`,
    "skill craft_planks {} trailing",
    `skill ${"a".repeat(4097)}`,
  ]) {
    assert.throws(() => parseSkillCommand(command), `expected invalid: ${command}`);
  }
  assert.throws(() => parseSkillParams([]), /plain JSON object/);
  assert.throws(() => parseSkillParams({ code: "x" }), /forbidden key/);
  assert.throws(() => parseSkillParams({ bad: { nested: true } }), /scalar/);
  assert.throws(() => parseSkillParams({ n: Number.NaN }), /finite number/);
  assert.throws(
    () => parseSkillParams({ n: Number.POSITIVE_INFINITY }),
    /finite number/,
  );
  assert.throws(
    () => parseSkillParams({ n: undefined }),
    /scalar or scalar array/,
  );
  assert.throws(
    () => parseSkillParams(Object.assign(Object.create({ inherited: true }), { a: 1 })),
    /plain JSON object/,
  );
});

test("bounded skill request queue rejects overflow and preserves FIFO copies", () => {
  const queue = new SkillRequestQueue(2);
  assert.equal(queue.limit, 2);
  assert.equal(queue.size, 0);
  const params = { tags: ["a"] };
  const first = queue.enqueue({
    skillId: "craft_planks",
    params,
    source: "control",
  });
  assert.equal(first.ok, true);
  assert.equal(first.position, 1);
  params.tags.push("mutated");
  const second = queue.enqueue({
    skillId: "make_bread",
    source: "mission",
    reason: "bake",
  });
  assert.equal(second.ok, true);
  assert.equal(queue.size, 2);
  assert.equal(queue.full, true);
  const overflow = queue.enqueue({ skillId: "smelt_batch" });
  assert.equal(overflow.ok, false);
  assert.match(overflow.error, /full/);
  assert.equal(queue.size, 2);
  const badId = new SkillRequestQueue().enqueue({ skillId: "../bad" });
  assert.equal(badId.ok, false);
  assert.match(badId.error, /Invalid skill id/);
  const invalid = new SkillRequestQueue(2).enqueue({
    skillId: "craft_planks",
    params: { script: "x" } as never,
  });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /forbidden key/);
  assert.deepEqual(
    queue.list().map((entry) => entry.skillId),
    ["craft_planks", "make_bread"],
  );
  const dequeued = queue.dequeue();
  assert.equal(dequeued?.skillId, "craft_planks");
  assert.deepEqual(dequeued?.params, { tags: ["a"] });
  assert.equal(queue.peek()?.skillId, "make_bread");
  assert.equal(queue.clear(), 1);
  assert.equal(queue.size, 0);
  assert.equal(new SkillRequestQueue(0).limit, 1);
  assert.equal(new SkillRequestQueue(1000).limit, 16);
});

test("executeSkillRequest runs a verified built-in skill under a real supervisor lease", async () => {
  const supervisor = createControlSupervisor();
  let leaseInside:
    | {
        owner: string;
        category: string;
        label?: string;
      }
    | undefined;
  const fixture = makeFixture({
    inventory: { oak_log: 1 },
    onCraft: () => {
      const holder = supervisor.holder("bot");
      if (holder)
        leaseInside = {
          owner: holder.owner,
          category: holder.category,
          label: holder.label,
        };
    },
  });
  try {
    const record = await executeSkillRequest({
      request: {
        skillId: "craft_planks",
        params: { input: "oak_log" },
        source: "control",
        reason: "Convert a log",
      },
      bot: fixture.bot,
      supervisor,
      home: fixture.home,
      registry: new SkillRegistry(),
    });
    assert.equal(record.ok, true);
    assert.equal(record.status, "completed");
    assert.equal(record.skillId, "craft_planks");
    assert.deepEqual(record.params, { input: "oak_log" });
    assert.equal(record.source, "control");
    assert.match(record.result, /^Verified craft_planks: craft\(inventory_delta\)/);
    assert.equal(record.receipt?.ok, true);
    assert.equal(record.receipt?.skillId, "craft_planks");
    assert.equal(record.receipt?.steps.length, 1);
    assert.equal(record.steps[0]?.capability, "craft");
    assert.equal(record.steps[0]?.verified, "inventory_delta");
    assert.equal(record.steps[0]?.evidence?.operation, "craft");
    assert.equal(record.steps[0]?.evidence?.gained, 4);
    assert.deepEqual(record.steps[0]?.evidence?.changed, [
      "oak_log:-1",
      "oak_planks:+4",
    ]);
    assert.deepEqual(leaseInside, {
      owner: "runner",
      category: "use",
      label: "skill:craft_planks",
    });
    assert.equal(fixture.calls.load, 1);
    assert.equal(fixture.calls.skills, 1);
    assert.equal(fixture.calls.stateSeen?.site?.wood, "oak");
    assert.deepEqual(fixture.calls.craft, ["oak_planks"]);
    assert.equal(fixture.counts.oak_log, 0);
    assert.equal(fixture.counts.oak_planks, 4);
    assert.equal(supervisor.holder("bot"), undefined);
    assert.equal(supervisor.leases.length, 0);
    assert.equal(supervisor.epoch, 0);
  } finally {
    supervisor.close();
  }
});

test("resolveHomesteadSkillContext falls back to observed state and supplied Skills", async () => {
  const fixture = makeFixture({
    inventory: { oak_log: 1 },
    loadFails: true,
  });
  const context = resolveHomesteadSkillContext(fixture.home, fixture.skills);
  assert.equal(context.skills, fixture.skills);
  assert.deepEqual(context.state.inventory, { oak_log: 1 });
  assert.equal(context.homeState, undefined);
  const supervisor = createControlSupervisor();
  try {
    const record = await executeSkillRequest({
      request: { skillId: "craft_planks" },
      bot: fixture.bot,
      supervisor,
      home: fixture.home,
      skills: fixture.skills,
    });
    assert.equal(record.ok, true);
    assert.equal(fixture.calls.load, 2);
    assert.equal(fixture.calls.skills, 0);
    assert.equal(record.receipt?.ok, true);
    assert.equal(supervisor.leases.length, 0);
  } finally {
    supervisor.close();
  }
});

test("executeSkillRequest rejects unknown skills and never fakes mismatched receipts", async () => {
  const supervisor = createControlSupervisor();
  const fixture = makeFixture({ inventory: { oak_log: 1 } });
  try {
    const missing = await executeSkillRequest({
      request: { skillId: "not_a_real_skill" },
      bot: fixture.bot,
      supervisor,
      home: fixture.home,
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.status, "failed");
    assert.equal(missing.error?.code, "missing_skill");
    assert.equal(missing.receipt, undefined);
    assert.deepEqual(fixture.calls.craft, []);
    assert.equal(fixture.calls.load, 0);
    assert.equal(supervisor.leases.length, 0);

    const registry = new SkillRegistry({
      capabilities: { craft: "Craft an item" },
      skills: [
        customSkill({
          id: "wrong_receipt_skill",
          receipt: "furnace_output",
        }),
      ],
      builtins: false,
    });
    const mismatch = await executeSkillRequest({
      request: { skillId: "wrong_receipt_skill" },
      bot: fixture.bot,
      supervisor,
      home: fixture.home,
      registry,
    });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.status, "failed");
    assert.equal(mismatch.error?.code, "invalid_receipt");
    assert.equal(mismatch.error?.capability, "craft");
    assert.match(mismatch.result, /invalid_receipt/);
    assert.equal(mismatch.receipt?.ok, false);
    assert.equal(mismatch.steps[0]?.ok, false);
    assert.deepEqual(fixture.calls.craft, ["oak_planks"]);
    assert.equal(fixture.counts.oak_planks, 4);
    assert.equal(supervisor.leases.length, 0);
  } finally {
    supervisor.close();
  }
});

test("executeSkillRequest records precondition and handler failures with codes", async () => {
  const supervisor = createControlSupervisor();
  const empty = makeFixture({ inventory: {} });
  try {
    const precondition = await executeSkillRequest({
      request: { skillId: "craft_planks" },
      bot: empty.bot,
      supervisor,
      home: empty.home,
    });
    assert.equal(precondition.ok, false);
    assert.equal(precondition.status, "failed");
    assert.equal(precondition.error?.code, "precondition_failed");
    assert.match(precondition.result, /precondition_failed/);
    assert.equal(precondition.receipt?.ok, false);
    assert.deepEqual(empty.calls.craft, []);
    assert.equal(supervisor.leases.length, 0);
  } finally {
    supervisor.close();
  }
  const failingSupervisor = createControlSupervisor();
  const failing = makeFixture({
    inventory: { oak_log: 1 },
    craft: async () => {
      throw Error("craft bench exploded");
    },
  });
  try {
    const record = await executeSkillRequest({
      request: { skillId: "craft_planks" },
      bot: failing.bot,
      supervisor: failingSupervisor,
      home: failing.home,
    });
    assert.equal(record.ok, false);
    assert.equal(record.status, "failed");
    assert.equal(record.error?.code, "step_failed");
    assert.match(record.error?.message ?? "", /craft bench exploded/);
    assert.equal(record.receipt?.ok, false);
    assert.equal(record.steps.length, 1);
    assert.equal(record.steps[0]?.ok, false);
    assert.equal(failingSupervisor.leases.length, 0);
  } finally {
    failingSupervisor.close();
  }
});

test("executeSkillRequest handles pre-aborted and in-flight cancellation and releases the lease", async () => {
  const supervisor = createControlSupervisor();
  const idle = makeFixture({ inventory: { oak_log: 1 } });
  const preAborted = new AbortController();
  preAborted.abort();
  try {
    const cancelled = await executeSkillRequest({
      request: { skillId: "craft_planks" },
      bot: idle.bot,
      supervisor,
      home: idle.home,
      signal: preAborted.signal,
    });
    assert.equal(cancelled.ok, false);
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.error?.code, "cancelled");
    assert.equal(cancelled.receipt, undefined);
    assert.deepEqual(idle.calls.craft, []);
    assert.equal(idle.calls.load, 0);
    assert.equal(supervisor.leases.length, 0);
  } finally {
    supervisor.close();
  }

  const cancelSupervisor = createControlSupervisor();
  let startedResolve!: () => void;
  let finishCraft!: () => void;
  const started = new Promise<void>((resolve) => {
    startedResolve = resolve;
  });
  const pendingCraft = new Promise<void>((resolve) => {
    finishCraft = resolve;
  });
  const pending = makeFixture({
    inventory: { oak_log: 1 },
    craft: async () => {
      startedResolve();
      await pendingCraft;
    },
  });
  const controller = new AbortController();
  try {
    const run = executeSkillRequest({
      request: { skillId: "craft_planks" },
      bot: pending.bot,
      supervisor: cancelSupervisor,
      home: pending.home,
      signal: controller.signal,
    });
    await started;
    assert.equal(cancelSupervisor.holder("bot")?.category, "use");
    controller.abort();
    const record = await run;
    assert.equal(record.ok, false);
    assert.equal(record.status, "cancelled");
    assert.equal(record.error?.code, "cancelled");
    assert.equal(record.receipt?.ok, false);
    assert.deepEqual(pending.calls.craft, ["oak_planks"]);
    assert.equal(cancelSupervisor.holder("bot"), undefined);
    assert.equal(cancelSupervisor.leases.length, 0);
  } finally {
    finishCraft();
    await delay(0);
    cancelSupervisor.close();
  }
});

test("executeSkillRequest reports lease conflict and supervisor halt/death/task replacement cancellation", async () => {
  const conflictSupervisor = createControlSupervisor();
  const conflictFixture = makeFixture({ inventory: { oak_log: 1 } });
  const existing = conflictSupervisor.acquire({
    owner: "other",
    category: "move",
    label: "movement",
  });
  try {
    const conflict = await executeSkillRequest({
      request: { skillId: "craft_planks" },
      bot: conflictFixture.bot,
      supervisor: conflictSupervisor,
      home: conflictFixture.home,
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.status, "failed");
    assert.equal(conflict.error?.code, "control_conflict");
    assert.match(conflict.error?.message ?? "", /control conflict/i);
    assert.deepEqual(conflictFixture.calls.craft, []);
    assert.equal(conflictSupervisor.holder("bot"), existing);
    assert.equal(conflictSupervisor.leases.length, 1);
  } finally {
    existing.release();
    conflictSupervisor.close();
  }

  for (const method of ["halt", "death", "replaceTask"] as const) {
    const supervisor = createControlSupervisor();
    let startedResolve!: () => void;
    let finishCraft!: () => void;
    const started = new Promise<void>((resolve) => {
      startedResolve = resolve;
    });
    const pendingCraft = new Promise<void>((resolve) => {
      finishCraft = resolve;
    });
    const fixture = makeFixture({
      inventory: { oak_log: 1 },
      craft: async () => {
        startedResolve();
        await pendingCraft;
      },
    });
    try {
      const run = executeSkillRequest({
        request: { skillId: "craft_planks" },
        bot: fixture.bot,
        supervisor,
        home: fixture.home,
      });
      await started;
      assert.equal(supervisor.holder("bot")?.owner, "runner");
      assert.equal(supervisor.holder("bot")?.category, "use");
      assert.equal(supervisor.holder("bot")?.label, "skill:craft_planks");
      supervisor[method](`test ${method}`);
      const record = await run;
      assert.equal(record.ok, false, method);
      assert.equal(record.status, "cancelled", method);
      assert.equal(record.error?.code, "lease_released", method);
      assert.equal(record.receipt?.ok, false, method);
      assert.equal(supervisor.holder("bot"), undefined, method);
      assert.equal(supervisor.leases.length, 0, method);
    } finally {
      finishCraft();
      await delay(0);
      supervisor.close();
    }
  }
});

test("executeSkillRequest rejects malformed requests without touching the bot", async () => {
  const supervisor = createControlSupervisor();
  const fixture = makeFixture({ inventory: { oak_log: 1 } });
  try {
    const invalid = await executeSkillRequest({
      request: { skillId: "../bad" } as never,
      bot: fixture.bot,
      supervisor,
      home: fixture.home,
    });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.status, "failed");
    assert.equal(invalid.error?.code, "invalid_request");
    const badParams = await executeSkillRequest({
      request: {
        skillId: "craft_planks",
        params: { script: "evil" },
      } as never,
      bot: fixture.bot,
      supervisor,
      home: fixture.home,
    });
    assert.equal(badParams.ok, false);
    assert.equal(badParams.error?.code, "invalid_request");
    assert.deepEqual(fixture.calls.craft, []);
    assert.equal(supervisor.leases.length, 0);
  } finally {
    supervisor.close();
  }
});

test("executeSkillRequest applies validated parameter overrides while verifying receipts", async () => {
  const fixture = makeFixture({ inventory: { wheat: 3 } });
  const registry = new SkillRegistry({
    capabilities: { craft: "Craft an item" },
    skills: [customSkill()],
    builtins: false,
  });
  const supervisor = createControlSupervisor();
  const leaseController = new AbortController();
  try {
    const record = await executeSkillRequest({
      request: {
        skillId: "custom_skill",
        params: { recipe: "bread" },
        reason: "override recipe",
      },
      bot: fixture.bot,
      supervisor,
      home: fixture.home,
      skills: fixture.skills,
      registry,
      signal: leaseController.signal,
    });
    assert.equal(record.ok, true, JSON.stringify(record.error));
    assert.deepEqual(fixture.calls.craft, ["bread"]);
    assert.equal(fixture.counts.wheat, 0);
    assert.equal(fixture.counts.bread, 1);
    assert.equal(record.params?.recipe, "bread");
  } finally {
    leaseController.abort();
    supervisor.close();
  }
});
